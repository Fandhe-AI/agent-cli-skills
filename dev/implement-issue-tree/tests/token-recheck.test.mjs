// 読了トークン欠落時の再取得（Issue #1217）の検査。再取得は欠落のときだけ 1 回。一致なら元の回の成果を採用し、不一致・再取得も欠落なら従来どおり失敗にする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runScript, BASE_ARGS, importDefinitions } from './lib/stub-run.mjs'
import { promptFileToken } from './lib/prompt-expand.mjs'

const H = await importDefinitions(['tokenRecheckPrompt', 'PROMPT_FILES'], 'token-recheck')
const BAD = '0'.repeat(16)
const stageOf = (r, n = 2) => r.result.done.find((d) => d.issue === n)
const rechecks = (r) => r.calls.filter((c) => c.opts.label.startsWith('token-recheck:'))
const noValue = (r) => assert.equal(JSON.stringify([r.result, r.logs]).includes(promptFileToken('implement')), false)

const implOverride = (tok, reply) => (label) => {
  if (label === 'impl:#2') return { branch: 'feat/2-x', summary: 's', worktreePath: '/repo/wt/2', promptToken: tok }
  if (label === 'token-recheck:implement:#2') return reply
  return undefined
}

test('新規 Implement: 欠落 → 再取得で一致なら採用して review へ進み、再取得は 1 回で予算に数える', async () => {
  const base = await runScript({ args: BASE_ARGS, target: 'dist' })
  const r = await runScript({ args: BASE_ARGS, target: 'dist', override: implOverride(undefined, { promptToken: promptFileToken('implement') }) })
  assert.equal(rechecks(r).length, 1)
  assert.equal(r.calls.some((c) => /^review:#2/.test(c.opts.label)), true)
  assert.equal(r.result.agentBudget.used, base.result.agentBudget.used + 1)
  const c = rechecks(r)[0]
  assert.equal(c.opts.model, 'haiku')
  assert.equal(c.opts.phase, 'State')
  noValue(r)
})

test('新規 Implement: 再取得が不一致なら failed（欠落の語なし）、再取得も欠落なら failed（欠落）', async () => {
  const bad = await runScript({ args: BASE_ARGS, target: 'dist', override: implOverride(undefined, { promptToken: BAD }) })
  assert.equal(stageOf(bad).status, 'failed')
  assert.equal(JSON.stringify(stageOf(bad)).includes('欠落'), false)
  assert.equal(rechecks(bad).length, 1)
  assert.equal(bad.result.failures.find((f) => f.issue === 2)?.tokenMissing === true, false, '版ずれは halt に数える')
  for (const reply of [{}, null, '']) {
    const r = await runScript({ args: BASE_ARGS, target: 'dist', override: implOverride(undefined, reply) })
    assert.equal(stageOf(r).status, 'failed')
    assert.match(JSON.stringify(stageOf(r)), /欠落/)
    assert.match(JSON.stringify(stageOf(r)), /取得し直すエージェントでも/)
    assert.equal(r.result.failures.find((f) => f.issue === 2)?.tokenMissing, true, '欠落は halt に数えない')
    assert.equal(r.calls.some((c) => /^review:#2/.test(c.opts.label)), false)
    noValue(r)
  }
})

test('新規 Implement: 再取得の例外は欠落として失敗にする', async () => {
  const r = await runScript({ args: BASE_ARGS, target: 'dist', override: implOverride(undefined, new Error('boom')) })
  assert.equal(stageOf(r).status, 'failed')
})

test('不一致・目印の文字列は再取得しない', async () => {
  for (const tok of [BAD, '@@PROMPT_TOKEN:implement@@']) {
    const r = await runScript({ args: BASE_ARGS, target: 'dist', override: implOverride(tok, { promptToken: promptFileToken('implement') }) })
    assert.equal(rechecks(r).length, 0)
    assert.equal(stageOf(r).status, 'failed')
  }
})

test('branch が空なら再取得しない', async () => {
  const r = await runScript({ args: BASE_ARGS, target: 'dist', override: (l) => (l === 'impl:#2' ? { branch: '', summary: 's', worktreePath: '/repo/wt/2', promptToken: undefined } : undefined) })
  assert.equal(rechecks(r).length, 0)
  assert.equal(stageOf(r).status, 'failed')
  assert.match(JSON.stringify(stageOf(r)), /欠落/)
  assert.equal(JSON.stringify(stageOf(r)).includes('取得し直すエージェントでも'), false, '再取得していないのに再取得の語を書かない')
})

const reviewFlow = (recheckReply, fixReply) => runScript({
  args: BASE_ARGS, leaves: [3], target: 'dist',
  override: (label) => {
    if (label === 'review:#3') return { state: 'needs-fix', highestSeverity: 'high', summary: '指摘', worktreePath: '/repo/wt/r3' }
    if (label === 'fix:#3') return fixReply
    if (label === 'token-recheck:fix:#3') return recheckReply
    return undefined
  },
})

test('Review fix: 欠落 → 再取得で一致なら pushed の判定へ進む', async () => {
  const r = await reviewFlow({ promptToken: promptFileToken('fix') }, { pushed: false, summary: 'f', worktreePath: '/repo/wt/f3', promptToken: undefined })
  assert.ok(rechecks(r).length >= 1)
  assert.doesNotMatch(JSON.stringify(stageOf(r, 3)), /読了トークン/)
})

test('Review fix: 再取得が不一致・欠落なら failed・pr: 0', async () => {
  for (const re of [{ promptToken: BAD }, {}]) {
    const r = await reviewFlow(re, { pushed: false, summary: 'f', worktreePath: '/repo/wt/f3', promptToken: undefined })
    assert.equal(stageOf(r, 3).status, 'failed')
    assert.equal(r.calls.some((c) => /^pr-create:#3/.test(c.opts.label)), false)
  }
})

test('Review fix: pushed が boolean でなければ再取得しない', async () => {
  const r = await reviewFlow({ promptToken: promptFileToken('fix') }, { summary: 'f', worktreePath: '/repo/wt/f3', promptToken: undefined })
  assert.equal(rechecks(r).length, 0)
})

test('再取得プロンプト: 取得コマンド + tail -n 1・sha256 一致・前置きと期待トークンを持たない・未知の名前は throw', () => {
  const p = H.tokenRecheckPrompt(H.PROMPT_FILES, 'implement')
  assert.match(p, new RegExp(`^bash '[^']*/scripts/run-verified\\.sh' --prompt ${H.PROMPT_FILES.implement.sha256} implement \\| tail -n 1$`, 'm'))
  assert.equal(p.includes('手順は次のコマンドの出力だけにある'), false)
  assert.equal(p.includes(H.PROMPT_FILES.implement.token), false)
  assert.throws(() => H.tokenRecheckPrompt(H.PROMPT_FILES, 'nope'))
})
