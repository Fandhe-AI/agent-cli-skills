// observe-pr.sh --mode fix-overlap（直前の fix が変えた行への新しい指摘の観測。Issue #910）を、偽 gh
// （tests/lib/gh-observe-stub.mjs）を PATH の先頭に置いて実際に実行する回帰テスト。判定の表は tests/fix-overlap-unit.test.mjs。
//
// 検証する契約:
//   - GraphQL（state・headRefOid・未解決スレッド。ページ送り）と REST compare/<from>...<head>（--paginate・--jq で射影）を読む
//   - 新しい指摘の件数・重なり・threadIds を返し、本文・パスの文字列は payload に入れない。inputSha256 は 9 行に from の行を足したもの
//   - OPEN でない PR は compare を取らない。compare の status が ahead でなければ重なりを数えない
//   - 取得失敗（GraphQL・compare の HTTP エラー）・形の違う応答は err=1（0 件に畳まない）
//   - --from の欠落・形式不正・他のモードでの指定は exit 2
// 利用できる bash をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, expectedSha256, inputSha256, toolExists } from './lib/signed-output.mjs'
import { createObserveStub } from './lib/gh-observe-stub.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'observe-pr.sh')
const NONCE = 'fo0b1c2d3e4f5a6b7c8d9e0f'
const FROM = 'a'.repeat(40)
const HEAD = 'c'.repeat(40)
const jqAvailable = toolExists('jq')

const PATCH = '@@ -1,3 +10,4 @@\n ctx\n-old\n+new1\n+new2\n ctx2'
const node = (id, line, over = {}) => ({
  id, isResolved: false, path: 'a.md', line, startLine: null, diffSide: 'RIGHT', comments: { nodes: [{ originalCommit: { oid: 'c2' } }] }, ...over,
})
const gql = (nodes, { state = 'OPEN', head = HEAD, next = null } = {}) =>
  JSON.stringify({ data: { repository: { pullRequest: { state, headRefOid: head, reviewThreads: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } } } } } })
// 実 API の形（commits は {sha, …}、files は {filename, patch?, …}）。スクリプトが --jq で status・sha・filename・patch だけへ射影する
const cmp = (over = {}) => {
  const o = { status: 'ahead', commits: ['c2'], files: [{ filename: 'a.md', patch: PATCH }], ...over }
  return JSON.stringify({ ...o, commits: Array.isArray(o.commits) ? o.commits.map((sha) => ({ sha, commit: { message: 'x' } })) : o.commits })
}
const inputOf = ({ pr, repo = '', from = FROM }) => ['observe-pr', 'fix-overlap', pr, repo, '', '', '', '', '', from].join('\n')

function run(bash, stub, args) {
  return spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', 'fix-overlap', ...args], { encoding: 'utf8', env: stub.env() })
}
function envelope(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.match(r.stdout, /^[^\n]+\n$/, '標準出力は 1 行')
  const e = JSON.parse(r.stdout)
  assert.equal(e.nonce, NONCE)
  assert.equal(e.sha256, expectedSha256(NONCE, e.payload))
  return e.payload
}

for (const bash of availableBashes()) {
  const t = (name, fn) => test(`[${bash}] ${name}`, { skip: !jqAvailable }, fn)

  t('新しい指摘が追加行に重なれば overlap と threadIds を返し、パス・本文を payload に入れない。GraphQL はページ送りで合算する', () => {
    const stub = createObserveStub({
      graphql: [{ out: gql([node('T1', 12), node('T2', 40)], { next: 'cur1' }) }, { out: gql([node('T3', 11, { startLine: 5 }), node('R', 12, { isResolved: true })]) }],
      compare: { out: cmp() },
    })
    const p = envelope(run(bash, stub, ['--pr', '7', '--repo', 'o/r', '--from', FROM]))
    assert.deepEqual(p, {
      mode: 'fix-overlap', inputSha256: inputSha256(inputOf({ pr: '7', repo: 'o/r' })), outcome: 'observed', err: 0, state: 'OPEN', headSha: HEAD, compare: 'ahead',
      newThreads: 3, overlap: 2, truncated: 0, threadIds: ['T1', 'T3'],
    })
    assert.doesNotMatch(JSON.stringify(p), /a\.md|new1/)
    assert.equal(stub.countOf('graphql'), 2)
    const calls = stub.calls()
    assert.match(calls.find((c) => c.includes('compare')), new RegExp(`--paginate repos/o/r/compare/${FROM}\\.\\.\\.${HEAD}\\?per_page=100`))
    assert.match(calls.find((c) => c.includes('compare')), /--jq /)
  })

  t('compare の files が 128 KiB を超えても引数長で落ちず err=0 のまま重なりを数える（--argjson の E2BIG 回帰）', () => {
    const big = '@@ -1,3 +10,4 @@\n' + ' ctx\n'.repeat(40000) + '+new1'
    const stub = createObserveStub({
      graphql: { out: gql([node('T1', 12)]) },
      compare: { out: cmp({ files: [{ filename: 'big.md', patch: big }, { filename: 'a.md', patch: PATCH }] }) },
    })
    const p = envelope(run(bash, stub, ['--pr', '7', '--repo', 'o/r', '--from', FROM]))
    assert.deepEqual([p.err, p.newThreads, p.overlap, p.threadIds], [0, 1, 1, ['T1']])
  })

  t('重なりなし（別の行・古いコミットの指摘）は 0 件。--repo なしは gh のプレースホルダ', () => {
    const stub = createObserveStub({ graphql: { out: gql([node('T1', 40), node('T2', 12, { comments: { nodes: [{ originalCommit: { oid: 'c1' } }] } })]) }, compare: { out: cmp() } })
    const p = envelope(run(bash, stub, ['--pr', '7', '--from', FROM]))
    assert.deepEqual([p.err, p.newThreads, p.overlap, p.threadIds], [0, 1, 0, []])
    assert.equal(p.inputSha256, inputSha256(inputOf({ pr: '7' })))
    assert.match(stub.calls().find((c) => c.includes('compare')), /repos\/\{owner\}\/\{repo\}\/compare\//)
  })

  t('compare の複数ページ（commits を合算）と、patch の無いファイル・300 件到達は truncated に数える', () => {
    const stub = createObserveStub({
      graphql: { out: gql([node('T1', 12)]) },
      compare: { out: `${cmp({ commits: ['c1'], files: [{ filename: 'a.md' }] })}\n${cmp({ commits: ['c2'], files: [] })}\n` },
    })
    const p = envelope(run(bash, stub, ['--pr', '7', '--from', FROM]))
    assert.deepEqual([p.err, p.newThreads, p.overlap, p.truncated], [0, 1, 0, 1])
  })

  t('OPEN でない PR は compare を取らず 0 件。compare が ahead でなければ重なりを数えない', () => {
    const closed = createObserveStub({ graphql: { out: gql([node('T1', 12)], { state: 'MERGED' }) } })
    const p = envelope(run(bash, closed, ['--pr', '7', '--from', FROM]))
    assert.deepEqual([p.err, p.state, p.compare, p.overlap], [0, 'MERGED', 'none', 0])
    assert.equal(closed.countOf('compare'), 0)
    for (const status of ['identical', 'behind', 'diverged']) {
      const stub = createObserveStub({ graphql: { out: gql([node('T1', 12)]) }, compare: { out: cmp({ status }) } })
      const q = envelope(run(bash, stub, ['--pr', '7', '--from', FROM]))
      assert.deepEqual([q.err, q.compare, q.newThreads, q.overlap], [0, status, 0, 0], status)
    }
  })

  t('取得失敗・形の違う応答は err=1 で、件数は 0 に戻す（0 件に畳まない）', () => {
    const bads = [
      { graphql: { out: '{"message":"x"}', exit: 1 }, compare: { out: cmp() } },
      { graphql: { out: '{"data":{"repository":{"pullRequest":null}}}' }, compare: { out: cmp() } },
      { graphql: { out: gql([node('T1', 12)], { head: 'short' }) }, compare: { out: cmp() } },
      { graphql: { out: gql([node('T1', 12)]) }, compare: { out: '{"message":"Not Found"}', exit: 1 } },
      { graphql: { out: gql([node('T1', 12)]) }, compare: { out: '{"status":"weird","commits":[],"files":[]}' } },
    ]
    for (const routes of bads) {
      const stub = createObserveStub(routes)
      const r = run(bash, stub, ['--pr', '7', '--from', FROM])
      const p = envelope(r)
      assert.deepEqual([p.err, p.outcome, p.newThreads, p.overlap, p.threadIds, p.headSha, p.state], [1, 'error', 0, 0, [], '', ''], JSON.stringify(routes))
    }
  })

  t('引数の誤りは exit 2: --from の欠落・形式不正・他のモードでの指定・--wait', () => {
    const stub = createObserveStub({})
    for (const args of [['--pr', '7'], ['--pr', '7', '--from', 'abc'], ['--pr', '7', '--from', 'A'.repeat(40)], ['--pr', '7', '--from', FROM, '--wait', '--attempt', '1']]) {
      assert.equal(run(bash, stub, args).status, 2, args.join(' '))
    }
    const other = spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', 'threads', '--pr', '7', '--from', FROM], { encoding: 'utf8', env: stub.env() })
    assert.equal(other.status, 2)
    assert.equal(stub.calls().length, 0, 'gh を呼ばない')
  })
}
