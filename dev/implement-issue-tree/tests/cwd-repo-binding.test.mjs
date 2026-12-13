// メイン作業ディレクトリで動く gh を args.repo（scanRepo）へ束縛する回帰テスト（Issue #1236）。
// 1. ビルダー: 別のリポジトリで組むと、展開後のプロンプトの gh 読み書きがそのリポジトリへ束縛され、{owner}/{repo} が残らない。
// 2. 駆動部: カレントと args.repo の照合（detect:cwd-repo）。不一致・判定不能は dryRun 以外で着手前に停止する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importDefinitions, runScript, BASE_ARGS } from './lib/stub-run.mjs'
import { cwdRepoReply } from './lib/signed-output.mjs'
import { expandPromptCall } from './lib/prompt-expand.mjs'
import { MERGE_EXEC_COMMAND } from '../../../skills/implement-issue-tree/runner/lib/guard.mjs'

globalThis.args = { parent: 1, skillDir: '/opt/skills/implement-issue-tree' }
const m = await importDefinitions(
  ['planPrompt', 'closePrompt', 'recoverPrompt', 'prereqProbePrompt', 'mergeVerifyPrompt', 'mergeExecutePrompt', 'monitorPrompt', 'lowFindingsCommentPrompt', 'notifyBlockedPrompt', 'cwdRepoVerdict', 'cwdRepoPrompt', 'repoScanInputSha256'],
  'cwd-repo-binding',
)
const R = 'other-org/other-repo'
const item = { number: 42, title: 't' }
const impl = { prNumber: 1042, branch: 'feat/42-x' }
const exp = (raw) => expandPromptCall(raw).text

const BUILDERS = {
  planPrompt: (r) => exp(m.planPrompt(item, r)),
  closePrompt: (r) => exp(m.closePrompt(item, r)),
  recoverPrompt: (r) => exp(m.recoverPrompt(item, 'feat/42-x', '/tmp/wt-42', r)),
  prereqProbePrompt: (r) => exp(m.prereqProbePrompt([7], { 7: 100 }, r)),
  mergeVerifyPrompt: (r) => m.mergeVerifyPrompt(item, impl, r),
  mergeExecutePrompt: (r) => m.mergeExecutePrompt(item, impl, true, [{ app: 'example-app', contexts: ['Example Review'] }], 'a'.repeat(40), 'n1', r),
  monitorPrompt: (r) => exp(m.monitorPrompt(item, impl, [], true, true, false, 'b'.repeat(40), 'n2', r)),
  lowFindingsCommentPrompt: (r) => m.lowFindingsCommentPrompt(item, 1042, 'f', r),
  notifyBlockedPrompt: (r) => m.notifyBlockedPrompt(1, { outOfTree: [3], skippedLabel: [], waitingOn: [] }, [], r),
}

// 行頭または空白の直後の `gh <issue|pr|run> <サブコマンド> ...` を 1 コマンド（次の改行か `)`・` || ` まで）として取り出す
function ghCommands(text) {
  const out = []
  for (const mm of text.matchAll(/(?:^|[\s`"'(])(gh (?:issue|pr|run|api)\b[^\n`]*)/g)) out.push(mm[1])
  return out
}
// 説明文の中のコマンド名の言及（禁止の列挙・許可リストの語・プレースホルダ）と、束縛しない gh pr merge の形は対象外
const isMention = (c) => /gh (?:issue|pr|run) (?:close|merge|edit|checks|view)\s*(?:\/|・|、|は|が|を|の|等|）|$)/.test(c) || /^gh pr merge /.test(c) || /^gh (?:issue|pr|run) \S+ (?:\/|・|、)/.test(c)
const bound = (c) => c.includes(`--repo ${R}`) || c.includes(`-R ${R}`) || c.includes(`repos/${R}/`)

for (const [name, build] of Object.entries(BUILDERS)) {
  test(`${name}: gh の読み書きは args.repo に束縛され、{owner}/{repo} が残らず、不正な repo は throw する`, () => {
    const text = build(R)
    assert.ok(!/\{owner\}|\{repo\}/.test(text), '{owner} / {repo} が残っている')
    assert.ok(!/\{\{[a-zA-Z]+\}\}/.test(text), '展開されない値の区画が残っている')
    const unbound = ghCommands(text).filter((c) => !isMention(c) && !bound(c))
    assert.deepEqual(unbound, [], `束縛の無い gh: ${unbound.join(' | ')}`)
    assert.ok(text.includes(R), 'repo が本文に入っていない')
    for (const bad of ['', undefined, 'a/b/c', "o/r'; x", 'o/r\nx', 'no-slash']) assert.throws(() => build(bad), /owner\/repo/, String(bad))
  })
}

test('mergeExecutePrompt: gh pr merge の形は束縛を足さず、ガードの MERGE_EXEC_COMMAND に一致する', () => {
  const text = BUILDERS.mergeExecutePrompt(R)
  const line = /gh pr merge 1042 --squash --delete-branch --match-head-commit "\$HEAD_SHA"/.exec(text)
  assert.ok(line, 'マージコマンドの形が無い')
  assert.match(`HEAD_SHA="${'a'.repeat(40)}"; ${line[0]}`, MERGE_EXEC_COMMAND)
  assert.ok(text.includes(`gh pr view 1042 --repo ${R} --json state,headRefOid`))
  assert.ok(text.includes(`gh issue close 42 --repo ${R}`))
})

test('monitorPrompt: gh run・compare・reviews のフォールバックも束縛される', () => {
  const text = BUILDERS.monitorPrompt(R)
  assert.ok(text.includes(`gh run list --repo ${R} --commit`))
  assert.ok(text.includes(`gh run view <run-id> --repo ${R} --log-failed`))
  assert.ok(text.includes(`gh run rerun <run-id> --repo ${R} --failed`))
  assert.ok(text.includes(`gh api repos/${R}/compare/${'b'.repeat(40)}...`))
  assert.ok(text.includes(`repos/${R}/pulls/1042/reviews`))
})

test('cwdRepoVerdict: 一致・不一致・判定不能を封筒の照合のうえで分類し、照合に通らないものは null', () => {
  const nonce = 'abcdef0123456789abcdef0123456789'
  const prompt = m.cwdRepoPrompt(nonce, R)
  const ok = cwdRepoReply(prompt)
  assert.equal(m.cwdRepoVerdict(ok, nonce, R), 'match')
  assert.equal(m.cwdRepoVerdict(cwdRepoReply(prompt, { match: 0 }), nonce, R), 'mismatch')
  assert.equal(m.cwdRepoVerdict(cwdRepoReply(prompt, { err: 1, match: 0 }), nonce, R), 'unverified')
  assert.equal(m.cwdRepoVerdict(ok, nonce, 'o/r'), null, '別の repo の入力の束縛')
  assert.equal(m.cwdRepoVerdict(ok, 'x'.repeat(32), R), null, '別の nonce')
  assert.equal(m.cwdRepoVerdict(null, nonce, R), null)
  assert.equal(m.cwdRepoVerdict({ ...ok, sha256: '0'.repeat(64) }, nonce, R), null)
  assert.equal(m.cwdRepoVerdict(cwdRepoReply(prompt, { match: 2 }), nonce, R), null, '範囲外の値')
})

// ---- 駆動部 ----
const ARGS = { ...BASE_ARGS, repo: R }
const labelsOf = (calls) => calls.map((c) => c.opts.label)
const run = (args, reply, extra = {}) => runScript({
  args,
  leaves: [2],
  override: (label, _o, prompt) => (label === 'detect:cwd-repo' ? reply(prompt, label) : undefined),
  ...extra,
})

test('駆動部: 不一致で dryRun でなければ、状態を書かず plan も起動せず cwd-repo-mismatch で停止する', async () => {
  const { result, calls } = await run(ARGS, (p) => cwdRepoReply(p, { match: 0 }))
  assert.equal(result.stoppedBeforeStart, true)
  assert.equal(result.reason, 'cwd-repo-mismatch')
  assert.equal(result.dryRun, false)
  assert.match(result.message, /gh repo set-default other-org\/other-repo/)
  assert.match(result.message, /dryRun: true/)
  const ls = labelsOf(calls)
  assert.ok(!ls.some((l) => l.startsWith('plan:#') || l.startsWith('state:init-all') || l.startsWith('impl:#')), ls.join(','))
  assert.equal(ls.filter((l) => l === 'detect:cwd-repo').length, 1)
})

test('駆動部: 判定不能（err 1・封筒の照合失敗が 2 回・例外）は cwd-repo-unverified で停止する（照合失敗は 1 回だけ取り直す）', async () => {
  let n = 0
  const a = await run(ARGS, (p) => cwdRepoReply(p, { err: 1, match: 0 }))
  assert.equal(a.result.reason, 'cwd-repo-unverified')
  const b = await run(ARGS, (p) => { n += 1; return cwdRepoReply(p, { match: 0 }) && { nonce: 'x', payload: {}, sha256: 'y' } })
  assert.equal(b.result.reason, 'cwd-repo-unverified')
  assert.equal(n, 2)
  const c = await run(ARGS, () => { throw new Error('boom') })
  assert.equal(c.result.reason, 'cwd-repo-unverified')
  let k = 0
  const d = await run(ARGS, (p) => (++k === 1 ? null : cwdRepoReply(p)))
  assert.equal(d.result.stoppedBeforeStart, undefined, '2 回目に通れば続行する')
  assert.equal(k, 2)
})

test('駆動部: dryRun は不一致でも止めず、返却に cwdRepoCheck を載せる。メインの gh のプロンプトは束縛されている', async () => {
  for (const [reply, want] of [[(p) => cwdRepoReply(p, { match: 0 }), 'mismatch'], [(p) => cwdRepoReply(p, { err: 1, match: 0 }), 'unverified'], [(p) => cwdRepoReply(p), 'match']]) {
    const { result, calls } = await run({ ...ARGS, dryRun: true }, reply)
    assert.equal(result.dryRun, true)
    assert.equal(result.cwdRepoCheck, want)
    assert.ok(!labelsOf(calls).some((l) => l.startsWith('plan:#')))
    for (const c of calls) assert.ok(!/\{owner\}|\{repo\}/.test(c.prompt), c.opts.label)
  }
})

test('駆動部: args.repo 未指定なら detect:cwd-repo を呼ばず、cwdRepoCheck も返さない（dryRun でも）', async () => {
  for (const dryRun of [false, true]) {
    const { result, calls } = await runScript({ args: { ...BASE_ARGS, dryRun }, leaves: [2] })
    assert.ok(!labelsOf(calls).includes('detect:cwd-repo'))
    assert.ok(!('cwdRepoCheck' in result))
  }
})

test('駆動部: 一致なら通常ランが進み、メインで動く段（plan・pr-bind・merge）のプロンプトの gh は args.repo に束縛される', async () => {
  const { calls } = await run(ARGS, (p) => cwdRepoReply(p))
  const mainLabels = calls.filter((c) => /^(plan:#|pr-bind:#|merge:#)/.test(c.opts.label))
  assert.ok(mainLabels.length >= 3, labelsOf(calls).join(','))
  for (const c of mainLabels) {
    assert.ok(c.prompt.includes(R), c.opts.label)
    assert.ok(!/\{owner\}|\{repo\}/.test(c.prompt), c.opts.label)
    const unbound = ghCommands(c.prompt).filter((x) => !isMention(x) && !bound(x) && !/observe-pr|run-verified/.test(x))
    assert.deepEqual(unbound, [], `${c.opts.label}: ${unbound.join(' | ')}`)
  }
})
