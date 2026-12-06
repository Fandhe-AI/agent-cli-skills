// fix の回数の上限（args.maxFixes）と、上限に届いた PR の分類（fix-budget-exhausted）の回帰テスト。
//
// 検証する契約:
//   - parseMaxFixes: 省略時 6。1〜20 の整数だけを受理し、それ以外は throw（誤記を既定へ読み替えない）
//   - 結合: 上限に届いたら fix を起動せず止め、分類 fix-budget-exhausted を状態ファイルの patch・done・strandedPrs に載せる。
//     unresolved-comments は blocked（次のランで monitoring 再開）、needs-fix は従来どおり failed
//   - 監視の回数は maxFixes + 1 を下回らない（上限を上げても最後の fix の後に再監視する）
//   - 再開時の保存済み fixCount は maxFixes で切り詰めない（消費済みの回数は保持し、追加の fix の可否は上限との比較だけで決める）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'
import { savedStateOverride } from './lib/saved-state.mjs'

const m = await importDefinitions(['parseMaxFixes'], 'fix-budget')

test('parseMaxFixes: 省略時 6。1〜20 の整数だけを受理する', () => {
  assert.equal(m.parseMaxFixes(undefined), 6)
  assert.equal(m.parseMaxFixes(null), 6)
  for (const v of [1, 6, 20]) assert.equal(m.parseMaxFixes(v), v)
  for (const bad of [0, 21, -1, 1.5, '6', true, {}]) assert.throws(() => m.parseMaxFixes(bad), /args\.maxFixes は 1〜20 の整数/, String(bad))
})

test('駆動部: 上限の判定・再開時の復元・監視の回数が maxFixes を使う', () => {
  assert.equal(driverPart.split('if (fixCount >= maxFixes) {').length, 3, 'Review と Merge の 2 か所')
  assert.match(driverPart, /\? Math\.max\(saved\.fixCount, 0\)\n/)
  assert.doesNotMatch(driverPart, /Math\.min\(Math\.max\(saved\.fixCount, 0\), maxFixes\)/)
  assert.match(driverPart, /let monitorsLeft = Math\.max\(7, maxFixes \+ 1\)/)
  assert.match(driverPart, /terminalStrandedKind = 'fix-budget-exhausted'/)
  assert.doesNotMatch(driverPart, /fixCount >= 6/)
})

async function runTree({ args = {}, state }) {
  let fixes = 0
  const out = await runScript({
    args: { ...BASE_ARGS, ...args },
    leaves: [3],
    override: (label) => {
      if (label.startsWith('merge:#3')) {
        return state === 'needs-fix'
          ? { state: 'needs-fix', summary: 'CI 失敗' }
          : { state: 'unresolved-comments', summary: '未解決', unresolvedComments: [{ threadId: `T${fixes}`, text: '指摘', url: 'https://github.com/o/r/pull/1003#discussion_r1' }] }
      }
      if (label.startsWith('fix:#3')) {
        fixes += 1
        return { pushed: true, summary: 'fix', worktreePath: `/repo/wt/f${fixes}` }
      }
      return undefined
    },
  })
  return { ...out, fixes: () => fixes }
}

test('結合: maxFixes に届いた unresolved-comments は blocked（fix-budget-exhausted）。fix は上限の回数だけ', async () => {
  const { result, fixes, calls } = await runTree({ args: { maxFixes: 2 }, state: 'unresolved-comments' })
  assert.equal(fixes(), 2)
  const e = result.done.find((d) => d.issue === 3)
  assert.equal(e.status, 'blocked')
  assert.equal(e.strandedKind, 'fix-budget-exhausted')
  assert.deepEqual(result.strandedPrs.map((x) => [x.issue, x.kind]), [[3, 'fix-budget-exhausted']])
  assert.ok(calls.some((c) => c.opts.label === 'state:update:#3' && c.prompt.includes('"strandedKind":"fix-budget-exhausted"')))
})

test('結合: maxFixes に届いた needs-fix は従来どおり failed で、分類は fix-budget-exhausted', async () => {
  const { result, fixes } = await runTree({ args: { maxFixes: 1 }, state: 'needs-fix' })
  assert.equal(fixes(), 1)
  const e = result.done.find((d) => d.issue === 3)
  assert.equal(e.status, 'failed')
  assert.equal(e.strandedKind, 'fix-budget-exhausted')
})

test('結合: maxFixes を 8 にすると 8 回まで fix し、その後に再監視してから止める', async () => {
  const { fixes, calls } = await runTree({ args: { maxFixes: 8 }, state: 'unresolved-comments' })
  assert.equal(fixes(), 8)
  assert.equal(calls.filter((c) => c.opts.label === 'merge:#3').length, 9, '最後の fix の後に 1 回再監視する')
})

test('maxFixes の型不正は起動時に止まる', async () => {
  await assert.rejects(runScript({ args: { ...BASE_ARGS, maxFixes: 0 } }), /args\.maxFixes/)
})

// 保存済みの fixCount は上限で切り詰めない。上限を下げて再開 → 戻しても、消費済みの回数は戻らない
const resumeState = (fixCount) => ({ 2: { type: 'implement', status: 'blocked', pr: 1002, branch: 'feat/2-x', fixCount } })
async function resumeTree({ maxFixes, fixCount }) {
  let fixes = 0
  const saved = savedStateOverride(resumeState(fixCount))
  const out = await runScript({
    args: { ...BASE_ARGS, maxFixes },
    leaves: [2],
    override: (label, opts, prompt) => {
      const s = saved(label, prompt)
      if (s !== undefined) return s
      if (label.startsWith('merge:#2')) return { state: 'needs-fix', summary: 'CI 失敗' }
      if (label.startsWith('fix:#2')) {
        fixes += 1
        return { pushed: true, summary: 'fix', worktreePath: `/repo/wt/f${fixes}` }
      }
      return undefined
    },
  })
  return { ...out, fixes: () => fixes }
}

test('結合: 保存済みの fixCount が上限を超えていれば fix を呼ばず、状態ファイルへは切り詰めない値を書く', async () => {
  const { result, fixes, calls } = await resumeTree({ maxFixes: 1, fixCount: 4 })
  assert.equal(fixes(), 0)
  const e = result.done.find((d) => d.issue === 2)
  assert.equal(e.strandedKind, 'fix-budget-exhausted')
  const writes = calls.filter((c) => c.opts.label === 'state:update:#2' && c.prompt.includes('"strandedKind":"fix-budget-exhausted"'))
  assert.ok(writes.length >= 1)
  assert.ok(writes.every((c) => c.prompt.includes('"fixCount":4')), '消費済みの 4 を書く（上限の 1 へ切り詰めない）')
})

test('結合: 上限を戻して再開しても、消費済みの回数を超えて fix しない（残りは maxFixes - fixCount 回）', async () => {
  const { fixes } = await resumeTree({ maxFixes: 6, fixCount: 4 })
  assert.equal(fixes(), 2)
})
