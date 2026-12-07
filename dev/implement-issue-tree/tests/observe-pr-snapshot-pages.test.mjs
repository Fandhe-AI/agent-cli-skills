// observe-pr.sh の観測 1 回分の GraphQL（PrObserveSnapshot）の追いページ・接続ごとの取得・REST を呼ばないことを、偽 gh で実際に走らせて確かめる回帰テスト（Issue #1083）。
//
// 検証する契約:
//   - contexts・reviews・reviewThreads のどれかが 100 件を超えるときだけ、続きのある接続だけを after カーソルつきで取り直し、全ページを合算する
//   - 1 ページ目で head が変わった（ページ間で headRefOid が違う）・ページ数が上限を超える・2 ページ目が壊れているときは取得失敗（途中までの件数を採用しない）
//   - モードごとに要る接続だけを取る（checks = チェック、reviews = チェック + レビュー、threads = スレッド）。REST（check-runs・status・pulls/reviews）は呼ばない
//   - レビューの作者は GraphQL の Bot の login（slug か slug[bot]）で照合し、同名の User は数えない
// macOS（/bin/bash は 3.2）と Linux の両方で通る書き方だけを使う。利用できる bash をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, toolExists } from './lib/signed-output.mjs'
import { createObserveStubPages as createObserveStub, ctxRun, ctxStatus, snapshotResponse } from './lib/gh-observe-stub.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'observe-pr.sh')
const NONCE = 'k3x9a0b1c2d4e5f6g7h8i9j0k1l2'
const HEAD = 'a1'.repeat(20)
const OTHER = 'c3'.repeat(20)
const FAST = { OBSERVE_PR_POLLS: '1', OBSERVE_PR_SLEEP_SEC: '0' }

function exec(bash, stub, args, env = {}) {
  return spawnSync(bash, [SCRIPT, '--nonce', NONCE, ...args], { encoding: 'utf8', env: stub.env({ ...FAST, ...env }) })
}
function payload(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  return JSON.parse(r.stdout).payload
}
const snap = (over) => ({ out: snapshotResponse({ head: HEAD, ...over }) })
const succeeded = (from, n) => Array.from({ length: n }, (_, i) => ctxRun(from + i, `job-${from + i}`, 'COMPLETED', 'SUCCESS'))
const graphqlCalls = (stub) => stub.calls().filter((c) => c.startsWith('api graphql'))

for (const bash of availableBashes()) {
  const t = (name, fn) => test(`[${bash}] ${name}`, { skip: !toolExists('jq') }, fn)

  t('checks --until settled: contexts が 2 ページでも合算して分類する。2 ページ目は続きのある接続（チェック）だけを after カーソルつきで取る', () => {
    const stub = createObserveStub({
      'graphql-snapshot': [
        snap({ contexts: { nodes: [...succeeded(1, 100), ctxStatus('ci/a', 'SUCCESS')], next: 'C1' } }),
        snap({ contexts: { nodes: [...succeeded(101, 20), ctxRun(500, 'slow', 'IN_PROGRESS'), ctxStatus('ci/x', 'FAILURE')] } }),
      ],
    })
    const p = payload(exec(bash, stub, ['--mode', 'checks', '--pr', '12', '--until', 'settled']))
    assert.deepEqual({ e: p.err, r: p.checkRuns, s: p.statuses, pa: p.passed, pe: p.pending, f: p.failed, h: p.headSha }, { e: 0, r: 121, s: 2, pa: 121, pe: 1, f: 1, h: HEAD })
    const calls = graphqlCalls(stub)
    assert.equal(calls.length, 2)
    assert.ok(!calls[0].includes(' cc=') && calls[0].includes('withChecks=true') && calls[0].includes('withReviews=false') && calls[0].includes('withThreads=false'))
    assert.ok(calls[1].includes(' cc=C1') && calls[1].includes('withChecks=true'))
    assert.equal(stub.countOf('check-runs') + stub.countOf('status') + stub.countOf('prview'), 0, 'REST と gh pr view を呼ばない')
  })

  t('reviews: レビューと check-run がそれぞれ別のページに続くとき、続きのある接続だけを取り直して合算する', () => {
    const rv = (login, typename, state, oid = HEAD) => ({ author: { __typename: typename, login }, state, commit: { oid } })
    const stub = createObserveStub({
      'graphql-snapshot': [
        snap({ contexts: { nodes: [ctxRun(1, 'a', 'COMPLETED', 'SUCCESS', { databaseId: 9, slug: 'example-app' })], next: 'C1' }, reviews: { nodes: [rv('example-app', 'Bot', 'COMMENTED')], next: 'R1' } }),
        snap({ contexts: { nodes: [ctxRun(2, 'b', 'IN_PROGRESS', null, { databaseId: 9, slug: 'example-app' })] }, reviews: { nodes: [rv('example-app[bot]', 'Bot', 'APPROVED'), rv('example-app', 'User', 'APPROVED')], next: 'R2' } }),
        snap({ contexts: { nodes: [] }, reviews: { nodes: [rv('example-app', 'Bot', 'DISMISSED')] } }),
      ],
    })
    const p = payload(exec(bash, stub, ['--mode', 'reviews', '--pr', '12', '--slug', 'example-app']))
    assert.deepEqual(
      { e: p.err, rv: p.reviews, ap: p.approved, co: p.commented, di: p.dismissed, cr: p.checkRuns, ok: p.checkRunsPassed, run: p.checkRunsRunning },
      { e: 0, rv: 2, ap: 1, co: 1, di: 1, cr: 2, ok: 1, run: 1 },
    )
    const calls = graphqlCalls(stub)
    assert.equal(calls.length, 3)
    assert.ok(calls[0].includes('withChecks=true') && calls[0].includes('withReviews=true') && calls[0].includes('withThreads=false'))
    assert.ok(calls[1].includes(' cc=C1') && calls[1].includes(' rc=R1'))
    assert.ok(!calls[2].includes(' cc=') && calls[2].includes(' rc=R2') && calls[2].includes('withChecks=false'), '続きの無い接続は取り直さない')
  })

  t('threads: reviewThreads が複数ページでも未解決を合算する（チェック・レビューは取らない）', () => {
    const stub = createObserveStub({
      'graphql-snapshot': [
        snap({ threads: { nodes: [{ isResolved: false }, { isResolved: true }], next: 'T1' } }),
        snap({ threads: { nodes: [{ isResolved: false }] } }),
      ],
    })
    const p = payload(exec(bash, stub, ['--mode', 'threads', '--pr', '12']))
    assert.deepEqual({ e: p.err, t: p.threads, u: p.unresolved }, { e: 0, t: 3, u: 2 })
    const calls = graphqlCalls(stub)
    assert.ok(calls.every((c) => c.includes('withChecks=false') && c.includes('withReviews=false')))
    assert.ok(calls[1].includes(' tc=T1'))
  })

  t('取得失敗: 2 ページ目の head が変わった・壊れた・HTTP エラーのとき、途中までの件数を採用せず err:1', () => {
    const first = snap({ contexts: { nodes: succeeded(1, 3), next: 'C1' } })
    const bads = [
      snap({ head: OTHER, commitOid: OTHER, contexts: { nodes: succeeded(4, 1) } }),
      { out: snapshotResponse({ head: HEAD, commitOid: OTHER }) },
      { out: '{"errors":[{"message":"x"}],"data":null}' },
      { out: 'not json' },
      { out: '{"message":"Bad Gateway"}', exit: 1 },
    ]
    for (const second of bads) {
      const stub = createObserveStub({ 'graphql-snapshot': [first, second] })
      const p = payload(exec(bash, stub, ['--mode', 'checks', '--pr', '12', '--until', 'settled']))
      assert.deepEqual({ e: p.err, o: p.outcome, t: p.total, h: p.headSha }, { e: 1, o: 'error', t: 0, h: '' }, JSON.stringify(second).slice(0, 80))
    }
  })

  t('取得失敗: ページ数が 50 を超える（続きが終わらない）ときは切り詰めて数えず err:1', () => {
    const stub = createObserveStub({ 'graphql-snapshot': snap({ contexts: { nodes: succeeded(1, 1), next: 'FOREVER' } }) })
    const r = exec(bash, stub, ['--mode', 'checks', '--pr', '12', '--until', 'settled'])
    const p = payload(r)
    assert.deepEqual({ e: p.err, o: p.outcome, t: p.total }, { e: 1, o: 'error', t: 0 })
    assert.equal(stub.countOf('graphql-snapshot'), 50)
    assert.match(r.stderr, /ページ数が多すぎる/)
  })

  t('required: チェック名は GraphQL の rollup（check-run の名前と commit status の context）で照合し、rules/branches だけが REST', () => {
    const rules = { out: JSON.stringify([[{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build' }, { context: 'ci/x' }, { context: 'missing' }] } }]]) }
    const stub = createObserveStub({
      rules,
      'graphql-snapshot': snap({ contexts: { nodes: [ctxRun(1, 'build', 'COMPLETED', 'SUCCESS'), ctxStatus('ci/x', 'SUCCESS')] } }),
    })
    const p = payload(exec(bash, stub, ['--mode', 'required', '--pr', '12', '--base', 'main']))
    assert.deepEqual({ e: p.err, m: p.missing, t: p.requiredTotal, h: p.headSha }, { e: 0, m: 1, t: 3, h: HEAD })
    assert.equal(stub.countOf('rules'), 1)
    assert.equal(stub.countOf('check-runs') + stub.countOf('statuses') + stub.countOf('prview'), 0)
  })
}
