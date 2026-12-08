// scripts/merge-gate.sh（merge-exec の G0 とマージ直前の再検証）を、偽 gh（tests/lib/gh-observe-stub.mjs）を PATH の先頭に置いて
// 実際に実行する回帰テスト（Issue #603 第 6 弾）。プロンプトに書いていた gh / jq の検証手順が、スクリプトに移っても同じ意味を保ち、
// かつ危険側（bypass・未束縛・取得失敗・ページ不完全・enforcement が active でない・expect-sha の不一致）を合格に倒さないことを固定する。
//
// 検証する契約:
//   - 出力は 1 行の封筒で、payload は整数と固定語彙・40 桁 16 進だけ（ruleset 名・context 名・App 名などの外部由来の文字列を含めない）
//   - 判定の語彙は merge-exec の reason と同じ。段階の順序（view → g0 → checks → threads → mergeable → external）で最初に落ちた段階で止まり、
//     後続の gh は呼ばない
//   - 取得失敗・ページ不完全・出力サイズ超過・時間切れは、合格にも「0 件」にも畳み込まず fail-closed（err=1 の判定語）
//   - すべての gh 呼び出しが対象リポジトリを明示する（-R / repos/<o>/<r>/…）。書き込み・マージ系の呼び出しは無い
//   - 引数はシェルに再評価されない（不正な形式は exit 2 で封筒を出さない）
//
// 判定の表（JSON → 判定語）は merge-gate-unit.test.mjs。ここは gh を差し替えたスクリプト全体の代表。
// macOS（BSD userland・/bin/bash は 3.2）と Linux の両方で通る書き方だけを使う。利用できる bash をすべて回し、独立したケースは同時に走らせる。
import { describe, it, test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, expectedSha256, inputSha256, toolExists } from './lib/signed-output.mjs'
import { createObserveStubPages as createObserveStub, ctxRun, ctxStatus, snapshotResponse } from './lib/gh-observe-stub.mjs'
import { readFileSync } from 'node:fs'
import { hangSeconds, spawnAsync } from './lib/run-async.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'merge-gate.sh')
const NONCE = 'k3x9a0b1c2d4e5f6g7h8i9j0k1l2'
const HEAD = 'a1'.repeat(20)
const REPO = 'o/r'
const EXAMPLE_APP = 1234
const CI_APP = 15368
const EXTERNAL = [{ app: 'example-app', contexts: ['Example Review'] }]
const SECRET = 'SECRET-CONTEXT-NAME'
const jqAvailable = toolExists('jq')

const J = JSON.stringify
const ok = (x) => ({ out: typeof x === 'string' ? x : J(x) })
const rsc = (...e) => ({ type: 'required_status_checks', ruleset_id: 11, ruleset_source_type: 'Repository', parameters: { required_status_checks: e } })
const prRule = (v = true) => ({ type: 'pull_request', ruleset_id: 11, ruleset_source_type: 'Repository', parameters: { required_review_thread_resolution: v } })
const run = (name, app, conclusion = 'success') => ({ name, app: { id: app, slug: app === EXAMPLE_APP ? 'example-app' : 'github-actions' }, conclusion })
const threadsPage = (nodes, hasNextPage = false, endCursor = null) => ({ data: { repository: { pullRequest: { reviewThreads: { nodes, pageInfo: { hasNextPage, endCursor } } } } } })

// 全段階を合格する構成（外部チェックは example-app 1 件。example-app も他の App と同じく check-run の合格だけで通る）。ケースごとに必要な経路だけを書き換える
function happy() {
  return {
    prview: ok({ state: 'OPEN', headRefOid: HEAD, mergeable: 'MERGEABLE', baseRefName: 'main', isDraft: false }),
    rules: ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }), prRule(true)]]),
    'rulesets-11': ok({ enforcement: 'active', bypass_actors: [] }),
    'apps-example-app': ok({ id: EXAMPLE_APP }),
    'check-runs': ok([{ check_runs: [run('ci', CI_APP), run('Example Review', EXAMPLE_APP)] }]),
    statuses: ok([[]]),
    prchecks: ok([{ state: 'SUCCESS' }, { state: 'NEUTRAL' }]),
    graphql: ok(threadsPage([{ isResolved: true }])),
  }
}

const inputOf = (f) => ['merge-gate', f.pr ?? '5', f.repo ?? REPO, f.base ?? 'main', f.expect ?? '', f.external ?? ''].join('\n')
const externalArg = J(EXTERNAL)

async function execute(bash, routes, { args, env = {}, external = true } = {}) {
  const stub = createObserveStub(routes)
  const argv = args ?? ['--pr', '5', '--base', 'main', '--repo', REPO, ...(external ? ['--external', externalArg] : [])]
  const r = await spawnAsync(bash, [SCRIPT, '--nonce', NONCE, ...argv], { env: stub.env(env) })
  return { r, stub }
}
function payloadOf(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.match(r.stdout, /^[^\n]+\n$/, '標準出力は 1 行（末尾の改行 1 つ）')
  const e = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(e).sort(), ['nonce', 'payload', 'sha256'])
  assert.equal(e.nonce, NONCE)
  assert.equal(e.sha256, expectedSha256(NONCE, e.payload), 'sha256 は nonce + 改行 + payload の正規形')
  return e.payload
}
const verdictOf = (p) => `${p.verdict}/${p.stage}/${p.detail}/${p.err}`

for (const bash of availableBashes()) {
  // スクリプト全体の実行は 1 ケース 0.3〜0.6 秒かかるため、独立したケースは同時に走らせる（検査の中身は変えない）
  describe(`[${bash}]`, { concurrency: 8 }, () => {
  const t = (name, fn) => it(name, { skip: !jqAvailable }, fn)

  t('全段階を合格する構成: verdict ok・stage done・HEAD sha を返し、入力の束縛 inputSha256 がホストの再計算と一致する', async () => {
    const { r } = await execute(bash, happy())
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.mode, 'merge-gate')
    assert.equal(p.headSha, HEAD)
    assert.equal(p.inputSha256, inputSha256(inputOf({ external: externalArg })))
    assert.deepEqual([p.checks, p.notGreen, p.unresolved, p.clientOnly, p.unbound, p.unissued, p.requiredTotal], [2, 0, 0, 0, 0, 0, 2])
  })

  t('外部チェックなしの構成（--external なし）も ok で、inputSha256 は external が空の入力になる', async () => {
    const { r, stub } = await execute(bash, happy(), { external: false })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(inputOf({})))
    assert.equal(stub.countOf('apps-example-app'), 0)
    assert.equal(stub.countOf('reviews'), 0)
    assert.equal(stub.countOf('graphql-snapshot'), 1, '外部チェックなしなら、スナップショットは g0 の 1 回だけ')
  })

  // ---- check-runs・statuses・reviews は GraphQL のスナップショットから取る（Issue #1084）----
  const snap = ({ head = HEAD, runs = [], sts = [], next, reviews, commitOid, errors } = {}) => snapshotResponse({
    head, commitOid, errors, contexts: { nodes: [...runs, ...sts], next }, ...(reviews ? { reviews: { nodes: reviews } } : {}),
  })
  const bot = (login, state = 'COMMENTED', oid = HEAD, type = 'Bot') => ({ author: { __typename: type, login }, state, commit: { oid } })
  const gRuns = [ctxRun(1, 'ci', 'COMPLETED', 'SUCCESS', { databaseId: CI_APP, slug: 'github-actions' }), ctxRun(2, 'Example Review', 'COMPLETED', 'SUCCESS', { databaseId: EXAMPLE_APP, slug: 'example-app' })]
  const withSnap = (...pages) => {
    const r = happy()
    r['graphql-snapshot'] = pages.map((x) => ok(x))
    return r
  }

  t('REST の check-runs・statuses・reviews は呼ばない。スナップショットは g0 と external の 2 回で、--cache を使わない', async () => {
    const { r, stub } = await execute(bash, happy())
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    for (const k of ['check-runs', 'statuses', 'reviews']) assert.equal(stub.countOf(k), 0, `${k} は REST で呼ばない`)
    assert.equal(stub.countOf('graphql-snapshot'), 2)
    assert.ok(stub.calls().every((c) => !c.includes('--cache')), 'ゲートは gh のディスクキャッシュを使わない')
    const src = readFileSync(SCRIPT, 'utf8')
    assert.ok(!/--cache/.test(src.replace(/^\s*#.*$/gm, '')), 'merge-gate.sh のコードに --cache を書かない')
    const n = stub.calls().filter((c) => c.includes('PrObserveSnapshot'))
    assert.ok(n[0].includes('withChecks=true') && n[0].includes('withReviews=false'), n[0])
    assert.ok(n[1].includes('withChecks=true') && n[1].includes('withReviews=true'), 'external は example-app だけでも check-runs と reviews の両方を取る')
  })

  const exampleAppReview = [bot('example-app', 'APPROVED')]
  const snapCases = [
    ['g0: スナップショットの head が view の HEAD と違えば head-moved（g0・head-changed）', () => withSnap(snap({ head: 'b'.repeat(40), runs: gRuns })), 'head-moved/g0/head-changed/0', ['prchecks']],
    ['external: スナップショットの head が view の HEAD と違えば head-moved（external・head-changed）', () => withSnap(snap({ runs: gRuns }), snap({ head: 'b'.repeat(40), reviews: exampleAppReview })), 'head-moved/external/head-changed/0'],
    ['g0: errors を含む応答は取得失敗（client-only-fetch・err=1）', () => withSnap(snap({ runs: gRuns, errors: [{ message: 'x' }] })), 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: 最新コミットの oid が headRefOid と違う応答は取得失敗', () => withSnap(snap({ runs: gRuns, commitOid: 'c'.repeat(40) })), 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: 2 ページ目の取得失敗は合格にしない', () => { const r = withSnap(snap({ runs: gRuns, next: 'c1' })); r['graphql-snapshot'] = [ok(snap({ runs: gRuns, next: 'c1' })), { out: '', exit: 1 }]; return r }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: ページ間で head が変わったら取得失敗', () => withSnap(snap({ runs: gRuns, next: 'c1' }), snap({ head: 'b'.repeat(40), runs: [] })), 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: hasNextPage が true なのに endCursor が無ければ打ち切らず取得失敗', () => withSnap(snapshotResponse({ head: HEAD, contexts: { nodes: gRuns }, rollup: undefined }).replace('"hasNextPage":false,"endCursor":null', '"hasNextPage":true,"endCursor":null')), 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: 100 件を超える contexts の 2 ページ目にある required に無い check-run も client-only として数える', () => withSnap(snap({ runs: gRuns, next: 'c1' }), snap({ runs: [ctxRun(3, 'extra', 'COMPLETED', 'SUCCESS', { databaseId: 7, slug: 'x' })] })), 'server-enforcement-missing/g0/client-only/0', ['prchecks']],
    ['g0: 2 ページ目の StatusContext（required に無い）も client-only として数える', () => withSnap(snap({ runs: gRuns, next: 'c1' }), snap({ sts: [ctxStatus('legacy-ci', 'SUCCESS')] })), 'server-enforcement-missing/g0/client-only/0'],
    ['g0: checkSuite.app が null の check-run は発行元を確認できず unissued（fail-closed。合格に倒さない）', () => withSnap(snap({ runs: [ctxRun(1, 'ci', 'COMPLETED', 'SUCCESS', null), gRuns[1]] })), 'checks-not-green/g0/unissued/0', ['prchecks']],
    ['external: check-run が 0 件のとき、作者が User の同名（login が example-app）の APPROVED は数えない', () => withSnap(snap({ runs: gRuns }), snap({ reviews: [bot('example-app', 'APPROVED', HEAD, 'User')] })), 'external-review-missing/external/external-review/0'],
    ['external: check-run が 0 件のとき、別 HEAD への APPROVED は数えない', () => withSnap(snap({ runs: gRuns }), snap({ reviews: [bot('example-app', 'APPROVED', 'b'.repeat(40))] })), 'external-review-missing/external/external-review/0'],
    ['external: check-run が 0 件のとき、APPROVED に CHANGES_REQUESTED が併存すれば合格にしない（state は生のまま判定に渡す）', () => withSnap(snap({ runs: gRuns }), snap({ reviews: [bot('example-app', 'APPROVED'), bot('example-app', 'CHANGES_REQUESTED')] })), 'external-review-missing/external/external-review/0'],
    ['external: check-run が全件合格でも、同じ App の bot が HEAD に CHANGES_REQUESTED を付けていれば external-review-missing', () => withSnap(snap({ runs: gRuns }), snap({ runs: gRuns, reviews: [bot('example-app', 'CHANGES_REQUESTED')] })), 'external-review-missing/external/external-review/0'],
    ['external: check-run が全件合格なら、別 HEAD への CHANGES_REQUESTED だけでは止めない', () => withSnap(snap({ runs: gRuns }), snap({ runs: gRuns, reviews: [bot('example-app', 'CHANGES_REQUESTED', 'b'.repeat(40))] })), 'ok/done/ok/0'],
    ['external: スナップショットの取得失敗は external-review-missing（err=1）', () => { const r = happy(); r['graphql-snapshot'] = [ok(snap({ runs: gRuns })), { out: '', exit: 1 }]; return r }, 'external-review-missing/external/external-fetch/1'],
    ['external: errors を含む応答は取得失敗', () => withSnap(snap({ runs: gRuns }), snap({ reviews: exampleAppReview, errors: [{ message: 'x' }] })), 'external-review-missing/external/external-fetch/1'],
  ]
  for (const [name, build, expected, notCalled = []] of snapCases) {
    t(name, async () => {
      const { r, stub } = await execute(bash, build())
      const p = payloadOf(r)
      assert.equal(verdictOf(p), expected)
      for (const k of notCalled) assert.equal(stub.countOf(k), 0, `${k} は呼ばれないはず`)
    })
  }

  t('スナップショット経由でも合格できる: 2 ページ目にも required の check-run があり、external は example-app の check-run の合格で通る', async () => {
    const { r } = await execute(bash, withSnap(snap({ runs: [gRuns[0]], next: 'c1' }), snap({ runs: [gRuns[1]] }), snap({ runs: gRuns, reviews: [] })))
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  t('gh の呼び出しはすべて対象リポジトリを明示し（-R / repos/<o>/<r>/…）、書き込み・マージ系を含まない。--repo なしは {owner}/{repo} を使う', async () => {
    const { r, stub } = await execute(bash, happy())
    payloadOf(r)
    const calls = stub.calls()
    assert.ok(calls.length >= 8, calls.join('\n'))
    for (const c of calls) {
      assert.ok(/ -R o\/r |repos\/o\/r\/|^api apps\/example-app $|-F owner=o -F name=r /.test(`${c} `), `リポジトリを明示していない gh 呼び出し: ${c}`)
      assert.ok(!/(^| )(-X|--method|--input|merge|close|approve|--field|--raw-field)( |$)/.test(c), `書き込み・マージ系の呼び出し: ${c}`)
    }
    const noRepo = await execute(bash, happy(), { args: ['--pr', '5', '--base', 'main'], external: false })
    assert.equal(verdictOf(payloadOf(noRepo.r)), 'ok/done/ok/0')
    for (const c of noRepo.stub.calls()) assert.ok(/repos\/\{owner\}\/\{repo\}\/|^pr (view|checks) 5 |-F owner=\{owner\} -F name=\{repo\} /.test(c), c)
  })

  t('payload に ruleset 名・context 名・App 名などの外部由来の文字列は入らない（値は整数と固定語彙・40 桁 16 進だけ）', async () => {
    const routes = happy()
    routes.rules = ok([[rsc({ context: SECRET, integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }), prRule(true)]])
    routes['check-runs'] = ok([{ check_runs: [run(SECRET, CI_APP), run('Example Review', EXAMPLE_APP), run('client-only-' + SECRET, 9)] }])
    const { r } = await execute(bash, routes)
    assert.ok(!r.stdout.includes(SECRET), '外部由来の文字列が標準出力に出ている')
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'server-enforcement-missing/g0/client-only/0')
    for (const [k, v] of Object.entries(p)) {
      assert.ok(Number.isInteger(v) || /^[a-z0-9-]*$/.test(v) || /^[0-9a-f]{40}$/.test(v) || (k === 'inputSha256' && /^[0-9a-f]{64}$/.test(v)), `${k}: ${v}`)
    }
  })

  // [名前, routes の書き換え, 期待 verdict/stage/detail/err, 呼ばれないはずの経路]
  const cases = [
    ['view: gh pr view の失敗は head-moved（err=1）', (r) => { r.prview = { out: '{"message":"x"}', exit: 1 } }, 'head-moved/view/view-fetch/1'],
    ['view: HEAD sha が 40 桁 16 進でなければ head-moved', (r) => { r.prview = ok({ state: 'OPEN', headRefOid: 'zz', mergeable: 'MERGEABLE', baseRefName: 'main', isDraft: false }) }, 'head-moved/view/view-format/1'],
    ['view: 型が違う応答は head-moved', (r) => { r.prview = ok({ state: 1, headRefOid: HEAD }) }, 'head-moved/view/view-format/1'],
    ['view: CLOSED は pr-closed', (r) => { r.prview = ok({ state: 'CLOSED', headRefOid: HEAD, mergeable: 'MERGEABLE', baseRefName: 'main', isDraft: false }) }, 'pr-closed/view/state/0'],
    ['view: MERGED（手順 1 の後に起きた競合）は head-moved', (r) => { r.prview = ok({ state: 'MERGED', headRefOid: HEAD, mergeable: 'UNKNOWN', baseRefName: 'main', isDraft: false }) }, 'head-moved/view/state/0'],
    ['view: base の不一致は wrong-target', (r) => { r.prview = ok({ state: 'OPEN', headRefOid: HEAD, mergeable: 'MERGEABLE', baseRefName: 'develop', isDraft: false }) }, 'wrong-target/view/base/0'],
    ['view: draft は wrong-target', (r) => { r.prview = ok({ state: 'OPEN', headRefOid: HEAD, mergeable: 'MERGEABLE', baseRefName: 'main', isDraft: true }) }, 'wrong-target/view/draft/0'],
    ['view: isDraft が欠落していても draft として止める（fail-closed）', (r) => { r.prview = ok({ state: 'OPEN', headRefOid: HEAD, mergeable: 'MERGEABLE', baseRefName: 'main' }) }, 'wrong-target/view/draft/0'],
    ['g0: rules/branches の取得失敗は classic-unsupported（err=1）', (r) => { r.rules = { out: '{"message":"Not Found"}', exit: 1 } }, 'classic-unsupported/g0/rules-fetch/1'],
    ['g0: ページ途中の失敗（先頭ページは完全な構成でも exit 非 0）は合格にしない', (r) => { r.rules = { out: J([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }), prRule(true)]]), exit: 1 } }, 'classic-unsupported/g0/rules-fetch/1'],
    ['g0: 本文が配列でない（HTTP エラー本文が exit 0 で出た）は判定不能', (r) => { r.rules = ok('{"message":"Not Found","status":"404"}') }, 'classic-unsupported/g0/rules-fetch/1'],
    ['g0: required status checks が 0 件（classic のみ）は classic-unsupported', (r) => { r.rules = ok([[prRule(true)]]) }, 'classic-unsupported/g0/no-required-checks/0'],
    ['g0: ルールが 0 件（保護なし）は classic-unsupported', (r) => { r.rules = ok([[]]) }, 'classic-unsupported/g0/no-required-checks/0'],
    ['g0: Organization 継承 ruleset は server-enforcement-missing', (r) => { r.rules = ok([[{ ...rsc({ context: 'ci', integration_id: CI_APP }), ruleset_source_type: 'Organization' }, prRule(true)]]) }, 'server-enforcement-missing/g0/source/0', ['rulesets-11']],
    ['g0: ruleset_id が数値でないルールは server-enforcement-missing', (r) => { r.rules = ok([[{ ...rsc({ context: 'ci', integration_id: CI_APP }), ruleset_id: 'x' }, prRule(true)]]) }, 'server-enforcement-missing/g0/source/0', ['rulesets-11']],
    ['g0: ruleset の取得失敗は server-enforcement-missing（err=1）', (r) => { r['rulesets-11'] = { out: '{"message":"Not Found"}', exit: 1 } }, 'server-enforcement-missing/g0/ruleset-fetch/1'],
    ['g0: bypass_actors が空でない ruleset は server-enforcement-missing', (r) => { r['rulesets-11'] = ok({ enforcement: 'active', bypass_actors: [{ actor_id: 5, actor_type: 'Team', bypass_mode: 'always' }] }) }, 'server-enforcement-missing/g0/bypass/0', ['graphql', 'prchecks']],
    ['g0: bypass_actors が null（取得できていない）は server-enforcement-missing', (r) => { r['rulesets-11'] = ok({ enforcement: 'active', bypass_actors: null }) }, 'server-enforcement-missing/g0/bypass/0'],
    ['g0: enforcement が active でない ruleset（evaluate）は server-enforcement-missing', (r) => { r['rulesets-11'] = ok({ enforcement: 'evaluate', bypass_actors: [] }) }, 'server-enforcement-missing/g0/bypass/0'],
    ['g0: enforcement が disabled の ruleset は server-enforcement-missing', (r) => { r['rulesets-11'] = ok({ enforcement: 'disabled', bypass_actors: [] }) }, 'server-enforcement-missing/g0/bypass/0'],
    ['g0: レビュースレッド解消が強制されていなければ server-enforcement-missing', (r) => { r.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }), prRule(false)]]) }, 'server-enforcement-missing/g0/thread-resolution/0', ['graphql']],
    ['g0: 外部チェックの宣言 context が required に無ければ server-enforcement-missing', (r) => { r.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Other', integration_id: EXAMPLE_APP }), prRule(true)]]) }, 'server-enforcement-missing/g0/external-binding/0'],
    ['g0: 外部チェックの context は一致しても integration_id が別 App なら server-enforcement-missing', (r) => { r.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: 999 }), prRule(true)]]) }, 'server-enforcement-missing/g0/external-binding/0'],
    ['g0: App ID が取れなければ server-enforcement-missing（err=1）', (r) => { r['apps-example-app'] = { out: '{"message":"Not Found"}', exit: 1 } }, 'server-enforcement-missing/g0/external-binding/1'],
    ['g0: App ID が数値でなければ server-enforcement-missing（err=1）', (r) => { r['apps-example-app'] = ok({ id: 'abc' }) }, 'server-enforcement-missing/g0/external-binding/1'],
    ['g0: required に無い check-run（client-only）があれば server-enforcement-missing', (r) => { r['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), run('Example Review', EXAMPLE_APP), run('extra', 7)] }]) }, 'server-enforcement-missing/g0/client-only/0', ['prchecks']],
    ['g0: required に無い commit status の context があれば server-enforcement-missing', (r) => { r.statuses = ok([[{ context: 'legacy-ci', state: 'success' }]]) }, 'server-enforcement-missing/g0/client-only/0'],
    ['g0: check-runs の取得失敗は server-enforcement-missing（err=1）', (r) => { r['check-runs'] = { out: J([{ check_runs: [run('ci', CI_APP)] }]), exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: statuses の取得失敗は server-enforcement-missing（err=1）', (r) => { r.statuses = { out: '[]', exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['g0: integration_id が null の required check は issuer-unbound', (r) => { r.rules = ok([[rsc({ context: 'ci', integration_id: null }, { context: 'Example Review', integration_id: EXAMPLE_APP }), prRule(true)]]) }, 'issuer-unbound/g0/unbound/0'],
    ['g0: 同名の commit status では発行元束縛を満たさない（未束縛の required は issuer-unbound）', (r) => { r.rules = ok([[rsc({ context: 'ci', integration_id: null }), prRule(true)]]); r.statuses = ok([[{ context: 'ci', state: 'success' }]]); r['check-runs'] = ok([{ check_runs: [] }]) }, 'issuer-unbound/g0/unbound/0', ['prchecks'], false],
    ['g0: 束縛済み App の check-run が未発行（別 App が同名で発行）は一過性の checks-not-green', (r) => { r['check-runs'] = ok([{ check_runs: [run('ci', 99), run('Example Review', EXAMPLE_APP)] }]) }, 'checks-not-green/g0/unissued/0', ['prchecks']],
    ['checks: 終了コード 8（pending あり）で出力も PENDING なら、解析結果の checks-not-green（一過性 = err 0）', (r) => { r.prchecks = { out: J([{ state: 'SUCCESS' }, { state: 'PENDING' }]), exit: 8 } }, 'checks-not-green/checks/checks-not-green/0'],
    ['checks: 終了コード 8 は出力が全件 green に読めても合格にしない（checks-pending・err 0）', (r) => { r.prchecks = { out: J([{ state: 'SUCCESS' }]), exit: 8 } }, 'checks-not-green/checks/checks-pending/0'],
    ['checks: 終了コード 8 でも出力が解析できなければ取得失敗（err 1）', (r) => { r.prchecks = { out: J({ state: 'SUCCESS' }), exit: 8 } }, 'checks-not-green/checks/checks-fetch/1'],
    ['checks: 終了コード 0 でも state が文字列でない（出力は読めるが解析できない）なら取得失敗（err 1）', (r) => { r.prchecks = ok([{ state: 1 }]) }, 'checks-not-green/checks/checks-fetch/1'],
    ['checks: 終了コード 8 でも state が文字列でないなら取得失敗（err 1）', (r) => { r.prchecks = { out: J([{ state: 1 }]), exit: 8 } }, 'checks-not-green/checks/checks-fetch/1'],
    ['checks: 終了コード 8 で出力なしは取得失敗（err 1）', (r) => { r.prchecks = { out: '', exit: 8 } }, 'checks-not-green/checks/checks-fetch/1'],
    ['checks: 8 以外の非 0 終了（1）は出力が PENDING でも取得失敗（err 1）', (r) => { r.prchecks = { out: J([{ state: 'PENDING' }]), exit: 1 } }, 'checks-not-green/checks/checks-fetch/1'],
    ['checks: 8 以外の非 0 終了（4）は出力が全件 green でも合格にしない（取得失敗 err 1）', (r) => { r.prchecks = { out: J([{ state: 'SUCCESS' }]), exit: 4 } }, 'checks-not-green/checks/checks-fetch/1'],
    ['g0: required status checks のエントリが集計後 0 件なら classic-unsupported（no-required-checks）', (r) => { r.rules = ok([[rsc(), prRule(true)]]) }, 'classic-unsupported/g0/no-required-checks/0', ['check-runs', 'prchecks']],
    ['checks: 成功終了でも PENDING が混じれば checks-not-green', (r) => { r.prchecks = ok([{ state: 'SUCCESS' }, { state: 'PENDING' }]) }, 'checks-not-green/checks/checks-not-green/0'],
    ['checks: FAILURE / CANCELLED は checks-not-green', (r) => { r.prchecks = ok([{ state: 'FAILURE' }, { state: 'CANCELLED' }]) }, 'checks-not-green/checks/checks-not-green/0'],
    ['checks: 総数 0 件は green の証拠にならず checks-not-green', (r) => { r.prchecks = ok([]) }, 'checks-not-green/checks/checks-total-zero/0'],
    ['checks: 形が違う応答は checks-not-green', (r) => { r.prchecks = ok({ state: 'SUCCESS' }) }, 'checks-not-green/checks/checks-fetch/1'],
    ['threads: 未解決が 1 件でもあれば unresolved-threads', (r) => { r.graphql = ok(threadsPage([{ isResolved: true }, { isResolved: false }])) }, 'unresolved-threads/threads/unresolved/0', ['reviews']],
    ['threads: 取得失敗は head-moved（err=1）', (r) => { r.graphql = { out: '{"errors":[{"message":"x"}]}', exit: 1 } }, 'head-moved/threads/threads-fetch/1'],
    ['threads: GraphQL のエラー本文（exit 0）は判定不能 = head-moved（err=1）', (r) => { r.graphql = ok({ errors: [{ message: 'rate limited' }] }) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: hasNextPage が true なのに endCursor が無ければ打ち切らず head-moved（err=1）', (r) => { r.graphql = ok(threadsPage([{ isResolved: true }], true, null)) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: 2 ページ目の未解決も数える', (r) => { r.graphql = [ok(threadsPage([{ isResolved: true }], true, 'c1')), ok(threadsPage([{ isResolved: false }], false, null))] }, 'unresolved-threads/threads/unresolved/0'],
    ['threads: 2 ページ目の取得失敗は合格にしない', (r) => { r.graphql = [ok(threadsPage([{ isResolved: true }], true, 'c1')), { out: '', exit: 1 }] }, 'head-moved/threads/threads-fetch/1'],
    ['threads: ノードが null なら判定不能 = head-moved（err=1）', (r) => { r.graphql = ok(threadsPage([null])) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: ノードが空 object（isResolved 欠落）なら head-moved（err=1）', (r) => { r.graphql = ok(threadsPage([{}])) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: isResolved が null なら head-moved（err=1）', (r) => { r.graphql = ok(threadsPage([{ isResolved: null }])) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: isResolved が文字列 "false" なら head-moved（err=1）', (r) => { r.graphql = ok(threadsPage([{ isResolved: 'false' }])) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: 正常な要素に壊れた要素が混ざれば合格にしない', (r) => { r.graphql = ok(threadsPage([{ isResolved: true }, { isResolved: null }])) }, 'head-moved/threads/threads-fetch/1'],
    ['threads: 2 ページ目の要素の形が壊れていれば合格にしない', (r) => { r.graphql = [ok(threadsPage([{ isResolved: true }], true, 'c1')), ok(threadsPage([{ isResolved: 'false' }], false, null))] }, 'head-moved/threads/threads-fetch/1'],
    ['mergeable: CONFLICTING は not-mergeable', (r) => { r.prview = ok({ state: 'OPEN', headRefOid: HEAD, mergeable: 'CONFLICTING', baseRefName: 'main', isDraft: false }) }, 'not-mergeable/mergeable/conflicting/0', ['reviews']],
    ['order: 未解決スレッドと CONFLICTING が両方あれば unresolved-threads が先', (r) => { r.prview = ok({ state: 'OPEN', headRefOid: HEAD, mergeable: 'CONFLICTING', baseRefName: 'main', isDraft: false }); r.graphql = ok(threadsPage([{ isResolved: false }])) }, 'unresolved-threads/threads/unresolved/0'],
    ['external: example-app も他の App と同じく check-run が不合格なら checks-not-green（レビューは見ない）', (r) => { r['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), run('Example Review', EXAMPLE_APP, 'failure')] }]) }, 'checks-not-green/external/external-checks/0'],
    ['external: example-app の check-run が 0 件なら COMMENTED のレビューだけでは通らない（APPROVED が要る）', (r) => { r['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), { name: 'Example Review', app: { id: EXAMPLE_APP, slug: 'other' }, conclusion: 'success' }] }]); r.reviews = ok([[{ user: { login: 'example-app[bot]' }, commit_id: HEAD, state: 'COMMENTED' }]]) }, 'external-review-missing/external/external-review/0'],
    ['external: example-app の check-run が 0 件で APPROVED に CHANGES_REQUESTED が併存すれば external-review-missing', (r) => { r['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), { name: 'Example Review', app: { id: EXAMPLE_APP, slug: 'other' }, conclusion: 'success' }] }]); r.reviews = ok([[{ user: { login: 'example-app[bot]' }, commit_id: HEAD, state: 'APPROVED' }, { user: { login: 'example-app[bot]' }, commit_id: HEAD, state: 'CHANGES_REQUESTED' }]]) }, 'external-review-missing/external/external-review/0'],
    ['external: レビューの取得失敗は external-review-missing（err=1）', (r) => { r.reviews = { out: '[]', exit: 1 } }, 'external-review-missing/external/external-fetch/1'],
  ]
  for (const [name, mutate, expected, notCalled = [], withExternal = true] of cases) {
    t(name, async () => {
      const routes = happy()
      mutate(routes)
      const { r, stub } = await execute(bash, routes, { external: withExternal })
      const p = payloadOf(r)
      assert.equal(verdictOf(p), expected)
      assert.notEqual(p.verdict, 'ok')
      for (const k of notCalled) assert.equal(stub.countOf(k), 0, `${k} は呼ばれないはず（最初に落ちた段階で止まる）`)
    })
  }

  t('external: example-app はレビューが 0 件でも check-run が合格なら通る（レビューの到着は待たない。他の App と同じ経路）', async () => {
    const r = happy()
    r.reviews = ok([[]])
    const { r: res, stub } = await execute(bash, r)
    assert.equal(verdictOf(payloadOf(res)), 'ok/done/ok/0')
    assert.equal(stub.countOf('reviews'), 0, 'REST の reviews は呼ばない')
  })

  t('external: 他の App（sonar）は check-run が不合格なら APPROVED レビューが併存しても checks-not-green、check-run 0 件なら APPROVED のみで合格', async () => {
    const external = [{ app: 'sonar', contexts: ['Sonar Gate'] }]
    const base = () => {
      const r = happy()
      r.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Sonar Gate', integration_id: 77 }), prRule(true)]])
      r['apps-sonar'] = ok({ id: 77 })
      r['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), { name: 'Sonar Gate', app: { id: 77, slug: 'sonar' }, conclusion: 'failure' }] }])
      r.reviews = ok([[{ user: { login: 'sonar[bot]' }, commit_id: HEAD, state: 'APPROVED' }]])
      return r
    }
    const args = ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', J(external)]
    const failing = await execute(bash, base(), { args })
    assert.equal(verdictOf(payloadOf(failing.r)), 'checks-not-green/external/external-checks/0')
    // check-run が 0 件の App はレビューで判定する（ただし required の束縛は check-run の無い App では満たせないため、このケースは別の経路: 宣言を持たない構成）
    const noRuns = base()
    noRuns['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), { name: 'Sonar Gate', app: { id: 77, slug: 'other' }, conclusion: 'success' }] }])
    const viaReview = await execute(bash, noRuns, { args })
    // slug が sonar の check-run が 0 件 → APPROVED のみ・他の state 0 件なので ok。ただし (v-b) は App ID 77 の発行を要求する（check-run の app.id は 77）
    assert.equal(verdictOf(payloadOf(viaReview.r)), 'ok/done/ok/0')
    noRuns.reviews = ok([[{ user: { login: 'sonar[bot]' }, commit_id: HEAD, state: 'APPROVED' }, { user: { login: 'sonar[bot]' }, commit_id: HEAD, state: 'COMMENTED' }]])
    const mixed = await execute(bash, noRuns, { args })
    assert.equal(verdictOf(payloadOf(mixed.r)), 'external-review-missing/external/external-review/0')
  })

  t('複数 App の宣言: App ごとに apps/<slug> を引き直して照合する（先行 App の ID を後続 App の context に流用しない。下流 Medium のレビュー指摘の回帰）', async () => {
    const external = [{ app: 'example-app', contexts: ['Example Review'] }, { app: 'sonar', contexts: ['Sonar Gate'] }]
    const args = ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', J(external)]
    const two = (sonarIntegration) => {
      const r = happy()
      r.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }, { context: 'Sonar Gate', integration_id: sonarIntegration }), prRule(true)]])
      r['apps-sonar'] = ok({ id: 77 })
      r['check-runs'] = ok([{ check_runs: [run('ci', CI_APP), run('Example Review', EXAMPLE_APP), { name: 'Sonar Gate', app: { id: sonarIntegration, slug: 'sonar' }, conclusion: 'success' }] }])
      return r
    }
    const good = await execute(bash, two(77), { args })
    assert.equal(verdictOf(payloadOf(good.r)), 'ok/done/ok/0')
    assert.equal(good.stub.countOf('apps-example-app'), 1)
    assert.equal(good.stub.countOf('apps-sonar'), 1)
    // Sonar Gate の required が先行 App（example-app）の ID に束縛されているだけでは、sonar の組としては不合格
    const mixed = await execute(bash, two(EXAMPLE_APP), { args })
    assert.equal(verdictOf(payloadOf(mixed.r)), 'server-enforcement-missing/g0/external-binding/0')
  })

  t('--expect-sha: 一致すれば ok、不一致は head-moved（以降の gh を呼ばない）。inputSha256 に期待 sha が入る', async () => {
    const good = await execute(bash, happy(), { args: ['--pr', '5', '--base', 'main', '--repo', REPO, '--expect-sha', HEAD, '--external', externalArg] })
    const gp = payloadOf(good.r)
    assert.equal(verdictOf(gp), 'ok/done/ok/0')
    assert.equal(gp.inputSha256, inputSha256(inputOf({ expect: HEAD, external: externalArg })))
    const bad = await execute(bash, happy(), { args: ['--pr', '5', '--base', 'main', '--repo', REPO, '--expect-sha', 'b'.repeat(40), '--external', externalArg] })
    assert.equal(verdictOf(payloadOf(bad.r)), 'head-moved/view/expect-sha/0')
    assert.equal(bad.stub.countOf('rules'), 0)
    assert.equal(payloadOf(bad.r).headSha, HEAD, '観測した HEAD は返す（ホストが申告と突き合わせる）')
  })

  t('出力サイズ上限を超える gh の出力は取得失敗（ページ不完全を合格に倒さない）', async () => {
    const routes = happy()
    const pad = Array.from({ length: 40 }, (_, i) => ({ ...prRule(true), padding: `x${i}`.repeat(10) }))
    routes.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }), ...pad]])
    const { r } = await execute(bash, routes, { env: { MERGE_GATE_MAX_OUT_BYTES: '1000' } })
    assert.equal(verdictOf(payloadOf(r)), 'classic-unsupported/g0/rules-fetch/1')
  })

  t('出力サイズ上限ちょうどを 1 バイト超える出力は、全体が正しい JSON として読めても取得失敗（上限判定を単独で固定する）', async () => {
    const view = J({ state: 'OPEN', headRefOid: HEAD, mergeable: 'MERGEABLE', baseRefName: 'main', isDraft: false })
    const padTo = (n) => view + ' '.repeat(n - Buffer.byteLength(view))
    const env = { MERGE_GATE_MAX_OUT_BYTES: '1000' }
    // gh は書き終えて正常終了するので SIGPIPE にならず、head -c が max+1 バイトで残すファイルのサイズだけが超過を示す
    const over = happy()
    over.prview = ok(padTo(1001))
    assert.doesNotThrow(() => JSON.parse(over.prview.out), '超過分は空白で、出力全体は正しい JSON')
    assert.equal(Buffer.byteLength(over.prview.out), 1001)
    const o = await execute(bash, over, { env })
    assert.equal(verdictOf(payloadOf(o.r)), 'head-moved/view/view-fetch/1')
    assert.equal(o.stub.countOf('rules'), 0)
    // 対照: ちょうど上限のバイト数なら view は通る（上限判定が > であること）
    const edge = happy()
    edge.prview = ok(padTo(1000))
    const e = await execute(bash, edge, { env })
    assert.notEqual(payloadOf(e.r).detail, 'view-fetch')
  })

  t('引数の誤りは exit 2 で封筒を出さない（nonce・PR・base・repo・expect-sha・external の形式）', async () => {
    const bads = [
      ['--nonce 空', ['--nonce', ''], null],
      ['PR が数字でない', ['--pr', '5;id', '--base', 'main'], null],
      ['base に ..', ['--pr', '5', '--base', 'a..b'], null],
      ['base が - 始まり', ['--pr', '5', '--base', '-x'], null],
      ['repo の形式', ['--pr', '5', '--base', 'main', '--repo', 'o/r;x'], null],
      ['expect-sha の桁数', ['--pr', '5', '--base', 'main', '--expect-sha', 'abc'], null],
      ['expect-sha の大文字', ['--pr', '5', '--base', 'main', '--expect-sha', 'A'.repeat(40)], null],
      ['external が JSON でない', ['--pr', '5', '--base', 'main', '--external', 'example-app'], null],
      ['external の contexts が空', ['--pr', '5', '--base', 'main', '--external', J([{ app: 'example-app', contexts: [] }])], null],
      ['external の slug の形式', ['--pr', '5', '--base', 'main', '--external', J([{ app: 'Example;x', contexts: ['a'] }])], null],
      ['未知の引数', ['--pr', '5', '--base', 'main', '--force'], null],
      ['値の欠落', ['--pr'], null],
    ]
    for (const [name, argv] of bads) {
      const stub = createObserveStub(happy())
      const nonceArgs = name === '--nonce 空' ? ['--nonce', '', ...argv.slice(2), '--pr', '5', '--base', 'main'] : ['--nonce', NONCE, ...argv]
      const r = await spawnAsync(bash, [SCRIPT, ...nonceArgs], { env: stub.env() })
      assert.equal(r.status, 2, `${name}: exit ${r.status} / ${r.stderr}`)
      assert.equal(r.stdout, '', `${name}: 封筒を出してはならない`)
      assert.equal(stub.calls().length, 0, `${name}: gh を呼んではならない`)
    }
  })

  t('シェルに再評価されない: context・base・repo に特殊文字を含めても外部コマンドは実行されない', async () => {
    const evil = [{ app: 'example-app', contexts: ["a'; touch /tmp/should-not-exist-merge-gate #", '$(touch /tmp/should-not-exist-merge-gate)'] }]
    const { r } = await execute(bash, happy(), { args: ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', J(evil)] })
    const p = payloadOf(r)
    assert.equal(p.verdict, 'server-enforcement-missing')
    assert.equal(p.detail, 'external-binding')
    const probe = await spawnAsync('sh', ['-c', 'test -e /tmp/should-not-exist-merge-gate && echo EXISTS || echo none'])
    assert.equal(probe.stdout.trim(), 'none')
  })

  // ---- 組織の workflows 規則の宣言（--org-workflows。Issue #1015）----
  const WF_PATH = '.github/workflows/validate.yml'
  const WF_SHA = 'c'.repeat(40)
  const ORG_DECL = [{ path: WF_PATH, sha: WF_SHA }]
  const orgArg = J(ORG_DECL)
  const orgRule = (workflows = [{ path: WF_PATH, sha: WF_SHA, repository_id: 7 }], over = {}) => ({ type: 'workflows', ruleset_id: 28, ruleset_source_type: 'Organization', parameters: { workflows }, ...over })
  const orgDetail = (over = {}) => ({ source_type: 'Organization', enforcement: 'active', bypass_actors: [], rules: [{ type: 'workflows', parameters: { workflows: [{ path: WF_PATH, sha: WF_SHA, repository_id: 7 }] } }], ...over })
  const actionsRun = (name, suite, over = {}) => ({ name, app: { id: CI_APP, slug: 'github-actions' }, status: 'completed', conclusion: 'success', check_suite: { id: suite }, ...over })
  const suiteRuns = (over = {}) => ok({ total_count: 1, workflow_runs: [{ path: WF_PATH, event: 'pull_request', head_sha: HEAD, status: 'completed', conclusion: 'success', ...over }] })
  const baseRules = (...extra) => ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }), prRule(true), ...extra]])
  const crs = (...extra) => ok([{ check_runs: [run('ci', CI_APP), run('Example Review', EXAMPLE_APP), ...extra] }])
  // HEAD の .github/workflows 直下を、非再帰のツリーを 3 段（ルート → .github → workflows）で下りて得る構成。大規模リポでもルートの 1 階層しか取らない
  const GH_TREE = 'b1'.repeat(20)
  const WF_TREE = 'b2'.repeat(20)
  const tr = (tree, over = {}) => ok({ truncated: false, tree, ...over })
  const headTrees = (files, { rootExtra = [] } = {}) => ({
    [`tree-${HEAD}`]: tr([{ type: 'blob', path: 'README.md', sha: 'c0'.repeat(20) }, { type: 'tree', path: '.github', sha: GH_TREE }, ...rootExtra]),
    [`tree-${GH_TREE}`]: tr([{ type: 'blob', path: 'CODEOWNERS', sha: 'c1'.repeat(20) }, { type: 'tree', path: 'workflows', sha: WF_TREE }]),
    [`tree-${WF_TREE}`]: tr(files.map((f) => (typeof f === 'string' ? { type: 'blob', path: f, sha: 'c2'.repeat(20) } : f))),
  })
  // 組織 ruleset（id 28）が workflows 規則を掛け、その check-run（validate。required には載らない）が HEAD に成功している構成
  function orgHappy() {
    const r = happy()
    r.rules = baseRules(orgRule())
    r['rulesets-28'] = ok(orgDetail())
    r['check-runs'] = crs(actionsRun('validate', 77))
    r['suite-runs-77'] = suiteRuns()
    r['local-workflows'] = ok([{ total_count: 1, workflows: [{ path: '.github/workflows/ci.yml' }] }])
    Object.assign(r, headTrees(['ci.yml']))
    return r
  }
  const orgArgs = (decl = orgArg) => ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', externalArg, ...(decl === null ? [] : ['--org-workflows', decl])]

  t('org: 宣言と実測が一致する組織の workflows 規則は ok（入力の束縛に宣言が入る）', async () => {
    const { r, stub } = await execute(bash, orgHappy(), { args: orgArgs() })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(`${inputOf({ external: externalArg })}\n${orgArg}`))
    assert.equal(stub.countOf('suite-runs-77'), 1)
    for (const c of stub.calls()) {
      assert.ok(/ -R o\/r |repos\/o\/r\/|^api apps\/example-app $|-F owner=o -F name=r /.test(`${c} `), c)
      assert.ok(!/(^| )(-X|--method|--input|merge|close|approve|--field|--raw-field)( |$)/.test(c), c)
    }
  })

  t('org: pull_request_target の組織 workflow の実行も ok（event は識別に使わず、リポジトリ自身の path との重なりで見分ける）', async () => {
    const routes = orgHappy()
    routes['suite-runs-77'] = suiteRuns({ event: 'pull_request_target' })
    const { r } = await execute(bash, routes, { args: orgArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  t('org: 宣言が空配列なら宣言なしと同じ（入力の束縛にも含めない）', async () => {
    const { r } = await execute(bash, happy(), { args: orgArgs('[]') })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(inputOf({ external: externalArg })))
  })

  const orgCases = [
    ['宣言なし', null, () => {}, 'server-enforcement-missing/g0/source/0', ['rulesets-28', 'suite-runs-77']],
    ['path の不一致', J([{ path: '.github/workflows/other.yml', sha: WF_SHA }]), () => {}, 'server-enforcement-missing/g0/source/0'],
    ['sha の不一致', J([{ path: WF_PATH, sha: 'd'.repeat(40) }]), () => {}, 'server-enforcement-missing/g0/source/0'],
    ['規則が ref 指定だけ（sha なし）', orgArg, (r) => { r.rules = baseRules(orgRule([{ path: WF_PATH, ref: 'refs/heads/main' }])) }, 'server-enforcement-missing/g0/source/0'],
    ['宣言に無い 2 件目の workflow', orgArg, (r) => { r.rules = baseRules(orgRule([{ path: WF_PATH, sha: WF_SHA }, { path: '.github/workflows/b.yml', sha: WF_SHA }])) }, 'server-enforcement-missing/g0/source/0'],
    ['組織の workflows 以外の規則', orgArg, (r) => { r.rules = baseRules(orgRule(undefined, { type: 'pull_request' })) }, 'server-enforcement-missing/g0/source/0'],
    ['組織 ruleset の bypass_actors が空でない', orgArg, (r) => { r['rulesets-28'] = ok(orgDetail({ bypass_actors: [{ actor_id: 5, actor_type: 'Team', bypass_mode: 'always' }] })) }, 'server-enforcement-missing/g0/bypass/0'],
    ['組織 ruleset の bypass_actors が欠落', orgArg, (r) => { r['rulesets-28'] = ok(orgDetail({ bypass_actors: undefined })) }, 'server-enforcement-missing/g0/bypass/0'],
    ['組織 ruleset の enforcement が active でない', orgArg, (r) => { r['rulesets-28'] = ok(orgDetail({ enforcement: 'evaluate' })) }, 'server-enforcement-missing/g0/bypass/0'],
    ['組織 ruleset の詳細が読めない', orgArg, (r) => { r['rulesets-28'] = { out: '{"message":"Not Found"}', exit: 1 } }, 'server-enforcement-missing/g0/ruleset-fetch/1'],
    ['詳細の規則が宣言と違う（詳細だけ別 sha）', orgArg, (r) => { r['rulesets-28'] = ok(orgDetail({ rules: [{ type: 'workflows', parameters: { workflows: [{ path: WF_PATH, sha: 'd'.repeat(40) }] } }] })) }, 'server-enforcement-missing/g0/source/0'],
    ['詳細に workflows 以外の規則が混ざる', orgArg, (r) => { r['rulesets-28'] = ok(orgDetail({ rules: [{ type: 'workflows', parameters: { workflows: [{ path: WF_PATH, sha: WF_SHA }] } }, { type: 'deletion' }] })) }, 'server-enforcement-missing/g0/source/0'],
    ['非 Actions App の同名 check-run', orgArg, (r) => { r['check-runs'] = crs(actionsRun('validate', 77, { app: { id: 9, slug: 'evil' } })) }, 'server-enforcement-missing/g0/client-only/0'],
    ['宣言 workflow の check-run が failure', orgArg, (r) => { r['check-runs'] = crs(actionsRun('validate', 77, { conclusion: 'failure' })) }, 'server-enforcement-missing/g0/client-only/0'],
    ['宣言 workflow の check-run が skipped', orgArg, (r) => { r['check-runs'] = crs(actionsRun('validate', 77, { conclusion: 'skipped' })) }, 'server-enforcement-missing/g0/client-only/0'],
    ['suite の照会の失敗', orgArg, (r) => { r['suite-runs-77'] = { out: '{"message":"x"}', exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['suite の run の path が宣言と違う', orgArg, (r) => { r['suite-runs-77'] = suiteRuns({ path: '.github/workflows/evil.yml' }) }, 'server-enforcement-missing/g0/client-only/0'],
    ['suite の run が push event（同じ path の通常 workflow）', orgArg, (r) => { r['suite-runs-77'] = suiteRuns({ event: 'push' }) }, 'server-enforcement-missing/g0/client-only/0'],
    ['suite の run の head_sha が違う', orgArg, (r) => { r['suite-runs-77'] = suiteRuns({ head_sha: 'e'.repeat(40) }) }, 'server-enforcement-missing/g0/client-only/0'],
    ['リポジトリ自身に同じ path の workflow がある（組織規則の実行と見分けられない）', orgArg, (r) => { r['local-workflows'] = ok([{ total_count: 1, workflows: [{ path: WF_PATH }] }]) }, 'server-enforcement-missing/g0/client-only/0'],
    ['リポジトリ自身の workflow の一覧が読めない', orgArg, (r) => { r['local-workflows'] = { out: '{"message":"x"}', exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['リポジトリ自身の workflow の一覧の形が崩れる', orgArg, (r) => { r['local-workflows'] = ok({ message: 'x' }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['PR の HEAD だけにある同じ path の workflow（既定ブランチの一覧に無い）', orgArg, (r) => { Object.assign(r, headTrees(['validate.yml'])) }, 'server-enforcement-missing/g0/client-only/0'],
    ['HEAD のルートのツリーが読めない', orgArg, (r) => { r[`tree-${HEAD}`] = { out: '{"message":"x"}', exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1', [`tree-${GH_TREE}`, `tree-${WF_TREE}`]],
    ['HEAD の .github のツリーが読めない', orgArg, (r) => { r[`tree-${GH_TREE}`] = { out: '{"message":"x"}', exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1', [`tree-${WF_TREE}`]],
    ['HEAD の workflows のツリーが読めない', orgArg, (r) => { r[`tree-${WF_TREE}`] = { out: '{"message":"x"}', exit: 1 } }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD のルートのツリーが切り詰められている', orgArg, (r) => { r[`tree-${HEAD}`] = tr([], { truncated: true }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD の .github のツリーが切り詰められている', orgArg, (r) => { r[`tree-${GH_TREE}`] = tr([], { truncated: true }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD の workflows のツリーが切り詰められている', orgArg, (r) => { r[`tree-${WF_TREE}`] = tr([{ type: 'blob', path: 'validate.yml' }], { truncated: true }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD のルートのツリーの形が崩れる', orgArg, (r) => { r[`tree-${HEAD}`] = ok({ message: 'x' }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD の .github のツリーの形が崩れる', orgArg, (r) => { r[`tree-${GH_TREE}`] = ok({ truncated: false, tree: 'x' }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD の workflows のツリーの形が崩れる', orgArg, (r) => { r[`tree-${WF_TREE}`] = ok({ message: 'x' }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['HEAD のルートのツリーの .github の sha が 40 桁 16 進でない', orgArg, (r) => { r[`tree-${HEAD}`] = tr([{ type: 'tree', path: '.github', sha: 'zz' }]) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['suite の応答の形が崩れる', orgArg, (r) => { r['suite-runs-77'] = ok({ message: 'x' }) }, 'server-enforcement-missing/g0/client-only-fetch/1'],
    ['commit status の同名は除かない', orgArg, (r) => { r['check-runs'] = crs(); r.statuses = ok([[{ context: 'validate', state: 'success' }]]) }, 'server-enforcement-missing/g0/client-only/0'],
    ['suite が 11 件なら照会せず client-only', orgArg, (r) => { r['check-runs'] = crs(...Array.from({ length: 11 }, (_, i) => actionsRun(`v${i}`, 100 + i))) }, 'server-enforcement-missing/g0/client-only/0', ['suite-runs-77', 'suite-runs-100']],
    ['実効規則に組織の規則が無い（宣言だけでは除外集合に入らない）', orgArg, (r) => { r.rules = baseRules() }, 'server-enforcement-missing/g0/client-only/0', ['suite-runs-77', 'rulesets-28']],
    ['宣言に余分な workflow がある（実測に無い workflow の成功 check-run は除かない）', J([...ORG_DECL, { path: '.github/workflows/extra.yml', sha: WF_SHA }]), (r) => {
      r['check-runs'] = crs(actionsRun('validate', 77), actionsRun('extra', 78))
      r['suite-runs-78'] = suiteRuns({ path: '.github/workflows/extra.yml' })
    }, 'server-enforcement-missing/g0/client-only/0'],
    ['同名で別 suite の check-run（検証済みの suite の check-run だけを外す）', orgArg, (r) => { r['check-runs'] = crs(actionsRun('validate', 77), actionsRun('validate', 78, { conclusion: 'failure' })) }, 'server-enforcement-missing/g0/client-only/0'],
  ]
  for (const [name, decl, mutate, expected, notCalled = []] of orgCases) {
    t(`org: ${name}は辞退する`, async () => {
      const routes = orgHappy()
      mutate(routes)
      const { r, stub } = await execute(bash, routes, { args: orgArgs(decl) })
      const p = payloadOf(r)
      assert.equal(verdictOf(p), expected)
      assert.notEqual(p.verdict, 'ok')
      for (const k of notCalled) assert.equal(stub.countOf(k), 0, `${k} は呼ばれないはず`)
    })
  }

  t('org: HEAD の .github/workflows は非再帰のツリー 3 段だけで取り、再帰取得（?recursive）を要求しない（大規模リポで切り詰め・16 MiB 超にならない）', async () => {
    const { r, stub } = await execute(bash, orgHappy(), { args: orgArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    const treeCalls = stub.calls().filter((c) => c.includes('git/trees/'))
    assert.deepEqual(treeCalls.map((c) => c.replace(/^.*git\/trees\//, '')), [HEAD, GH_TREE, WF_TREE])
    assert.ok(!stub.calls().some((c) => c.includes('recursive')), '再帰取得をしてはならない')
  })

  t('org: HEAD に .github が無ければ（またはディレクトリでなければ）workflows 直下は空として ok。下位のツリーは取らない', async () => {
    for (const rootTree of [tr([{ type: 'blob', path: 'README.md', sha: 'c0'.repeat(20) }]), tr([{ type: 'blob', path: '.github', sha: GH_TREE }])]) {
      const routes = orgHappy()
      routes[`tree-${HEAD}`] = rootTree
      const { r, stub } = await execute(bash, routes, { args: orgArgs() })
      assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
      assert.equal(stub.countOf(`tree-${GH_TREE}`), 0)
      assert.equal(stub.countOf(`tree-${WF_TREE}`), 0)
    }
  })

  t('org: HEAD に .github はあるが workflows が無ければ空として ok。workflows のツリーは取らない', async () => {
    const routes = orgHappy()
    routes[`tree-${GH_TREE}`] = tr([{ type: 'blob', path: 'CODEOWNERS', sha: 'c1'.repeat(20) }])
    const { r, stub } = await execute(bash, routes, { args: orgArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    assert.equal(stub.countOf(`tree-${WF_TREE}`), 0)
  })

  t('org: workflows 直下の同名のサブディレクトリ（tree）は workflow でないので無視して ok', async () => {
    const routes = orgHappy()
    Object.assign(routes, headTrees(['ci.yml', { type: 'tree', path: 'validate.yml', sha: 'c3'.repeat(20) }]))
    const { r } = await execute(bash, routes, { args: orgArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  t('org: .yaml 拡張子の workflow も HEAD の一覧に入る（HEAD だけにある同じ path の .yaml は client-only）', async () => {
    const p2 = '.github/workflows/validate.yaml'
    const routes = orgHappy()
    routes.rules = baseRules(orgRule([{ path: p2, sha: WF_SHA, repository_id: 7 }]))
    routes['rulesets-28'] = ok(orgDetail({ rules: [{ type: 'workflows', parameters: { workflows: [{ path: p2, sha: WF_SHA, repository_id: 7 }] } }] }))
    routes['suite-runs-77'] = suiteRuns({ path: p2 })
    const decl = J([{ path: p2, sha: WF_SHA }])
    const ok1 = await execute(bash, routes, { args: orgArgs(decl) })
    assert.equal(verdictOf(payloadOf(ok1.r)), 'ok/done/ok/0')
    Object.assign(routes, headTrees(['validate.yaml']))
    const ng = await execute(bash, routes, { args: orgArgs(decl) })
    assert.equal(verdictOf(payloadOf(ng.r)), 'server-enforcement-missing/g0/client-only/0')
  })

  t('org: check-run が巨大（output.text 300KB）でも引数の上限で落ちず ok（必要な項目へ射影して渡す）', async () => {
    const routes = orgHappy()
    routes['check-runs'] = crs(actionsRun('validate', 77, { output: { text: 'x'.repeat(300000) } }))
    const { r } = await execute(bash, routes, { args: orgArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  for (const [name, bad] of [
    ['JSON でない', 'x'], ['配列でない', '{}'], ['未知のキー', J([{ path: WF_PATH, sha: WF_SHA, ref: 'x' }])], ['sha の欠落', J([{ path: WF_PATH }])],
    ['sha が 40 桁でない', J([{ path: WF_PATH, sha: 'abc' }])], ['sha が大文字', J([{ path: WF_PATH, sha: 'C'.repeat(40) }])],
    ['path が .github/workflows 外', J([{ path: 'x/validate.yml', sha: WF_SHA }])], ['path に ..', J([{ path: '.github/workflows/../a.yml', sha: WF_SHA }])],
    ['path が .yml でない', J([{ path: '.github/workflows/a.txt', sha: WF_SHA }])], ['path の末尾に改行', J([{ path: '.github/workflows/a.yml\n', sha: WF_SHA }])],
    ['11 件', J(Array.from({ length: 11 }, (_, i) => ({ path: `.github/workflows/w${i}.yml`, sha: WF_SHA })))],
  ]) {
    t(`org: --org-workflows の形式不正（${name}）は使い方の誤り（exit 2・封筒なし・gh を呼ばない）`, async () => {
      const { r, stub } = await execute(bash, orgHappy(), { args: orgArgs(bad) })
      assert.equal(r.status, 2)
      assert.equal(r.stdout, '')
      assert.equal(stub.calls().length, 0)
    })
  }

  // ---- 集約チェックの宣言（--aggregate-checks。Issue #1120）----
  // 構成は Fandhe-AI/actions#432 の実測に合わせる: 集約 ci-complete（suite 90）の兄弟は success と skipped、ai-review / ai-review-gate（suite 91）の兄弟は入れ子の reusable workflow のジョブ。
  // 宣言は名前に workflow の path と blob sha を束縛する。HEAD と base の .github/workflows 直下の blob sha（GraphQL 1 回）と、suite の workflow run の path・event・head_sha（REST）を実測する
  const CI_PATH = '.github/workflows/ci.yml'
  const AI_PATH = '.github/workflows/ai-review.yml'
  const CI_BLOB = 'e1'.repeat(20)
  const AI_BLOB = 'e2'.repeat(20)
  const AGG_DECL = [{ name: 'ci-complete', path: CI_PATH, sha: CI_BLOB }, { name: 'ai-review / ai-review-gate', path: AI_PATH, sha: AI_BLOB }]
  const aggArg = J(AGG_DECL)
  const A_SUITE = 90
  const R_SUITE = 91
  const aRun = (id, name, suite, over = {}) => ({ id, name, app: { id: CI_APP, slug: 'github-actions' }, status: 'completed', conclusion: 'success', check_suite: { id: suite }, ...over })
  const extRun = () => aRun(6, 'Example Review', 92, { app: { id: EXAMPLE_APP, slug: 'example-app' } })
  const aggRuns = () => [
    aRun(10, 'ci-complete', A_SUITE), aRun(11, 'test / unit', A_SUITE), aRun(12, 'test / e2e', A_SUITE, { conclusion: 'skipped' }),
    aRun(20, 'ai-review / ai-review-gate', R_SUITE), aRun(21, 'ai-review / codex / review', R_SUITE), extRun(),
  ]
  const aggRules = (...e) => ok([[rsc(...(e.length ? e : [{ context: 'ci-complete', integration_id: CI_APP }, { context: 'ai-review / ai-review-gate', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }])), prRule(true)]])
  const wfEntry = (name, oid, type = 'blob') => ({ name, type, oid })
  // oid は .github/workflows ディレクトリの tree oid。blob の差だけを見る行は同じ oid のまま entries だけを変える（述語ごとの検査。実物の git では entries が違えば oid も違う）
  const TREE_OID = 'c1'.repeat(20)
  const TREE_OID2 = 'c2'.repeat(20)
  const wfTree = (over = {}) => ({ oid: TREE_OID, entries: [wfEntry('ci.yml', CI_BLOB), wfEntry('ai-review.yml', AI_BLOB), wfEntry('other.yml', 'e3'.repeat(20))], ...over })
  const noOid = (t) => { const { oid, ...rest } = t; return rest }
  const treesResp = (head = wfTree(), base = wfTree(), extra = {}) => ok({ ...extra, data: { repository: { head, base } } })
  const runResp = (path, over = {}) => ok({ total_count: 1, workflow_runs: [{ path, event: 'pull_request', head_sha: HEAD, status: 'completed', conclusion: 'success', ...over }] })
  function aggHappy(runs = aggRuns()) {
    const r = happy()
    r.rules = aggRules()
    r['check-runs'] = ok([{ check_runs: runs }])
    r['graphql-agg-trees'] = treesResp()
    r[`suite-runs-${A_SUITE}`] = runResp(CI_PATH)
    r[`suite-runs-${R_SUITE}`] = runResp(AI_PATH)
    return r
  }
  const aggArgs = (decl = aggArg, ow = null) => ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', externalArg, ...(ow === null ? [] : ['--org-workflows', ow]), ...(decl === null ? [] : ['--aggregate-checks', decl])]
  const ONE = J([AGG_DECL[0]])
  const CLIENT_ONLY = 'server-enforcement-missing/g0/client-only/0'
  const FETCH = 'server-enforcement-missing/g0/client-only-fetch/1'

  t('agg: 宣言と実測が一致する集約の suite の兄弟（success・skipped・入れ子の reusable workflow）は除かれ ok。入力の束縛は orgWorkflows の欄が空', async () => {
    const { r, stub } = await execute(bash, aggHappy(), { args: aggArgs() })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(`${inputOf({ external: externalArg })}\n\n${aggArg}`))
    assert.equal(p.clientOnly, 0)
    // 追加の API 呼び出しは、blob sha の GraphQL 1 回と、集約の suite ごとの workflow run の照会だけ
    assert.equal(stub.countOf('graphql-agg-trees'), 1)
    assert.equal(stub.countOf(`suite-runs-${A_SUITE}`), 1)
    assert.equal(stub.countOf(`suite-runs-${R_SUITE}`), 1)
    assert.ok(!stub.calls().some((c) => /local-workflows|git\/trees|actions\/workflows/.test(c)), 'orgWorkflows の取得経路は使わない')
    const tc = stub.calls().find((c) => c.includes('AggWorkflowTrees'))
    assert.ok(tc.includes(`head=${HEAD}:.github/workflows`) && tc.includes('base=refs/heads/main:.github/workflows'), tc)
    // tree oid は別の問い合わせにせず、同じ GraphQL の 1 回で読む（API 呼び出しを増やさない）
    assert.ok(tc.includes('head:object(expression:$head){oid ') && tc.includes('base:object(expression:$base){oid '), tc)
    for (const c of stub.calls()) {
      assert.ok(/ -R o\/r |repos\/o\/r\/|^api apps\/example-app $|-F owner=o -F name=r /.test(`${c} `), c)
      assert.ok(!/(^| )(-X|--method|--input|merge|close|approve|--field|--raw-field)( |$)/.test(c), c)
    }
  })

  const AGG_PIN_DECL = J([{ ...AGG_DECL[0], pinPaths: ['scripts/ci-gate.sh'] }])
  const PIN_RUNS = () => aggRuns().filter((c) => c.name !== 'ai-review / ai-review-gate' && c.name !== 'ai-review / codex / review')
  const o = (oid) => (oid === null ? null : { oid })
  const pinResp = (hOid, bOid, { head = wfTree(), base = wfTree(), extra = {}, drop = [] } = {}) => {
    const repo = { head, base, q0h: o(hOid), q0b: o(bOid), ...extra }
    for (const k of drop) delete repo[k]
    return ok({ data: { repository: repo } })
  }
  const OTHER_TREE = wfTree({ oid: TREE_OID2, entries: [wfEntry('ci.yml', CI_BLOB), wfEntry('ai-review.yml', AI_BLOB), wfEntry('other.yml', 'f1'.repeat(20))] })
  const pinRoutes = (resp) => {
    const routes = aggHappy(PIN_RUNS())
    routes.rules = aggRules({ context: 'ci-complete', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP })
    routes['graphql-agg-trees'] = resp
    return routes
  }
  const Q1 = 'b1'.repeat(20)
  for (const [name, h, b, want] of [
    ['oid が HEAD と base で一致', Q1, Q1, 'ok/done/ok/0'],
    ['oid が不一致', Q1, 'b2'.repeat(20), CLIENT_ONLY],
    ['HEAD で取れない（null）', null, Q1, CLIENT_ONLY],
    ['base で取れない（null）', Q1, null, CLIENT_ONLY],
  ]) {
    t(`agg: pinPaths ありの宣言は全パスの oid が HEAD と base で一致するときだけ除く（${name}）`, async () => {
      const { r, stub } = await execute(bash, pinRoutes(pinResp(h, b)), { args: aggArgs(AGG_PIN_DECL) })
      assert.equal(verdictOf(payloadOf(r)), want)
      assert.equal(stub.countOf('graphql-agg-trees'), 1)
      const c = stub.calls().find((x) => x.includes('AggWorkflowTrees'))
      assert.ok(c.includes(`q0h=${HEAD}:scripts/ci-gate.sh`) && c.includes('q0b=refs/heads/main:scripts/ci-gate.sh'), c)
      assert.ok(c.includes('$q0b:String!') && c.includes('q0b:object(expression:$q0b){oid}'), c)
      assert.ok(!c.includes('gh=') && !c.includes('$gh') && !c.includes('p0h'), '集約の pinPaths は q の別名だけで読む')
    })
  }
  t('agg: pinPaths ありでも .github/workflows の tree oid が違えば（宣言外の workflow だけが変わった）pinPaths の oid が一致しても client-only（tree oid は必須のまま）', async () => {
    const { r, stub } = await execute(bash, pinRoutes(pinResp(Q1, Q1, { head: OTHER_TREE })), { args: aggArgs(AGG_PIN_DECL) })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
    assert.equal(stub.countOf(`suite-runs-${A_SUITE}`), 0)
  })
  t('agg: pinPaths ありでも tree oid が一致し path の blob sha だけが変わっていれば client-only（blob sha の照合）', async () => {
    const changed = wfTree({ entries: [wfEntry('ci.yml', 'f9'.repeat(20)), wfEntry('ai-review.yml', AI_BLOB)] })
    const { r } = await execute(bash, pinRoutes(pinResp(Q1, Q1, { head: changed })), { args: aggArgs(AGG_PIN_DECL) })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
  })
  for (const [name, resp] of [
    ['q の別名が応答に無い', pinResp(Q1, Q1, { drop: ['q0b'] })],
    ['errors を含む', ok({ errors: [{ message: 'x' }], data: { repository: { head: wfTree(), base: wfTree(), q0h: o(Q1), q0b: o(Q1) } } })],
    ['oid が文字列でない', pinResp(5, Q1)],
  ]) {
    t(`agg: pinPaths の応答の形が崩れていれば判定不能（${name}）`, async () => {
      const { r } = await execute(bash, pinRoutes(resp), { args: aggArgs(AGG_PIN_DECL) })
      assert.equal(verdictOf(payloadOf(r)), FETCH)
    })
  }
  t('agg: pinPaths ありと無しの宣言が混在するとき、tree oid が一致していれば無しの宣言は従来どおり除かれ、ありの宣言は pinPaths の oid が合うときだけ除かれる', async () => {
    const mixed = J([{ ...AGG_DECL[0], pinPaths: ['scripts/ci-gate.sh'] }, AGG_DECL[1]])
    const routes = aggHappy()
    routes['graphql-agg-trees'] = pinResp(Q1, 'b2'.repeat(20))
    const { r, stub } = await execute(bash, routes, { args: aggArgs(mixed) })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), CLIENT_ONLY)
    assert.equal(stub.countOf(`suite-runs-${A_SUITE}`), 0)
    assert.equal(stub.countOf(`suite-runs-${R_SUITE}`), 1)
  })
  t('agg: pinPaths なしの集約だけの照会は従来と逐語で同じ（別名を足さない）', async () => {
    const { stub } = await execute(bash, aggHappy(), { args: aggArgs() })
    const c = stub.calls().find((x) => x.includes('AggWorkflowTrees'))
    const q = 'query AggWorkflowTrees($owner:String!,$name:String!,$head:String!,$base:String!){repository(owner:$owner,name:$name){head:object(expression:$head){oid ... on Tree{entries{name type oid}}} base:object(expression:$base){oid ... on Tree{entries{name type oid}}}}}'
    assert.ok(c.includes(q), c)
    assert.ok(!/ [pq]\d|\$[pq]\d| gh=| gb=/.test(c), c)
  })

  t('agg: 宣言なし（--aggregate-checks なし）は同じ check-run で client-only。追加の API 呼び出しは 0 回', async () => {
    const { r, stub } = await execute(bash, aggHappy(), { args: aggArgs(null) })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
    assert.equal(stub.countOf('graphql-agg-trees'), 0)
    assert.ok(!stub.calls().some((c) => /suite-runs|actions\/runs|git\/trees|local-workflows/.test(c)), '宣言なしは何も照会しない')
  })

  t('agg: 宣言が空配列なら宣言なしと同じ（入力の束縛は従来とバイト一致・追加の API 呼び出しなし）', async () => {
    const { r, stub } = await execute(bash, happy(), { args: aggArgs('[]') })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(inputOf({ external: externalArg })))
    assert.equal(stub.countOf('graphql-agg-trees'), 0)
  })

  t('agg: 宣言した集約が HEAD で成立しなければ、blob も workflow run も照会しない', async () => {
    const { r, stub } = await execute(bash, aggHappy(aggRuns().filter((c) => !/^(ci-complete|ai-review \/ ai-review-gate)$/.test(c.name))), { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
    assert.equal(stub.countOf('graphql-agg-trees'), 0)
    assert.ok(!stub.calls().some((c) => /suite-runs/.test(c)))
  })

  t('agg: 同名の集約が 2 つの suite で、どちらも pull_request 系の run なら ok', async () => {
    const routes = aggHappy([...aggRuns(), aRun(30, 'ci-complete', 93), aRun(31, 'test / unit', 93)])
    routes['suite-runs-93'] = runResp(CI_PATH, { event: 'merge_group' })
    const { r, stub } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    assert.equal(stub.countOf('suite-runs-93'), 1)
  })

  t('agg: 同名の集約が push の suite でも走っていれば、その宣言は成立させず client-only（通常の push の run は認めない）', async () => {
    const routes = aggHappy([...aggRuns(), aRun(30, 'ci-complete', 93), aRun(31, 'test / unit', 93)])
    routes['suite-runs-93'] = runResp(CI_PATH, { event: 'push' })
    const { r } = await execute(bash, routes, { args: aggArgs() })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), CLIENT_ONLY)
    assert.ok(p.clientOnly >= 1)
  })

  t('agg: 同じ suite の再実行（古い attempt の集約が failure・新しい attempt が success）は最新だけを見て ok', async () => {
    const runs = [aRun(5, 'ci-complete', A_SUITE, { conclusion: 'failure' }), ...aggRuns()]
    const { r } = await execute(bash, aggHappy(runs), { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  t('agg: orgWorkflows と併用でき、入力の束縛は orgWorkflows の欄の次に集約の欄が入る', async () => {
    const r = orgHappy()
    r.rules = ok([[rsc({ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }, { context: 'ci-complete', integration_id: CI_APP }), prRule(true), orgRule()]])
    r['check-runs'] = ok([{ check_runs: [aRun(1, 'ci', 50), aRun(10, 'ci-complete', A_SUITE), aRun(11, 'test / unit', A_SUITE), { ...extRun() }, aRun(40, 'validate', 77)] }])
    r['graphql-agg-trees'] = treesResp()
    r[`suite-runs-${A_SUITE}`] = runResp(CI_PATH)
    const { r: res, stub } = await execute(bash, r, { args: aggArgs(ONE, orgArg) })
    const p = payloadOf(res)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(`${inputOf({ external: externalArg })}\n${orgArg}\n${ONE}`))
    assert.equal(stub.countOf('suite-runs-77'), 1, 'orgWorkflows の照会は従来どおり')
    assert.equal(stub.countOf(`suite-runs-${A_SUITE}`), 1)
  })

  const aggCases = [
    ['別 suite の兄弟', (x) => [...x, aRun(40, 'test / other', 99)], CLIENT_ONLY],
    ['同じ suite でも別 App の check-run', (x) => [...x, aRun(40, 'evil / x', A_SUITE, { app: { id: 9, slug: 'evil' } })], CLIENT_ONLY],
    ['集約が skipped', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, conclusion: 'skipped' } : c)), CLIENT_ONLY],
    ['集約が neutral', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, conclusion: 'neutral' } : c)), CLIENT_ONLY],
    ['集約が failure', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, conclusion: 'failure' } : c)), CLIENT_ONLY],
    ['集約が in_progress', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, status: 'in_progress', conclusion: null } : c)), CLIENT_ONLY],
    ['集約が非 Actions の App から出ている（同名）', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, app: { id: 9, slug: 'evil' } } : c)), CLIENT_ONLY],
    ['同名の集約の片方が failure', (x) => [...x, aRun(30, 'ci-complete', 93, { conclusion: 'failure' })], CLIENT_ONLY],
    ['同じ suite の再実行で、古い attempt が success・新しい attempt が failure', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, id: 20 + c.id, conclusion: 'failure' } : c)).concat([aRun(9, 'ci-complete', A_SUITE)]), CLIENT_ONLY],
    ['suite をまたぐ残存（古い suite の集約が cancelled）', (x) => [...x, aRun(4, 'ci-complete', 89, { conclusion: 'cancelled' }), aRun(3, 'test / unit', 89)], CLIENT_ONLY],
    ['宣言した集約が HEAD に無い', (x) => x.filter((c) => c.name !== 'ci-complete'), CLIENT_ONLY],
    ['兄弟の suite id が null', (x) => x.map((c) => (c.name === 'test / unit' ? { ...c, check_suite: { id: null } } : c)), CLIENT_ONLY],
    ['集約の suite id が null（判定不能）', (x) => x.map((c) => (c.name === 'ci-complete' ? { ...c, check_suite: { id: null } } : c)), FETCH],
  ]
  for (const [name, mutate, want] of aggCases) {
    t(`agg: ${name}は除外せず ${want.split('/')[2]}`, async () => {
      const { r } = await execute(bash, aggHappy(mutate(aggRuns())), { args: aggArgs() })
      assert.equal(verdictOf(payloadOf(r)), want)
    })
  }

  const aggRuleCases = [
    ['集約が required に無い', () => aggRules({ context: 'ai-review / ai-review-gate', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP })],
    ['集約の integration_id が null（未束縛。issuer-unbound より前に client-only で止まる）', () => aggRules({ context: 'ci-complete', integration_id: null }, { context: 'ai-review / ai-review-gate', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP })],
    ['集約の integration_id が別 App', () => aggRules({ context: 'ci-complete', integration_id: 9 }, { context: 'ai-review / ai-review-gate', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP })],
  ]
  for (const [name, rules] of aggRuleCases) {
    t(`agg: ${name}は除外せず client-only`, async () => {
      const routes = aggHappy()
      routes.rules = rules()
      const { r } = await execute(bash, routes, { args: aggArgs(ONE) })
      assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
    })
  }

  // ---- 宣言の束縛: 名前に workflow の path と blob sha を結びつける。確かめられなければ除外しない ----
  const bindCases = [
    // (b) HEAD / (c) base のツリー
    ['HEAD の blob sha が宣言と違う（PR が workflow を書き換えた）', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ entries: [wfEntry('ci.yml', 'f0'.repeat(20)), wfEntry('ai-review.yml', AI_BLOB)] })) }, CLIENT_ONLY, { trees: 1, runs: 1 }],
    ['base の blob sha が宣言と違う', (r) => { r['graphql-agg-trees'] = treesResp(wfTree(), wfTree({ entries: [wfEntry('ci.yml', 'f0'.repeat(20)), wfEntry('ai-review.yml', AI_BLOB)] })) }, CLIENT_ONLY, { trees: 1, runs: 1 }],
    // (d) tree oid: PR が .github/workflows 配下のどれかを変えていれば除外しない（宣言した blob が同じでも）。呼び出し先の reusable workflow だけを変える PR もここで止まる
    ['PR が宣言していない workflow（reusable workflow の呼び出し先を想定）だけを変えた（宣言した blob は同じ・tree oid が違う）', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ oid: TREE_OID2, entries: [wfEntry('ci.yml', CI_BLOB), wfEntry('ai-review.yml', AI_BLOB), wfEntry('other.yml', 'f1'.repeat(20))] })) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['PR が workflow を足した', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ oid: TREE_OID2, entries: [wfEntry('ci.yml', CI_BLOB), wfEntry('ai-review.yml', AI_BLOB), wfEntry('other.yml', 'e3'.repeat(20)), wfEntry('new.yml', 'f2'.repeat(20))] })) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['base 先端だけが workflow を変えている（HEAD が古い。tree oid が違う）', (r) => { r['graphql-agg-trees'] = treesResp(wfTree(), wfTree({ oid: TREE_OID2, entries: [wfEntry('ci.yml', CI_BLOB), wfEntry('ai-review.yml', AI_BLOB), wfEntry('other.yml', 'f1'.repeat(20))] })) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['HEAD の tree oid が無い', (r) => { r['graphql-agg-trees'] = treesResp(noOid(wfTree())) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['base の tree oid が無い', (r) => { r['graphql-agg-trees'] = treesResp(wfTree(), noOid(wfTree())) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['双方の tree oid が無い（null 同士を一致と扱わない）', (r) => { r['graphql-agg-trees'] = treesResp(noOid(wfTree()), noOid(wfTree())) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['tree oid が 40 桁 16 進でない', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ oid: 'zz' }), wfTree({ oid: 'zz' })) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['tree oid が文字列でない（型違い）', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ oid: 5 }), wfTree({ oid: 5 })) }, FETCH, { trees: 1, runs: 0 }],
    ['HEAD に .github/workflows が無い（null）', (r) => { r['graphql-agg-trees'] = treesResp(null) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['base に .github/workflows が無い（null）', (r) => { r['graphql-agg-trees'] = treesResp(wfTree(), null) }, CLIENT_ONLY, { trees: 1, runs: 0 }],
    ['HEAD に宣言した path のファイルが無い', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ entries: [wfEntry('ai-review.yml', AI_BLOB)] })) }, CLIENT_ONLY, { trees: 1, runs: 1 }],
    ['宣言した path が blob でない（tree）', (r) => { r['graphql-agg-trees'] = treesResp(wfTree({ entries: [wfEntry('ci.yml', CI_BLOB, 'tree'), wfEntry('ai-review.yml', AI_BLOB)] })) }, CLIENT_ONLY, { trees: 1, runs: 1 }],
    // (a) suite の workflow run
    ['suite の workflow run の path が宣言と違う', (r) => { r[`suite-runs-${A_SUITE}`] = runResp('.github/workflows/other.yml') }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    ['suite の workflow run が push の event', (r) => { r[`suite-runs-${A_SUITE}`] = runResp(CI_PATH, { event: 'push' }) }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    ['suite の workflow run が workflow_dispatch の event', (r) => { r[`suite-runs-${A_SUITE}`] = runResp(CI_PATH, { event: 'workflow_dispatch' }) }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    ['suite の workflow run の head_sha が HEAD と違う', (r) => { r[`suite-runs-${A_SUITE}`] = runResp(CI_PATH, { head_sha: 'b'.repeat(40) }) }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    ['suite の workflow run が 2 件', (r) => { r[`suite-runs-${A_SUITE}`] = ok({ total_count: 2, workflow_runs: [{ path: CI_PATH, event: 'pull_request', head_sha: HEAD }, { path: CI_PATH, event: 'pull_request', head_sha: HEAD }] }) }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    ['suite の workflow run が 0 件', (r) => { r[`suite-runs-${A_SUITE}`] = ok({ total_count: 0, workflow_runs: [] }) }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    // 名前と path の束縛: 宣言の path を入れ替えると、suite の run の path と合わない
    ['宣言の path を名前の間で入れ替える（blob sha は両方一致するが、suite の run の path が宣言の path と合わない）', (r) => { r.__args = J([{ name: 'ci-complete', path: AI_PATH, sha: AI_BLOB }, { name: 'ai-review / ai-review-gate', path: CI_PATH, sha: CI_BLOB }]) }, CLIENT_ONLY, { trees: 1, runs: 2 }],
    // 取得失敗・形の崩れは判定不能（err=1）
    ['blob の GraphQL が失敗', (r) => { r['graphql-agg-trees'] = { out: '', exit: 1 } }, FETCH, { trees: 1, runs: 0 }],
    ['blob の GraphQL が errors を返す', (r) => { r['graphql-agg-trees'] = treesResp(wfTree(), wfTree(), { errors: [{ message: 'x' }] }) }, FETCH, { trees: 1, runs: 0 }],
    ['blob の GraphQL の応答の形が崩れている', (r) => { r['graphql-agg-trees'] = ok({ data: { repository: { head: 'x', base: {} } } }) }, FETCH, { trees: 1, runs: 0 }],
    ['workflow run の照会が失敗', (r) => { r[`suite-runs-${A_SUITE}`] = { out: '', exit: 1 } }, FETCH, { trees: 1, runs: 1 }],
    ['workflow run の応答の形が崩れている', (r) => { r[`suite-runs-${A_SUITE}`] = ok({ total_count: 'x' }) }, FETCH, { trees: 1, runs: 1 }],
  ]
  for (const [name, setup, want, calls] of bindCases) {
    t(`agg: ${name}は除外しない（${want.split('/')[2]}）`, async () => {
      const routes = aggHappy()
      setup(routes)
      const args = routes.__args ? aggArgs(routes.__args) : aggArgs()
      delete routes.__args
      const { r, stub } = await execute(bash, routes, { args })
      assert.equal(verdictOf(payloadOf(r)), want)
      assert.equal(stub.countOf('graphql-agg-trees'), calls.trees, 'blob の照会回数')
      const nruns = [A_SUITE, R_SUITE].reduce((n, sid) => n + stub.countOf(`suite-runs-${sid}`), 0)
      assert.equal(nruns, calls.runs, 'workflow run の照会回数')
    })
  }

  t('agg: 2 つの宣言のうち片方の blob sha だけが合わなければ、その宣言の suite の兄弟だけが client-only に残る', async () => {
    const routes = aggHappy()
    routes['graphql-agg-trees'] = treesResp(wfTree({ entries: [wfEntry('ci.yml', CI_BLOB), wfEntry('ai-review.yml', 'f0'.repeat(20))] }))
    const { r, stub } = await execute(bash, routes, { args: aggArgs() })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), CLIENT_ONLY)
    assert.equal(p.clientOnly, 1, 'ci-complete の suite は除かれ、ai-review の suite の codex / review だけが残る')
    assert.equal(stub.countOf(`suite-runs-${A_SUITE}`), 1)
    assert.equal(stub.countOf(`suite-runs-${R_SUITE}`), 0, '合わなかった宣言の suite は照会しない')
  })

  t('agg: HEAD の blob sha は HEAD で、base の blob sha は base のブランチ名で引く（対象ブランチが main でも別でも）', async () => {
    const routes = aggHappy()
    const { r, stub } = await execute(bash, routes, { args: ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', externalArg, '--aggregate-checks', aggArg] })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    assert.ok(stub.calls().filter((c) => c.includes('AggWorkflowTrees')).length === 1)
  })

  t('agg: commit status（集約の suite と無関係）は除かない', async () => {
    const routes = aggHappy()
    routes.statuses = ok([[{ context: 'legacy-ci', state: 'success' }]])
    const { r } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
  })

  t('agg: 集約が成立した suite が 11 件なら照会せず除外しない（上限 10）', async () => {
    const runs = [aRun(20, 'ai-review / ai-review-gate', R_SUITE), extRun()]
    for (let i = 0; i < 11; i++) runs.push(aRun(100 + i, 'ci-complete', 200 + i), aRun(300 + i, `test / t${i}`, 200 + i))
    const routes = aggHappy(runs)
    for (let i = 0; i < 11; i++) routes[`suite-runs-${200 + i}`] = runResp(CI_PATH)
    const { r, stub } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
    assert.ok(!stub.calls().some((c) => /suite-runs/.test(c)), '11 件なら workflow run を 1 件も照会しない')
  })

  t('agg: 成立した suite が 10 件ちょうどなら除外する（境界）', async () => {
    const runs = [aRun(20, 'ai-review / ai-review-gate', R_SUITE), extRun()]
    for (let i = 0; i < 9; i++) runs.push(aRun(100 + i, 'ci-complete', 200 + i), aRun(300 + i, `test / t${i}`, 200 + i))
    const routes = aggHappy(runs)
    for (let i = 0; i < 9; i++) routes[`suite-runs-${200 + i}`] = runResp(CI_PATH)
    const { r, stub } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    assert.equal(stub.calls().filter((c) => c.includes('actions/runs?check_suite_id=')).length, 10)
  })

  t('agg: 集約が success でも兄弟が failure なら G0 は通り、checks 段が checks-not-green で止める', async () => {
    const routes = aggHappy(aggRuns().map((c) => (c.name === 'test / unit' ? { ...c, conclusion: 'failure' } : c)))
    routes.prchecks = ok([{ state: 'SUCCESS' }, { state: 'FAILURE' }])
    const { r } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
  })

  t('agg: 兄弟が pending なら G0 は通り、checks 段が checks-not-green（一過性）で止める', async () => {
    const routes = aggHappy(aggRuns().map((c) => (c.name === 'test / unit' ? { ...c, status: 'in_progress', conclusion: null } : c)))
    routes.prchecks = { out: J([{ state: 'SUCCESS' }, { state: 'PENDING' }]), exit: 8 }
    const { r } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
  })

  t('agg: スナップショットの取得失敗は宣言ありでも client-only-fetch（err=1）', async () => {
    const routes = aggHappy()
    routes['graphql-snapshot'] = { out: '', exit: 1 }
    const { r } = await execute(bash, routes, { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), FETCH)
  })

  t('agg: 集約の check-run の id が数値でなければ判定不能（client-only-fetch）', async () => {
    const { r } = await execute(bash, aggHappy(aggRuns().map((c) => (c.name === 'ci-complete' ? { ...c, id: null } : c))), { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(r)), FETCH)
  })

  const SHA_OK = 'e1'.repeat(20)
  for (const [name, bad] of [
    ['JSON でない', 'x'], ['配列でない', '{}'], ['文字列の要素（旧形式）', '["ci-complete"]'], ['数値の要素', '[1]'], ['キーが足りない（sha なし）', J([{ name: 'ci', path: CI_PATH }])],
    ['余分なキー', J([{ name: 'ci', path: CI_PATH, sha: SHA_OK, x: 1 }])], ['name が空', J([{ name: '', path: CI_PATH, sha: SHA_OK }])],
    ['name の前の空白', J([{ name: ' ci', path: CI_PATH, sha: SHA_OK }])], ['name に制御文字', J([{ name: 'a\nb', path: CI_PATH, sha: SHA_OK }])],
    ['name が 256 文字', J([{ name: 'a'.repeat(256), path: CI_PATH, sha: SHA_OK }])], ['path が .github/workflows の外', J([{ name: 'ci', path: 'ci.yml', sha: SHA_OK }])],
    ['path に ..', J([{ name: 'ci', path: '.github/workflows/../x.yml', sha: SHA_OK }])], ['path の拡張子', J([{ name: 'ci', path: '.github/workflows/ci.txt', sha: SHA_OK }])],
    ['sha が 39 桁', J([{ name: 'ci', path: CI_PATH, sha: 'a'.repeat(39) }])], ['sha が大文字', J([{ name: 'ci', path: CI_PATH, sha: 'A'.repeat(40) }])],
    ['同じ name に別の sha', J([{ name: 'ci', path: CI_PATH, sha: SHA_OK }, { name: 'ci', path: CI_PATH, sha: 'a'.repeat(40) }])],
    ['同じ name に別の path', J([{ name: 'ci', path: CI_PATH, sha: SHA_OK }, { name: 'ci', path: AI_PATH, sha: SHA_OK }])],
    ['11 件', J(Array.from({ length: 11 }, (_, i) => ({ name: `c${i}`, path: CI_PATH, sha: SHA_OK })))],
  ]) {
    t(`agg: --aggregate-checks の形式不正（${name}）は使い方の誤り（exit 2・封筒なし・gh を呼ばない）`, async () => {
      const { r, stub } = await execute(bash, aggHappy(), { args: aggArgs(bad) })
      assert.equal(r.status, 2)
      assert.equal(r.stdout, '')
      assert.equal(stub.calls().length, 0)
    })
  }

  // ---- 集約 gate が代表する context の宣言（--covered-checks。Issue #1126）----
  // 構成は ai-review-multi.yml に合わせる: required は gate（ai-review / ai-review-gate）だけで、同じ suite に codex・antigravity（gate の needs）と local-llm（gate の needs の外。gate のステップが結果を読む。check-run 自体は赤もありうる）が入る
  const GATE = 'ai-review / ai-review-gate'
  const COV_DECL = [{ gate: { app: 'github-actions', context: GATE }, covers: ['ai-review / codex / *', 'ai-review / antigravity / *', 'ai-review / local-llm / *'] }]
  const covArg = J(COV_DECL)
  const G_SUITE = 91
  const COV_SIBLINGS = ['ai-review / codex / preflight', 'ai-review / codex / review', 'ai-review / antigravity / review', 'ai-review / local-llm / review', 'ai-review / local-llm / post']
  const covRuns = () => [
    aRun(1, 'ci', 50), aRun(20, GATE, G_SUITE), aRun(21, COV_SIBLINGS[0], G_SUITE), aRun(22, COV_SIBLINGS[1], G_SUITE), aRun(23, COV_SIBLINGS[2], G_SUITE),
    aRun(24, COV_SIBLINGS[3], G_SUITE, { conclusion: 'failure' }), aRun(25, COV_SIBLINGS[4], G_SUITE, { status: 'in_progress', conclusion: null }), extRun(),
  ]
  const covReq = (...extra) => [{ context: 'ci', integration_id: CI_APP }, { context: GATE, integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }, ...extra]
  const covChecks = (over = {}) => [{ name: 'ci', state: 'SUCCESS' }, { name: GATE, state: 'SUCCESS' }, { name: 'Example Review', state: 'SUCCESS' },
    ...COV_SIBLINGS.map((n) => ({ name: n, state: over[n] ?? (n === COV_SIBLINGS[3] ? 'FAILURE' : n === COV_SIBLINGS[4] ? 'PENDING' : 'SUCCESS') }))]
  function covHappy(runs = covRuns(), req = covReq()) {
    const r = happy()
    r.rules = ok([[rsc(...req), prRule(true)]])
    r['check-runs'] = ok([{ check_runs: runs }])
    r['apps-github-actions'] = ok({ id: CI_APP })
    r['graphql-agg-trees'] = covTrees()
    // gate が代表する local-llm の check-run が pending なので gh pr checks は終了コード 8
    r.prchecks = { out: J(covChecks()), exit: 8 }
    return r
  }
  const covArgs = (decl = covArg, ag = null) => ['--pr', '5', '--base', 'main', '--repo', REPO, '--external', externalArg, ...(ag === null ? [] : ['--aggregate-checks', ag]), ...(decl === null ? [] : ['--covered-checks', decl])]
  const checksCall = (stub) => stub.calls().find((c) => c.startsWith('pr checks '))
  // gate の宣言があるときの AggWorkflowTrees の応答: .github（gh・gb）と pinPaths（p<i>h・p<i>b）の oid を足す
  const GH_OID = 'd1'.repeat(20)
  const GH_OID2 = 'd2'.repeat(20)
  const covTrees = ({ gh = { oid: GH_OID }, gb = { oid: GH_OID }, pins = {}, extra = {} } = {}) => ok({ ...extra, data: { repository: { head: wfTree(), base: wfTree(), gh, gb, ...pins } } })
  const treesCall = (stub) => stub.calls().find((c) => c.includes('AggWorkflowTrees'))

  t('cov: gate が required・App ID 束縛・HEAD で success なら、codex・antigravity・local-llm（failure・pending でも）を除いて ok（AC1・AC8）', async () => {
    const { r, stub } = await execute(bash, covHappy(), { args: covArgs() })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.clientOnly, 0)
    // 入力の束縛: orgWorkflows・aggregateChecks の欄を空で置いてから covered の欄
    assert.equal(p.inputSha256, inputSha256(`${inputOf({ external: externalArg })}\n\n\n${covArg}`))
    assert.equal(stub.countOf('apps-github-actions'), 1, 'gate の App ID は slug ごとに 1 回')
    assert.equal(p.checks, 3, '除いた名前の行は checks の件数にも入れない')
    assert.equal(checksCall(stub), `pr checks 5 -R o/r --json name,state --jq [.[] | {name, state}]`)
    assert.equal(stub.countOf('graphql-agg-trees'), 1, 'workflow の tree oid は 1 回だけ照会する')
    assert.equal(stub.countOf('graphql-snapshot'), 3, 'スナップショットは g0・checks 段の取り直し・external の 3 回')
    assert.ok(!r.stdout.includes('local-llm') && !r.stderr.includes('local-llm'), 'チェック名を出さない')
  })

  t('cov: gate が代表する local-llm の check-run が failure（終了コード 0）でも ok', async () => {
    const routes = covHappy(covRuns().map((c) => (c.name === COV_SIBLINGS[4] ? { ...c, status: 'completed', conclusion: 'failure' } : c)))
    routes.prchecks = ok(covChecks({ [COV_SIBLINGS[4]]: 'FAILURE' }))
    const { r } = await execute(bash, routes, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  t('cov: 宣言なし・[] は gh の呼び出し列・checks 段の引数・inputSha256 が従来とバイト一致（AC6）', async () => {
    const base = await execute(bash, happy(), { args: covArgs(null) })
    const empty = await execute(bash, happy(), { args: covArgs('[]') })
    const pb = payloadOf(base.r)
    const pe = payloadOf(empty.r)
    assert.equal(verdictOf(pe), 'ok/done/ok/0')
    assert.equal(pe.inputSha256, inputSha256(inputOf({ external: externalArg })))
    assert.deepEqual(pe, pb)
    assert.deepEqual(empty.stub.calls(), base.stub.calls())
    assert.equal(checksCall(empty.stub), 'pr checks 5 -R o/r --json state --jq [.[].state]')
    // 同じ check-run でも宣言が無ければ client-only（App ID も引かない）
    const none = await execute(bash, covHappy(), { args: covArgs(null) })
    assert.equal(verdictOf(payloadOf(none.r)), CLIENT_ONLY)
    assert.equal(none.stub.countOf('apps-github-actions'), 0)
    assert.equal(none.stub.countOf('graphql-agg-trees'), 0)
  })

  t('cov: aggregateChecks と併用でき、入力の束縛は orgWorkflows の欄（空）→ 集約の欄 → covered の欄の順', async () => {
    const routes = covHappy([...covRuns(), aRun(10, 'ci-complete', A_SUITE), aRun(11, 'test / unit', A_SUITE)], covReq({ context: 'ci-complete', integration_id: CI_APP }))
    routes['graphql-agg-trees'] = covTrees()
    routes[`suite-runs-${A_SUITE}`] = runResp(CI_PATH)
    const { r, stub } = await execute(bash, routes, { args: covArgs(covArg, ONE) })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'ok/done/ok/0')
    assert.equal(p.inputSha256, inputSha256(`${inputOf({ external: externalArg })}\n\n${ONE}\n${covArg}`))
    assert.equal(stub.countOf('graphql-agg-trees'), 1, '集約と gate の宣言で tree oid の照会を共有する')
  })

  // gate の判定（workflow・composite action・スクリプト）が依存するファイルを PR が変えたら（.github 全体・pinPaths の oid が base と違う・取れない）何も除かない
  const covTreeCases = [
    ['.github の tree oid が base と違う（.github/actions・.github/scripts の変更。workflows の blob は同じ）', covTrees({ gh: { oid: GH_OID2 } })],
    ['HEAD に .github が無い', covTrees({ gh: null })],
    ['base に .github が無い', covTrees({ gb: null })],
    ['HEAD の .github の oid が無い', covTrees({ gh: {} })],
    ['.github の oid が 40 桁 16 進でない（両側同じ）', covTrees({ gh: { oid: 'x' }, gb: { oid: 'x' } })],
  ]
  for (const [name, resp] of covTreeCases) {
    t(`cov: ${name}なら除外せず client-only`, async () => {
      const routes = covHappy()
      routes['graphql-agg-trees'] = resp
      const { r, stub } = await execute(bash, routes, { args: covArgs() })
      const p = payloadOf(r)
      assert.equal(verdictOf(p), CLIENT_ONLY)
      assert.equal(p.clientOnly, N_SIB)
      assert.equal(stub.countOf('graphql-agg-trees'), 1)
    })
  }
  for (const [name, bad] of [['取得失敗', { out: '{"message":"x"}', exit: 1 }], ['errors を含む', covTrees({ extra: { errors: [{ message: 'x' }] } })], ['形の崩れ', ok({ data: {} })], ['JSON でない', { out: 'x', exit: 0 }],
    ['.github の別名が無い', ok({ data: { repository: { head: wfTree(), base: wfTree(), gb: { oid: GH_OID } } } })], ['.github の oid が数値', covTrees({ gh: { oid: 1 } })]]) {
    t(`cov: 依存ファイルの oid の照会の${name}は client-only-fetch（err=1）`, async () => {
      const routes = covHappy()
      routes['graphql-agg-trees'] = bad
      const { r } = await execute(bash, routes, { args: covArgs() })
      assert.equal(verdictOf(payloadOf(r)), FETCH)
    })
  }
  t('cov: 照会は .github の oid を HEAD と base の式で 1 回だけ取り、宣言なしの集約だけの照会には足さない', async () => {
    const { r, stub } = await execute(bash, covHappy(), { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    const c = treesCall(stub)
    assert.ok(c.includes(`gh=${HEAD}:.github `) && c.includes('gb=refs/heads/main:.github'), c)
    assert.ok(c.includes('gh:object(expression:$gh){oid} gb:object(expression:$gb){oid}'), c)
    assert.ok(!c.includes('p0h'), 'pinPaths の宣言が無ければパスの別名を足さない')
    const ag = await execute(bash, aggHappy(), { args: aggArgs() })
    assert.equal(verdictOf(payloadOf(ag.r)), 'ok/done/ok/0')
    const ac = treesCall(ag.stub)
    assert.ok(!ac.includes('gh=') && !ac.includes('$gh'), '集約だけの宣言の照会は従来どおり')
  })

  // pinPaths: gate の判定が .github の外のファイルに依存する repo は、そのパスを宣言する（HEAD と base の oid が一致しなければ除かない）
  const PIN_DECL = [{ ...COV_DECL[0], pinPaths: ['tools/gate.sh', 'scripts'] }]
  const PIN_OID = 'f1'.repeat(20)
  const pinTrees = (over = {}) => covTrees({ pins: { p0h: { oid: PIN_OID }, p0b: { oid: PIN_OID }, p1h: { oid: PIN_OID }, p1b: { oid: PIN_OID }, ...over } })
  t('cov: pinPaths のパスが HEAD と base で同じ oid なら除外して ok。パスは重複なしの昇順で別名に並べ、-f の変数で渡す', async () => {
    const routes = covHappy()
    routes['graphql-agg-trees'] = pinTrees()
    const { r, stub } = await execute(bash, routes, { args: covArgs(J(PIN_DECL)) })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    const c = treesCall(stub)
    assert.ok(c.includes(`p0h=${HEAD}:scripts `) && c.includes('p0b=refs/heads/main:scripts ') && c.includes(`p1h=${HEAD}:tools/gate.sh `) && c.includes('p1b=refs/heads/main:tools/gate.sh'), c)
    assert.ok(c.includes('$p1b:String!') && c.includes('p1b:object(expression:$p1b){oid}'), c)
    assert.equal(stub.countOf('graphql-agg-trees'), 1)
  })
  for (const [name, over] of [['oid が base と違う', { p1h: { oid: 'f2'.repeat(20) } }], ['HEAD に無い', { p0h: null }], ['base に無い', { p1b: null }], ['HEAD にも base にも無い', { p0h: null, p0b: null }]]) {
    t(`cov: pinPaths のパスの${name}なら除外せず client-only`, async () => {
      const routes = covHappy()
      routes['graphql-agg-trees'] = pinTrees(over)
      const { r } = await execute(bash, routes, { args: covArgs(J(PIN_DECL)) })
      const p = payloadOf(r)
      assert.equal(verdictOf(p), CLIENT_ONLY)
      assert.equal(p.clientOnly, N_SIB)
    })
  }
  const agPinDecl = (paths) => J([{ ...AGG_DECL[0], pinPaths: paths }])
  t('cov: 集約の pinPaths は q の別名で同じ 1 回の照会に足し、gate 側の別名と問い合わせは変えない（同じパスは p と q の両方に載る）', async () => {
    const base = covHappy()
    base['graphql-agg-trees'] = pinTrees()
    const only = await execute(bash, base, { args: covArgs(J(PIN_DECL)) })
    const routes = covHappy()
    routes['graphql-agg-trees'] = pinTrees({ q0h: { oid: PIN_OID }, q0b: { oid: PIN_OID } })
    const { r, stub } = await execute(bash, routes, { args: covArgs(J(PIN_DECL), agPinDecl(['scripts'])) })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
    assert.equal(stub.countOf('graphql-agg-trees'), 1)
    const c = treesCall(stub)
    assert.ok(c.includes(`p0h=${HEAD}:scripts `) && c.includes(`q0h=${HEAD}:scripts`), c)
    const stripped = c.replace(' q0h:object(expression:$q0h){oid} q0b:object(expression:$q0b){oid}', '').replace(',$q0h:String!,$q0b:String!', '').replace(/ -f q0h=\S+ -f q0b=\S+/, '').replace(/ q0h=\S+ q0b=\S+/, '')
    assert.equal(stripped, treesCall(only.stub))
  })
  t('cov: pinPaths なしの集約を併用しても gate の照会は gate だけのときと逐語で同じ', async () => {
    const a = covHappy()
    a['graphql-agg-trees'] = pinTrees()
    const x = await execute(bash, a, { args: covArgs(J(PIN_DECL)) })
    const b = covHappy()
    b['graphql-agg-trees'] = pinTrees()
    const y = await execute(bash, b, { args: covArgs(J(PIN_DECL), J([AGG_DECL[0]])) })
    assert.equal(treesCall(y.stub), treesCall(x.stub))
  })
  t('cov: 集約の q だけが不一致でも gate の除外は従来どおり効く。.github の oid が違えば gate は除かない', async () => {
    const routes = covHappy()
    routes['graphql-agg-trees'] = pinTrees({ q0h: { oid: PIN_OID }, q0b: { oid: 'f3'.repeat(20) } })
    const a = await execute(bash, routes, { args: covArgs(J(PIN_DECL), agPinDecl(['scripts'])) })
    assert.equal(verdictOf(payloadOf(a.r)), 'ok/done/ok/0')
    const r2 = covHappy()
    r2['graphql-agg-trees'] = covTrees({ gh: { oid: GH_OID }, gb: { oid: GH_OID2 }, pins: { p0h: { oid: PIN_OID }, p0b: { oid: PIN_OID }, p1h: { oid: PIN_OID }, p1b: { oid: PIN_OID }, q0h: { oid: PIN_OID }, q0b: { oid: PIN_OID } } })
    const b = await execute(bash, r2, { args: covArgs(J(PIN_DECL), agPinDecl(['scripts'])) })
    assert.equal(verdictOf(payloadOf(b.r)), CLIENT_ONLY)
  })
  t('cov: pinPaths のパスの別名が応答に無ければ client-only-fetch（err=1）', async () => {
    const routes = covHappy()
    routes['graphql-agg-trees'] = covTrees({ pins: { p0h: { oid: PIN_OID }, p0b: { oid: PIN_OID }, p1h: { oid: PIN_OID } } })
    const { r } = await execute(bash, routes, { args: covArgs(J(PIN_DECL)) })
    assert.equal(verdictOf(payloadOf(r)), FETCH)
  })
  t('cov: gate が成立しなければ workflow の tree oid を照会しない', async () => {
    const { r, stub } = await execute(bash, covHappy(covRuns().map((c) => (c.name === GATE ? { ...c, conclusion: 'failure' } : c))), { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
    assert.equal(stub.countOf('graphql-agg-trees'), 0)
  })

  // P0-2: checks 段の行は名前しか持たない。gh pr checks の後に取り直した check-run の id で、G0 で除いた run とだけ対応する名前に限って外す
  // check-runs の 1 番目が g0、2 番目が checks 段の取り直し（以降の external も 2 番目を使う）
  const covSeq = (second, rows) => {
    const r = covHappy()
    r['check-runs'] = [ok([{ check_runs: covRuns() }]), ok([{ check_runs: second }])]
    r.prchecks = { out: J(rows), exit: 8 }
    return r
  }
  const LL = COV_SIBLINGS[3]
  const p02Cases = [
    ['G0 の後に別 suite で同名の failure が増えた', [...covRuns(), aRun(60, LL, 99, { conclusion: 'failure' })], [...covChecks(), { name: LL, state: 'FAILURE' }]],
    ['G0 の後に別 App で同名の failure が増えた（同じ suite）', [...covRuns(), aRun(60, LL, G_SUITE, { conclusion: 'failure', app: { id: 9, slug: 'evil' } })], [...covChecks(), { name: LL, state: 'FAILURE' }]],
    ['G0 の後に別 suite で同名の pending が増えた', [...covRuns(), aRun(60, COV_SIBLINGS[1], 99, { status: 'in_progress', conclusion: null })], [...covChecks(), { name: COV_SIBLINGS[1], state: 'PENDING' }]],
    ['G0 の後に同じ suite で再実行された（新しい id が failure）', covRuns().map((c) => (c.name === COV_SIBLINGS[1] ? { ...c, id: 61, conclusion: 'failure' } : c)), covChecks({ [COV_SIBLINGS[1]]: 'FAILURE' })],
  ]
  for (const [name, second, rows] of p02Cases) {
    t(`cov: ${name}ら、その名前は checks 段で外さず checks-not-green（P0-2）`, async () => {
      const { r } = await execute(bash, covSeq(second, rows), { args: covArgs() })
      assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
    })
  }
  t('cov: G0 の後に同名の commit status が増えたら、その名前は checks 段で外さず checks-not-green（P0-2）', async () => {
    const r0 = covHappy()
    r0.statuses = [ok([[]]), ok([[{ context: LL, state: 'failure' }]])]
    r0.prchecks = { out: J([...covChecks(), { name: LL, state: 'FAILURE' }]), exit: 8 }
    const { r } = await execute(bash, r0, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
  })
  t('cov: 取り直しにその名前の check-run が 1 件も無ければ外さない（P0-2）', async () => {
    const { r } = await execute(bash, covSeq(covRuns().filter((c) => c.name !== LL), covChecks()), { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
  })
  t('cov: checks 段の取り直しで head が変わっていれば head-moved（checks・head-changed。P0-2）', async () => {
    const routes = covHappy()
    routes.prview = [routes.prview, ok({ state: 'OPEN', headRefOid: 'b'.repeat(40), mergeable: 'MERGEABLE', baseRefName: 'main', isDraft: false })]
    const { r } = await execute(bash, routes, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'head-moved/checks/head-changed/0')
  })
  t('cov: checks 段の取り直しの失敗は checks-fetch（err=1。P0-2）', async () => {
    const routes = covHappy()
    routes['check-runs'] = [ok([{ check_runs: covRuns() }]), { out: '{"message":"x"}', exit: 1 }]
    const { r } = await execute(bash, routes, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-fetch/1')
  })

  // checks 段は行を名前でしか区別できない。集約側の suite に同名の失敗が残る名前・同名の commit status がある名前は外さず判定させる
  t('cov: 集約の suite に covers と同名の失敗の check-run があれば、その名前は checks 段で外さず checks-not-green', async () => {
    const sib = COV_SIBLINGS[1]
    const routes = covHappy([...covRuns(), aRun(10, 'ci-complete', A_SUITE), aRun(11, sib, A_SUITE, { conclusion: 'failure' })], covReq({ context: 'ci-complete', integration_id: CI_APP }))
    routes['graphql-agg-trees'] = covTrees()
    routes[`suite-runs-${A_SUITE}`] = runResp(CI_PATH)
    routes.prchecks = { out: J([...covChecks(), { name: 'ci-complete', state: 'SUCCESS' }, { name: sib, state: 'FAILURE' }]), exit: 8 }
    const { r } = await execute(bash, routes, { args: covArgs(covArg, ONE) })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
    // 対照: 集約の suite の同名が success なら、その名前を外さなくても残りは全件合格で ok
    const okRoutes = covHappy([...covRuns(), aRun(10, 'ci-complete', A_SUITE), aRun(11, sib, A_SUITE)], covReq({ context: 'ci-complete', integration_id: CI_APP }))
    okRoutes['graphql-agg-trees'] = covTrees()
    okRoutes[`suite-runs-${A_SUITE}`] = runResp(CI_PATH)
    okRoutes.prchecks = { out: J([...covChecks(), { name: 'ci-complete', state: 'SUCCESS' }, { name: sib, state: 'SUCCESS' }]), exit: 8 }
    const ok2 = await execute(bash, okRoutes, { args: covArgs(covArg, ONE) })
    assert.equal(verdictOf(payloadOf(ok2.r)), 'ok/done/ok/0')
  })

  // 多重の防御: G0 の時点で除いていない同名が残る名前は、checks 段の取り直しに同名の run が現れなくても外さない（cov_checks_names）
  t('cov: G0 の時点で集約の suite に同名の失敗があれば、取り直しにその run が無くても checks 段で外さない', async () => {
    const sib = COV_SIBLINGS[1]
    const g0 = [...covRuns(), aRun(10, 'ci-complete', A_SUITE), aRun(11, sib, A_SUITE, { conclusion: 'failure' })]
    const routes = covHappy(g0, covReq({ context: 'ci-complete', integration_id: CI_APP }))
    routes['check-runs'] = [ok([{ check_runs: g0 }]), ok([{ check_runs: g0.filter((c) => c.id !== 11) }])]
    routes['graphql-agg-trees'] = covTrees()
    routes[`suite-runs-${A_SUITE}`] = runResp(CI_PATH)
    routes.prchecks = { out: J([...covChecks(), { name: 'ci-complete', state: 'SUCCESS' }, { name: sib, state: 'FAILURE' }]), exit: 8 }
    const { r } = await execute(bash, routes, { args: covArgs(covArg, ONE) })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
  })

  // gate が成立しない（AC2・AC3）: 除外しないので covers の兄弟が client-only に残る。件数まで固定する（gate 自身が client-only に数えられる場合も区別する）
  const N_SIB = COV_SIBLINGS.length
  const covGateCases = [
    ['gate が required に無い', covRuns(), [{ context: 'ci', integration_id: CI_APP }, { context: 'Example Review', integration_id: EXAMPLE_APP }], N_SIB + 1],
    ['gate の integration_id が別 App', covRuns(), covReq().map((x) => (x.context === GATE ? { ...x, integration_id: 9 } : x)), N_SIB],
    ['gate の integration_id が null', covRuns(), covReq().map((x) => (x.context === GATE ? { ...x, integration_id: null } : x)), N_SIB],
    ['gate が failure', covRuns().map((c) => (c.name === GATE ? { ...c, conclusion: 'failure' } : c)), covReq(), N_SIB],
    ['gate が pending', covRuns().map((c) => (c.name === GATE ? { ...c, status: 'in_progress', conclusion: null } : c)), covReq(), N_SIB],
    ['gate が skipped', covRuns().map((c) => (c.name === GATE ? { ...c, conclusion: 'skipped' } : c)), covReq(), N_SIB],
    ['別 suite に cancelled の gate が残る', [...covRuns(), aRun(9, GATE, 89, { conclusion: 'cancelled' })], covReq(), N_SIB],
    ['同名の gate が別 App からも出ている', [...covRuns(), aRun(30, GATE, 95, { app: { id: 9, slug: 'evil' } })], covReq(), N_SIB],
    ['同じ suite の再実行で、古い attempt が success・新しい attempt が failure', [aRun(5, GATE, G_SUITE), ...covRuns().map((c) => (c.name === GATE ? { ...c, conclusion: 'failure' } : c))], covReq(), N_SIB],
  ]
  for (const [name, runs, req, n] of covGateCases) {
    t(`cov: ${name}は除外せず client-only（AC2・AC3）`, async () => {
      const { r } = await execute(bash, covHappy(runs, req), { args: covArgs() })
      const p = payloadOf(r)
      assert.equal(verdictOf(p), CLIENT_ONLY)
      assert.equal(p.clientOnly, n)
    })
  }

  t('cov: 同じ suite の再実行（古い attempt の gate が failure・新しい attempt が success）は最新だけを見て ok', async () => {
    const { r } = await execute(bash, covHappy([aRun(5, GATE, G_SUITE, { conclusion: 'failure' }), ...covRuns()]), { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'ok/done/ok/0')
  })

  t('cov: gate の成立した suite が 11 件なら除外しない（上限 10）', async () => {
    const runs = covRuns()
    for (let i = 0; i < 10; i++) runs.push(aRun(100 + i, GATE, 200 + i))
    const { r } = await execute(bash, covHappy(runs), { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), CLIENT_ONLY)
  })

  // covers に一致しない・宣言の外の client-only が 1 件でもあれば止まる（AC4）
  const covLeftCases = [
    ['別の名前空間の check-run（同じ suite）', (x) => [...x, aRun(40, 'other / x / review', G_SUITE)]],
    ['covers に無い名前（同じ名前空間・同じ suite）', (x) => [...x, aRun(40, 'ai-review / grok / review', G_SUITE)]],
    ['covers の名前の別 suite の check-run', (x) => [...x, aRun(40, COV_SIBLINGS[3], 99)]],
    ['covers の名前の別 App の check-run（同じ suite）', (x) => [...x, aRun(40, COV_SIBLINGS[3], G_SUITE, { app: { id: 9, slug: 'evil' } })]],
  ]
  for (const [name, mutate] of covLeftCases) {
    t(`cov: ${name}は除かず client-only（AC4）`, async () => {
      const { r } = await execute(bash, covHappy(mutate(covRuns())), { args: covArgs() })
      const p = payloadOf(r)
      assert.equal(verdictOf(p), CLIENT_ONLY)
      assert.equal(p.clientOnly, 1)
    })
  }

  t('cov: covers に一致する commit status は除かず client-only（AC4）', async () => {
    const routes = covHappy()
    routes.statuses = ok([[{ context: COV_SIBLINGS[3], state: 'success' }]])
    const { r } = await execute(bash, routes, { args: covArgs() })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), CLIENT_ONLY)
    assert.equal(p.clientOnly, 1)
  })

  t('cov: covers に一致する required の context は除かず、checks 段で判定する（AC7）', async () => {
    const routes = covHappy(covRuns(), covReq({ context: COV_SIBLINGS[1], integration_id: CI_APP }))
    routes.prchecks = { out: J(covChecks({ [COV_SIBLINGS[1]]: 'FAILURE' })), exit: 8 }
    const { r, stub } = await execute(bash, routes, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
    assert.ok(checksCall(stub).includes('--json name,state'))
  })

  t('cov: 終了コード 8 で、除いた名前の外に pending があれば checks-not-green（AC8）', async () => {
    const routes = covHappy()
    routes.prchecks = { out: J(covChecks().map((c) => (c.name === 'ci' ? { ...c, state: 'PENDING' } : c))), exit: 8 }
    const { r } = await execute(bash, routes, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-not-green/0')
  })

  t('cov: checks 段の出力の形が崩れていれば取得失敗（err=1）', async () => {
    const routes = covHappy()
    routes.prchecks = ok([{ state: 'SUCCESS' }])
    const { r } = await execute(bash, routes, { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), 'checks-not-green/checks/checks-fetch/1')
  })

  t('cov: gate の App ID が取れなければ client-only-fetch（err=1）', async () => {
    for (const bad of [{ out: '{"message":"Not Found"}', exit: 1 }, ok({ id: 'x' })]) {
      const routes = covHappy()
      routes['apps-github-actions'] = bad
      const { r } = await execute(bash, routes, { args: covArgs() })
      assert.equal(verdictOf(payloadOf(r)), FETCH)
    }
  })

  t('cov: gate の check-run の id が数値でなければ判定不能（client-only-fetch）', async () => {
    const { r } = await execute(bash, covHappy(covRuns().map((c) => (c.name === GATE ? { ...c, id: null } : c))), { args: covArgs() })
    assert.equal(verdictOf(payloadOf(r)), FETCH)
  })

  for (const [name, bad] of [
    ['JSON でない', 'x'], ['配列でない', '{}'], ['gate 自身を covers に含む', J([{ ...COV_DECL[0], covers: [GATE] }])],
    ['名前空間そのものの前方一致', J([{ ...COV_DECL[0], covers: ['ai-review / *'] }])], ['* 単独', J([{ ...COV_DECL[0], covers: ['*'] }])],
    ['別の名前空間', J([{ ...COV_DECL[0], covers: ['ci / *'] }])], ['途中の *', J([{ ...COV_DECL[0], covers: ['ai-review / co*dex / *'] }])],
    ['同じ gate の重複', J([COV_DECL[0], COV_DECL[0]])], ['gate の余分なキー', J([{ ...COV_DECL[0], gate: { ...COV_DECL[0].gate, id: 1 } }])],
    ['pinPaths に ..', J([{ ...COV_DECL[0], pinPaths: ['../x'] }])], ['pinPaths が絶対パス', J([{ ...COV_DECL[0], pinPaths: ['/etc'] }])],
    ['pinPaths に glob', J([{ ...COV_DECL[0], pinPaths: ['scripts/*'] }])], ['pinPaths が空', J([{ ...COV_DECL[0], pinPaths: [] }])],
  ]) {
    t(`cov: --covered-checks の形式不正（${name}）は使い方の誤り（exit 2・封筒なし・gh を呼ばない。AC5）`, async () => {
      const { r, stub } = await execute(bash, covHappy(), { args: covArgs(bad) })
      assert.equal(r.status, 2)
      assert.equal(r.stdout, '')
      assert.equal(stub.calls().length, 0)
    })
  }
  })
}

// 時間切れ（遅い・ハングする gh）。実時間は gh の制限（1 秒）だけ待つ。bash ごとに別の sleep 秒数を使い、残存確認で他のケースを数えない
for (const [bi, bash] of availableBashes().entries()) {
  test(`[${bash}] ハングする gh は MERGE_GATE_GH_TIMEOUT_SEC で kill され、取得失敗（err=1）として fail-closed で返る`, { skip: !jqAvailable }, async () => {
    const hang = hangSeconds(0, bi)
    const started = Date.now()
    const { r } = await execute(bash, happy(), { env: { MERGE_GATE_GH_TIMEOUT_SEC: '1', GH_STUB_HANG: hang } })
    const p = payloadOf(r)
    assert.equal(verdictOf(p), 'head-moved/view/view-fetch/1')
    assert.ok(Date.now() - started < 15000, '時間制限で返る')
    const ps = await spawnAsync('sh', ['-c', `ps -axo command | grep "sleep ${hang}" | grep -v grep | wc -l`])
    assert.equal(Number(ps.stdout.trim()), 0, 'gh の孫プロセス（sleep）が残っていない')
  })
}
