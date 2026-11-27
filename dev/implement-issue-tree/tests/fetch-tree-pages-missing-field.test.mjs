// ページ経路の封筒から payload.tsvSha256 だけが落ちた返却（Issue #890 の症状 A）で、現行のホストがどう止まるかを固定する特性化テスト。
//
// 取得エージェントが fetch-tree.sh の封筒を転記するとき tsvSha256 だけを落とすと、sha256 は payload 全体の正規形を束縛しているため
// 欄の集合の照合（Issue #892）が署名検査より前に欠落を見つけ、欠けた欄の名前を理由・ログ・取り直しのプロンプトに出して止める。
// 取得の 1 回目だけなら取り直しで成功し、2 回続くと停止する。sha256 を作り直して整合させた欠落の返却も通さない。
// #893（転記漏れが起きない形）で挙動や文面を変えるときは、このファイルの定数（REASON・RETRY_LOG・FINAL・DIFF_LOG・HINT）だけを更新する。
// 期待する封筒は tests/lib/signed-output.mjs が node:crypto で独立に計算する。gh は使わない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runScript, BASE_ARGS } from './lib/stub-run.mjs'
import { treePagesFetchReply, treePageReply, makeEnvelope } from './lib/signed-output.mjs'

const LEAVES = [2, 3, 4, 5]
const truth = () => [
  { number: 1, title: 'root', state: 'open', parent: 0, siblingIndex: 0, dependsOn: [], subIssuesTotal: LEAVES.length, optinTests: [] },
  ...LEAVES.map((n, i) => ({ number: n, title: `issue ${n}`, state: 'open', parent: 1, siblingIndex: i, dependsOn: [], subIssuesTotal: 0, optinTests: [] })),
]
const chunk = (nodes, size) => Array.from({ length: Math.ceil(nodes.length / size) }, (_, i) => nodes.slice(i * size, (i + 1) * size))
const TSV = 'a'.repeat(64)
const DIR = '/tmp/iit-tree.AbC123'
const PAYLOAD_KEYS = ['count', 'dir', 'inputSha256', 'nodesSha256', 'optinSha256', 'pages', 'repo', 'structSha256', 'taskIdSha256', 'tsvSha256']
const REASON = 'ツリー取得の封筒の欄が合わない: ページ経路の封筒に tsvSha256 が無い（転記漏れ）'
const RETRY_LOG = '⚠️ （試行 1）' + REASON + '。1 回だけ取り直す'
const FINAL = REASON + '。取り直しても解消しなかった。エージェントの転記漏れの可能性がある。再実行し、再現するなら scripts/fetch-tree.sh を手元で実行して封筒の payload の欄を確かめる'
const DIFF_LOG = (n) => `⚠️ ツリー取得の封筒の欄（試行 ${n}・pages 3）: 期待 10 欄・返却 9 欄。欠落 tsvSha256。余分 なし`
const HINT = '前回、envelopeJson の封筒から tsvSha256（64 桁の hex）が欠けていた。最終行を 1 文字も変えずに写す（payload の欄は全部で 10）。'
const isMain = (l) => l === 'plan:issue-tree' || l === 'plan:issue-tree-retry'
const isPage = (l) => l.startsWith('plan:issue-tree-page-')
const onlyTree = (labels) => labels.filter((l) => l.startsWith('plan:issue-tree'))
const pageOf = (prompt) => Number(/--page (\d+)/.exec(prompt)[1])

const PARTS = chunk(truth(), 2)
const fullReply = (prompt) => treePagesFetchReply(prompt, truth(), { pages: PARTS.length, dir: DIR, tsvSha: TSV })
// 署名し直さずに payload から tsvSha256 だけを除く（sha256・nonce・ほかの欄・nodes は封筒どおり）
function dropTsv(reply) {
  const { tsvSha256: _dropped, ...payload } = reply.payload
  return { ...reply, payload }
}

function run(dropCount, drop = dropTsv) {
  let n = 0
  const labels = []
  const prompts = {}
  const sent = []
  return runScript({
    args: BASE_ARGS,
    leaves: LEAVES,
    override: (label, _opts, prompt) => {
      labels.push(label)
      if (isMain(label)) {
        const orig = fullReply(prompt)
        sent.push(orig)
        prompts[label] = prompt
        return n++ < dropCount ? drop(orig) : orig
      }
      if (isPage(label)) return treePageReply(prompt, PARTS[pageOf(prompt) - 1], TSV)
      if (label === 'plan:issue-tree-release') return { ok: true }
      return undefined
    },
  }).then((r) => ({ ...r, labels, sent, prompts }), (e) => { e.labels = labels; throw e })
}

test('前提: 落とした返却は tsvSha256 だけが無く、sha256 などは封筒どおりで nodes は空', async () => {
  const { sent } = await run(0)
  const orig = sent[0]
  assert.deepEqual(Object.keys(orig.payload).sort(), PAYLOAD_KEYS)
  const dropped = dropTsv(orig)
  assert.deepEqual(Object.keys(dropped.payload).sort(), PAYLOAD_KEYS.filter((k) => k !== 'tsvSha256'))
  for (const k of Object.keys(dropped.payload)) assert.equal(dropped.payload[k], orig.payload[k])
  assert.equal(dropped.sha256, orig.sha256)
  assert.equal(dropped.nonce, orig.nonce)
  assert.deepEqual(dropped.nodes, [])
})

test('1 回目も 2 回目も欠落: 欠けた欄の名前つきで停止し、ページ読みにも後続にも進まない', async () => {
  await assert.rejects(run(2), (e) => {
    assert.ok(e.message.startsWith(FINAL), e.message)
    // 欄の集合の照合で、署名検査にも treePagesProblem にも届く前に止まる
    assert.doesNotMatch(e.message, /（sha256）|封筒が不正|tsvSha256 の形が不正/)
    assert.deepEqual(onlyTree(e.labels), ['plan:issue-tree', 'plan:issue-tree-retry'])
    assert.equal(e.labels.some((l) => /^(detect:external-checks|plan:declared-deps|plan:root-ancestors|plan:out-of-tree-deps|plan:#|impl:#)/.test(l)), false)
    return true
  })
})

test('1 回目だけ欠落: 取り直しで成功し、ページ読みと片づけまで進む', async () => {
  const { result, calls, logs } = await run(1)
  assert.equal(result.treeFetch.attempts, 2)
  assert.equal(result.treeFetch.pages, 3)
  assert.equal(result.treeFetch.titleMismatch, false)
  assert.ok(logs.some((l) => String(l).includes(RETRY_LOG)), RETRY_LOG)
  const ls = onlyTree(calls.map((c) => c.opts.label))
  assert.deepEqual(ls.slice(0, 2), ['plan:issue-tree', 'plan:issue-tree-retry'])
  assert.deepEqual(ls.slice(2, 5).sort(), ['plan:issue-tree-page-1', 'plan:issue-tree-page-2', 'plan:issue-tree-page-3'])
  assert.equal(ls[5], 'plan:issue-tree-release')
  assert.equal(ls.length, 6)
  for (const c of calls.filter((x) => isPage(x.opts.label))) assert.match(c.prompt, /--dir '\/tmp\/iit-tree\.AbC123'/)
})

test('ログに欠落の差が出て、取り直しのプロンプトにだけ注意の 1 行が入る', async () => {
  const { logs, prompts } = await run(1)
  const text = logs.map(String)
  assert.ok(text.some((l) => l.includes(DIFF_LOG(1))), DIFF_LOG(1))
  assert.equal(prompts['plan:issue-tree'].includes(HINT), false)
  assert.equal(prompts['plan:issue-tree'].includes('前回、envelopeJson の'), false)
  assert.ok(prompts['plan:issue-tree-retry'].includes(HINT))
  assert.equal(prompts['plan:issue-tree'].split('\n')[0], prompts['plan:issue-tree-retry'].split('\n')[0])
})

test('sha256 を作り直して整合させた欠落の返却も通さない', async () => {
  const resigned = (orig) => {
    const { tsvSha256: _d, ...payload } = orig.payload
    return { ...orig, ...makeEnvelope(orig.nonce, payload), payload, nodes: [] }
  }
  await assert.rejects(run(2, resigned), (e) => {
    assert.ok(e.message.startsWith(FINAL), e.message)
    assert.deepEqual(onlyTree(e.labels), ['plan:issue-tree', 'plan:issue-tree-retry'])
    return true
  })
})

test('dir だけ・両方の欠落は欠けた欄を名指しする', async () => {
  const dropKeys = (...ks) => (orig) => ({ ...orig, payload: Object.fromEntries(Object.entries(orig.payload).filter(([k]) => !ks.includes(k))) })
  await assert.rejects(run(2, dropKeys('dir')), (e) => e.message.includes('ページ経路の封筒に dir が無い（転記漏れ）'))
  await assert.rejects(run(2, dropKeys('dir', 'tsvSha256')), (e) => e.message.includes('ページ経路の封筒に dir・tsvSha256 が無い（転記漏れ）'))
  const { prompts } = await run(1, dropKeys('dir'))
  assert.ok(prompts['plan:issue-tree-retry'].includes('dir（一時ディレクトリの絶対パス）'))
})
