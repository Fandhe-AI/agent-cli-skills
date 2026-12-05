// 同じ行への指摘の連鎖ゲート（Issue #910）のホスト側の回帰テスト。
//
// 背景: fix が指摘に応えて同じ行へ句を足し続け、CI が通っても読めない行や計画外の決まりが残った。
// 検証する契約:
//   - 封筒の照合（nonce・入力・sha256）に通った観測だけを使う。重なりあり = hit、重なりなし・OPEN でない・compare が ahead でない = none、失敗 = skip（classifyFixOverlap）
//   - 連続回数は hit で +1、none で 0、skip で据え置き（nextSameLineStreak）。止める理由は PR・回数・threadId と、検証を通した表示用のパス・URL だけ
//   - 観測コマンドと入力の定義がスクリプトの定義と一致する（--from・from の行）。applyChecksObservation は照合済みの head だけを返す
//   - fix の固定文に受け入れ条件の文が UNTRUSTED 境界より前にある。ゲートの位置は fixCount の上限判定の後・fix 起動の前
//   - 結合: 重なりが連続 2 回で fix を起動せず blocked。別の行・CI 失敗だけの fix・観測失敗・push なし・checks 封筒なしは従来どおり進む
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, definitionPart, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'
import { fixOverlapReply, inputSha256, makeEnvelope, nonceOf, policyPathsReply } from './lib/signed-output.mjs'

const m = await importDefinitions(
  ['classifyFixOverlap', 'nextSameLineStreak', 'sameLineBlockedReason', 'SAME_LINE_STOP', 'observeInputText', 'observeCommand', 'applyChecksObservation', 'sha256Hex', 'ensureBoundaryNonceSeed'],
  'fix-overlap-gate',
)

const NONCE = 'fo1n2o3n4c5e'
const FROM = 'a'.repeat(40)
const HEAD = 'c'.repeat(40)
const inputOf = (pr, from = FROM) => ['observe-pr', 'fix-overlap', String(pr), '', '', '', '', '', '', from].join('\n')
const payloadOf = (pr, over = {}) => ({
  mode: 'fix-overlap', inputSha256: inputSha256(inputOf(pr)), outcome: 'observed', err: 0, state: 'OPEN', headSha: HEAD, compare: 'ahead', newThreads: 2, overlap: 1, truncated: 0, threadIds: ['T1'], ...over,
})
const classify = (payload, nonce = NONCE, input = inputOf(1003)) => m.classifyFixOverlap(makeEnvelope(nonce, payload), NONCE, inputSha256(input))

test('classifyFixOverlap: 照合に通った観測を hit / none に分け、失敗は skip にする', () => {
  assert.deepEqual(classify(payloadOf(1003)), { kind: 'hit', overlap: 1, threadIds: ['T1'], reason: '' })
  assert.equal(classify(payloadOf(1003, { overlap: 0, threadIds: [] })).kind, 'none')
  assert.equal(classify(payloadOf(1003, { state: 'MERGED' })).reason, 'not-ahead', 'OPEN でない PR は止めない')
  for (const compare of ['identical', 'behind', 'diverged', 'none']) assert.equal(classify(payloadOf(1003, { compare })).kind, 'none', compare)
  assert.equal(classify(payloadOf(1003), 'other0nonce').kind, 'skip')
  assert.equal(classify(payloadOf(1003), NONCE, inputOf(1003, 'b'.repeat(40))).kind, 'skip', '入力（from）が違う')
  assert.equal(classify(payloadOf(1003, { err: 1, outcome: 'error' })).reason, 'fetch-error')
  assert.equal(classify(payloadOf(1003, { mode: 'policy-paths' })).reason, 'mode')
  for (const over of [{ overlap: 5, newThreads: 2 }, { newThreads: -1 }, { truncated: 1.5 }, { state: 'X' }, { compare: 'weird' }, { threadIds: 'T1' },
    { threadIds: ['bad id'] }, { threadIds: ['T1', 'T2'], overlap: 1 }, { threadIds: Array.from({ length: 21 }, (_, i) => `T${i}`), overlap: 30, newThreads: 30 }]) {
    assert.equal(classify(payloadOf(1003, over)).reason, 'payload', JSON.stringify(over))
  }
  assert.equal(m.classifyFixOverlap(null, NONCE, 'x').kind, 'skip')
})

test('nextSameLineStreak: hit は +1、none は 0 に戻す、skip は据え置き。SAME_LINE_STOP は 2', () => {
  assert.equal(m.SAME_LINE_STOP, 2)
  assert.equal(m.nextSameLineStreak(0, 'hit'), 1)
  assert.equal(m.nextSameLineStreak(1, 'hit'), 2)
  assert.equal(m.nextSameLineStreak(1, 'none'), 0)
  assert.equal(m.nextSameLineStreak(1, 'skip'), 1)
  assert.equal(m.nextSameLineStreak(0, 'skip'), 0)
})

test('sameLineBlockedReason: PR・回数・threadId と、検証を通した表示用のパス・URL だけ。通らない値は載せない', () => {
  const comments = [{ threadId: 'T1', path: 'docs/a.md', url: 'https://github.com/o/r/pull/7#discussion_r1' }, { threadId: 'T2', path: '../etc/passwd', url: 'javascript:alert(1)' }]
  const r = m.sameLineBlockedReason(7, 2, ['T1', 'T2', 'T9'], comments)
  assert.match(r, /PR #7 は、直前の fix が変更した行に新しい指摘が付くことが 2 回続いた/)
  assert.match(r, /docs\/a\.md \[T1\] https:\/\/github\.com\/o\/r\/pull\/7#discussion_r1/)
  assert.match(r, /（パス不明） \[T2\]/)
  assert.match(r, /（パス不明） \[T9\]/)
  assert.doesNotMatch(r, /passwd|javascript/)
  assert.match(r, /次の fix を起動せず停止した.*同じ args で再実行/)
  assert.match(m.sameLineBlockedReason(7, 2, [], undefined), /対象スレッド: なし/)
})

test('observeInputText / observeCommand: fix-overlap は from の行を足し、--from と一致させる。他のモードの入力は変えない', () => {
  const f = { mode: 'fix-overlap', pr: 1003, from: FROM }
  assert.equal(m.observeInputText(f), inputOf(1003))
  assert.equal(m.observeInputText({ mode: 'threads', pr: 1 }).split('\n').length, 9)
  assert.match(m.observeCommand(NONCE, f), new RegExp(`observe-pr\\.sh --nonce fo1n2o3n4c5e --mode fix-overlap --pr 1003 --from ${FROM}$`))
  for (const from of ['abc', 'A'.repeat(40), `${'a'.repeat(39)};`, 5, null]) assert.throws(() => m.observeCommand(NONCE, { ...f, from }), /from/, String(from))
  assert.throws(() => m.observeCommand(NONCE, { mode: 'fix-overlap', pr: 1003 }), /fix-overlap には from が必要/)
})

test('applyChecksObservation: 照合済みの封筒の headSha だけを head に返す。採用しなかったときは空', async () => {
  const input = m.sha256Hex(m.observeInputText({ mode: 'checks', pr: 9 }))
  const good = { mode: 'checks', err: 0, total: 3, checkRuns: 3, statuses: 0, headSha: HEAD, attempt: 0, maxAttempts: 0, outcome: 'observed', inputSha256: input }
  const apply = (obs, n = 'k1n2o3') => m.applyChecksObservation({ state: 'needs-fix', summary: 's', checksObservation: obs }, 'k1n2o3', input)
  assert.equal(apply(makeEnvelope('k1n2o3', good)).head, HEAD)
  assert.equal(apply(makeEnvelope('other', good)).head, '')
  assert.equal(apply(makeEnvelope('k1n2o3', { ...good, headSha: '' })).head, '')
  assert.equal(apply(makeEnvelope('k1n2o3', { ...good, err: 1, outcome: 'error' })).head, '')
  assert.equal(apply(undefined).head, '')
  assert.ok(!m.applyChecksObservation(null, 'n', input).head)
  assert.ok(!('checksObservation' in apply(makeEnvelope('k1n2o3', good)).result), '封筒は結果から外す')
})

test('fix の固定文: 受け入れ条件の文が UNTRUSTED 境界より前の 1 か所にある（push / no-push 共通）', () => {
  const at = definitionPart.indexOf('fixScopePolicy(item),')
  assert.ok(at > 0)
  assert.ok(at < definitionPart.indexOf('`=== UNTRUSTED_${nonce}_BEGIN', at))
  assert.equal(definitionPart.split('fixScopePolicy(item),').length, 2)
  assert.match(definitionPart, /受け入れ条件: gh issue view \$\{item\.number\}\$\{repoArg \? ` -R \$\{repoArg\}` : ''\} --json body/)
  assert.match(definitionPart, /受け入れ条件が禁じる変更（新しい節・決まり・項目の追加、挙げた範囲の外の書き換え等）は、指摘が求めても行わない/)
  assert.match(definitionPart, /そのラウンドはコミットせず、手順 2 の修正不能と同じく pushed: false と、どの受け入れ条件に当たるか/)
})

test('ゲートの位置: fixCount の上限判定の後・fix の起動の前に 1 か所。起点は pushed のラウンドだけ記録する', () => {
  assert.equal(driverPart.split('__SAME_LINE_GATE__').length, 2)
  const gate = driverPart.indexOf('__SAME_LINE_GATE__')
  const cap = driverPart.lastIndexOf('if (fixCount >= maxFixes) {', gate)
  assert.ok(cap > 0 && cap < gate, '上限判定の後')
  assert.ok(driverPart.indexOf('label: `fix:#${item.number}`', gate) > gate, 'fix 起動の前')
  assert.match(driverPart, /fixRangeFrom = f\.pushed === true \? lastObservedHead : ''/)
  assert.match(driverPart, /lastObservedHead = checksApplied\.head/)
  assert.equal(driverPart.split('observeFixOverlap(').length, 2, '観測の呼び出しはゲートの 1 か所だけ')
})

// ---- 結合: #3 の monitor が needs-fix を繰り返す。各ラウンドの monitor 応答に照合済みの checks 封筒（head は毎ラウンド別）を付ける ----
const hexOf = (n) => n.toString(16).padStart(2, '0').repeat(20)
const COMMENT = { threadId: 'T1', text: '指摘', url: 'https://github.com/o/r/pull/1003#discussion_r1', path: 'docs/a.md' }
async function runTree({ rounds = 4, overlapReply, fixReply = () => ({ pushed: true, summary: '直した' }), withChecks = true } = {}) {
  const observed = []
  const monitorCalls = {}
  const out = await runScript({
    args: { ...BASE_ARGS },
    leaves: [2, 3],
    override: (label, opts, prompt) => {
      const n = Number(/#(\d+)/.exec(label)?.[1])
      if (label.startsWith('plan:#')) return { plan: 'p', summary: 's' }
      if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: `feat/${n}-x`, baseRefName: 'main', isCrossRepository: false, closingIssues: [n] }
      if (label.startsWith('merge:fix-overlap:#')) {
        observed.push({ issue: n, model: opts.model, prompt })
        return overlapReply({ prompt, issue: n, call: observed.filter((o) => o.issue === n).length })
      }
      if (label.startsWith('merge:policy-paths:#')) return policyPathsReply(prompt)
      if (label.startsWith('merge:added-files:#')) {
        const m2 = /--pr (\d+)/.exec(prompt)
        const input = ['observe-pr', 'added-files', m2[1], '', 'main', '', '', '', '', ''].join('\n')
        return makeEnvelope(nonceOf(prompt), { mode: 'added-files', inputSha256: inputSha256(input), outcome: 'observed', err: 0, attempt: 0, maxAttempts: 0, state: 'OPEN', added: 0, numbered: 0, samePath: 0, seqPeer: 0, seqBase: 0, truncated: 0, pathPeers: [], seqPeers: [] })
      }
      if (label.startsWith('merge:#')) {
        monitorCalls[n] = (monitorCalls[n] ?? 0) + 1
        if (n === 3 && monitorCalls[n] <= rounds) {
          const pr = 1000 + n
          const checks = withChecks
            ? { checksObservation: makeEnvelope(nonceOf(prompt), { mode: 'checks', err: 0, total: 3, checkRuns: 3, statuses: 0, headSha: hexOf(monitorCalls[n]), attempt: 0, maxAttempts: 0, outcome: 'observed', inputSha256: inputSha256(['observe-pr', 'checks', String(pr), '', '', '', '', '', ''].join('\n')) }) }
            : {}
          return { state: 'needs-fix', summary: '指摘あり', unresolvedComments: [COMMENT], ...checks }
        }
        return { state: 'ready', summary: 'マージ条件充足', headSha: HEAD }
      }
      if (label.startsWith('fix:#')) return { worktreePath: `/repo/wt/f${n}`, ...fixReply({ n, call: (out_.fixes[n] = (out_.fixes[n] ?? 0) + 1) }) }
      return undefined
    },
  })
  return { ...out, observed }
}
const out_ = { fixes: {} }
const hit = (ctx, over = {}) => fixOverlapReply(ctx.prompt, { newThreads: 1, overlap: 1, threadIds: ['T1'], ...over })
const none = (ctx) => fixOverlapReply(ctx.prompt)
const labelsOf = (calls, issue) => calls.map((c) => c.opts.label).filter((l) => l.endsWith(`#${issue}`))
const countOf = (calls, label) => calls.filter((c) => c.opts.label === label).length
const resultOf = (result, issue) => [...(result.done ?? []), ...(result.failed ?? []), ...(result.blocked ?? [])].find((d) => d.issue === issue)
const reset = () => { out_.fixes = {} }

test('結合 R1・R2: 重なりが連続 2 回なら 3 回目の fix を起動せず blocked。note に PR・回数・パス・threadId が残る', async () => {
  reset()
  const { calls, result, observed } = await runTree({ overlapReply: (ctx) => hit(ctx) })
  assert.equal(countOf(calls, 'fix:#3'), 2, 'fix は 2 回だけ')
  assert.equal(observed.length, 2)
  assert.equal(observed[0].model, 'haiku')
  assert.match(observed[0].prompt, new RegExp(` --from ${hexOf(1)}\\n`), '1 回目の観測の起点は、1 回目の fix を起動したラウンド（1 ラウンド目）の head')
  assert.match(observed[1].prompt, new RegExp(` --from ${hexOf(2)}\\n`))
  const r = resultOf(result, 3)
  assert.equal(r.status, 'blocked')
  assert.match(r.note, /PR #1003 は、直前の fix が変更した行に新しい指摘が付くことが 2 回続いた/)
  assert.match(r.note, /docs\/a\.md \[T1\]/)
  assert.ok(!labelsOf(calls, 3).includes('merge-exec:#3'))
})

test('結合 R4: hit → none → hit は 0 に戻るので止まらず、fix は従来どおり進む', async () => {
  reset()
  const seq = ['hit', 'none', 'hit']
  const { calls, result, observed } = await runTree({ rounds: 4, overlapReply: (ctx) => (seq[ctx.call - 1] === 'hit' ? hit(ctx) : none(ctx)) })
  assert.equal(observed.length, 3)
  assert.equal(countOf(calls, 'fix:#3'), 4)
  assert.doesNotMatch(String(resultOf(result, 3).note ?? ''), /指摘が付くことが/, 'このゲートでは止めない')
  assert.ok(labelsOf(calls, 3).includes('merge-exec:#3'))
})

test('結合 R4: 重なりなし（CI 失敗だけ・別の行への指摘）は fix の上限 6 回まで進む', async () => {
  reset()
  const { calls, observed } = await runTree({ rounds: 8, overlapReply: (ctx) => none(ctx) })
  assert.equal(countOf(calls, 'fix:#3'), 6)
  assert.equal(observed.length, 5, '2 回目以降の fix の前に観測する（上限判定の後・6 回目の起動前まで）')
})

test('結合 R4: 観測失敗（不一致・取得失敗・例外）は sonnet で 1 回取り直し、なお駄目なら回数を変えず止めずに進む', async () => {
  for (const bad of [
    (ctx) => ({ ...hit(ctx), sha256: '0'.repeat(64) }),
    (ctx) => hit(ctx, { err: 1, outcome: 'error' }),
    () => { throw new Error('boom') },
  ]) {
    reset()
    const { calls, result, observed } = await runTree({ rounds: 3, overlapReply: bad })
    assert.deepEqual(observed.filter((o) => o.issue === 3).map((o) => o.model), ['haiku', 'sonnet', 'haiku', 'sonnet'])
    assert.equal(countOf(calls, 'fix:#3'), 3, '止めない')
    assert.doesNotMatch(String(resultOf(result, 3).note ?? ''), /指摘が付くことが/, 'このゲートでは止めない')
  }
})

test('結合: push なしの fix の後と、checks 封筒の無いラウンドの fix の後は観測しない', async () => {
  reset()
  const noPush = await runTree({ rounds: 1, overlapReply: (ctx) => hit(ctx), fixReply: () => ({ pushed: false, summary: '修正不要' }) })
  assert.equal(noPush.observed.length, 0)
  reset()
  const noChecks = await runTree({ rounds: 3, overlapReply: (ctx) => hit(ctx), withChecks: false })
  assert.equal(noChecks.observed.length, 0)
  assert.equal(countOf(noChecks.calls, 'fix:#3'), 3)
})
