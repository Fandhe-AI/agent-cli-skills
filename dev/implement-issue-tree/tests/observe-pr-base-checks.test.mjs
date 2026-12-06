// observe-pr.sh の base 上の証拠の観測（Issue #1113）を、偽 gh（tests/lib/gh-observe-stub.mjs）を PATH の先頭に置いて実際に実行する回帰テスト。
//   - lib/base-checks-lib.sh（base_checks_page・base_checks_verdict）の表
//   - --mode base-checks: --base の最新コミットのチェックを GraphQL で取り、--check の名前ごとに 3 不合格 / 2 未完了 / 1 合格 / 0 無し を返す。
//     取得失敗（errors・ref が null・Commit でない・ページ中の oid の変化・ページ数の超過・形の崩れ）は err:1（全部 0 に畳まない）。
//     statusCheckRollup が null なら全部 0。値はクエリへ埋め込まず変数で渡す。--check の誤りは exit 2（gh を呼ばない）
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
const baseInput = ({ pr = '7', repo = '', base = 'main', names }) => ['observe-pr', 'base-checks', pr, repo, base, '', '', '', '', String(names.length), ...names].join('\n')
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

  // ---- --mode base-checks ----
  const bc = (stub, names, extra = []) => run(bash, stub, 'base-checks', ['--pr', '7', '--base', 'main', ...extra, ...names.flatMap((n) => ['--check', n])])

  t('base-checks: 名前ごとの結論を渡した順に返す。PR は読まず GraphQL 1 回。payload は baseSha と整数の配列だけ', () => {
    const stub = createObserveStubPages({
      'graphql-base-checks': {
        out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [
          ctxRun(1, 'audit deps', 'COMPLETED', 'FAILURE', gha), ctxRun(2, 'lint', 'COMPLETED', 'SUCCESS', gha), ctxRun(3, 'test', 'IN_PROGRESS', null, gha),
          ctxStatus('ci/legacy', 'SUCCESS'), ctxStatus('ci/expected', 'EXPECTED'),
        ] } }),
      },
    })
    const names = ['lint', 'audit deps', 'test', 'ci/legacy', 'ci/expected', 'missing']
    const p = envelope(bc(stub, names))
    assert.deepEqual(p, { mode: 'base-checks', inputSha256: inputSha256(baseInput({ names })), outcome: 'observed', err: 0, baseSha: BASE_OID, verdict: [1, 3, 2, 1, 0, 0] })
    assert.equal(callsOf(stub, 'graphql-base-checks'), 1)
    assert.equal(stub.calls().length, 1, 'PR は読まない（gh は BaseChecks の 1 回だけ）')
  })

  t('base-checks: 値はクエリへ埋め込まず変数で渡す（/ を含むブランチ名・--repo）', () => {
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID }) } })
    const p = envelope(run(bash, stub, 'base-checks', ['--pr', '7', '--base', 'release/1.0', '--repo', 'o/r', '--check', 'lint']))
    assert.deepEqual(p.verdict, [0])
    const [line] = stub.calls()
    assert.match(line, / -f qn=refs\/heads\/release\/1\.0( |$)/)
    assert.match(line, / -F owner=o -F name=r /)
    const queryPart = line.slice(line.indexOf('query='), line.indexOf(' -F owner='))
    assert.match(queryPart, /^query=query BaseChecks\(/)
    assert.ok(!queryPart.includes('release/1.0') && !queryPart.includes('lint'), 'クエリ本文に値を埋め込まない')
  })

  t('base-checks: statusCheckRollup が null なら（oid が取れていれば）全部 0。err ではない', () => {
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, rollup: null }) } })
    const p = envelope(bc(stub, ['lint', 'test']))
    assert.deepEqual([p.err, p.baseSha, p.verdict], [0, BASE_OID, [0, 0]])
  })

  t('base-checks: 取得失敗はすべて err:1・outcome:error・全部 0・baseSha 空（0 件に畳まない）', () => {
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
      const p = envelope(bc(stub, ['lint', 'test']))
      assert.deepEqual([p.err, p.outcome, p.baseSha, p.verdict], [1, 'error', '', [0, 0]], name)
    }
  })

  t('base-checks: 100 件を超えるときは after カーソルで追いページ。ページ中に oid が変われば取得失敗。ページ数が上限（50）を超えても取得失敗', () => {
    const two = createObserveStubPages({
      'graphql-base-checks': [
        { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(1, 'lint', 'COMPLETED', 'SUCCESS', gha)], next: 'CUR1' } }) },
        { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(2, 'audit', 'COMPLETED', 'FAILURE', gha)] } }) },
      ],
    })
    const p = envelope(bc(two, ['lint', 'audit']))
    assert.deepEqual([p.err, p.verdict], [0, [1, 3]])
    const calls = two.calls()
    assert.equal(calls.length, 2)
    assert.ok(!calls[0].includes(' -f cc='))
    assert.match(calls[1], / -f cc=CUR1( |$)/)
    const moved = createObserveStubPages({
      'graphql-base-checks': [
        { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [], next: 'CUR1' } }) },
        { out: baseChecksResponse({ oid: OTHER_OID, contexts: { nodes: [] } }) },
      ],
    })
    assert.deepEqual([envelope(bc(moved, ['lint'])).err, envelope(bc(moved, ['lint'])).verdict], [1, [0]])
    const endless = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [], next: 'CUR' } }) } })
    const q = envelope(bc(endless, ['lint']))
    assert.deepEqual([q.err, q.verdict], [1, [0]])
    assert.equal(callsOf(endless, 'graphql-base-checks'), 50, '50 ページ目までで打ち切る')
  })

  t('base-checks: --check の誤りは exit 2 で gh を呼ばない（0 個・21 個・重複・形の不正・改行・他のモードでの指定・--base なし・--wait）', () => {
    const stub = createObserveStubPages({ 'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID }) } })
    const many = Array.from({ length: 21 }, (_, i) => `c${i}`)
    const bad = [
      { name: '0 個', argv: ['--pr', '7', '--base', 'main'] },
      { name: '21 個', argv: ['--pr', '7', '--base', 'main', ...many.flatMap((n) => ['--check', n])] },
      { name: '重複', argv: ['--pr', '7', '--base', 'main', '--check', 'a', '--check', 'a'] },
      { name: '先頭が記号', argv: ['--pr', '7', '--base', 'main', '--check', '-lint'] },
      { name: '101 文字', argv: ['--pr', '7', '--base', 'main', '--check', 'a'.repeat(101)] },
      { name: '空', argv: ['--pr', '7', '--base', 'main', '--check', ''] },
      { name: '許可外の文字（; と $）', argv: ['--pr', '7', '--base', 'main', '--check', 'a;b'] },
      { name: '許可外の文字（$）', argv: ['--pr', '7', '--base', 'main', '--check', 'a$b'] },
      { name: '引用符', argv: ['--pr', '7', '--base', 'main', '--check', "a'b"] },
      { name: '途中の改行', argv: ['--pr', '7', '--base', 'main', '--check', 'a\nb'] },
      { name: '末尾の改行', argv: ['--pr', '7', '--base', 'main', '--check', 'a\n'] },
      { name: '先頭の改行', argv: ['--pr', '7', '--base', 'main', '--check', '\na'] },
      { name: '日本語', argv: ['--pr', '7', '--base', 'main', '--check', '日本語'] },
      { name: 'バッククォート', argv: ['--pr', '7', '--base', 'main', '--check', 'a`b'] },
      { name: 'バックスラッシュ', argv: ['--pr', '7', '--base', 'main', '--check', 'a\\b'] },
      { name: 'CR', argv: ['--pr', '7', '--base', 'main', '--check', 'a\rb'] },
      { name: 'TAB', argv: ['--pr', '7', '--base', 'main', '--check', 'a\tb'] },
      { name: '感嘆符', argv: ['--pr', '7', '--base', 'main', '--check', 'a!b'] },
      { name: '二重引用符', argv: ['--pr', '7', '--base', 'main', '--check', 'a"b'] },
      { name: '--base なし', argv: ['--pr', '7', '--check', 'a'] },
      { name: '--wait', argv: ['--pr', '7', '--base', 'main', '--check', 'a', '--wait', '--attempt', '1'] },
    ]
    for (const { name, argv } of bad) {
      const r = spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', 'base-checks', ...argv], { encoding: 'utf8', env: stub.env() })
      assert.equal(r.status, 2, `${name}: exit ${r.status} / ${r.stdout}`)
      assert.equal(r.stdout, '', name)
    }
    for (const mode of ['failed-checks', 'pr', 'checks', 'threads', 'optin-record']) {
      const r = spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', mode, '--pr', '7', '--base', 'main', '--branch', 'feat/x', '--issue', '3', '--check', 'a'], { encoding: 'utf8', env: stub.env() })
      assert.equal(r.status, 2, `${mode} は --check を取らない`)
    }
    assert.equal(stub.calls().length, 0, '検証に落ちたら gh を 1 回も呼ばない')
  })

  t('base-checks: 空白・# ・, ・() ・[] を含む名前も 1 つの引数として受け取り、payload の添字の順どおりに返す', () => {
    const names = ['Rust CI / clippy (ubuntu) [x]', 'build #2, a=b@c+d', 'a-b_c.d:e']
    const stub = createObserveStubPages({
      'graphql-base-checks': { out: baseChecksResponse({ oid: BASE_OID, contexts: { nodes: [ctxRun(1, names[0], 'COMPLETED', 'FAILURE', gha), ctxRun(2, names[1], 'COMPLETED', 'SUCCESS', gha)] } }) },
    })
    const p = envelope(bc(stub, names))
    assert.deepEqual(p.verdict, [3, 1, 0])
    assert.equal(p.inputSha256, inputSha256(baseInput({ names })))
    assert.doesNotMatch(JSON.stringify(p), /Rust|clippy/, 'payload に名前を入れない')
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
