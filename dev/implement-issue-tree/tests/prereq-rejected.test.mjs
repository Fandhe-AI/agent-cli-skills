// 承認 issue が却下（not planned / duplicate）で閉じたとき、その前提に宣言で依存する作業を着手させない（Issue #923）。
//
// 契約:
//   - 前提としての close の扱いは prereqRejected の表（COMPLETED・空 = 解消 / NOT_PLANNED・DUPLICATE・未知 = 未解消）。
//   - ラン開始時: ツリー内の closed な前提も close の理由を取得し、未解消なら依存する open ノードを前もって blocked にする
//     （halt 非カウント・結果に rejectedPrereqs）。親の verify-close が子を待つ辺には効かせない。
//   - ツリー外の CLOSED な前提も同じ。
//   - ラン中のプローブ: CLOSED でも理由が未解消なら完了と扱わない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, importDefinitions, runScript } from './lib/stub-run.mjs'

const { prereqRejected, classifyPrereqTransition, collectClosedInTreeDeps, collectOutOfTreeStates, outOfTreeStateChecksum, classifyOutOfTreeDeps, classifyClosedInTreeDeps } =
  await importDefinitions(
    ['prereqRejected', 'classifyPrereqTransition', 'collectClosedInTreeDeps', 'collectOutOfTreeStates', 'outOfTreeStateChecksum', 'classifyOutOfTreeDeps', 'classifyClosedInTreeDeps'],
    'prereq-rejected',
  )

test('prereqRejected: close の理由の判定表', () => {
  for (const r of ['COMPLETED', '', 'completed']) assert.equal(prereqRejected('CLOSED', r), false, r)
  for (const r of ['NOT_PLANNED', 'not_planned', 'DUPLICATE', 'WEIRD', 'UNKNOWN']) assert.equal(prereqRejected('CLOSED', r), true, r)
  assert.equal(prereqRejected('CLOSED', undefined), true, '文字列でない理由は fail-closed')
  assert.equal(prereqRejected('CLOSED', null), true)
  assert.equal(prereqRejected('MERGED', ''), false)
  assert.equal(prereqRejected('OPEN', 'NOT_PLANNED'), false)
})

test('collectOutOfTreeStates: 理由を sig で束縛する（NOT_PLANNED を COMPLETED と書き違えた転記は破棄）', () => {
  const ok = { number: 5, state: 'CLOSED', stateReason: 'NOT_PLANNED', sig: outOfTreeStateChecksum(5, 'CLOSED', 'NOT_PLANNED') }
  assert.equal(collectOutOfTreeStates([5], { entries: [ok] }).reasonByNumber.get(5), 'NOT_PLANNED')
  assert.throws(() => collectOutOfTreeStates([5], { entries: [{ ...ok, stateReason: 'COMPLETED' }] }), /sig/)
  assert.throws(() => collectOutOfTreeStates([5], { entries: [{ ...ok, stateReason: '' }] }), /sig/)
  assert.throws(() => collectOutOfTreeStates([5], { entries: [{ ...ok, stateReason: 'toString' }] }), /stateReason/)
})

test('classifyOutOfTreeDeps / classifyClosedInTreeDeps: 未解消の理由は rejected、取得不能は unknown', () => {
  const states = new Map([[5, 'CLOSED'], [6, 'CLOSED'], [7, 'MERGED']])
  const reasons = new Map([[5, 'NOT_PLANNED'], [6, 'COMPLETED'], [7, '']])
  const r = classifyOutOfTreeDeps([5, 6, 7], states, null, reasons)
  assert.deepEqual([r.rejected, r.closed], [[5], [6, 7]])
  assert.deepEqual(classifyClosedInTreeDeps([5, 6, 9], states, reasons), { rejected: [5], unknown: [9] })
  // ツリー取得後に reopen され、再取得の state が OPEN の前提は未解消（unknown）として扱う
  assert.deepEqual(classifyClosedInTreeDeps([5, 8], new Map([[5, 'CLOSED'], [8, 'OPEN']]), new Map([[5, 'NOT_PLANNED']])), { rejected: [5], unknown: [8] })
})

test('collectClosedInTreeDeps: open ノードの依存のうちツリー内 closed かつ祖先でないものだけを集める', () => {
  const nodes = [
    { number: 1, state: 'open', parent: 0, dependsOn: [] },
    { number: 2, state: 'closed', parent: 1, dependsOn: [] },
    { number: 3, state: 'open', parent: 1, dependsOn: [2, 1, 4] },
    { number: 4, state: 'open', parent: 1, dependsOn: [] },
    { number: 5, state: 'closed', parent: 1, dependsOn: [2] },
  ]
  assert.deepEqual(collectClosedInTreeDeps(nodes), [2])
})

test('classifyPrereqTransition: CLOSED でも未解消の理由なら遷移させない（PR の MERGED は従来どおり優先）', () => {
  assert.equal(classifyPrereqTransition({ prState: 'NONE', issueState: 'CLOSED', issueStateReason: 'COMPLETED' }), 'closed')
  assert.equal(classifyPrereqTransition({ prState: 'NONE', issueState: 'CLOSED', issueStateReason: '' }), 'closed')
  assert.equal(classifyPrereqTransition({ prState: 'NONE', issueState: 'CLOSED', issueStateReason: 'NOT_PLANNED' }), null)
  assert.equal(classifyPrereqTransition({ prState: 'NONE', issueState: 'CLOSED', issueStateReason: 'DUPLICATE' }), null)
  assert.equal(classifyPrereqTransition({ prState: 'NONE', issueState: 'CLOSED', issueStateReason: 'UNKNOWN' }), null)
})

// ---- 駆動部（偽 agent で実行する）
const mk = (number, state, dependsOn = []) => ({ number, title: `issue ${number}`, state, parent: 1, siblingIndex: number, dependsOn, subIssuesTotal: 0 })
const rootNode = (n) => ({ number: 1, title: 'root', state: 'open', parent: 0, siblingIndex: 0, dependsOn: [], subIssuesTotal: n })

async function run({ nodes, reasons, args = {} }) {
  return runScript({
    args: { ...BASE_ARGS, ...args },
    override: (label, opts, prompt) => {
      if (label.startsWith('plan:issue-tree')) return { nodes }
      if (label.startsWith('plan:out-of-tree-deps')) {
        const m = /for n in ([0-9 ]+); do/.exec(prompt)
        return {
          entries: m[1].trim().split(' ').map(Number).map((x) => {
            const [state, reason] = reasons[x] ?? ['OPEN', '']
            return { number: x, state, stateReason: reason, sig: outOfTreeStateChecksum(x, state, reason) }
          }),
        }
      }
      return undefined
    },
  })
}

test('駆動部: ツリー内で not planned の前提に依存する open ノードは blocked（rejectedPrereqs 付き）で着手しない', async () => {
  const nodes = [rootNode(3), mk(2, 'closed'), mk(3, 'open', [2]), mk(4, 'open')]
  const { result, calls } = await run({ nodes, reasons: { 2: ['CLOSED', 'NOT_PLANNED'] } })
  const f = result.failures.find((x) => x.issue === 3)
  assert.equal(f.status, 'blocked')
  assert.deepEqual(f.rejectedPrereqs, [2])
  assert.match(f.reason, /#2/)
  assert.ok(result.done.find((r) => r.issue === 3 && r.rejectedPrereqs?.[0] === 2))
  assert.equal(calls.some((c) => c.opts.label.startsWith('plan:#3')), false, '却下前提の依存先は計画も起動しない')
  assert.equal(calls.some((c) => c.opts.label.startsWith('plan:#4')), true, '無関係なノードは着手する')
})

test('駆動部: 前提が completed で閉じていれば従来どおり着手する', async () => {
  const nodes = [rootNode(2), mk(2, 'closed'), mk(3, 'open', [2])]
  const { result, calls } = await run({ nodes, reasons: { 2: ['CLOSED', 'COMPLETED'] } })
  assert.equal(result.failures.some((x) => x.rejectedPrereqs), false)
  assert.equal(calls.some((c) => c.opts.label.startsWith('plan:#3')), true)
})

test('駆動部: 親の verify-close が待つ子（宣言でない辺）には効かせない', async () => {
  const nodes = [rootNode(1), mk(2, 'closed')]
  const { result, calls } = await run({ nodes, reasons: { 2: ['CLOSED', 'NOT_PLANNED'] } })
  assert.equal(calls.some((c) => c.opts.label.startsWith('plan:out-of-tree-deps')), false, '宣言された依存が無ければ理由は取得しない')
  assert.equal(result.failures.some((x) => x.rejectedPrereqs), false)
})

test('駆動部: ツリー外の CLOSED・DUPLICATE の前提も blocked にし、ツリー外 open 待ちの案内を出さない', async () => {
  const nodes = [rootNode(1), mk(2, 'open', [900])]
  const { result } = await run({ nodes, reasons: { 900: ['CLOSED', 'DUPLICATE'] } })
  const f = result.failures.find((x) => x.issue === 2)
  assert.equal(f.status, 'blocked')
  assert.deepEqual(f.rejectedPrereqs, [900])
  assert.equal(f.outOfTreeDeps, undefined)
  assert.doesNotMatch(f.reason, /close 後に再実行/)
  assert.deepEqual(result.outOfTreeDeps.rejected, [900])
})

test('駆動部: 理由を取得できない closed の前提は fail-closed で blocked にする', async () => {
  const nodes = [rootNode(2), mk(2, 'closed'), mk(3, 'open', [2])]
  const { result } = await runScript({
    args: { ...BASE_ARGS },
    override: (label) => {
      if (label.startsWith('plan:issue-tree')) return { nodes }
      if (label.startsWith('plan:out-of-tree-deps')) return { entries: [] }
      return undefined
    },
  })
  assert.deepEqual(result.failures.find((x) => x.issue === 3)?.rejectedPrereqs, [2])
})

test('駆動部: dryRun の blocked に rejectedPrereq の区分が数えられる', async () => {
  const nodes = [rootNode(2), mk(2, 'closed'), mk(3, 'open', [2])]
  const { result } = await run({ nodes, reasons: { 2: ['CLOSED', 'NOT_PLANNED'] }, args: { dryRun: true } })
  assert.equal(result.blocked.rejectedPrereq.count, 1)
  assert.deepEqual(result.blocked.rejectedPrereq.first, [3])
  assert.equal(result.blocked.count, 2, '3 とその親（ルート）。ルートは下流として数える')
})

test('駆動部: ツリー内 closed の前提が上限を超えた分は完了と扱わず blocked にする（fail-closed）', async () => {
  const closed = Array.from({ length: 201 }, (_, i) => mk(i + 2, 'closed'))
  const nodes = [rootNode(202), ...closed, mk(300, 'open', closed.map((c) => c.number))]
  const reasons = Object.fromEntries(closed.map((c) => [c.number, ['CLOSED', 'COMPLETED']]))
  const { result } = await run({ nodes, reasons })
  assert.deepEqual(result.failures.find((x) => x.issue === 300)?.rejectedPrereqs, [202])
})
