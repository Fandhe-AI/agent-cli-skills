// ツリー取得（page 0）の封筒を envelopeJson（標準出力最終行の 1 行 JSON を原文のまま写した文字列）で受ける形の回帰テスト（Issue #893）。
//
// 欄ごとに選んで写させると payload.tsvSha256・dir を落とす転記漏れが起きたため、取得の返却は封筒を欄に分けず文字列 1 本で受け、
// ホストが parse して従来の欄の照合・署名検査に渡す。ここでは (a) 旧形式の欄を読まないこと、(b) 文字列の中の欠落を通さないこと、
// (c) 形の不備の拒否と理由に中身が出ないこと、(d) 実スクリプトの最終行をそのまま通せること、(e) schema の形を固定する。
// 偽エージェントによる結果であり、実モデルでの欠落率が下がることの証拠ではない。gh は偽物（実 fetch-tree.sh も偽 gh で走らせる）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { runScript, BASE_ARGS, importDefinitions } from './lib/stub-run.mjs'
import { treePagesFetchReply, treePageReply, availableBashes } from './lib/signed-output.mjs'
import { makeGhTreeStub, issue } from './lib/gh-tree-stub.mjs'
import { SCRIPT } from './lib/fetch-tree-suite.mjs'

const LEAVES = [2, 3, 4, 5]
const truth = () => [
  { number: 1, title: 'root', state: 'open', parent: 0, siblingIndex: 0, dependsOn: [], subIssuesTotal: LEAVES.length, optinTests: [] },
  ...LEAVES.map((n, i) => ({ number: n, title: `issue ${n}`, state: 'open', parent: 1, siblingIndex: i, dependsOn: [], subIssuesTotal: 0, optinTests: [] })),
]
const chunk = (nodes, size) => Array.from({ length: Math.ceil(nodes.length / size) }, (_, i) => nodes.slice(i * size, (i + 1) * size))
const TSV = 'a'.repeat(64)
const DIR = '/tmp/iit-tree.AbC123'
const PARTS = chunk(truth(), 2)
const isMain = (l) => l === 'plan:issue-tree' || l === 'plan:issue-tree-retry'
const isPage = (l) => l.startsWith('plan:issue-tree-page-')
const onlyTree = (labels) => labels.filter((l) => l.startsWith('plan:issue-tree'))
const pageOf = (prompt) => Number(/--page (\d+)/.exec(prompt)[1])
// 正直な取得の返却（新形式: nodes と envelopeJson）。treePagesFetchReply は旧形式の欄で作るので、envelopeJson へ畳んで受ける
const fetchReply = (prompt) => {
  const r = treePagesFetchReply(prompt, truth(), { pages: PARTS.length, dir: DIR, tsvSha: TSV })
  return { nodes: [], envelopeJson: r.envelopeJson ?? JSON.stringify({ nonce: r.nonce, payload: r.payload, sha256: r.sha256 }) }
}
const withEnv = (reply, f) => ({ nodes: [], envelopeJson: JSON.stringify(f(JSON.parse(reply.envelopeJson))) })

// replies[i] が i 回目の取得の返却を作る（最後を使い回す）。ページ読み・片づけは正直な応答
function run(replies) {
  let n = 0
  const labels = []
  return runScript({
    args: BASE_ARGS,
    leaves: LEAVES,
    override: (label, _o, prompt) => {
      labels.push(label)
      if (isMain(label)) return replies[Math.min(n++, replies.length - 1)](prompt)
      if (isPage(label)) return treePageReply(prompt, PARTS[pageOf(prompt) - 1], TSV)
      if (label === 'plan:issue-tree-release') return { ok: true }
      return undefined
    },
  }).then((r) => ({ ...r, labels }), (e) => { e.labels = labels; throw e })
}

test('(a) 旧形式の欄（payload の欠落）は読まない: envelopeJson が完全なら取り直しなしでページ読みまで進む', async () => {
  const legacyDropped = (p) => {
    const r = fetchReply(p)
    const { tsvSha256: _t, ...payload } = JSON.parse(r.envelopeJson).payload
    return { ...r, payload }
  }
  const { result, labels } = await run([legacyDropped])
  assert.equal(result.treeFetch.attempts, 1)
  assert.equal(result.treeFetch.pages, 3)
  assert.deepEqual(onlyTree(labels).filter((l) => !isPage(l)), ['plan:issue-tree', 'plan:issue-tree-release'])
})

test('(a2) 旧形式だけ（envelopeJson 無し）は通さない: 取り直し 1 回で停止し、理由に envelopeJson が出る', async () => {
  const legacyOnly = (p) => ({ nodes: [], envelopeJson: undefined, ...JSON.parse(fetchReply(p).envelopeJson) })
  await assert.rejects(run([legacyOnly]), (e) => {
    assert.match(e.message, /envelopeJson/)
    assert.match(e.message, /取り直しても解消しなかった/)
    assert.deepEqual(onlyTree(e.labels), ['plan:issue-tree', 'plan:issue-tree-retry'])
    return true
  })
})

test('(b) envelopeJson の中から tsvSha256 を消す: 1 回目だけなら取り直しで成功・2 回なら名指しで停止', async () => {
  const drop = (p) => withEnv(fetchReply(p), (e) => { const { tsvSha256: _t, ...payload } = e.payload; return { ...e, payload } })
  const ok = await run([drop, fetchReply])
  assert.equal(ok.result.treeFetch.attempts, 2)
  await assert.rejects(run([drop]), (e) => {
    assert.match(e.message, /封筒に tsvSha256 が無い（転記漏れ）/)
    assert.deepEqual(onlyTree(e.labels), ['plan:issue-tree', 'plan:issue-tree-retry'])
    return true
  })
})

const BAD = {
  '無い': () => ({ nodes: [], envelopeJson: undefined }),
  '空文字': () => ({ nodes: [], envelopeJson: '' }),
  'JSON でない': () => ({ nodes: [], envelopeJson: '{"nonce":' }),
  '配列': () => ({ nodes: [], envelopeJson: '[1,2,3]' }),
  '4096 文字超': () => ({ nodes: [], envelopeJson: ' '.repeat(5000) }),
  'トップの欄が足りない': (p) => withEnv(fetchReply(p), ({ nonce, payload }) => ({ nonce, payload })),
  'トップに余分な欄': (p) => withEnv(fetchReply(p), (e) => ({ ...e, extra: 1 })),
  'payload がオブジェクトでない': (p) => withEnv(fetchReply(p), (e) => ({ ...e, payload: 'x' })),
  '禁止キー（トップ）': (p) => ({ nodes: [], envelopeJson: fetchReply(p).envelopeJson.replace(/^\{/, '{"__proto__":1,') }),
  '禁止キー（payload）': (p) => ({ nodes: [], envelopeJson: fetchReply(p).envelopeJson.replace('"payload":{', '"payload":{"constructor":1,') }),
}
for (const [name, bad] of Object.entries(BAD)) {
  test(`(c) envelopeJson が${name}: 1 回取り直し、2 回目も同じなら停止する。理由に文字列の中身は出ない`, async () => {
    await assert.rejects(run([bad]), (e) => {
      assert.match(e.message, /ツリー取得の封筒が不正（封筒の 1 行 JSON（envelopeJson）/)
      assert.match(e.message, /取り直しても解消しなかった/)
      assert.doesNotMatch(e.message, /iit-tree|aaaa|__proto__|constructor/)
      assert.deepEqual(onlyTree(e.labels), ['plan:issue-tree', 'plan:issue-tree-retry'])
      return true
    })
  })
}

test('(c2) 形の不備で取り直すとき、取り直しのプロンプトにだけ最終行をそのまま写す注意が入る', async () => {
  const prompts = {}
  let n = 0
  await runScript({
    args: BASE_ARGS,
    leaves: LEAVES,
    override: (label, _o, prompt) => {
      if (isMain(label)) { prompts[label] = prompt; return n++ === 0 ? { nodes: [], envelopeJson: 'x' } : fetchReply(prompt) }
      if (isPage(label)) return treePageReply(prompt, PARTS[pageOf(prompt) - 1], TSV)
      if (label === 'plan:issue-tree-release') return { ok: true }
      return undefined
    },
  })
  assert.equal(prompts['plan:issue-tree'].includes('前回、envelopeJson に'), false)
  assert.ok(prompts['plan:issue-tree-retry'].includes('前回、envelopeJson に封筒の最終行をそのまま写せていなかった'))
})

test('(d) 実 fetch-tree.sh の標準出力の最終行をそのまま envelopeJson にして通る（pages 1）', async () => {
  const stub = makeGhTreeStub({
    'repos/o/r/issues/1': issue(1, { total: 2 }),
    'repos/o/r/issues/1/sub_issues': { pages: [[issue(2), issue(3)]] },
  })
  const bash = availableBashes()[0]
  let last = ''
  const { result } = await runScript({
    args: { ...BASE_ARGS, repo: 'o/r' },
    leaves: [2, 3],
    override: (label, _o, prompt) => {
      if (label !== 'plan:issue-tree') return undefined
      const nonce = /--nonce ([0-9a-z]+)/.exec(prompt)[1]
      const r = spawnSync(bash, [SCRIPT, '--nonce', nonce, '--root', '1', '--repo', 'o/r'], { env: stub.env(), encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      const lines = r.stdout.trimEnd().split('\n')
      last = lines.at(-1)
      // 正直なエージェントは TSV 行を nodes へ写し、最終行は 1 文字も変えず envelopeJson へ写す
      const nodes = lines.slice(0, -1).map((l) => {
        const [number, parent, siblingIndex, state, subIssuesTotal, title, optin] = l.split('\t')
        return { number: Number(number), parent: Number(parent), siblingIndex: Number(siblingIndex), state, subIssuesTotal: Number(subIssuesTotal), title, dependsOn: [], optinTests: JSON.parse(optin ?? '[]') }
      })
      return { nodes, envelopeJson: last }
    },
  })
  assert.equal(result.treeFetch.attempts, 1)
  assert.equal(result.treeFetch.pages, 1)
  assert.deepEqual(Object.keys(JSON.parse(last)).sort(), ['nonce', 'payload', 'sha256'])
})

test('(d2) --page の封筒は従来どおりの欄の形で照合に通る（ページ読みの schema・挙動は変わらない）', async () => {
  const { result } = await run([fetchReply])
  assert.equal(result.treeFetch.pages, 3)
  assert.equal(result.treeFetch.attempts, 1)
})

test('(e) schema: 取得は envelopeJson 必須で封筒の欄を持たず、ページ読みの schema は従来のまま', async () => {
  const { TREE_FETCH_SCHEMA, TREE_SCHEMA } = await importDefinitions(['TREE_FETCH_SCHEMA', 'TREE_SCHEMA'], 'envelope-json-schema')
  assert.deepEqual(TREE_FETCH_SCHEMA.required, ['nodes', 'envelopeJson'])
  assert.deepEqual(Object.keys(TREE_FETCH_SCHEMA.properties).sort(), ['envelopeJson', 'failure', 'nodes', 'promptToken'])
  assert.equal(TREE_FETCH_SCHEMA.properties.envelopeJson.type, 'string')
  assert.equal(TREE_FETCH_SCHEMA.properties.envelopeJson.maxLength, 4096)
  assert.deepEqual(TREE_SCHEMA.required, ['nodes'])
  for (const k of ['nonce', 'payload', 'sha256', 'failure', 'nodes', 'promptToken']) assert.ok(k in TREE_SCHEMA.properties, k)
  assert.ok(!('oneOf' in TREE_FETCH_SCHEMA) && !('anyOf' in TREE_FETCH_SCHEMA) && !('if' in TREE_FETCH_SCHEMA))
})

test('failure の申告（envelopeJson 空文字）は従来どおり failure の理由で止まる', async () => {
  const fail = () => ({ nodes: [], envelopeJson: '', failure: { exitCode: 5, stderr: 'x' } })
  await assert.rejects(run([fail]), (e) => /exit 5/.test(e.message))
})
