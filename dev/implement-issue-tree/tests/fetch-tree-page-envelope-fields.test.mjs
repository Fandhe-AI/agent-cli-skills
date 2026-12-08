// ページ読み（fetch-tree.sh --page）の封筒の payload に取得の封筒の欄（dir・pages など）が足された返却（Issue #1020）を固定する回帰テスト。
//
// ページの封筒は 7 欄だけ。エージェントが余分な欄を足すと sha256 が合わず、従来は「検査値が一致しない（sha256）」としか出なかった。
// 今はスキーマを 7 欄に絞り、ホストが署名検査の前に欄の過不足を名指しで拒否する。署名を作り直して整合させた返却も通さない（照合は緩めない）。
// 期待する封筒は tests/lib/signed-output.mjs が node:crypto で独立に計算する。gh は使わない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runScript, BASE_ARGS, importDefinitions } from './lib/stub-run.mjs'
import { treePagesFetchReply, treePageReply, makeEnvelope } from './lib/signed-output.mjs'

const LEAVES = [2, 3, 4, 5]
const truth = () => [
  { number: 1, title: 'root', state: 'open', parent: 0, siblingIndex: 0, dependsOn: [], subIssuesTotal: LEAVES.length, optinTests: [] },
  ...LEAVES.map((n, i) => ({ number: n, title: `issue ${n}`, state: 'open', parent: 1, siblingIndex: i, dependsOn: [], subIssuesTotal: 0, optinTests: [] })),
]
const chunk = (nodes, size) => Array.from({ length: Math.ceil(nodes.length / size) }, (_, i) => nodes.slice(i * size, (i + 1) * size))
const TSV = 'a'.repeat(64)
const DIR = '/tmp/iit-tree.AbC123'
const FIELDS = ['count', 'inputSha256', 'nodesSha256', 'optinSha256', 'page', 'structSha256', 'taskIdSha256']
const PARTS = chunk(truth(), 2)
const isPage = (l) => l.startsWith('plan:issue-tree-page-')
const isMain = (l) => l === 'plan:issue-tree' || l === 'plan:issue-tree-retry'
const pageOf = (prompt) => Number(/--page (\d+)/.exec(prompt)[1])

// ページ 1 の最初の badCount 回だけ mutate を適用する
function run(badCount, mutate) {
  let n = 0
  const labels = []
  const prompts = []
  return runScript({
    args: BASE_ARGS,
    leaves: LEAVES,
    override: (label, _opts, prompt) => {
      labels.push(label)
      if (isMain(label)) return treePagesFetchReply(prompt, truth(), { pages: PARTS.length, dir: DIR, tsvSha: TSV })
      if (isPage(label)) {
        const orig = treePageReply(prompt, PARTS[pageOf(prompt) - 1], TSV)
        if (pageOf(prompt) === 1) { prompts.push({ label, prompt }); if (n++ < badCount) return mutate(orig) }
        return orig
      }
      if (label === 'plan:issue-tree-release') return { ok: true }
      return undefined
    },
  }).then((r) => ({ ...r, labels, prompts }), (e) => { e.labels = labels; e.prompts = prompts; throw e })
}
// 署名はそのまま、取得の封筒の欄だけ足す（実際の症状）
const addStale = (orig) => ({ ...orig, payload: { ...orig.payload, dir: DIR, pages: 3 } })
// 足した欄を含めて署名を作り直す
const addResigned = (orig) => {
  const payload = { ...orig.payload, dir: DIR, pages: 3 }
  return { ...orig, ...makeEnvelope(orig.nonce, payload), payload }
}

test('前提: 正しいページの封筒の payload はちょうど 7 欄', () => {
  const r = treePageReply('--nonce abcdefghijklmnopqrstuvwxyz01 --page 1 --dir x', PARTS[0], TSV)
  assert.deepEqual(Object.keys(r.payload).sort(), FIELDS)
})

test('スキーマ: payload は 7 欄・全欄必須・additionalProperties: false で、取得の封筒の欄を持たない。TREE_FETCH_SCHEMA は不変', async () => {
  const { TREE_SCHEMA, TREE_FETCH_SCHEMA } = await importDefinitions(['TREE_SCHEMA', 'TREE_FETCH_SCHEMA'], 'page-envelope-schema')
  const p = TREE_SCHEMA.properties.payload
  assert.deepEqual(Object.keys(p.properties).sort(), FIELDS)
  assert.deepEqual([...p.required].sort(), FIELDS)
  assert.equal(p.additionalProperties, false)
  for (const k of ['pages', 'dir', 'tsvSha256', 'repo']) assert.equal(k in p.properties, false, k)
  assert.deepEqual(Object.keys(TREE_FETCH_SCHEMA.properties).sort(), ['envelopeJson', 'failure', 'nodes', 'promptToken'])
  assert.deepEqual(TREE_FETCH_SCHEMA.required, ['nodes', 'envelopeJson'])
})

test('treePageEnvelopeFieldDiff: 余分・欠落・両方・空・取得の封筒の欄が全部入った 10 欄', async () => {
  const { treePageEnvelopeFieldDiff, treePageEnvelopeFieldReason } = await importDefinitions(['treePageEnvelopeFieldDiff', 'treePageEnvelopeFieldReason'], 'page-envelope-diff')
  const full = Object.fromEntries(FIELDS.map((k) => [k, 1]))
  const d = (o) => { const x = treePageEnvelopeFieldDiff(o); return { missing: x.missing, extra: x.extra, foreign: x.foreign } }
  assert.deepEqual(d(full), { missing: [], extra: [], foreign: [] })
  assert.deepEqual(d({ ...full, dir: 1 }), { missing: [], extra: ['dir'], foreign: ['dir'] })
  const { page: _p, ...noPage } = full
  assert.deepEqual(d(noPage), { missing: ['page'], extra: [], foreign: [] })
  assert.deepEqual(d({ ...noPage, zzz: 1 }), { missing: ['page'], extra: ['zzz'], foreign: [] })
  assert.deepEqual(d({}).missing, FIELDS)
  assert.deepEqual(d({ ...full, pages: 3, dir: 'x', tsvSha256: 'y', repo: 'o/r' }), { missing: [], extra: ['pages', 'dir', 'tsvSha256', 'repo'], foreign: ['pages', 'dir', 'tsvSha256', 'repo'] })
  assert.match(treePageEnvelopeFieldReason(treePageEnvelopeFieldDiff({ ...noPage, zzz: 1 })), /ほか 1 欄.*page が無い/)
})

test('余分な欄（署名は元のまま）の返却は、2 回続くと欄を名指しして停止する（sha256 の汎用理由にしない）', async () => {
  await assert.rejects(run(2, addStale), (e) => {
    assert.match(e.message, /ページ 1: ツリー取得のページの封筒の欄が合わない: ページの封筒に無い欄が足された（(pages・dir|dir・pages)）/)
    assert.doesNotMatch(e.message, /（sha256）|検査値が一致しない/)
    assert.equal(e.labels.some((l) => /^(plan:declared-deps|plan:root-ancestors|plan:out-of-tree-deps|plan:#|impl:#)/.test(l)), false)
    return true
  })
})

test('署名を作り直して整合させた余分な欄の返却も通さない（照合を緩めない）', async () => {
  await assert.rejects(run(2, addResigned), (e) => {
    assert.match(e.message, /ページの封筒に無い欄が足された/)
    return true
  })
})

test('1 回目だけ余分な欄: 取り直しで成功し、ヒントは取り直しのプロンプトにだけ入り、ログに余分な欄が出る', async () => {
  const { result, logs, prompts } = await run(1, addStale)
  assert.equal(result.treeFetch.pages, 3)
  const text = logs.map(String)
  assert.ok(text.some((l) => /ツリー取得のページの封筒の欄（ページ 1・試行 1）: 期待 7 欄。欠落 なし。余分 (dir・pages|pages・dir)/.test(l)))
  const first = prompts.find((x) => x.label === 'plan:issue-tree-page-1').prompt
  const retry = prompts.find((x) => x.label === 'plan:issue-tree-page-1-retry').prompt
  assert.equal(first.includes('前回、ページの封筒の欄が合わなかった'), false)
  assert.ok(retry.includes(`前回、ページの封筒の欄が合わなかった。ページの封筒の payload は ${FIELDS.join('・')} の 7 欄だけ`))
})

test('欠落（page）は欠けた欄を名指しする', async () => {
  const drop = (orig) => { const { page: _p, ...payload } = orig.payload; return { ...orig, payload } }
  await assert.rejects(run(2, drop), (e) => e.message.includes('ページの封筒に page が無い（転記漏れ）'))
})

test('未知の名前の欄（制御文字・長い名前）は理由とプロンプトに名前が出ず、ログだけが sanitize・切り詰めされる', async () => {
  const evil = 'x\u0007y'.padEnd(80, 'z')
  const add = (orig) => ({ ...orig, payload: { ...orig.payload, [evil]: 1 } })
  const { logs, prompts } = await run(1, add)
  const retry = prompts.find((x) => x.label === 'plan:issue-tree-page-1-retry').prompt
  assert.equal(retry.includes('zzz'), false)
  assert.equal(retry.includes('\u0007'), false)
  const diffLog = logs.map(String).find((l) => l.includes('ツリー取得のページの封筒の欄（ページ 1'))
  assert.ok(diffLog)
  assert.equal(diffLog.includes('\u0007'), false)
  assert.equal(diffLog.includes('z'.repeat(41)), false)
  await assert.rejects(run(2, add), (e) => e.message.includes('ページの封筒に無い欄が足された（ほか 1 欄）') && !e.message.includes('zzz'))
})
