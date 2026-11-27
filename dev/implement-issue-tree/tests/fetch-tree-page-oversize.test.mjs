// ページ読み（--page）の exit 7（1 出力が大きすぎる）のログ文言の回帰テスト（Issue #895 の PR #969 への指摘）。
//
// ツリー全体取得の exit 7 は取り直さず「exit 7 では取り直さない」と 30 ページ上限・親の分け方を案内する。ページ読みは 2 回目まで取り直すので、
// 同じ接尾辞を付けてはならない（試行 1 のログが「停止」と出た直後に取り直しが走る矛盾の回帰）。ページ読みは取り直す旨と 1 ページの出力が大きすぎる旨だけを出す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runScript, BASE_ARGS } from './lib/stub-run.mjs'
import { treePagesFetchReply, treePageReply } from './lib/signed-output.mjs'

const LEAVES = [2, 3, 4, 5]
const truth = () => [
  { number: 1, title: 'root', state: 'open', parent: 0, siblingIndex: 0, dependsOn: [], subIssuesTotal: LEAVES.length, optinTests: [] },
  ...LEAVES.map((n, i) => ({ number: n, title: `issue ${n}`, state: 'open', parent: 1, siblingIndex: i, dependsOn: [], subIssuesTotal: 0, optinTests: [] })),
]
const PARTS = [truth().slice(0, 3), truth().slice(3)]
const TSV = 'a'.repeat(64)
const DIR = '/tmp/iit-tree.AbC123'
const pageOf = (prompt) => Number(/--page (\d+)/.exec(prompt)[1])
const STDERR = 'fetch-tree: 出力が大きすぎる（30000 バイト > 24000）'

function run(failPage1Times) {
  let n = 0
  const labels = []
  return runScript({
    args: BASE_ARGS,
    leaves: LEAVES,
    override: (label, _o, prompt) => {
      labels.push(label)
      if (label === 'plan:issue-tree') return treePagesFetchReply(prompt, truth(), { pages: PARTS.length, dir: DIR, tsvSha: TSV })
      if (label.startsWith('plan:issue-tree-page-')) {
        const p = pageOf(prompt)
        if (p === 1 && n++ < failPage1Times) return { nodes: [], failure: { exitCode: 7, stderr: STDERR } }
        return treePageReply(prompt, PARTS[p - 1], TSV)
      }
      if (label === 'plan:issue-tree-release') return { ok: true }
      return undefined
    },
  }).then((r) => ({ ...r, labels }), (e) => { e.labels = labels; throw e })
}

const STOPPED = /exit 7 では取り直さない|上限 30 ページ|Phase の親/

test('ページ読みの exit 7（1 回目）: 取り直す旨と 1 ページの出力が大きい旨を出し、停止・30 ページ上限・親の分け方は出さない', async () => {
  const { logs, labels } = await run(1)
  const line = logs.map(String).find((l) => l.includes('（ページ 1・試行 1）'))
  assert.ok(line, 'ページ 1 の試行 1 のログがある')
  assert.match(line, /exit 7/)
  assert.match(line, /1 ページの出力が大きすぎる。1 回だけ取り直す/)
  assert.doesNotMatch(line, STOPPED)
  assert.ok(labels.includes('plan:issue-tree-page-1-retry'), '取り直しが走る')
})

test('ページ読みの exit 7（2 回続く）: 取り直しても解消しなかった旨で止まり、取得の案内は出さない', async () => {
  await assert.rejects(run(2), (e) => {
    assert.match(e.message, /exit 7/)
    assert.match(e.message, /1 ページの出力が大きすぎる状態が取り直しても解消しなかった/)
    assert.doesNotMatch(e.message, STOPPED)
    return true
  })
})
