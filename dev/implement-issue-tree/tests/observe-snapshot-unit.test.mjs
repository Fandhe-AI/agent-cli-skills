// scripts/lib/observe-snapshot-lib.sh（observe-pr.sh が PR の状態・チェック・レビュー・スレッドを GraphQL 1 回で取る応答の検証と写像。純関数）を、
// 表で単体検査する回帰テスト（Issue #1083）。git・gh を呼ばず、1 回の bash 起動で表の全ケースに当てる。
//
// 検証する契約:
//   - 同じデータの REST 形と GraphQL 形が、同じ「合格 未完了 不合格」と件数になる（分類表は observe-checks-lib.sh の 1 つだけ）
//   - GraphQL の列挙値（COMPLETED・SUCCESS）は小文字へ直す。直さないと全件が不合格へ倒れる
//   - 最新コミットの oid が headRefOid と違う・errors がある・形が崩れた応答は取得失敗（0 件へ畳まない）。rollup が null で oid が一致すれば 0 件
//   - EXPECTED の StatusContext は REST に現れないので外す。同じ context は createdAt が最新の 1 件
//   - レビューの作者: Bot で login が slug か slug[bot]。User が同名でも数えない
//   - 追いページのカーソル（hasNextPage が真で endCursor が無ければ失敗）
// 利用できる bash（macOS の 3.2 と Homebrew の 5 など）をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, toolExists } from './lib/signed-output.mjs'
import { ctxRun, ctxStatus, snapshotResponse } from './lib/gh-observe-stub.mjs'

const LIBDIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib')
const US = '\u001f'
const HEAD = 'a1'.repeat(20)

// 1 行 = 「関数名 US 引数 1 US … US 引数 5 US JSON」。JSON は標準入力で渡す。出力は「行番号 rc [標準出力]」
const DRIVER = `
set -u
LC_ALL=C
export LC_ALL
. "$1/observe-checks-lib.sh" || exit 9
. "$1/observe-snapshot-lib.sh" || exit 9
US=$(printf '\\037')
# checks_latest は JSON を引数で取るので、標準入力から読み替える
__latest() {
  local j
  j=$(cat)
  checks_latest "$1" "$j"
}
# {runs, sts}（REST 形）を checks_classify に渡す
__classify() {
  local j
  j=$(cat)
  checks_classify "$(printf '%s' "$j" | jq -c .runs)" "$(printf '%s' "$j" | jq -c .sts)"
}
i=0
while IFS="$US" read -r fn a1 a2 a3 a4 a5 json; do
  rc=0
  out=$(printf '%s' "$json" | "$fn" "$a1" "$a2" "$a3" "$a4" "$a5") || rc=$?
  printf '%s %s [%s]\\n' "$i" "$rc" "$out"
  i=$((i + 1))
done
`

function table(bash, rows) {
  const lines = rows.map(([fn, args, json]) => [fn, ...[...args, '', '', '', '', ''].slice(0, 5), typeof json === 'string' ? json : JSON.stringify(json)].join(US)).join('\n') + '\n'
  const r = spawnSync(bash, ['-c', DRIVER, 'driver', LIBDIR], { input: lines, encoding: 'utf8' })
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  const out = r.stdout.split('\n').filter((l) => l !== '')
  assert.equal(out.length, rows.length, `行数が合わない:\n${r.stdout}`)
  return out.map((l, i) => {
    const m = /^(\d+) (\d+) \[(.*)\]$/.exec(l)
    assert.ok(m && Number(m[1]) === i, l)
    return { rc: Number(m[2]), out: m[3] }
  })
}

// reviews / threads は既定で空の接続を持つ（持たない応答は over に undefined を渡す）
const page = (over = {}) => ['snapshot_page', ['feat/x', 'main', '1', '1', '1'], snapshotResponse({ head: HEAD, reviews: { nodes: [] }, threads: { nodes: [] }, ...over })]
const reviewNode = (login, typename, state, oid = HEAD) => ({ author: { __typename: typename, login }, state, commit: { oid } })

for (const bash of availableBashes()) {
  const tag = `[${bash}]`
  const t = (name, fn) => test(`${tag} ${name}`, { skip: !toolExists('jq') }, fn)

  // snapshot_page の runs / sts を取り出して、REST 形の分類（checks_latest → checks_classify）に通す
  const classify = (nodes) => {
    const [resp] = table(bash, [['snapshot_page', ['feat/x', 'main', '1', '0', '0'], snapshotResponse({ head: HEAD, contexts: { nodes } })]])
    assert.equal(resp.rc, 0, resp.out)
    const pg = JSON.parse(resp.out)
    // observe-pr.sh は全ページを連ねたあとに snapshot_statuses_latest で同じ context を畳む
    const [dedupSts] = table(bash, [['snapshot_statuses_latest', [], pg.sts]])
    const [runs, sts] = table(bash, [['__latest', ['runs'], pg.runs], ['__latest', ['statuses'], JSON.parse(dedupSts.out)]])
    const [cls] = table(bash, [['__classify', [], { runs: JSON.parse(runs.out), sts: JSON.parse(sts.out) }]])
    return { runs: JSON.parse(runs.out), sts: JSON.parse(sts.out), cls }
  }

  t('GraphQL の rollup と REST 形が同じ分類・件数になる（小文字化・重複排除・commit status を含む）', () => {
    // [名前, rollup の node, 同じデータの REST 形 {runs, sts}, 期待「合格 未完了 不合格」, 期待 {runs, sts} の件数]
    const cases = [
      ['success', [ctxRun(1, 'a', 'COMPLETED', 'SUCCESS')], { runs: [{ id: 1, name: 'a', status: 'completed', conclusion: 'success', app: { id: 15368 } }], sts: [] }, '1 0 0', [1, 0]],
      ['neutral・skipped は合格', [ctxRun(1, 'a', 'COMPLETED', 'NEUTRAL'), ctxRun(2, 'b', 'COMPLETED', 'SKIPPED')], { runs: [{ id: 1, name: 'a', status: 'completed', conclusion: 'neutral', app: { id: 15368 } }, { id: 2, name: 'b', status: 'completed', conclusion: 'skipped', app: { id: 15368 } }], sts: [] }, '2 0 0', [2, 0]],
      ['進行中・待機は未完了（conclusion を持っていても）', [ctxRun(1, 'a', 'IN_PROGRESS'), ctxRun(2, 'b', 'QUEUED'), ctxRun(3, 'c', 'WAITING'), ctxRun(4, 'd', 'PENDING'), ctxRun(5, 'e', 'REQUESTED'), ctxRun(6, 'f', 'IN_PROGRESS', 'SUCCESS')], { runs: ['in_progress', 'queued', 'waiting', 'pending', 'requested', 'in_progress'].map((status, i) => ({ id: i + 1, name: `n${i}`, status, conclusion: i === 5 ? 'success' : null, app: { id: 15368 } })), sts: [] }, '0 6 0', [6, 0]],
      ['failure・cancelled・timed_out・action_required・stale・startup_failure は不合格', ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STALE', 'STARTUP_FAILURE'].map((c, i) => ctxRun(i + 1, `n${i}`, 'COMPLETED', c)), { runs: ['failure', 'cancelled', 'timed_out', 'action_required', 'stale', 'startup_failure'].map((c, i) => ({ id: i + 1, name: `n${i}`, status: 'completed', conclusion: c, app: { id: 15368 } })), sts: [] }, '0 0 6', [6, 0]],
      ['未知の conclusion は不合格', [ctxRun(1, 'a', 'COMPLETED', 'BRAND_NEW')], { runs: [{ id: 1, name: 'a', status: 'completed', conclusion: 'brand_new', app: { id: 15368 } }], sts: [] }, '0 0 1', [1, 0]],
      ['同じ (app, 名前) は id 最大の 1 件だけ（再実行の古い cancelled を数えない）', [ctxRun(10, 'build', 'COMPLETED', 'CANCELLED'), ctxRun(30, 'build', 'COMPLETED', 'SUCCESS'), ctxRun(5, 'test', 'COMPLETED', 'SUCCESS', { databaseId: 99, slug: 'x' }), ctxRun(6, 'test', 'COMPLETED', 'FAILURE')], { runs: [{ id: 10, name: 'build', status: 'completed', conclusion: 'cancelled', app: { id: 15368 } }, { id: 30, name: 'build', status: 'completed', conclusion: 'success', app: { id: 15368 } }, { id: 5, name: 'test', status: 'completed', conclusion: 'success', app: { id: 99 } }, { id: 6, name: 'test', status: 'completed', conclusion: 'failure', app: { id: 15368 } }], sts: [] }, '2 0 1', [3, 0]],
      ['commit status: success は合格・pending は未完了・failure と error は不合格', [ctxStatus('ci/a', 'SUCCESS'), ctxStatus('ci/b', 'PENDING'), ctxStatus('ci/c', 'FAILURE'), ctxStatus('ci/d', 'ERROR')], { runs: [], sts: [{ context: 'ci/a', state: 'success' }, { context: 'ci/b', state: 'pending' }, { context: 'ci/c', state: 'failure' }, { context: 'ci/d', state: 'error' }] }, '1 1 2', [0, 4]],
      ['同じ context は createdAt が最新の 1 件', [ctxStatus('ci/a', 'FAILURE', '2026-01-01T00:00:00Z'), ctxStatus('ci/a', 'SUCCESS', '2026-01-02T00:00:00Z')], { runs: [], sts: [{ id: 1, context: 'ci/a', state: 'failure' }, { id: 2, context: 'ci/a', state: 'success' }] }, '1 0 0', [0, 1]],
      ['EXPECTED（未報告の必須 context）は REST に現れないので外す', [ctxStatus('ci/a', 'EXPECTED'), ctxRun(1, 'a', 'COMPLETED', 'SUCCESS')], { runs: [{ id: 1, name: 'a', status: 'completed', conclusion: 'success', app: { id: 15368 } }], sts: [] }, '1 0 0', [1, 0]],
      ['checkSuite.app が null の check-run は畳まれず数える（app 不明は別のキー）', [ctxRun(1, 'a', 'COMPLETED', 'SUCCESS', null), ctxRun(2, 'a', 'COMPLETED', 'FAILURE')], { runs: [{ id: 1, name: 'a', status: 'completed', conclusion: 'success', app: { id: null } }, { id: 2, name: 'a', status: 'completed', conclusion: 'failure', app: { id: 15368 } }], sts: [] }, '1 0 1', [2, 0]],
      ['0 件', [], { runs: [], sts: [] }, '0 0 0', [0, 0]],
    ]
    for (const [name, nodes, rest, expected, [nr, ns]] of cases) {
      const g = classify(nodes)
      assert.equal(g.cls.out, expected, `${name}: GraphQL 形の分類`)
      assert.deepEqual([g.runs.length, g.sts.length], [nr, ns], `${name}: 畳んだあとの件数`)
      // 同じデータの REST 形を直接 checks_classify に通した結果と一致する
      const [latestR, latestS] = table(bash, [['__latest', ['runs'], rest.runs], ['__latest', ['statuses'], rest.sts]])
      const [viaRest] = table(bash, [['__classify', [], { runs: JSON.parse(latestR.out), sts: JSON.parse(latestS.out) }]])
      assert.equal(viaRest.out, g.cls.out, `${name}: REST 形と同じ分類`)
      assert.deepEqual([JSON.parse(latestR.out).length, JSON.parse(latestS.out).length], [nr, ns], `${name}: REST 形の畳んだ件数も同じ`)
    }
  })

  t('snapshot_page: 列挙値を小文字にし、app は databaseId と slug を REST 形の app へ写す', () => {
    const [r] = table(bash, [page({ contexts: { nodes: [ctxRun(7, 'build', 'COMPLETED', 'SUCCESS', { databaseId: 4242, slug: 'example-app' }), ctxStatus('ci/x', 'SUCCESS')] } })])
    assert.equal(r.rc, 0, r.out)
    const p = JSON.parse(r.out)
    assert.deepEqual(p.runs, [{ id: 7, name: 'build', status: 'completed', conclusion: 'success', app: { id: 4242, slug: 'example-app' }, check_suite: { id: null } }])
    assert.deepEqual(p.sts.map((s) => [s.id, s.context, s.state]), [[null, 'ci/x', 'success']])
    assert.deepEqual({ s: p.state, h: p.head, m: p.mergeable, b: p.bound }, { s: 'OPEN', h: HEAD, m: 'MERGEABLE', b: 1 })
  })

  t('snapshot_page: bound は head ブランチ・base・fork で決まり、mergeable は語彙外を UNKNOWN にする', () => {
    const rows = [
      page({ headRefName: 'other' }), page({ baseRefName: 'develop' }), page({ isCrossRepository: true }), page({ mergeable: 'WEIRD' }), page({ mergeable: null }), page({ state: 'MERGED' }),
    ]
    const out = table(bash, rows).map((r) => JSON.parse(r.out))
    assert.deepEqual(out.map((p) => p.bound), [0, 0, 0, 1, 1, 1])
    assert.deepEqual(out.map((p) => p.mergeable), ['MERGEABLE', 'MERGEABLE', 'MERGEABLE', 'UNKNOWN', 'UNKNOWN', 'MERGEABLE'])
    assert.equal(out[5].state, 'MERGED')
  })

  t('snapshot_page: statusCheckRollup が null で oid が一致すればチェック 0 件。一致しない・errors・形の崩れ・未知の node は取得失敗', () => {
    const ok = table(bash, [page({ rollup: null })])[0]
    assert.equal(ok.rc, 0)
    assert.deepEqual([JSON.parse(ok.out).runs, JSON.parse(ok.out).sts], [[], []])
    const bad = [
      ['最新コミットの oid が違う', page({ commitOid: 'b2'.repeat(20) })],
      ['headRefOid が 40 桁でない', page({ head: 'short', commitOid: 'short' })],
      ['headRefOid が大文字', page({ head: 'A1'.repeat(20), commitOid: 'A1'.repeat(20) })],
      ['state の語彙外', page({ state: 'WEIRD' })],
      ['errors がある', page({ errors: [{ message: 'x' }] })],
      ['pullRequest が null', ['snapshot_page', ['feat/x', 'main', '1', '1', '1'], '{"data":{"repository":{"pullRequest":null}}}']],
      ['JSON でない', ['snapshot_page', ['feat/x', 'main', '1', '1', '1'], 'not json']],
      ['空', ['snapshot_page', ['feat/x', 'main', '1', '1', '1'], '']],
      ['未知の node 型（CheckRun でも StatusContext でもない）', page({ contexts: { nodes: [{ __typename: 'Mystery' }] } })],
      ['hasNextPage が真なのに endCursor が無い', ['snapshot_page', ['feat/x', 'main', '1', '1', '1'], snapshotResponse({ head: HEAD, reviews: { nodes: [] }, threads: { nodes: [], next: 'T1' } }).replace('"endCursor":"T1"', '"endCursor":null')]],
      ['要求した接続（reviews）が無い', page({ reviews: undefined })],
      ['要求した接続（threads）が無い', page({ threads: undefined })],
      ['isResolved が真偽値でない', page({ threads: { nodes: [{ isResolved: 'no' }] } })],
    ]
    const res = table(bash, bad.map(([, row]) => row))
    res.forEach((r, i) => {
      assert.equal(r.rc, 1, `${bad[i][0]}: 取得失敗（rc 1）になる: ${r.out}`)
      assert.equal(r.out, '', `${bad[i][0]}: 何も出力しない`)
    })
  })

  t('snapshot_page: contexts の null の node は飛ばして読む（GitHub がこの接続で null を返すことがある）。null 以外の未知の __typename は取得失敗のまま', () => {
    const [ok] = table(bash, [page({ contexts: { nodes: [null, ctxRun(7, 'build', 'COMPLETED', 'SUCCESS'), null, ctxStatus('ci/x', 'SUCCESS'), null] } })])
    assert.equal(ok.rc, 0, ok.out)
    const p = JSON.parse(ok.out)
    assert.deepEqual([p.runs.map((r) => r.name), p.sts.map((s) => s.context)], [['build'], ['ci/x']])
    const [onlyNull] = table(bash, [page({ contexts: { nodes: [null, null] } })])
    assert.deepEqual([onlyNull.rc, JSON.parse(onlyNull.out).runs, JSON.parse(onlyNull.out).sts], [0, [], []])
    const bad = table(bash, [page({ contexts: { nodes: [null, { __typename: 'Mystery' }] } }), page({ contexts: { nodes: [{}] } })])
    bad.forEach((r) => assert.deepEqual(r, { rc: 1, out: '' }))
  })

  t('snapshot_page: 次ページのカーソル（hasNextPage が真の接続だけ）を next に返す。フラグが偽の接続は読まない', () => {
    const rows = [
      page({ contexts: { nodes: [], next: 'C1' }, reviews: { nodes: [], next: 'R1' }, threads: { nodes: [], next: 'T1' } }),
      page({ contexts: { nodes: [] }, reviews: { nodes: [] }, threads: { nodes: [], next: 'T2' } }),
      ['snapshot_page', ['feat/x', 'main', '0', '0', '0'], snapshotResponse({ head: HEAD })],
    ]
    const out = table(bash, rows).map((r) => JSON.parse(r.out))
    assert.deepEqual(out.map((p) => p.next), [{ c: 'C1', r: 'R1', t: 'T1' }, { c: null, r: null, t: 'T2' }, { c: null, r: null, t: null }])
  })

  t('snapshot_reviews_counts: Bot の login が slug か slug[bot] で HEAD のレビューだけを状態別に数える（User の同名・別 commit・別 App は数えない）', () => {
    const nodes = [
      reviewNode('example-app', 'Bot', 'COMMENTED'),
      reviewNode('example-app[bot]', 'Bot', 'APPROVED'),
      reviewNode('example-app', 'Bot', 'CHANGES_REQUESTED'),
      reviewNode('example-app', 'Bot', 'DISMISSED'),
      reviewNode('example-app', 'Bot', 'PENDING'),
      reviewNode('example-app', 'User', 'APPROVED'), // 同名の人間は数えない
      reviewNode('example-app', 'Bot', 'APPROVED', 'b2'.repeat(20)), // 古い commit
      reviewNode('github-actions', 'Bot', 'APPROVED'), // 別の App
      reviewNode('example-app-extra', 'Bot', 'APPROVED'), // 前方一致は数えない
    ]
    const [pg] = table(bash, [page({ reviews: { nodes } })])
    assert.equal(pg.rc, 0, pg.out)
    const reviews = JSON.parse(pg.out).reviews
    const rows = [
      ['snapshot_reviews_counts', ['example-app', HEAD], reviews],
      ['snapshot_reviews_counts', ['nobody', HEAD], reviews],
      ['snapshot_reviews_counts', ['example-app', HEAD], []],
      ['snapshot_reviews_counts', ['example-app', HEAD], '{"x":1}'],
    ]
    const [a, b, c, d] = table(bash, rows)
    assert.deepEqual([a.rc, a.out], [0, '4 1 1 1 1 1'], '総数は DISMISSED を除く。APPROVED 1・CHANGES_REQUESTED 1・COMMENTED 1・PENDING 1・DISMISSED 1')
    assert.deepEqual([b.rc, b.out], [0, '0 0 0 0 0 0'])
    assert.deepEqual([c.rc, c.out], [0, '0 0 0 0 0 0'])
    assert.equal(d.rc, 1)
  })

  t('snapshot_reviews_counts: author が null（削除されたユーザー）でも落ちず数えない', () => {
    const [pg] = table(bash, [page({ reviews: { nodes: [{ author: null, state: 'COMMENTED', commit: { oid: HEAD } }, { author: { __typename: 'Bot', login: 'example-app' }, state: 'COMMENTED', commit: null }] } })])
    assert.equal(pg.rc, 0, pg.out)
    const [r] = table(bash, [['snapshot_reviews_counts', ['example-app', HEAD], JSON.parse(pg.out).reviews]])
    assert.equal(r.out, '0 0 0 0 0 0')
  })

  t('snapshot_page: check-run の checkSuite.databaseId を check_suite.id へ写す（無ければ null）', () => {
    const withSuite = { ...ctxRun(1, 'a', 'COMPLETED', 'SUCCESS'), checkSuite: { databaseId: 77, app: { databaseId: 15368, slug: 'github-actions' } } }
    const noSuite = { ...ctxRun(2, 'b', 'COMPLETED', 'SUCCESS'), checkSuite: null }
    const [pg] = table(bash, [['snapshot_page', ['feat/x', 'main', '1', '0', '0'], snapshotResponse({ head: HEAD, contexts: { nodes: [withSuite, noSuite] } })]])
    assert.equal(pg.rc, 0, pg.out)
    assert.deepEqual(JSON.parse(pg.out).runs.map((r) => [r.check_suite.id, r.app.id]), [[77, 15368], [null, null]])
  })

  t('snapshot_review_states: Bot の login が slug か slug[bot] で HEAD のレビューの state を、DISMISSED も含めて生のまま配列で返す（User の同名・別 commit・別 App は除く。配列でなければ return 1）', () => {
    const nodes = [
      reviewNode('example-app', 'Bot', 'COMMENTED'),
      reviewNode('example-app[bot]', 'Bot', 'APPROVED'),
      reviewNode('example-app', 'Bot', 'DISMISSED'),
      reviewNode('example-app', 'User', 'CHANGES_REQUESTED'),
      reviewNode('example-app', 'Bot', 'CHANGES_REQUESTED', 'b2'.repeat(20)),
      reviewNode('example-app-extra', 'Bot', 'CHANGES_REQUESTED'),
      reviewNode('github-actions', 'Bot', 'APPROVED'),
    ]
    const [pg] = table(bash, [page({ reviews: { nodes } })])
    assert.equal(pg.rc, 0, pg.out)
    const reviews = JSON.parse(pg.out).reviews
    const [a, b, c, d] = table(bash, [
      ['snapshot_review_states', ['example-app', HEAD], reviews],
      ['snapshot_review_states', ['nobody', HEAD], reviews],
      ['snapshot_review_states', ['example-app', HEAD], []],
      ['snapshot_review_states', ['example-app', HEAD], '{"x":1}'],
    ])
    assert.deepEqual([a.rc, JSON.parse(a.out)], [0, ['COMMENTED', 'APPROVED', 'DISMISSED']])
    assert.deepEqual([b.rc, b.out], [0, '[]'])
    assert.deepEqual([c.rc, c.out], [0, '[]'])
    assert.equal(d.rc, 1)
  })

  t('snapshot_app_runs_counts: app.slug が一致する check-run だけを (conclusion // status) で 合計・合格・未完了・不合格 に数える（重複は畳まない）', () => {
    const [pg] = table(bash, [page({ contexts: { nodes: [
      ctxRun(1, 'a', 'COMPLETED', 'SUCCESS', { databaseId: 1, slug: 'example-app' }),
      ctxRun(2, 'a', 'COMPLETED', 'CANCELLED', { databaseId: 1, slug: 'example-app' }),
      ctxRun(3, 'b', 'IN_PROGRESS', null, { databaseId: 1, slug: 'example-app' }),
      ctxRun(4, 'c', 'COMPLETED', 'NEUTRAL', { databaseId: 2, slug: 'other' }),
      ctxRun(5, 'd', 'COMPLETED', 'SUCCESS', null),
    ] }, reviews: { nodes: [] }, threads: { nodes: [] } })])
    assert.equal(pg.rc, 0, pg.out)
    const runs = JSON.parse(pg.out).runs
    const [a, b, c] = table(bash, [['snapshot_app_runs_counts', ['example-app'], runs], ['snapshot_app_runs_counts', ['none'], runs], ['snapshot_app_runs_counts', ['example-app'], '"x"']])
    assert.deepEqual([a.rc, a.out], [0, '3 1 1 1'])
    assert.deepEqual([b.rc, b.out], [0, '0 0 0 0'])
    assert.equal(c.rc, 1)
  })

  t('snapshot_threads_counts と snapshot_context_names と snapshot_statuses_latest: 件数・名前・畳み込み。形の崩れは rc 1', () => {
    const [a, b, c, d, e, f] = table(bash, [
      ['snapshot_threads_counts', [], [{ resolved: false }, { resolved: true }, { resolved: false }]],
      ['snapshot_threads_counts', [], []],
      ['snapshot_threads_counts', [], '{"x":1}'],
      ['snapshot_context_names', [], { runs: [{ name: 'a' }, { name: 'b' }], sts: [{ context: 'ci' }] }],
      ['snapshot_context_names', [], { runs: 'x', sts: [] }],
      ['snapshot_statuses_latest', [], [{ context: 'a', state: 'failure', createdAt: '2026-01-01' }, { context: 'a', state: 'success', createdAt: '2026-01-02' }, { context: null, state: 'pending' }, { context: null, state: 'failure' }]],
    ])
    assert.deepEqual([a.rc, a.out, b.rc, b.out, c.rc], [0, '3 2', 0, '0 0', 1])
    assert.deepEqual([d.rc, d.out, e.rc], [0, '["a","b","ci"]', 1])
    const latest = JSON.parse(f.out)
    assert.equal(f.rc, 0)
    assert.deepEqual(latest.filter((s) => s.context === 'a').map((s) => s.state), ['success'])
    assert.equal(latest.filter((s) => s.context === null).length, 2, 'context が文字列でない要素は畳まない')
  })
}
