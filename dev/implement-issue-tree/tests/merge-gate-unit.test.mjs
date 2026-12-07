// scripts/lib/merge-gate-lib.sh（merge-gate.sh の判定だけの純関数）を、表で単体検査する回帰テスト（Issue #603 第 6 弾）。
//
// G0（ベースブランチのサーバー側強制）とマージ直前の再検証の判定は、gh を呼ばず JSON を判定語・件数へ畳む純関数に切り出してある。
// 1 回の bash 起動で表の全ケースを source した関数へ渡し、1 行ずつ結果を返させる（gh を差し替えたスクリプト全体の実行は
// tests/merge-gate.test.mjs の代表に絞る）。実時間を待つ処理は無い。利用できる bash（macOS の 3.2 と Homebrew の 5 など）をすべて回す。
//
// 契約の要点: 想定外の形（型違い・欠落・JSON でない）は非ゼロ return で何も出さない = 呼び出し側が判定不能として fail-closed に倒す。
// 危険側（bypass・未束縛・enforcement が active でない・Organization 継承）は、必ず「通さない」側の結果になることを表で固定する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes } from './lib/signed-output.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib', 'merge-gate-lib.sh')
const US = '\u001f'

// 各行 [関数名, 引数...]。出力は `<i> <rc> [<stdout>]`
const DRIVER = `
set -u
LC_ALL=C
export LC_ALL
. "$1" || exit 9
US=$(printf '\\037')
i=0
while IFS="$US" read -r fn a b c d; do
  rc=0
  out=$("$fn" "$a" "$b" "$c" "$d" 2>/dev/null) || rc=$?
  printf '%s %s [%s]\\n' "$i" "$rc" "$out"
  i=$((i + 1))
done
`

function table(bash, rows) {
  const input = rows.map((r) => r.join(US)).join('\n') + '\n'
  const r = spawnSync(bash, ['-c', DRIVER, 'driver', LIB], { input, encoding: 'utf8' })
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  const lines = r.stdout.split('\n').filter((l) => l !== '')
  assert.equal(lines.length, rows.length, `行数が合わない:\n${r.stdout}`)
  return lines.map((l, i) => {
    const m = /^(\d+) (\d+) \[(.*)\]$/.exec(l)
    assert.ok(m && Number(m[1]) === i, l)
    // 契約は「成功 = 0、判定不能 = 非ゼロ」。非ゼロの具体値は jq の失敗の種類で変わるので 1 に畳む
    return { rc: Number(m[2]) === 0 ? 0 : 1, out: m[3] }
  })
}
const J = (x) => JSON.stringify(x)
const rsc = (...e) => ({ type: 'required_status_checks', ruleset_id: 1, ruleset_source_type: 'Repository', parameters: { required_status_checks: e } })
const pr = (v) => ({ type: 'pull_request', ruleset_id: 1, ruleset_source_type: 'Repository', parameters: { required_review_thread_resolution: v } })

for (const bash of availableBashes()) {
  const tag = `[${bash}]`

  test(`${tag} mg_rules_class: required status checks が無い = none（classic）、Repository 以外・id が数値でない = source、それ以外 ok。想定外の形は判定不能`, () => {
    const cases = [
      [[rsc({ context: 'ci', integration_id: 1 })], 0, 'ok'],
      [[], 0, 'none'],
      [[pr(true)], 0, 'none'],
      [[{ ...rsc({ context: 'ci', integration_id: 1 }), ruleset_source_type: 'Organization' }], 0, 'source'],
      [[rsc({ context: 'ci', integration_id: 1 }), { ...pr(true), ruleset_source_type: 'Organization' }], 0, 'source'],
      [[{ ...rsc({ context: 'ci', integration_id: 1 }), ruleset_id: '1' }], 0, 'source'],
      [[{ ...rsc({ context: 'ci', integration_id: 1 }), ruleset_id: null }], 0, 'source'],
      [[{ ...rsc({ context: 'ci', integration_id: 1 }), ruleset_source_type: undefined }], 0, 'source'],
      [{ message: 'Not Found' }, 1, ''],
      ['x', 1, ''],
    ]
    const res = table(bash, cases.map(([v]) => ['mg_rules_class', typeof v === 'string' ? v : J(v)]))
    cases.forEach(([v, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(v)))
    // JSON でない入力
    assert.equal(table(bash, [['mg_rules_class', 'not json']])[0].rc, 1)
  })

  test(`${tag} mg_rule_ids: ruleset_id（数値）を重複排除して 1 行 1 件で返す`, () => {
    const r = spawnSync(bash, ['-c', `. "$1" && mg_rule_ids "$2"`, 'd', LIB, J([rsc({ context: 'a', integration_id: 1 }), { ...pr(true), ruleset_id: 7 }, { ...pr(true), ruleset_id: 7 }, { ...pr(true), ruleset_id: 3 }])], { encoding: 'utf8' })
    assert.equal(r.status, 0)
    assert.deepEqual(r.stdout.split('\n').filter(Boolean), ['1', '3', '7'])
  })

  test(`${tag} mg_ruleset_ok: enforcement が active かつ bypass_actors が空配列のときだけ成立する（それ以外・想定外の形は不成立）`, () => {
    const cases = [
      [{ enforcement: 'active', bypass_actors: [] }, 0],
      [{ enforcement: 'active', bypass_actors: [{ actor_id: 5, actor_type: 'Team', bypass_mode: 'always' }] }, 1],
      [{ enforcement: 'evaluate', bypass_actors: [] }, 1],
      [{ enforcement: 'disabled', bypass_actors: [] }, 1],
      [{ bypass_actors: [] }, 1],
      [{ enforcement: 'active' }, 1],
      [{ enforcement: 'active', bypass_actors: null }, 1],
      [{ enforcement: 'active', bypass_actors: 'none' }, 1],
      [{ enforcement: 'active', bypass_actors: {} }, 1],
      [[], 1],
      [{ message: 'Not Found', status: '404' }, 1],
    ]
    const res = table(bash, cases.map(([v]) => ['mg_ruleset_ok', J(v)]))
    cases.forEach(([v, rc], i) => assert.equal(res[i].rc, rc, J(v)))
    assert.equal(table(bash, [['mg_ruleset_ok', 'not json']])[0].rc, 1)
  })

  test(`${tag} mg_thread_enforced: pull_request ルールのどれかが required_review_thread_resolution == true のときだけ 1`, () => {
    const cases = [
      [[pr(true)], '1'],
      [[pr(false), pr(true)], '1'],
      [[pr(false)], '0'],
      [[], '0'],
      [[rsc({ context: 'ci', integration_id: 1 })], '0'],
      [[{ type: 'pull_request', parameters: {} }], '0'],
      [[{ type: 'pull_request', parameters: { required_review_thread_resolution: 'true' } }], '0'],
    ]
    const res = table(bash, cases.map(([v]) => ['mg_thread_enforced', J(v)]))
    cases.forEach(([v, out], i) => assert.deepEqual(res[i], { rc: 0, out }, J(v)))
    assert.equal(table(bash, [['mg_thread_enforced', '{"a":1}']])[0].rc, 1)
  })

  test(`${tag} mg_rsc: required status checks の {context, integration_id} を重複排除して返す（context 以外は含めない）`, () => {
    const rules = [
      rsc({ context: 'b', integration_id: 2, extra: 1 }, { context: 'a', integration_id: null }),
      { ...rsc({ context: 'b', integration_id: 2 }), ruleset_id: 9 },
      pr(true),
    ]
    const res = table(bash, [['mg_rsc', J(rules)]])
    assert.deepEqual(res[0], { rc: 0, out: J([{ context: 'a', integration_id: null }, { context: 'b', integration_id: 2 }]) })
  })

  test(`${tag} mg_external_bound_count: App ID と context の組の完全一致だけを数える（片方だけの一致は 0）`, () => {
    const set = J([{ context: 'Review', integration_id: 100 }, { context: 'other', integration_id: 100 }, { context: 'Review', integration_id: 200 }, { context: 'free', integration_id: null }])
    const cases = [
      [100, 'Review', '1'],
      [200, 'Review', '1'],
      [300, 'Review', '0'], // context だけ一致（App ID が別）
      [100, 'missing', '0'], // App ID だけ一致（別 context）
      [100, 'free', '0'],
    ]
    const res = table(bash, cases.map(([id, ctx]) => ['mg_external_bound_count', set, String(id), ctx]))
    cases.forEach(([, , out], i) => assert.deepEqual(res[i], { rc: 0, out }))
    assert.equal(table(bash, [['mg_external_bound_count', set, 'abc', 'x']])[0].rc, 1)
  })

  test(`${tag} mg_client_only_count: required に含まれない check-run 名・commit status の context の件数（重複排除）`, () => {
    const req = J([{ context: 'ci', integration_id: 1 }, { context: 'lint', integration_id: 1 }])
    const cases = [
      [['ci', 'lint'], [], '0'],
      [['ci'], ['lint'], '0'],
      [['ci', 'extra'], [], '1'],
      [['ci'], ['extra'], '1'],
      [['ci', 'extra'], ['extra', 'x2'], '2'],
      [[], [], '0'],
    ]
    const res = table(bash, cases.map(([cr, st]) => ['mg_client_only_count', req, J(cr), J(st)]))
    cases.forEach(([, , out], i) => assert.deepEqual(res[i], { rc: 0, out }, String(i)))
    assert.equal(table(bash, [['mg_client_only_count', req, 'x', '[]']])[0].rc !== 0, true)
  })

  test(`${tag} mg_unbound_count: integration_id が数値でない required check の件数`, () => {
    const cases = [
      [[{ context: 'a', integration_id: 1 }], '0'],
      [[{ context: 'a', integration_id: null }], '1'],
      [[{ context: 'a', integration_id: '1' }], '1'],
      [[{ context: 'a' }], '1'],
      [[{ context: 'a', integration_id: 1 }, { context: 'b', integration_id: null }, { context: 'c', integration_id: null }], '2'],
      [[], '0'],
    ]
    const res = table(bash, cases.map(([v]) => ['mg_unbound_count', J(v)]))
    cases.forEach(([v, out], i) => assert.deepEqual(res[i], { rc: 0, out }, J(v)))
  })

  test(`${tag} mg_unissued_count: 宣言 integration_id と一致する App 発行の check-run が HEAD に無い required context の件数（null 同士は一致にしない）`, () => {
    const req = J([{ context: 'ci', integration_id: 15368 }, { context: 'sec', integration_id: 7 }])
    const cases = [
      [[{ n: 'ci', a: 15368 }, { n: 'sec', a: 7 }], '0'],
      [[{ n: 'ci', a: 15368 }], '1'],
      [[{ n: 'ci', a: 15368 }, { n: 'sec', a: 8 }], '1'], // 名前は同じだが別の App が発行
      [[{ n: 'ci', a: 1 }, { n: 'sec', a: 2 }], '2'],
      [[], '2'],
    ]
    const res = table(bash, cases.map(([runs]) => ['mg_unissued_count', req, J(runs)]))
    cases.forEach(([, out], i) => assert.deepEqual(res[i], { rc: 0, out }, String(i)))
    // 未束縛の required（integration_id が null）は、app が無い check-run（a が null）とも一致にしない
    const loose = J([{ context: 'ci', integration_id: null }])
    assert.deepEqual(table(bash, [['mg_unissued_count', loose, J([{ n: 'ci', a: null }])]])[0], { rc: 0, out: '1' })
  })

  test(`${tag} mg_checks_counts: 「総数 合格以外の件数」。合格は SUCCESS / NEUTRAL / SKIPPED だけ。想定外の形は判定不能`, () => {
    const cases = [
      [['SUCCESS', 'NEUTRAL', 'SKIPPED'], 0, '3 0'],
      [['SUCCESS', 'FAILURE'], 0, '2 1'],
      [['SUCCESS', 'PENDING', 'QUEUED', 'IN_PROGRESS'], 0, '4 3'],
      [['CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'SUCCESS'], 0, '4 3'],
      [['success'], 0, '1 1'], // 小文字は SUCCESS ではない（gh pr checks は大文字で返す）
      [[], 0, '0 0'],
      [['SUCCESS', 1], 1, ''],
      [{ state: 'SUCCESS' }, 1, ''],
    ]
    const res = table(bash, cases.map(([v]) => ['mg_checks_counts', J(v)]))
    cases.forEach(([v, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(v)))
  })

  test(`${tag} mg_external_verdict: check-run が全件合格かつ CHANGES_REQUESTED 0 件なら ok、0 件ならレビュー APPROVED のみ（どの App も同じ規則）`, () => {
    const cases = [
      // [check-run の結論, レビュー state, 期待]
      [['success', 'neutral', 'skipped'], [], 'ok'],
      [['success', 'failure'], ['APPROVED'], 'not-green'], // APPROVED が併存しても check-run の不合格が勝つ
      [['success', 'in_progress'], [], 'not-green'],
      [['queued'], [], 'not-green'],
      [['success'], ['COMMENTED'], 'ok'], // check-run が合格なら、レビューが COMMENTED だけでも通る
      [['success'], ['CHANGES_REQUESTED'], 'missing'], // check-run が合格でも、HEAD への CHANGES_REQUESTED があれば止める
      [['success', 'neutral'], ['APPROVED', 'CHANGES_REQUESTED'], 'missing'],
      [['success'], ['APPROVED', 'DISMISSED'], 'ok'],
      [['failure'], ['CHANGES_REQUESTED'], 'not-green'], // check-run の不合格が先に判定される
      [[], ['APPROVED'], 'ok'],
      [[], ['APPROVED', 'APPROVED'], 'ok'],
      [[], ['APPROVED', 'CHANGES_REQUESTED'], 'missing'],
      [[], ['APPROVED', 'COMMENTED'], 'missing'],
      [[], ['APPROVED', 'PENDING'], 'missing'],
      [[], ['APPROVED', 'DISMISSED'], 'ok'],
      [[], [], 'missing'],
      [[], ['COMMENTED'], 'missing'], // レビューが COMMENTED だけでは check-run 0 件の代替にならない
    ]
    const res = table(bash, cases.map(([cr, rv]) => ['mg_external_verdict', J(cr), J(rv)]))
    cases.forEach(([cr, rv, out], i) => assert.deepEqual(res[i], { rc: 0, out }, `${J(cr)} ${J(rv)}`))
    assert.equal(table(bash, [['mg_external_verdict', 'x', '[]']])[0].rc !== 0, true)
  })

  // ---- 組織の workflows 規則の宣言（Issue #1015）----
  const SHA1 = 'a'.repeat(40)
  const SHA2 = 'b'.repeat(40)
  const P1 = '.github/workflows/validate.yml'
  const DECL = [{ path: P1, sha: SHA1 }]
  const orgWf = (workflows, over = {}) => ({ type: 'workflows', ruleset_id: 28, ruleset_source_type: 'Organization', parameters: { workflows }, ...over })
  const wf = (path = P1, sha = SHA1) => ({ path, sha, repository_id: 7 })

  test(`${tag} mg_rules_class（宣言あり）: 宣言に完全一致する workflows だけの Organization 規則は ok、それ以外は source`, () => {
    const base = rsc({ context: 'ci', integration_id: 1 })
    const cases = [
      [[base, orgWf([wf()])], DECL, 0, 'ok'],
      [[base, orgWf([wf()])], [], 0, 'source'], // 宣言なし
      [[base, orgWf([wf(P1, SHA2)])], DECL, 0, 'source'], // sha の不一致
      [[base, orgWf([wf('.github/workflows/other.yml')])], DECL, 0, 'source'], // path の不一致
      [[base, orgWf([{ path: P1, ref: 'refs/heads/main' }])], DECL, 0, 'source'], // sha なし（ref 指定だけ）
      [[base, orgWf([wf(), wf('.github/workflows/b.yml', SHA2)])], DECL, 0, 'source'], // 宣言に無い 2 件目
      [[base, orgWf([])], DECL, 0, 'source'], // workflows が空
      [[base, orgWf([wf()], { type: 'pull_request' })], DECL, 0, 'source'], // workflows 以外の組織規則
      [[base, orgWf([wf()], { ruleset_id: 'x' })], DECL, 0, 'source'], // id が非数値
      [[base, orgWf([wf()], { ruleset_source_type: 'Repository' })], DECL, 0, 'ok'], // Repository は従来どおり
      [[orgWf([wf()])], DECL, 0, 'none'], // Repository 側の required status checks が 0 件
      [[base, orgWf('x')], DECL, 0, 'source'], // workflows が配列でない
      [{ message: 'x' }, DECL, 1, ''], // 型違い
    ]
    const res = table(bash, cases.map(([v, d]) => ['mg_rules_class', J(v), J(d)]))
    cases.forEach(([v, d, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J([v, d])))
  })

  test(`${tag} mg_rule_is_org: ruleset id の規則に Organization があれば 1`, () => {
    const rules = [rsc({ context: 'ci', integration_id: 1 }), orgWf([wf()])]
    const res = table(bash, [['mg_rule_is_org', J(rules), '1'], ['mg_rule_is_org', J(rules), '28'], ['mg_rule_is_org', J(rules), '99'], ['mg_rule_is_org', 'x', '1']])
    assert.deepEqual(res.map((r) => [r.rc, r.out]), [[0, '0'], [0, '1'], [0, '0'], [1, '']])
  })

  test(`${tag} mg_org_ruleset_ok: Organization の詳細が workflows だけで全件が宣言に一致するときだけ成立する`, () => {
    const det = (rules, over = {}) => ({ source_type: 'Organization', enforcement: 'active', bypass_actors: [], rules, ...over })
    const w = (workflows, type = 'workflows') => ({ type, parameters: { workflows } })
    const cases = [
      [det([w([wf()])]), DECL, 0],
      [det([w([wf()])]), [], 1],
      [det([w([wf(P1, SHA2)])]), DECL, 1],
      [det([w([wf('.github/workflows/o.yml')])]), DECL, 1],
      [det([w([wf()]), w([wf()], 'pull_request')]), DECL, 1], // 別種の規則が混ざる
      [det([w([{ path: P1 }])]), DECL, 1],
      [det([]), DECL, 1],
      [{ source_type: 'Organization', enforcement: 'active', bypass_actors: [] }, DECL, 1], // rules 欠落
      [det([w([wf()])], { source_type: 'Repository' }), DECL, 1],
      [det([w([wf()])], { source_type: undefined }), DECL, 1],
      [det([w([wf()])], { source_type: 'Other' }), DECL, 1],
      ['x', DECL, 1],
    ]
    const res = table(bash, cases.map(([d, decl]) => ['mg_org_ruleset_ok', typeof d === 'string' ? d : J(d), J(decl)]))
    cases.forEach(([d, , rc], i) => assert.equal(res[i].rc, rc, J(d)))
  })

  const APP = { id: 15368, slug: 'github-actions' }
  const cr = (name, suite, over = {}) => ({ name, app: APP, status: 'completed', conclusion: 'success', check_suite: { id: suite }, ...over })

  test(`${tag} mg_orgwf_suites: required に無い Actions の completed / success の check_suite id だけを候補にする`, () => {
    const rscv = [{ context: 'ci', integration_id: 15368 }]
    const cases = [
      [[cr('validate', 5)], 0, '[5]'],
      [[cr('validate', 5), cr('other', 5), cr('x', 9)], 0, '[5,9]'], // 重複排除
      [[cr('ci', 5)], 0, '[]'], // required の名前は候補外
      [[cr('v', 5, { app: { id: 1234, slug: 'example-app' } })], 0, '[]'],
      [[cr('v', 5, { app: { id: 15368, slug: 'evil' } })], 0, '[]'],
      [[cr('v', 5, { status: 'in_progress' })], 0, '[]'],
      [[cr('v', 5, { conclusion: 'failure' })], 0, '[]'],
      [[cr('v', 5, { conclusion: 'skipped' })], 0, '[]'],
      [[cr('v', 'x')], 1, ''], // suite id が非数値
      [[cr('v', 5, { check_suite: undefined })], 1, ''],
    ]
    const res = table(bash, cases.map(([runs]) => ['mg_orgwf_suites', J(rscv), J(runs)]))
    cases.forEach(([runs, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(runs)))
  })

  test(`${tag} mg_orgwf_run_ok: 宣言 path・HEAD sha・completed / success の run が 1 件のときだけ 1。形の崩れは判定不能`, () => {
    const run1 = (over = {}) => ({ path: P1, event: 'pull_request', head_sha: SHA1, status: 'completed', conclusion: 'success', ...over })
    const resp = (runs, total = runs.length) => ({ total_count: total, workflow_runs: runs })
    const cases = [
      [resp([run1()]), 0, '1'],
      [resp([run1({ path: '.github/workflows/x.yml' })]), 0, '0'],
      [resp([run1({ head_sha: SHA2 })]), 0, '0'],
      [resp([run1({ event: 'push' })]), 0, '0'],
      [resp([run1({ event: 'pull_request_target' })]), 0, '1'],
      [resp([run1({ event: 'merge_group' })]), 0, '1'],
      [resp([run1({ event: 'schedule' })]), 0, '0'],
      [resp([run1({ event: undefined })]), 0, '0'],
      [resp([run1({ conclusion: 'failure' })]), 0, '0'],
      [resp([run1({ status: 'in_progress' })]), 0, '0'],
      [resp([]), 0, '0'],
      [resp([run1(), run1()]), 0, '0'],
      [resp([run1()], 2), 0, '0'],
      [{ message: 'Not Found' }, 1, ''],
      [{ total_count: 1, workflow_runs: 'x' }, 1, ''],
      ['x', 1, ''],
    ]
    const res = table(bash, cases.map(([r]) => ['mg_orgwf_run_ok', typeof r === 'string' ? r : J(r), J(DECL), SHA1, '[".github/workflows/ci.yml"]']))
    cases.forEach(([r, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(r)))
    // リポジトリ自身が同じ path の workflow を持つなら除外に使えない。一覧が配列でない・省略は判定不能
    const own = table(bash, [
      ['mg_orgwf_run_ok', J(resp([run1()])), J(DECL), SHA1, J([P1])],
      ['mg_orgwf_run_ok', J(resp([run1()])), J(DECL), SHA1, '{}'],
      ['mg_orgwf_run_ok', J(resp([run1()])), J(DECL), SHA1, ''],
    ])
    assert.deepEqual(own, [{ rc: 0, out: '0' }, { rc: 1, out: '' }, { rc: 1, out: '' }])
  })

  test(`${tag} mg_cr_names_kept: 検証済み suite の Actions 成功 check-run だけを check-run 単位で外す（同名の別 check-run は残る）`, () => {
    const runs = [
      cr('validate', 5), // 外れる
      cr('validate', 6), // 同名・別 suite（未検証）は残る
      cr('validate', 5, { app: { id: 1234, slug: 'example-app' } }), // 同 suite でも別 App は残る
      cr('lint', 5, { conclusion: 'failure' }), // 失敗は残る
      cr('skip', 5, { conclusion: 'skipped' }), // skipped は残る
    ]
    const res = table(bash, [['mg_cr_names_kept', J(runs), '[5]'], ['mg_cr_names_kept', J(runs), '[]'], ['mg_cr_names_kept', 'x', '[5]']])
    assert.deepEqual(res[0], { rc: 0, out: '["validate","validate","lint","skip"]' })
    assert.deepEqual(res[1], { rc: 0, out: '["validate","validate","validate","lint","skip"]' })
    assert.equal(res[2].rc, 1)
  })

  // ---- 集約チェック（--aggregate-checks。Issue #1120）----
  const ag = (id, name, suite, over = {}) => ({ id, ...cr(name, suite), ...over })
  const AGG_RSC = [{ context: 'ci-complete', integration_id: 15368 }, { context: 'gate', integration_id: 15368 }]

  const AGSHA = 'ab'.repeat(20)
  const AGSHA2 = 'cd'.repeat(20)
  const CI_PATH = '.github/workflows/ci.yml'
  const decl = (name = 'ci-complete', path = CI_PATH, sha = AGSHA) => ({ name, path, sha })

  test(`${tag} mg_agg_cands: Actions の completed / success で required に integration_id 15368 で載る集約だけが、宣言の path・sha と suite の組になる`, () => {
    const bound = (...e) => e
    const one = (suites, d = decl()) => J([{ path: d.path, sha: d.sha, suites }])
    const cases = [
      [AGG_RSC, [ag(1, 'ci-complete', 5)], [decl()], 0, one([5])],
      [AGG_RSC, [ag(1, 'ci-complete', 5), ag(2, 'gate', 6)], [decl(), decl('gate', '.github/workflows/g.yml', AGSHA2)], 0, J([{ path: '.github/workflows/ci.yml', sha: AGSHA, suites: [5] }, { path: '.github/workflows/g.yml', sha: AGSHA2, suites: [6] }])],
      [AGG_RSC, [ag(1, 'ci-complete', 5), ag(2, 'other', 5)], [decl()], 0, one([5])], // 兄弟は見ない
      [AGG_RSC, [ag(1, 'ci-complete', 5, { conclusion: 'skipped' })], [decl()], 0, '[]'],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { conclusion: 'neutral' })], [decl()], 0, '[]'],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { conclusion: 'failure' })], [decl()], 0, '[]'],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { status: 'in_progress', conclusion: null })], [decl()], 0, '[]'],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { app: { id: 1234, slug: 'example-app' } })], [decl()], 0, '[]'], // 非 Actions
      [AGG_RSC, [ag(1, 'ci-complete', 5, { app: { id: 15368, slug: 'evil' } })], [decl()], 0, '[]'],
      [AGG_RSC, [ag(1, 'ci-complete', 5), ag(2, 'ci-complete', 6)], [decl()], 0, one([5, 6])], // suite をまたぐ同名は全件 success なら成立
      [AGG_RSC, [ag(1, 'ci-complete', 5), ag(2, 'ci-complete', 6, { conclusion: 'cancelled' })], [decl()], 0, '[]'], // 残存の cancelled は不成立
      [AGG_RSC, [ag(1, 'ci-complete', 5), ag(2, 'ci-complete', 6, { app: { id: 9, slug: 'evil' } })], [decl()], 0, '[]'], // 同名が別 App
      [AGG_RSC, [ag(1, 'ci-complete', 5, { conclusion: 'failure' }), ag(2, 'ci-complete', 5)], [decl()], 0, one([5])], // 同じ suite の再実行は最新（id 最大）だけ
      [AGG_RSC, [ag(1, 'ci-complete', 5), ag(2, 'ci-complete', 5, { conclusion: 'failure' })], [decl()], 0, '[]'],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { app: { id: 9, slug: 'evil' } }), ag(2, 'ci-complete', 5)], [decl()], 0, '[]'], // 同じ suite でも App が違えば畳まない
      [AGG_RSC, [ag(1, 'ci-complete', 5)], [decl('absent')], 0, '[]'], // HEAD に無い
      [AGG_RSC, [ag(1, 'ci-complete', 5)], [], 0, '[]'],
      [bound({ context: 'ci-complete', integration_id: null }), [ag(1, 'ci-complete', 5)], [decl()], 0, '[]'], // 未束縛
      [bound({ context: 'ci-complete', integration_id: 9 }), [ag(1, 'ci-complete', 5)], [decl()], 0, '[]'], // 別 App
      [bound({ context: 'gate', integration_id: 15368 }), [ag(1, 'ci-complete', 5)], [decl()], 0, '[]'], // required に無い
      [AGG_RSC, [ag(1, 'ci-complete', 'x')], [decl()], 1, ''], // suite id が非数値
      [AGG_RSC, [ag(1, 'ci-complete', 5, { check_suite: { id: null } })], [decl()], 1, ''],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { id: null })], [decl()], 1, ''], // check-run の id が数値でない
      [AGG_RSC, [ag(1, 'ci-complete', 5, { conclusion: 'failure' }), ag(2, 'ci-complete', 5, { id: 'x' })], [decl()], 1, ''],
      [AGG_RSC, [ag(1, 'ci-complete', 5, { check_suite: { id: null }, conclusion: 'failure' })], [decl()], 0, '[]'], // 不成立なら suite id が null でも判定不能にしない
      [AGG_RSC, 'x', [decl()], 1, ''],
      [AGG_RSC, [ag(1, 'ci-complete', 5)], 'x', 1, ''],
      [AGG_RSC, [ag(1, 'ci-complete', 5)], ['ci-complete'], 1, ''], // 宣言が文字列（旧形式）は受けない
      [AGG_RSC, [ag(1, 'ci-complete', 5)], [{ name: 'ci-complete', path: CI_PATH }], 1, ''], // sha が無い
      ['x', [ag(1, 'ci-complete', 5)], [decl()], 1, ''],
      [AGG_RSC, ['x'], [decl()], 1, ''],
    ]
    const res = table(bash, cases.map(([r, runs, d]) => ['mg_agg_cands', J(r), typeof runs === 'string' ? runs : J(runs), typeof d === 'string' ? d : J(d)]))
    cases.forEach(([, runs, , rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(runs)))
  })

  test(`${tag} mg_agg_pinned: HEAD と base の .github/workflows の tree oid が一致し、双方で宣言の path の直下の blob の sha が宣言と一致する組だけが残る。形の崩れ・errors は判定不能`, () => {
    const ent = (name, oid, type = 'blob') => ({ name, type, oid })
    const resp = (head, base) => ({ data: { repository: { head, base } } })
    // tree oid（ディレクトリの oid）。述語ごとに検査するため、blob の差だけを見る場合は同じ oid を使う（実物の git では entries が違えば oid も違う）
    const T1 = '11'.repeat(20)
    const T2 = '22'.repeat(20)
    const tree = (...e) => ({ oid: T1, entries: e })
    const withOid = (t, oid) => ({ ...t, oid })
    const noOid = (t) => { const { oid, ...rest } = t; return rest }
    const good = tree(ent('ci.yml', AGSHA), ent('other.yml', AGSHA2))
    const c1 = [{ path: CI_PATH, sha: AGSHA, suites: [5] }]
    const c2 = [...c1, { path: '.github/workflows/g.yml', sha: AGSHA2, suites: [6] }]
    const cases = [
      [c1, resp(good, good), 0, J(c1)],
      [c2, resp(tree(ent('ci.yml', AGSHA), ent('g.yml', AGSHA2)), tree(ent('ci.yml', AGSHA), ent('g.yml', AGSHA2))), 0, J(c2)],
      [c2, resp(good, good), 0, J(c1)], // g.yml が無い
      [c1, resp(tree(ent('ci.yml', AGSHA2)), good), 0, '[]'], // HEAD の sha が違う（PR が書き換えた）
      [c1, resp(good, tree(ent('ci.yml', AGSHA2))), 0, '[]'], // base の sha が違う
      // (d) tree oid: PR が .github/workflows 配下のどれかを変えていれば（呼び出し先の reusable workflow だけでも）oid が変わり、除外しない
      [c1, resp(withOid(good, T2), good), 0, '[]'], // 宣言した blob は同じで、別のファイルだけ変わった（HEAD 側）
      [c1, resp(good, withOid(good, T2)), 0, '[]'], // base 側が違う
      [c1, resp(withOid(tree(ent('ci.yml', AGSHA), ent('other.yml', AGSHA2), ent('new.yml', AGSHA2)), T2), good), 0, '[]'], // PR が workflow を足した
      [c1, resp(noOid(good), good), 0, '[]'], // oid が無い
      [c1, resp(good, noOid(good)), 0, '[]'],
      [c1, resp(noOid(good), noOid(good)), 0, '[]'], // 双方に無い（null 同士は一致と扱わない）
      [c1, resp(withOid(good, null), withOid(good, null)), 0, '[]'],
      [c1, resp(withOid(good, ''), withOid(good, '')), 0, '[]'],
      [c1, resp(withOid(good, 'x'), withOid(good, 'x')), 0, '[]'], // 40 桁 16 進でない
      [c1, resp(withOid(good, 'AB'.repeat(20)), withOid(good, 'AB'.repeat(20))), 0, '[]'], // 大文字
      [c1, resp(withOid(good, 'ab'.repeat(21)), withOid(good, 'ab'.repeat(21))), 0, '[]'], // 42 桁
      [c1, resp(withOid(good, 5), withOid(good, 5)), 1, ''], // 型違いは判定不能
      [c1, resp(withOid(good, ['a']), good), 1, ''],
      [c1, resp(good, withOid(good, { a: 1 })), 1, ''],
      [c1, resp(withOid(good, T2), withOid(good, T2)), 0, J(c1)], // 値そのものは問わず、双方が同じ 40 桁 16 進なら一致
      [c1, resp(null, good), 0, '[]'], // HEAD に .github/workflows が無い
      [c1, resp(good, null), 0, '[]'],
      [c1, resp({}, good), 0, '[]'], // tree でない（blob など）
      [c1, resp(tree(), good), 0, '[]'],
      [c1, resp(tree(ent('ci.yml', AGSHA, 'tree')), good), 0, '[]'], // blob でない
      [c1, resp(tree(ent('ci.yml', AGSHA, 'commit')), good), 0, '[]'],
      [c1, resp(tree(ent('CI.yml', AGSHA)), good), 0, '[]'], // 名前は完全一致
      [[{ path: '.github/workflows/sub/ci.yml', sha: AGSHA, suites: [5] }], resp(tree(ent('sub', AGSHA)), tree(ent('sub', AGSHA))), 0, '[]'], // サブディレクトリは Actions が読まない
      [c1, { errors: [{ message: 'x' }], data: { repository: { head: good, base: good } } }, 1, ''],
      [c1, { data: { repository: null } }, 1, ''],
      [c1, { data: { repository: { head: good } } }, 1, ''], // base の別名が無い
      [c1, { data: null }, 1, ''],
      [c1, resp({ entries: 'x' }, good), 1, ''],
      [c1, resp('x', good), 1, ''],
      [c1, 'x', 1, ''],
      ['x', resp(good, good), 1, ''],
    ]
    const res = table(bash, cases.map(([c, r]) => ['mg_agg_pinned', J(c), typeof r === 'string' ? r : J(r)]))
    cases.forEach(([, r, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(r)))
  })

  test(`${tag} mg_agg_pinned（第 3 引数あり）: pinPaths を持つ組も tree oid の一致が必須で、それに加えて path の blob と全 pinPaths の oid（q<i>h・q<i>b）が合うものだけ残す（締める方向だけ）。第 3 引数が無い・空なら従来と同じ`, () => {
    const ent = (name, oid, type = 'blob') => ({ name, type, oid })
    const T1 = '11'.repeat(20)
    const T2 = '22'.repeat(20)
    const O1 = '33'.repeat(20)
    const O2 = '44'.repeat(20)
    const tree = (oid, ...e) => ({ oid, entries: e })
    const files = [ent('ci.yml', AGSHA), ent('g.yml', AGSHA2)]
    const same = tree(T1, ...files)
    const diff = tree(T2, ...files)
    const o = (oid) => (oid === null ? null : { oid })
    const pins = ['scripts/ci-gate.sh', '.github/actions/x/action.yml']
    const pinCand = { path: CI_PATH, sha: AGSHA, suites: [5], pinPaths: pins }
    const pinCand2 = { ...pinCand, path: '.github/workflows/g.yml', sha: AGSHA2 }
    const plain = { path: '.github/workflows/g.yml', sha: AGSHA2, suites: [6] }
    const okQ = { q0h: o(O1), q0b: o(O1), q1h: o(O2), q1b: o(O2) }
    const resp = (head, base, q = okQ) => ({ data: { repository: { head, base, ...q } } })
    const A = J(pins)
    const cases = [
      // 残る
      [[pinCand], resp(diff, same), A, 0, '[]'], // tree 不一致なら pins と blob が一致しても落ちる（pinPaths は tree oid の代わりにならない）
      [[pinCand], resp(same, same), A, 0, J([pinCand])],
      [[pinCand, plain], resp(diff, same), A, 0, '[]'], // 混在・tree 不一致: 全組が落ちる
      [[pinCand, plain], resp(same, same, { ...okQ, q1b: o(O1) }), A, 0, J([plain])], // 混在・tree 一致・pin 不一致
      [[pinCand, plain], resp(same, same), A, 0, J([pinCand, plain])],
      [[pinCand, pinCand2], resp(same, same), A, 0, J([pinCand, pinCand2])], // 同じ pins を共有する 2 組
      // 落ちる
      [[pinCand], resp(same, same, { ...okQ, q1b: o(O1) }), A, 0, '[]'],
      [[pinCand], resp(same, same, { ...okQ, q1b: o(null) }), A, 0, '[]'],
      [[pinCand], resp(same, same, { ...okQ, q1h: o(null), q1b: o(null) }), A, 0, '[]'], // null 同士は一致にしない
      [[pinCand], resp(same, same, { ...okQ, q1h: o('x'), q1b: o('x') }), A, 0, '[]'],
      [[pinCand], resp(same, same, { ...okQ, q1h: o('AB'.repeat(20)), q1b: o('AB'.repeat(20)) }), A, 0, '[]'],
      [[pinCand], resp(same, same, { ...okQ, q1h: o('ab'.repeat(21)), q1b: o('ab'.repeat(21)) }), A, 0, '[]'],
      [[pinCand], resp(same, same, { q0h: o(O1), q0b: o(O1), q1h: o(O2) }), A, 0, '[]'], // q1b の別名が欠落
      [[pinCand], resp(same, same, { p0h: o(O1), p0b: o(O1), p1h: o(O2), p1b: o(O2) }), A, 0, '[]'], // cov の p 別名しか無い
      [[pinCand], resp(same, same), J([pins[0]]), 0, '[]'], // 要素の pin が第 3 引数に無い
      [[pinCand], resp(same, same, { ...okQ, qnullh: o(O2), qnullb: o(O2) }), J([pins[0]]), 0, '[]'], // 一覧に無い pin は添字 null の別名で通さない
      [[pinCand], resp(same, tree(T1, ent('ci.yml', AGSHA2))), A, 0, '[]'], // base の blob の sha 違い
      [[pinCand], resp(tree(T1, ent('ci.yml', AGSHA2)), same), A, 0, '[]'], // HEAD の blob の sha 違い
      [[pinCand], resp(tree(T1, ent('x.yml', AGSHA)), same), A, 0, '[]'], // path が entries に無い
      [[pinCand], resp(tree(T1, ent('ci.yml', AGSHA, 'tree')), same), A, 0, '[]'],
      [[{ ...pinCand, path: '.github/workflows/sub/ci.yml' }], resp(tree(T2, ent('sub', AGSHA)), tree(T1, ent('sub', AGSHA))), A, 0, '[]'],
      [[pinCand], resp(null, null), A, 0, '[]'], // .github/workflows が無い
      // 判定不能
      [[pinCand], { errors: [{ message: 'x' }], data: { repository: { head: same, base: same, ...okQ } } }, A, 1, ''],
      [[pinCand], { data: { repository: null } }, A, 1, ''],
      [[pinCand], { data: { repository: { head: same, ...okQ } } }, A, 1, ''], // base の別名が無い
      [[pinCand], resp('x', same), A, 1, ''],
      [[pinCand], resp({ entries: 'x' }, same), A, 1, ''],
      [[pinCand], resp({ oid: 5, entries: files }, same), A, 1, ''], // 全組が pinPaths ありでも head の形の崩れは判定不能
      [[pinCand], resp(same, same, { ...okQ, q0h: o(5) }), A, 1, ''],
      [[pinCand], resp(same, same, { ...okQ, q0h: 'x' }), A, 1, ''],
      [[pinCand], resp(same, same), '{}', 1, ''],
      [[pinCand], resp(same, same), '"x"', 1, ''],
      ['x', resp(same, same), A, 1, ''],
      [[{ ...pinCand, pinPaths: [] }], resp(same, same), A, 1, ''],
      [[{ ...pinCand, pinPaths: 'x' }], resp(same, same), A, 1, ''],
      [[{ ...pinCand, pinPaths: [1] }], resp(same, same), A, 1, ''],
    ]
    const rows = cases.map(([c, r, a]) => ['mg_agg_pinned', J(c), typeof r === 'string' ? r : J(r), a])
    const res = table(bash, rows)
    cases.forEach(([, r, , rc, out], i) => assert.deepEqual(res[i], { rc, out }, `${i}: ${J(r)}`))

    // 第 3 引数が無い・空文字、および pinPaths の無い組だけ（非空の第 3 引数）は、2 引数と同じ出力
    const legacy = [
      [[pinCand], resp(diff, same)], // 2 引数では pinPaths の組も tree 不一致で落ちる
      [[pinCand], resp(same, same)],
      [[pinCand, plain], resp(same, same)],
      [[plain], resp(diff, same)],
      [[plain], resp(same, same)],
      [[plain], resp(null, same)],
      [[plain], resp('x', same)],
      [[plain], { errors: [{ message: 'x' }] }],
      ['x', resp(same, same)],
    ]
    const two = table(bash, legacy.map(([c, r]) => ['mg_agg_pinned', J(c), J(r)]))
    assert.equal(two[0].out, '[]')
    assert.equal(two[1].out, J([pinCand]))
    const empty = table(bash, legacy.map(([c, r]) => ['mg_agg_pinned', J(c), J(r), '']))
    assert.deepEqual(empty, two)
    const plainOnly = legacy.filter(([c]) => !Array.isArray(c) || !c.some((x) => x.pinPaths))
    const withAll = table(bash, plainOnly.map(([c, r]) => ['mg_agg_pinned', J(c), J(r), A]))
    const twoPlain = table(bash, plainOnly.map(([c, r]) => ['mg_agg_pinned', J(c), J(r)]))
    assert.deepEqual(withAll, twoPlain)
  })

  test(`${tag} mg_agg_pin_keys: 別名 q<i>h・q<i>b が全部あれば 0。欠落・errors・形の崩れ・N が number・非負・整数でない（負数・小数・文字列・null）は非ゼロ`, () => {
    const o = { oid: '33'.repeat(20) }
    const repo = { head: null, base: null, q0h: o, q0b: o, q1h: null, q1b: null }
    const resp = (r) => ({ data: { repository: r } })
    const { q1b: _drop, ...lack } = repo
    const cases = [
      [resp(repo), '2', 0],
      [resp(repo), '1', 0],
      [resp(repo), '0', 0],
      [resp(repo), '3', 1], // q2h・q2b が無い
      [resp(lack), '2', 1],
      [resp(repo), '-1', 1],
      [resp(repo), '-2', 1],
      [resp(repo), '1.5', 1],
      [resp(repo), '0.5', 1],
      [resp(repo), '"1"', 1],
      [resp(repo), 'null', 1],
      [{ errors: [{ message: 'x' }], data: { repository: repo } }, '1', 1],
      [{ data: { repository: null } }, '1', 1],
    ]
    const res = table(bash, cases.map(([r, n]) => ['mg_agg_pin_keys', J(r), n]))
    cases.forEach(([r, n, rc], i) => assert.equal(res[i].rc, rc, `${i}: n=${n} ${J(r)}`))
  })

  test(`${tag} mg_agg_cands: 宣言の pinPaths を候補へ持つ`, () => {
    const pins = ['scripts/ci-gate.sh', '.github/actions/x/action.yml']
    const cand = { path: CI_PATH, sha: AGSHA, suites: [5], pinPaths: pins }
    const withPins = table(bash, [['mg_agg_cands', J(AGG_RSC), J([ag(1, 'ci-complete', 5)]), J([{ ...decl(), pinPaths: pins }])]])
    assert.deepEqual(withPins[0], { rc: 0, out: J([cand]) })
  })

  test(`${tag} mg_agg_pin_keys: q の別名が全部あれば 0（null は「ある」扱い）。欠落・p の別名だけ・errors・形の崩れ・N が整数でないは非 0`, () => {
    const o = (oid) => ({ oid })
    const resp = (r) => ({ data: { repository: { head: {}, base: {}, ...r } } })
    const both = { q0h: o('1'), q0b: o('1'), q1h: null, q1b: null }
    const cases = [
      [resp(both), 2, 0], [resp(both), 0, 0], [resp({}), 0, 0],
      [resp({ q0h: o('1'), q0b: o('1'), q1h: o('1') }), 2, 1], // q1b の欠落
      [resp({ p0h: o('1'), p0b: o('1') }), 1, 1], // p の別名だけ
      [{ data: { repository: null } }, 1, 1],
      [{ errors: [{}], data: { repository: { head: {}, base: {}, q0h: null, q0b: null } } }, 1, 1],
      ['x', 1, 1],
      [resp(both), 'a', 1],
    ]
    const res = table(bash, cases.map(([r, n]) => ['mg_agg_pin_keys', typeof r === 'string' ? r : J(r), typeof n === 'string' ? n : String(n)]))
    cases.forEach(([r, , rc], i) => assert.equal(res[i].rc === 0 ? 0 : 1, rc, J(r)))
  })

  test(`${tag} mg_agg_run_row: 判定に要る項目だけの行へ畳む。形の崩れは判定不能`, () => {
    const w = (over = {}) => ({ path: CI_PATH, event: 'pull_request', head_sha: 'h', conclusion: 'success', id: 1, ...over })
    const cases = [
      [{ total_count: 1, workflow_runs: [w()] }, 0, '{"n":1,"r":[{"p":".github/workflows/ci.yml","e":"pull_request","h":"h"}]}'],
      [{ total_count: 0, workflow_runs: [] }, 0, '{"n":0,"r":[]}'],
      [{ total_count: 'x', workflow_runs: [] }, 1, ''],
      [{ total_count: 1 }, 1, ''],
      [{ total_count: 1, workflow_runs: ['x'] }, 1, ''],
      ['x', 1, ''],
      ['[]', 1, ''],
    ]
    const res = table(bash, cases.map(([r]) => ['mg_agg_run_row', typeof r === 'string' ? r : J(r)]))
    cases.forEach(([r, rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(r)))
  })

  test(`${tag} mg_agg_verified: 宣言の全 suite の run が 1 件で path・event・head_sha が合うときだけ、その宣言の suite を返す（結論は問わない）`, () => {
    const row = (over = {}) => ({ n: 1, r: [{ p: CI_PATH, e: 'pull_request', h: 'h', ...over }] })
    const cand = (suites, path = CI_PATH, sha = AGSHA) => ({ path, sha, suites })
    const cases = [
      [[cand([5])], { 5: row() }, 0, '[5]'],
      [[cand([5])], { 5: row({ e: 'pull_request_target' }) }, 0, '[5]'],
      [[cand([5])], { 5: row({ e: 'merge_group' }) }, 0, '[5]'],
      [[cand([5])], { 5: row({ e: 'push' }) }, 0, '[]'], // 通常の push の run は認めない
      [[cand([5])], { 5: row({ e: 'workflow_dispatch' }) }, 0, '[]'],
      [[cand([5])], { 5: row({ e: 'schedule' }) }, 0, '[]'],
      [[cand([5])], { 5: row({ p: '.github/workflows/other.yml' }) }, 0, '[]'], // path が宣言と違う
      [[cand([5])], { 5: row({ h: 'x' }) }, 0, '[]'], // head_sha が違う
      [[cand([5])], { 5: { n: 2, r: [row().r[0], row().r[0]] } }, 0, '[]'], // run が複数
      [[cand([5])], { 5: { n: 0, r: [] } }, 0, '[]'],
      [[cand([5])], { 5: { n: 1, r: [] } }, 0, '[]'],
      [[cand([5])], {}, 0, '[]'], // 照会していない suite
      [[cand([5, 6])], { 5: row(), 6: row({ e: 'push' }) }, 0, '[]'], // 宣言の suite の 1 件でも欠ければ宣言ごと返さない
      [[cand([5, 6])], { 5: row(), 6: row() }, 0, '[5,6]'],
      [[cand([5]), cand([6], '.github/workflows/g.yml', AGSHA2)], { 5: row(), 6: row() }, 0, '[5]'], // suite 6 の run の path は ci.yml。g.yml の宣言には束縛できない
      [[cand([5]), cand([6], '.github/workflows/g.yml', AGSHA2)], { 5: row(), 6: row({ p: '.github/workflows/g.yml' }) }, 0, '[5,6]'],
      [[cand([5], CI_PATH), cand([5], '.github/workflows/g.yml', AGSHA2)], { 5: row() }, 0, '[5]'], // 同じ suite を別 path の宣言が主張しても、path が合う宣言だけが通る
      [[], { 5: row() }, 0, '[]'],
      ['x', {}, 1, ''],
      [[cand([5])], 'x', 1, ''],
    ]
    const res = table(bash, cases.map(([c, rows]) => ['mg_agg_verified', typeof c === 'string' ? c : J(c), typeof rows === 'string' ? rows : J(rows), 'h']))
    cases.forEach(([c, , rc, out], i) => assert.deepEqual(res[i], { rc, out }, J(c)))
  })

  test(`${tag} mg_agg_drop: 成立した suite の Actions の check-run を結論を問わず外す（別 suite・別 App・suite id が数値でないものは残る）`, () => {
    const runs = [
      ag(1, 'a', 5), // 外れる
      ag(2, 'b', 5, { conclusion: 'skipped' }), // 兄弟の結論は問わない
      ag(3, 'c', 5, { conclusion: 'failure' }),
      ag(4, 'd', 6), // 別 suite は残る
      ag(5, 'e', 5, { app: { id: 1234, slug: 'example-app' } }), // 同 suite でも別 App は残る
      ag(6, 'f', 5, { app: { id: 15368, slug: 'evil' } }),
      ag(7, 'g', null, { check_suite: { id: null } }), // suite id が null は残る
    ]
    const names = (o) => JSON.parse(o).map((x) => x.name)
    const res = table(bash, [['mg_agg_drop', J(runs), '[5]'], ['mg_agg_drop', J(runs), '[]'], ['mg_agg_drop', J(runs), '[null]'], ['mg_agg_drop', 'x', '[5]']])
    assert.equal(res[0].rc, 0)
    assert.deepEqual(names(res[0].out), ['d', 'e', 'f', 'g'])
    assert.equal(names(res[1].out).length, 7)
    assert.equal(names(res[2].out).length, 7, 'null の suite は一致させない')
    assert.equal(res[3].rc, 1)
  })
}
