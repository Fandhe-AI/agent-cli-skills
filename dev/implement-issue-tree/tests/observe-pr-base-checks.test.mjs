// observe-pr.sh の base 上の証拠の観測（Issue #1113）を、偽 gh（tests/lib/gh-observe-stub.mjs）を PATH の先頭に置いて実際に実行する回帰テスト。
//   - lib/base-checks-lib.sh（base_checks_page・base_checks_verdict・base_checks_all）の表
//   - --mode base-checks --all-names: --base の最新コミットのチェックを GraphQL で全ページ取り、base にある名前すべてを昇順で、名前ごとに 3 不合格 / 2 未完了 / 1 合格 を返す。
//     名前は安全な形のものだけを載せ、形に合わない名前は unsafe に数える。重複なしの名前の総数（許可外を含む）が 1000 を超えたら取得失敗。
//     取得失敗（errors・ref が null・Commit でない・ページ中の oid の変化・ページ数の超過・形の崩れ・名前の総数の超過）は err:1 で names・verdict は空（全部を無いへ畳まない）。
//     statusCheckRollup が null なら names は空。値はクエリへ埋め込まず変数で渡す。引数の誤り（--all-names なし・--check・他のモードでの --all-names）は exit 2（gh を呼ばない）
//   - --mode failed-checks の相乗り: names が 1 件以上のときだけ base を読み、baseVerdict が names と同じ順・同じ長さ。
//     base の取得失敗は baseErr:1 で names は残る。--base が無ければ exit 2
// 利用できる bash（/bin/bash 3.2 と PATH の bash）をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, expectedSha256, inputSha256, toolExists } from './lib/signed-output.mjs'
import { baseChecksResponse, createObserveStubPages, ctxRun, ctxStatus } from './lib/gh-observe-stub.mjs'

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts')
const SCRIPT = join(SCRIPTS, 'observe-pr.sh')
const LIB_DIR = join(SCRIPTS, 'lib')
const NONCE = 'bc0b1c2d3e4f5a6b7c8d9e0f'
const jq = toolExists('jq')
const BASE_OID = 'c3'.repeat(20)
const HEAD = 'a1'.repeat(20)
const OTHER_OID = 'd4'.repeat(20)
const gha = { databaseId: 15368, slug: 'github-actions' }

const run = (bash, stub, mode, args, env = {}) => spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', mode, ...args], { encoding: 'utf8', env: stub.env(env) })
const envelope = (r) => {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.match(r.stdout, /^[^\n]+\n$/, '標準出力は 1 行')
  const e = JSON.parse(r.stdout)
  assert.equal(e.nonce, NONCE)
  assert.equal(e.sha256, expectedSha256(NONCE, e.payload))
  return e.payload
}
const baseInput = ({ pr = '7', repo = '', base = 'main' } = {}) => ['observe-pr', 'base-checks', pr, repo, base, '', '', '', '', 'all-names'].join('\n')
const callsOf = (stub, key) => stub.countOf(key)

for (const bash of availableBashes()) {
  const t = (name, fn) => test(`[${bash}] ${name}`, { skip: !jq }, fn)
  const lib = (script, ...argv) => spawnSync(bash, ['-c', `. "$1/observe-checks-lib.sh" && . "$1/base-checks-lib.sh" || exit 9; shift; ${script}`, 'x', LIB_DIR, ...argv], { encoding: 'utf8' })

  t('base_checks_verdict: 不合格 > 未完了 > 合格 > 無し。同名の check-run と commit status が混在する名前も、重複は最新の 1 件に畳む', () => {
    const cr = (id, name, status, conclusion = null, app = 1) => ({ id, name, status, conclusion, app: { id: app } })
    const st = (id, context, state) => ({ id, context, state })
    const runs = [
      cr(1, 'lint', 'completed', 'success'),
      cr(2, 'test', 'in_progress'),
      cr(3, 'audit', 'completed', 'failure'),
      cr(4, 'dup', 'completed', 'failure'), cr(5, 'dup', 'completed', 'success'),
      cr(6, 'mix', 'completed', 'success'),
      cr(7, 'skip', 'completed', 'skipped'),
    ]
    const sts = [st(1, 'mix', 'failure'), st(2, 'ci/p', 'pending'), st(3, 'ci/ok', 'success')]
    const names = ['lint', 'test', 'audit', 'dup', 'mix', 'skip', 'ci/p', 'ci/ok', 'none']
    const r = lib('base_checks_verdict "$1" "$2" "$3"', JSON.stringify(runs), JSON.stringify(sts), JSON.stringify(names))
    assert.equal(r.status, 0, r.stderr)
    // dup は同じ (app.id, name) の最新（id 5）が success。mix は check-run が success でも commit status が failure なら不合格（同じ名前空間）
    assert.deepEqual(JSON.parse(r.stdout), [1, 2, 3, 1, 3, 1, 2, 1, 0])
  })

  t('base_checks_verdict: app.id が null の同名 check-run は畳まず、新しい success が古い failure を消さない（#1117）。app.id が数値なら最新の 1 件', () => {
    const nul = (id, name, conclusion) => ({ id, name, app: { id: null }, status: 'completed', conclusion })
    const num = (id, name, conclusion) => ({ id, name, app: { id: 9 }, status: 'completed', conclusion })
    const r1 = lib('base_checks_verdict "$1" "[]" "$2"', JSON.stringify([nul(1, 'build', 'failure'), nul(2, 'build', 'success')]), '["build"]')
    assert.deepEqual(JSON.parse(r1.stdout), [3])
    const r2 = lib('base_checks_verdict "$1" "[]" "$2"', JSON.stringify([num(1, 'build', 'failure'), num(2, 'build', 'success')]), '["build"]')
    assert.deepEqual(JSON.parse(r2.stdout), [1])
  })

  t('base_checks_verdict / base_checks_page: 形の崩れは何も出さず return 1', () => {
    for (const [runs, sts, names] of [['{"x":1}', '[]', '[]'], ['[]', '{"x":1}', '[]'], ['[]', '[]', '{"x":1}'], ['[]', '[]', '[1]'], ['[{"name":"a"}]', '[]', '["a"]']]) {
      const r = lib('base_checks_verdict "$1" "$2" "$3"', runs, sts, names)
      assert.equal(r.status, 1, `${runs} ${sts} ${names}`)
      assert.equal(r.stdout, '')
    }
    const bad = [
      '{"errors":[{"message":"x"}],"data":null}',
      '{"data":{"repository":{"ref":null}}}',
      baseChecksResponse({ oid: BASE_OID, target: 'Tree' }),
      baseChecksResponse({ oid: 'zz', contexts: { nodes: [] } }),
      baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [{ __typename: 'Other' }] } }),
      baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [], next: '' } }),
      'not json',
    ]
    for (const body of bad) {
      const r = spawnSync(bash, ['-c', '. "$1/observe-checks-lib.sh" && . "$1/base-checks-lib.sh" || exit 9; base_checks_page', 'x', LIB_DIR], { encoding: 'utf8', input: body })
      assert.equal(r.status, 1, body.slice(0, 80))
      assert.equal(r.stdout, '')
    }
  })

  t('base_checks_page: contexts の null の node は飛ばして読む（ページ全体を失敗にしない）。null 以外の未知の __typename は取得失敗のまま', () => {
    const page = (body) => spawnSync(bash, ['-c', '. "$1/observe-checks-lib.sh" && . "$1/base-checks-lib.sh" || exit 9; base_checks_page', 'x', LIB_DIR], { encoding: 'utf8', input: body })
    const ok = page(baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [null, ctxRun(1, 'lint', 'COMPLETED', 'SUCCESS', gha), null, ctxStatus('ci/x', 'FAILURE'), null], next: 'C1' } }))
    assert.equal(ok.status, 0, ok.stderr)
    const p = JSON.parse(ok.stdout)
    assert.deepEqual([p.runs.map((r) => r.name), p.sts.map((x) => x.context), p.next], [['lint'], ['ci/x'], 'C1'])
    const only = page(baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [null, null] } }))
    assert.deepEqual([only.status, JSON.parse(only.stdout).runs, JSON.parse(only.stdout).sts], [0, [], []])
    for (const nodes of [[null, { __typename: 'Other' }], [{}], [ctxRun(1, 'a', 'COMPLETED', 'SUCCESS', gha), { __typename: 'Mystery' }, null]]) {
      const r = page(baseChecksResponse({ oid: BASE_OID, contexts: { nodes } }))
      assert.equal(r.status, 1, JSON.stringify(nodes))
      assert.equal(r.stdout, '')
    }
  })

  t('base_checks_verdict / base_checks_all: id が null の commit status は context ごとに createdAt が最大の 1 件へ畳み、古い failure / pending が新しい success に勝たない。createdAt が無い・型が違う・同時刻は畳まず fail-closed', () => {
    const gs = (context, state, createdAt) => ({ id: null, context, state, ...(createdAt === undefined ? {} : { createdAt }) })
    const sts = [
      gs('old-fail-new-ok', 'failure', '2026-01-01T00:00:00Z'), gs('old-fail-new-ok', 'success', '2026-01-02T00:00:00Z'),
      gs('old-pend-new-ok', 'pending', '2026-01-01T00:00:00Z'), gs('old-pend-new-ok', 'success', '2026-01-02T00:00:00Z'),
      gs('old-ok-new-fail', 'success', '2026-01-01T00:00:00Z'), gs('old-ok-new-fail', 'failure', '2026-01-02T00:00:00Z'),
      gs('reverse-order', 'success', '2026-01-02T00:00:00Z'), gs('reverse-order', 'failure', '2026-01-01T00:00:00Z'),
      gs('tie', 'failure', '2026-01-01T00:00:00Z'), gs('tie', 'success', '2026-01-01T00:00:00Z'),
      gs('no-created', 'failure'), gs('no-created', 'success'),
      gs('empty-created', 'failure', ''), gs('empty-created', 'success', ''),
      gs('bad-type', 'failure', 5), gs('bad-type', 'success', 6),
      gs('one-bad', 'failure', '2026-01-03T00:00:00Z'), gs('one-bad', 'success'),
    ]
    const names = ['old-fail-new-ok', 'old-pend-new-ok', 'old-ok-new-fail', 'reverse-order', 'tie', 'no-created', 'empty-created', 'bad-type', 'one-bad']
    const v = lib('base_checks_verdict "[]" "$1" "$2"', JSON.stringify(sts), JSON.stringify(names))
    assert.equal(v.status, 0, v.stderr)
    assert.deepEqual(JSON.parse(v.stdout), [1, 1, 3, 1, 3, 3, 3, 3, 3])
    const a = lib('base_checks_all "[]" "$1"', JSON.stringify(sts))
    assert.equal(a.status, 0, a.stderr)
    const all = JSON.parse(a.stdout)
    assert.deepEqual(Object.fromEntries(all.names.map((n, i) => [n, all.verdict[i]])), Object.fromEntries(names.map((n, i) => [n, [1, 1, 3, 1, 3, 3, 3, 3, 3][i]])))
    // 数値 id の commit status（REST 形）は従来どおり id 最大の 1 件
    const rest = lib('base_checks_verdict "[]" "$1" "$2"', JSON.stringify([{ id: 2, context: 'c', state: 'success' }, { id: 1, context: 'c', state: 'failure' }]), '["c"]')
    assert.deepEqual(JSON.parse(rest.stdout), [1])
  })

  t('base_checks_all: base にある名前すべてを昇順・重複なしで、結論は base_checks_verdict と同じ規則（不合格 > 未完了 > 合格）。形に合わない名前は unsafe に数え、total は許可外を含む', () => {
    const cr = (id, name, status, conclusion = null, app = 1) => ({ id, name, status, conclusion, app: { id: app } })
    const st = (id, context, state) => ({ id, context, state })
    const runs = [
      cr(1, 'lint', 'completed', 'success'), cr(2, 'test', 'in_progress'), cr(3, 'audit', 'completed', 'failure'),
      cr(4, 'dup', 'completed', 'failure'), cr(5, 'dup', 'completed', 'success'), cr(6, 'mix', 'completed', 'success'),
      cr(7, 'a`b', 'completed', 'success'), cr(8, '日本語', 'completed', 'failure'), cr(9, 'b'.repeat(101), 'completed', 'success'),
      { id: 10, name: null, status: 'completed', conclusion: 'success', app: { id: 1 } },
    ]
    const sts = [st(1, 'mix', 'failure'), st(2, 'ci/p', 'pending')]
    const r = lib('base_checks_all "$1" "$2"', JSON.stringify(runs), JSON.stringify(sts))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { names: ['audit', 'ci/p', 'dup', 'lint', 'mix', 'test'], verdict: [3, 2, 1, 1, 3, 2], unsafe: 4, total: 10 })
    // app.id が null の同名の check-run は畳まず、新しい success が古い failure を消さない（#1117）
    const nul = (id, name, conclusion) => ({ id, name, app: { id: null }, status: 'completed', conclusion })
    assert.deepEqual(JSON.parse(lib('base_checks_all "$1" "[]"', JSON.stringify([nul(1, 'build', 'failure'), nul(2, 'build', 'success')])).stdout).verdict, [3])
    assert.deepEqual(JSON.parse(lib('base_checks_all "[]" "[]"').stdout), { names: [], verdict: [], unsafe: 0, total: 0 })
    for (const [a, b] of [['{"x":1}', '[]'], ['[]', '{"x":1}'], ['[{"name":"a"}]', '[]']]) {
      const bad = lib('base_checks_all "$1" "$2"', a, b)
      assert.equal(bad.status, 1, `${a} ${b}`)
      assert.equal(bad.stdout, '')
    }
  })

  t('base_checks_all: 末尾の改行・途中の改行・CR を含む名前は names に入れず unsafe に数える（#1137）。total は許可外を含む', () => {
    const cr = (id, name) => ({ id, name, status: 'completed', conclusion: 'success', app: { id: 1 } })
    const r = lib('base_checks_all "$1" "[]"', JSON.stringify([cr(1, 'ok'), cr(2, 'ok\n'), cr(3, 'a\nb'), cr(4, 'ok\r')]))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { names: ['ok'], verdict: [1], unsafe: 3, total: 4 })
  })

  // ---- --mode base-checks --all-names ----
  const bc = (stub, extra = []) => run(bash, stub, 'base-checks', ['--pr', '7', '--base', 'main', '--all-names', ...extra])

  t('base-checks: base にある名前すべてを昇順で、名前ごとの結論と一緒に返す。PR は読まず GraphQL 1 回', () => {
    const stub = createObserveStubPages({
      'graphql-base-checks': {
        out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [
          ctxRun(1, 'audit deps', 'COMPLETED', 'FAILURE', gha), ctxRun(2, 'lint', 'COMPLETED', 'SUCCESS', gha), ctxRun(3, 'test', 'IN_PROGRESS', null, gha),
          ctxStatus('ci/legacy', 'SUCCESS'), ctxStatus('ci/expected', 'EXPECTED'),
        ] } }),
      },
    })
    const p = envelope(bc(stub))
    assert.deepEqual(p, {
      mode: 'base-checks', inputSha256: inputSha256(baseInput()), outcome: 'observed', err: 0, baseSha: BASE_OID,
      names: ['audit deps', 'ci/legacy', 'lint', 'test'], verdict: [3, 1, 1, 2], unsafe: 0,
    })
    assert.equal(callsOf(stub, 'graphql-base-checks'), 1)
    assert.equal(stub.calls().length, 1, 'PR は読まない（gh は BaseChecks の 1 回だけ）')
  })

  t('base-checks: 値はクエリへ埋め込まず変数で渡す（/ を含むブランチ名・--repo）', () => {
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID }) } })
    const p = envelope(run(bash, stub, 'base-checks', ['--pr', '7', '--base', 'release/1.0', '--repo', 'o/r', '--all-names']))
    assert.equal(p.inputSha256, inputSha256(baseInput({ base: 'release/1.0', repo: 'o/r' })))
    const [line] = stub.calls()
    assert.match(line, / -f qn=refs\/heads\/release\/1\.0( |$)/)
    assert.match(line, / -F owner=o -F name=r /)
    const queryPart = line.slice(line.indexOf('query='), line.indexOf(' -F owner='))
    assert.match(queryPart, /^query=query BaseChecks\(/)
    assert.ok(!queryPart.includes('release/1.0'), 'クエリ本文に値を埋め込まない')
  })

  t('base-checks: contexts に null の node が混じっても取得失敗にせず、残りの名前の結論を返す。同じ context の commit status は createdAt が最新の 1 件', () => {
    const stub = createObserveStubPages({
      'graphql-base-checks': {
        out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [
          null, ctxRun(1, 'lint', 'COMPLETED', 'SUCCESS', gha), null,
          ctxStatus('ci/legacy', 'FAILURE', '2026-01-01T00:00:00Z'), ctxStatus('ci/legacy', 'SUCCESS', '2026-01-02T00:00:00Z'),
        ] } }),
      },
    })
    const p = envelope(bc(stub))
    assert.deepEqual([p.err, p.names, p.verdict, p.unsafe], [0, ['ci/legacy', 'lint'], [1, 1], 0])
  })

  t('base-checks: 同じ context の commit status が同時刻・createdAt なし・空のときは畳まず不合格を残す（snapshot_statuses_latest の段でも一方を選ばない）', () => {
    const noCreated = (context, state) => ({ __typename: 'StatusContext', context, state })
    const stub = createObserveStubPages({
      'graphql-base-checks': {
        out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [
          ctxStatus('tie', 'SUCCESS', '2026-01-01T00:00:00Z'), ctxStatus('tie', 'FAILURE', '2026-01-01T00:00:00Z'),
          noCreated('missing', 'SUCCESS'), noCreated('missing', 'FAILURE'),
          ctxStatus('empty', 'FAILURE', ''), ctxStatus('empty', 'SUCCESS', ''),
          ctxStatus('latest', 'FAILURE', '2026-01-01T00:00:00Z'), ctxStatus('latest', 'SUCCESS', '2026-01-02T00:00:00Z'),
        ] } }),
      },
    })
    const p = envelope(bc(stub))
    assert.deepEqual([p.err, p.names, p.verdict], [0, ['empty', 'latest', 'missing', 'tie'], [3, 1, 3, 3]])
  })

  t('base-checks: statusCheckRollup が null なら（oid が取れていれば）names は空。err ではない', () => {
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, rollup: null }) } })
    const p = envelope(bc(stub))
    assert.deepEqual([p.err, p.baseSha, p.names, p.verdict, p.unsafe], [0, BASE_OID, [], [], 0])
  })

  t('base-checks: 取得失敗はすべて err:1・outcome:error・names と verdict は空・baseSha 空', () => {
    const cases = {
      'gh の失敗': { out: '{"message":"x"}', exit: 1 },
      errors: { out: baseChecksResponse({ oid: BASE_OID, errors: [{ message: 'boom' }] }) },
      'ref が null': { out: baseChecksResponse({ ref: null }) },
      'target が Commit でない': { out: baseChecksResponse({ oid: BASE_OID, target: 'Tree' }) },
      形の崩れ: { out: '{"data":{"repository":{}}}' },
      空応答: { out: '' },
    }
    for (const [name, route] of Object.entries(cases)) {
      const stub = createObserveStubPages({ 'graphql-base-checks': route })
      const p = envelope(bc(stub))
      assert.deepEqual([p.err, p.outcome, p.baseSha, p.names, p.verdict, p.unsafe], [1, 'error', '', [], [], 0], name)
    }
  })

  t('base-checks: 100 件を超えるときは after カーソルで全ページ読む。ページ中に oid が変われば取得失敗（1 ページ目の名前も出さない）。ページ数が上限（50）を超えても取得失敗', () => {
    const two = createObserveStubPages({
      'graphql-base-checks': [
        { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(1, 'lint', 'COMPLETED', 'SUCCESS', gha)], next: 'CUR1' } }) },
        { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(2, 'audit', 'COMPLETED', 'FAILURE', gha)] } }) },
      ],
    })
    const p = envelope(bc(two))
    assert.deepEqual([p.err, p.names, p.verdict], [0, ['audit', 'lint'], [3, 1]])
    const calls = two.calls()
    assert.equal(calls.length, 2)
    assert.ok(!calls[0].includes(' -f cc='))
    assert.match(calls[1], / -f cc=CUR1( |$)/)
    const moved = createObserveStubPages({
      'graphql-base-checks': [
        { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(1, 'lint', 'COMPLETED', 'SUCCESS', gha)], next: 'CUR1' } }) },
        { out: baseChecksResponse({ oid: OTHER_OID, contexts: { nodes: [ctxRun(2, 'audit', 'COMPLETED', 'SUCCESS', gha)] } }) },
      ],
    })
    const q = envelope(bc(moved))
    assert.deepEqual([q.err, q.baseSha, q.names, q.verdict], [1, '', [], []])
    const endless = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(1, 'lint', 'COMPLETED', 'SUCCESS', gha)], next: 'CUR' } }) } })
    const e = envelope(bc(endless))
    assert.deepEqual([e.err, e.names, e.verdict], [1, [], []])
    assert.equal(callsOf(endless, 'graphql-base-checks'), 50, '50 ページ目までで打ち切る')
  })

  t('base-checks: 形に合わない名前は payload に載せず unsafe に数える。空白・# ・, ・() ・[] を含む安全な名前はそのまま載せる', () => {
    const okNames = ['Rust CI / clippy (ubuntu) [x]', 'build #2, a=b@c+d', 'a-b_c.d:e']
    const badNames = ['a`b', 'a\\b', 'a!b', 'a"b', "a'b", 'a;b', 'a$b', '-lint', '日本語', 'c'.repeat(101), 'a\tb']
    const nodes = [...okNames, ...badNames].map((nm, i) => ctxRun(i + 1, nm, 'COMPLETED', 'SUCCESS', gha))
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes } }) } })
    const p = envelope(bc(stub))
    assert.deepEqual(p.names, [...okNames].sort())
    assert.deepEqual(p.verdict, [1, 1, 1])
    assert.equal(p.unsafe, badNames.length)
  })

  t('base-checks: 重複なしの名前の総数が 1000 までなら返し、1000 を超えたら（許可外の名前も数える）切り詰めずに取得失敗', () => {
    const nodesOf = (k, extra = []) => [...Array.from({ length: k }, (_, i) => ctxRun(i + 1, `n${String(i).padStart(4, '0')}`, 'COMPLETED', 'SUCCESS', gha)), ...extra]
    const at = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [...nodesOf(1000), ctxRun(5001, 'n0000', 'COMPLETED', 'SUCCESS', gha)] } }) } })
    const p = envelope(bc(at))
    assert.deepEqual([p.err, p.names.length, p.verdict.length, p.unsafe], [0, 1000, 1000, 0], '同じ名前の重複は 1 件に数える')
    for (const [name, nodes] of [['安全な名前が 1001 件', nodesOf(1001)], ['安全な 1000 件 + 許可外 1 件', nodesOf(1000, [ctxRun(9999, 'a`b', 'COMPLETED', 'SUCCESS', gha)])]]) {
      const over = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes } }) } })
      const r = bc(over)
      const q = envelope(r)
      assert.deepEqual([q.err, q.outcome, q.baseSha, q.names, q.verdict, q.unsafe], [1, 'error', '', [], [], 0], name)
      assert.match(r.stderr, /base のチェック名が多すぎる（1001 件。上限 1000）/, name)
    }
  })

  t('base-checks: 引数の誤りは exit 2 で gh を呼ばない（--all-names なし・名前を渡す --check・--base なし・--wait・他のモードでの --all-names）', () => {
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID }) } })
    const bad = [
      { name: '--all-names なし', argv: ['--pr', '7', '--base', 'main'] },
      { name: '--check（名前を渡す旧形式）', argv: ['--pr', '7', '--base', 'main', '--check', 'lint'] },
      { name: '--all-names と --check', argv: ['--pr', '7', '--base', 'main', '--all-names', '--check', 'lint'] },
      { name: '--all-names に値', argv: ['--pr', '7', '--base', 'main', '--all-names', 'lint'] },
      { name: '--base なし', argv: ['--pr', '7', '--all-names'] },
      { name: '--wait', argv: ['--pr', '7', '--base', 'main', '--all-names', '--wait', '--attempt', '1'] },
    ]
    for (const { name, argv } of bad) {
      const r = spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', 'base-checks', ...argv], { encoding: 'utf8', env: stub.env() })
      assert.equal(r.status, 2, `${name}: exit ${r.status} / ${r.stdout}`)
      assert.equal(r.stdout, '', name)
    }
    for (const mode of ['failed-checks', 'pr', 'checks', 'threads', 'optin-record']) {
      const r = spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', mode, '--pr', '7', '--base', 'main', '--branch', 'feat/x', '--issue', '3', '--all-names'], { encoding: 'utf8', env: stub.env() })
      assert.equal(r.status, 2, `${mode} は --all-names を取らない`)
    }
    assert.equal(stub.calls().length, 0, '検証に落ちたら gh を 1 回も呼ばない')
  })

  // ---- failed-checks の相乗り ----
  const prRoutes = (runs, sts = [], extra = {}) => ({
    prview: { out: JSON.stringify({ headRefOid: HEAD }) },
    'check-runs': { out: JSON.stringify([{ total_count: runs.length, check_runs: runs }]) },
    status: { out: JSON.stringify([{ state: 'pending', statuses: sts }]) },
    ...extra,
  })
  const cr = (id, name, status, conclusion = null, app = 1) => ({ id, name, status, conclusion, app: { id: app } })
  const fc = (stub, args = ['--base', 'main']) => run(bash, stub, 'failed-checks', ['--pr', '12', ...args])
  const fcInput = (base = 'main') => ['observe-pr', 'failed-checks', '12', '', base, '', '', '', ''].join('\n')

  t('failed-checks: names が 1 件以上なら base を 1 回読み、baseVerdict が names と同じ順・同じ長さ。baseSha を返す', () => {
    const stub = createObserveStubPages(prRoutes(
      [cr(1, 'audit deps', 'completed', 'failure'), cr(2, 'lint', 'completed', 'failure'), cr(3, 'ok', 'completed', 'success')],
      [{ id: 1, context: 'ci/x', state: 'error' }],
      { 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(1, 'audit deps', 'COMPLETED', 'FAILURE', gha), ctxRun(2, 'lint', 'COMPLETED', 'SUCCESS', gha), ctxStatus('ci/x', 'PENDING')] } }) } },
    ))
    const p = envelope(fc(stub))
    assert.deepEqual(p, {
      mode: 'failed-checks', inputSha256: inputSha256(fcInput()), outcome: 'observed', err: 0, headSha: HEAD, failed: 3, unsafe: 0,
      names: ['audit deps', 'ci/x', 'lint'], baseErr: 0, baseSha: BASE_OID, baseVerdict: [3, 2, 1],
    })
    assert.equal(callsOf(stub, 'graphql-base-checks'), 1)
  })

  t('failed-checks: names が空なら base を問い合わせない（baseErr 0・baseSha 空・baseVerdict 空）', () => {
    const stub = createObserveStubPages(prRoutes([cr(1, 'lint', 'completed', 'success')], [], { 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID }) } }))
    const p = envelope(fc(stub))
    assert.deepEqual([p.err, p.names, p.baseErr, p.baseSha, p.baseVerdict], [0, [], 0, '', []])
    assert.equal(callsOf(stub, 'graphql-base-checks'), 0)
  })

  t('failed-checks: base の取得失敗は baseErr:1 で、PR 側の names は残る（baseSha 空・baseVerdict は全部 0）。PR 側の取得失敗は err:1 で baseVerdict 空', () => {
    for (const route of [{ out: '{"message":"x"}', exit: 1 }, { out: baseChecksResponse({ ref: null }) }, { out: baseChecksResponse({ oid: BASE_OID, errors: [{ message: 'x' }] }) }]) {
      const stub = createObserveStubPages(prRoutes([cr(1, 'audit deps', 'completed', 'failure'), cr(2, 'lint', 'completed', 'failure')], [], { 'graphql-base-checks': route }))
      const p = envelope(fc(stub))
      assert.deepEqual([p.err, p.outcome, p.names, p.baseErr, p.baseSha, p.baseVerdict], [0, 'observed', ['audit deps', 'lint'], 1, '', [0, 0]])
    }
    const prFail = createObserveStubPages({ ...prRoutes([], []), 'check-runs': { out: '{"message":"x"}', exit: 1 }, 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID }) } })
    const q = envelope(fc(prFail))
    assert.deepEqual([q.err, q.outcome, q.names, q.baseErr, q.baseSha, q.baseVerdict], [1, 'error', [], 0, '', []])
    assert.equal(callsOf(prFail, 'graphql-base-checks'), 0)
  })

  t('failed-checks: --base が無ければ exit 2（gh を呼ばない）。--wait は取らない。base は入力の束縛に入る', () => {
    const stub = createObserveStubPages(prRoutes([cr(1, 'lint', 'completed', 'failure')]))
    const r = fc(stub, [])
    assert.equal(r.status, 2)
    assert.equal(r.stdout, '')
    assert.equal(fc(stub, ['--base', 'main', '--wait', '--attempt', '1']).status, 2)
    assert.equal(stub.calls().length, 0)
    const withBase = createObserveStubPages(prRoutes([], []))
    assert.equal(envelope(fc(withBase, ['--base', 'release/1.0'])).inputSha256, inputSha256(fcInput('release/1.0')))
  })
}
