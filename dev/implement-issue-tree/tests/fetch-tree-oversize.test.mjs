// ツリー規模超過（fetch-tree.sh の exit 7）で取り直さず 1 回目で止め、規模と親の分け方を出すことの回帰テスト（Issue #895）。
//
// 実スクリプトの exit 7 を正直な failure 返却に変換する結合と、failure だけを返す stub で、
// ラベルが plan:issue-tree の 1 回だけ・停止理由に数値と案内が入る・未信頼値の扱いを固定する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { runScript, BASE_ARGS } from './lib/stub-run.mjs'
import { treeFetchReply, availableBashes } from './lib/signed-output.mjs'
import { makeGhTreeStub, issue } from './lib/gh-tree-stub.mjs'
import { SCRIPT } from './lib/fetch-tree-suite.mjs'

const P = 'repos/o/r'
const ARGS = { ...BASE_ARGS, repo: 'o/r' }
const bash = availableBashes()[0]
const isTree = (label) => label === 'plan:issue-tree' || label === 'plan:issue-tree-retry'

// reply: プロンプトから failure 返却を作る関数。停止時の例外・全ラベルを返す
async function stopRun(reply) {
  let err = null
  const labels = []
  await runScript({
    args: ARGS,
    leaves: [2, 3],
    override: (label, _o, prompt) => {
      labels.push(label)
      return isTree(label) ? reply(prompt, label) : undefined
    },
  }).catch((e) => { err = e })
  return { err, labels }
}
const failing = (failure) => (p) => treeFetchReply(p, [], { failure })

test('実スクリプトの exit 7（ページ数超過）: 取り直さず 1 回で止まり、ページ数・ノード数・上限・親の分け方が出る', async () => {
  const kids = Array.from({ length: 250 }, (_, i) => issue(100 + i, { title: 'x'.repeat(3000) }))
  const stub = makeGhTreeStub({ [`${P}/issues/1`]: issue(1, { total: 250 }), [`${P}/issues/1/sub_issues`]: { pages: [kids] } })
  const honest = (prompt) => {
    const nonce = /--nonce ([0-9a-z]+)/.exec(prompt)[1]
    const r = spawnSync(bash, [SCRIPT, '--nonce', nonce, '--root', '1', '--repo', 'o/r'], { env: stub.env(), encoding: 'utf8' })
    assert.equal(r.status, 7)
    return treeFetchReply(prompt, [], { failure: { exitCode: r.status, stderr: r.stderr.slice(0, 300) } })
  }
  const { err, labels } = await stopRun(honest)
  assert.ok(err, '停止する')
  assert.deepEqual(labels.filter(isTree), ['plan:issue-tree'], '取り直さず、後続の agent も起動しない')
  assert.match(err.message, /exit 7/)
  assert.match(err.message, /\d+ ページ/)
  assert.match(err.message, /251 ノード/)
  assert.match(err.message, /上限 30/)
  assert.match(err.message, /Phase の親/)
  assert.match(err.message, /parent/)
  assert.doesNotMatch(err.message, /1 回だけ取り直す|取り直しても解消しなかった/)
})

test('failure だけの stub（exit 7・固定文）: ラベル 1 回・文面に数値と案内', async () => {
  const stderr = 'fetch-tree: ツリーが大きすぎる（31 ページ > 上限 30・4600 ノード）。取り直しても解消しない。親を直下の子（Phase の親など）に分けて実行する'
  const { err, labels } = await stopRun(failing({ exitCode: 7, stderr }))
  assert.deepEqual(labels.filter(isTree), ['plan:issue-tree'])
  assert.match(err.message, /31 ページ・4600 ノード、上限 30 ページ/)
  assert.match(err.message, /exit 7 では取り直さない/)
  assert.doesNotMatch(err.message, /取り直さずに停止した/)
})

test('数値が抜けない stderr でも 1 回で止まり、上限と案内は出てページ数は出ない', async () => {
  for (const stderr of ['', 'fetch-tree: 出力が大きすぎる（30000 バイト > 24000）']) {
    const { err, labels } = await stopRun(failing({ exitCode: 7, stderr }))
    assert.deepEqual(labels.filter(isTree), ['plan:issue-tree'])
    assert.match(err.message, /上限 30 ページ/)
    assert.match(err.message, /Phase の親/)
    assert.doesNotMatch(err.message, /\d+ ページ・\d+ ノード/)
  }
})

test('未信頼値: 桁数超過・負号の数値は採らず、exitCode が文字列・小数・null なら exit 7 と扱わず取り直す', async () => {
  let r = await stopRun(failing({ exitCode: 7, stderr: 'fetch-tree: ツリーが大きすぎる（99999 ページ > 上限 30・1 ノード）' }))
  assert.deepEqual(r.labels.filter(isTree), ['plan:issue-tree'])
  assert.doesNotMatch(r.err.message, /99999 ページ・/)
  r = await stopRun(failing({ exitCode: 7, stderr: 'fetch-tree: ツリーが大きすぎる（-5 ページ > 上限 30・1 ノード）' }))
  assert.doesNotMatch(r.err.message, /-5 ページ・/)
  for (const bad of ['7', 7.5, null]) {
    r = await stopRun(failing({ exitCode: bad, stderr: '' }))
    assert.deepEqual(r.labels.filter(isTree), ['plan:issue-tree', 'plan:issue-tree-retry'])
  }
})

test('対照: exit 5・exit 6 は従来どおり 2 回試す', async () => {
  for (const exitCode of [5, 6]) {
    const { err, labels } = await stopRun(failing({ exitCode, stderr: '' }))
    assert.ok(err)
    assert.deepEqual(labels.filter(isTree), ['plan:issue-tree', 'plan:issue-tree-retry'])
    assert.match(err.message, /取り直しても解消しなかった/)
  }
})

test('exit 7 の停止には treeFetchEpoch の再開案内を付けず、他の取得エラーには従来どおり付ける', async () => {
  const over = await stopRun(failing({ exitCode: 7, stderr: 'fetch-tree: ツリーが大きすぎる（31 ページ > 上限 30・4600 ノード）' }))
  assert.match(over.err.message, /exit 7 では取り直さない/)
  assert.doesNotMatch(over.err.message, /取り直さずに停止した/)
  assert.doesNotMatch(over.err.message, /treeFetchEpoch|resumeFromRunId/)
  const other = await stopRun(failing({ exitCode: 5, stderr: '' }))
  assert.match(other.err.message, /treeFetchEpoch/)
})

// Issue #982: 1 回目が別の理由で失敗し、取り直した 2 回目で exit 7 に当たる場合。文言は取り直した事実と矛盾してはならない
// （「取り直さずに停止した」と書かない）。方針（exit 7 では取り直さない）と規模・親の分け方だけを述べる。
const OVER = { exitCode: 7, stderr: 'fetch-tree: ツリーが大きすぎる（31 ページ > 上限 30・4600 ノード）' }
const FIRST_FAILURES = {
  'exit 5': (p) => treeFetchReply(p, [], { failure: { exitCode: 5, stderr: '' } }),
  '封筒の不備': (p) => treeFetchReply(p, [], { sha256: 'bad' }),
  'エージェントの例外': () => { throw new Error('agent crashed') },
}
for (const [name, first] of Object.entries(FIRST_FAILURES)) {
  test(`1 回目が ${name} で 2 回目に exit 7: 取り直した事実と矛盾する文言を出さない`, async () => {
    const { err, labels } = await stopRun((p, label) => (label === 'plan:issue-tree' ? first(p) : treeFetchReply(p, [], { failure: OVER })))
    assert.deepEqual(labels.filter(isTree), ['plan:issue-tree', 'plan:issue-tree-retry'])
    assert.match(err.message, /exit 7/)
    assert.match(err.message, /31 ページ・4600 ノード、上限 30 ページ/)
    assert.match(err.message, /Phase の親/)
    assert.match(err.message, /exit 7 では取り直さない/)
    assert.doesNotMatch(err.message, /取り直さずに停止した|1 回だけ取り直す|取り直しても解消しなかった/)
    assert.doesNotMatch(err.message, /treeFetchEpoch|resumeFromRunId/)
  })
}
