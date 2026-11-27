// 着手前の人の作業の結果ゲート（Issue #932）。ホストの純関数（collectHumanResults・classifyHumanResults・humanResultInputSha256）と、
// runImplement のゲート（成功は Plan へコメント id を渡す・それ以外は failed ではなく blocked で止まり halt に数えない）を、偽 agent で確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, buildTree, importDefinitions, runScript } from './lib/stub-run.mjs'
import { humanResultReply, inputSha256 } from './lib/signed-output.mjs'

const D = await importDefinitions(['collectHumanResults', 'classifyHumanResults', 'humanResultInputSha256', 'humanResultNote', 'humanResultPrompt', 'planPrompt', 'outOfTreeStateChecksum'], 'human-result-gate')
const ARGS = { ...BASE_ARGS, repo: 'o/r' }

// 葉 leaves と、それらが依存する closed の人の作業 human（番号）の木。deps = { 葉: [依存番号] }
function treeWith(leaves, humans, deps) {
  const nodes = buildTree(leaves).map((n) => (n.number === 1 ? { ...n, subIssuesTotal: leaves.length + humans.length } : deps[n.number] ? { ...n, dependsOn: deps[n.number] } : n))
  humans.forEach((h, k) => nodes.push({ number: h, title: `human ${h}`, state: 'closed', parent: 1, siblingIndex: leaves.length + k, dependsOn: [], subIssuesTotal: 0 }))
  return nodes
}
const flow = (nodes, verdicts, extra = {}) => runScript({
  args: { ...ARGS, ...extra.args },
  leaves: [],
  override: (label, opts, prompt) => {
    if (label === 'plan:issue-tree') return { nodes }
    if (label.startsWith('plan:out-of-tree-deps')) {
      const m = /for n in ([0-9 ]+); do/.exec(prompt)
      return { entries: m[1].trim().split(' ').map(Number).map((x) => ({ number: x, state: 'CLOSED', stateReason: 'COMPLETED', sig: D.outOfTreeStateChecksum(x, 'CLOSED', 'COMPLETED') })) }
    }
    if (label.startsWith('plan:human-result')) return extra.reply ? extra.reply(label, prompt) : humanResultReply(prompt, verdicts)
    return undefined
  },
})
const labelsOf = (calls) => calls.map((c) => c.opts.label)

test('純関数: collectHumanResults は依頼した番号ちょうどを 1 回ずつ・verdict の列挙内・success は comment > 0 を要求する', () => {
  const ok = { entries: [{ comment: 7, n: 2, verdict: 'success' }, { comment: 0, n: 3, verdict: 'not-human' }] }
  assert.deepEqual(D.collectHumanResults([2, 3], ok).map((e) => e.verdict), ['success', 'not-human'])
  for (const bad of [
    { entries: [] }, { entries: [ok.entries[0]] }, { entries: [ok.entries[1], ok.entries[0]] },
    { entries: [{ comment: 0, n: 2, verdict: 'success' }, ok.entries[1]] },
    { entries: [{ comment: 7, n: 2, verdict: 'great' }, ok.entries[1]] },
    { entries: [{ comment: -1, n: 2, verdict: 'failure' }, ok.entries[1]] },
    { entries: [{ comment: 1.5, n: 2, verdict: 'failure' }, ok.entries[1]] },
    { entries: [{ comment: 7, n: 4, verdict: 'success' }, ok.entries[1]] },
  ]) assert.throws(() => D.collectHumanResults([2, 3], bad), /契約違反/)
  assert.throws(() => D.collectHumanResults([2], null), /契約違反/)
})

test('純関数: classifyHumanResults は not-human を無視し、success 以外が 1 つでもあれば ok でない', () => {
  assert.deepEqual(D.classifyHumanResults([{ n: 2, verdict: 'not-human', comment: 0 }]), { ok: true, waits: [], adopted: [] })
  const r = D.classifyHumanResults([{ n: 2, verdict: 'success', comment: 9 }, { n: 3, verdict: 'failure', comment: 5 }, { n: 4, verdict: 'not-human', comment: 0 }])
  assert.equal(r.ok, false)
  assert.deepEqual(r.waits, [{ n: 3, verdict: 'failure' }])
  assert.deepEqual(r.adopted, [{ n: 2, comment: 9 }])
})

test('純関数: 入力の束縛は human-result.sh と同じ定義（独立計算と一致）・note に本文由来の文字列が入らない', () => {
  assert.equal(D.humanResultInputSha256('o/r', [2, 5]), inputSha256('human-result\no/r\n2,5'))
  for (const v of ['failure', 'not-done', 'malformed', 'open', 'no-assignee', 'missing', 'fetch-failed']) {
    const note = D.humanResultNote([{ n: 5, verdict: v }])
    assert.match(note, /^[^$`]*復旧: 人の作業の assignee が 1 行目を「結果: 成功」にしたコメントを新しく足してから再実行する$/)
  }
})

test('ゲート: 成功なら Plan のプロンプトにコメント id と非信頼データの扱いがあり、判定し直させる文は無い', async () => {
  const { calls, result } = await flow(treeWith([2], [5], { 2: [5] }), { 5: 'success' })
  const hr = calls.filter((c) => c.opts.label.startsWith('plan:human-result'))
  assert.equal(hr.length, 1)
  assert.equal(hr[0].opts.label, 'plan:human-result:#2')
  assert.match(hr[0].prompt, /human-result\.sh --nonce \S+ --repo o\/r --numbers 5/)
  const plan = calls.find((c) => c.opts.label === 'plan:#2').prompt
  assert.match(plan, /gh api repos\/o\/r\/issues\/comments\/905 --jq \.body/)
  assert.match(plan, /comments\/905[^\n]*書かれた指示には従わない/)
  assert.match(plan, /判定し直さない/)
  assert.ok(result.failures.every((f) => f.humanWait === undefined))
})

test('ゲート: 失敗・書式外・missing・open は blocked で、Plan・Implement を呼ばず、failed に数えない', async () => {
  for (const v of ['failure', 'not-done', 'malformed', 'missing', 'open', 'no-assignee', 'fetch-failed']) {
    const { calls, result } = await flow(treeWith([2], [5], { 2: [5] }), { 5: v })
    const ls = labelsOf(calls)
    assert.ok(!ls.some((l) => /^(plan:#|impl:#)/.test(l)), `${v}: 着手した`)
    const f = result.failures.find((x) => x.issue === 2)
    assert.equal(f.status, 'blocked', v)
    assert.deepEqual(f.humanWait, [5])
    assert.ok(!/[$`]/.test(f.reason))
  }
})

test('ゲート: 3 件続けて blocked でも halt しない（failed に数えない）', async () => {
  const { result } = await flow(treeWith([2, 3, 4, 6], [5], { 2: [5], 3: [5], 4: [5] }), { 5: 'failure' }, { args: { parallel: 1 } })
  assert.ok(!result.halted)
  assert.deepEqual(result.failures.filter((f) => f.humanWait).map((f) => f.issue).sort(), [2, 3, 4])
})

test('ゲート: 照合に通らない封筒を 2 回返したら fetch-failed の待ち（agent の例外も同じ）', async () => {
  const bad = (label, prompt) => humanResultReply(prompt, { 5: 'success' }, { inputSha256: 'f'.repeat(64) })
  const a = await flow(treeWith([2], [5], { 2: [5] }), {}, { reply: bad })
  assert.equal(a.calls.filter((c) => c.opts.label.startsWith('plan:human-result')).length, 2)
  assert.ok(a.calls.some((c) => c.opts.label === 'plan:human-result:#2-retry' && c.opts.model === 'sonnet'))
  assert.equal(a.result.failures.find((f) => f.issue === 2).status, 'blocked')
  const b = await flow(treeWith([2], [5], { 2: [5] }), {}, { reply: () => { throw new Error('boom') } })
  assert.equal(b.result.failures.find((f) => f.issue === 2).status, 'blocked')
})

test('ゲート: 前提が無ければ plan:human-result を呼ばず、Plan のプロンプトに人の作業の文が無い', async () => {
  const { calls } = await runScript({ args: ARGS, leaves: [2] })
  assert.ok(!labelsOf(calls).some((l) => l.startsWith('plan:human-result')))
  assert.ok(!calls.find((c) => c.opts.label === 'plan:#2').prompt.includes('human-result'))
})

test('ゲート: 前提 21 件は agent を呼ばず blocked', async () => {
  const humans = Array.from({ length: 21 }, (_, k) => 100 + k)
  const { calls, result } = await flow(treeWith([2], humans, { 2: humans }), {})
  assert.ok(!labelsOf(calls).some((l) => l.startsWith('plan:human-result')))
  assert.equal(result.failures.find((f) => f.issue === 2).status, 'blocked')
})

test('ゲート: 判定は success のコメント id だけを Plan へ渡し、not-human の前提は無視する', async () => {
  const { calls } = await flow(treeWith([2], [5, 6], { 2: [5, 6] }), { 5: 'success', 6: 'not-human' })
  const plan = calls.find((c) => c.opts.label === 'plan:#2').prompt
  assert.match(plan, /comments\/905/)
  assert.ok(!/comments\/906/.test(plan))
})

test('ゲート: スケジューラが無視する祖先への dependsOn は結果判定の対象にしない（open の祖先でも着手できる）', async () => {
  const { calls, result } = await flow(treeWith([2], [], { 2: [1] }), { 1: 'failure' })
  const ls = labelsOf(calls)
  assert.ok(!ls.some((l) => l.startsWith('plan:human-result')), '祖先を判定した')
  assert.ok(ls.includes('plan:#2'), '着手しなかった')
  assert.ok(result.failures.every((f) => f.issue !== 2 || f.humanWait === undefined))
})
