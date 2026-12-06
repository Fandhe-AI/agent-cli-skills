// scripts/lib/covered-checks-lib.sh（args.coveredChecks の除外の純関数）を表で単体検査する（Issue #1126）。
//
// 1 回の bash 起動で表の全ケースを source した関数へ渡し、1 行ずつ結果を返させる（gh を差し替えたスクリプト全体は merge-gate.test.mjs と observe-pr.test.mjs）。
// 契約の要点: gate の成立は「required に App ID 束縛で載る（助言的な観測では見ない）・同名の最新 attempt が全件その App の success・suite 1〜10 件」。
// 除くのは covers に一致し、同じ App・成立した suite・required に無い check-run だけ。想定外の形は非ゼロ return で何も出さない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes } from './lib/signed-output.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib', 'covered-checks-lib.sh')
const US = '\u001f'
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
    return { rc: Number(m[2]) === 0 ? 0 : 1, out: m[3] }
  })
}
const J = (x) => JSON.stringify(x)

const CI = 15368
const GATE = 'ai-review / ai-review-gate'
const COVERS = ['ai-review / codex / *', 'ai-review / antigravity / *', 'ai-review / local-llm / *']
const DECL = [{ gate: { app: 'github-actions', context: GATE }, covers: COVERS }]
const DECL_ID = [{ gate: { app: 'github-actions', context: GATE, id: CI }, covers: COVERS }]
const SUITE = 91
const run = (id, name, suite = SUITE, over = {}) => ({ id, name, status: 'completed', conclusion: 'success', app: { id: CI, slug: 'github-actions' }, check_suite: { id: suite }, ...over })
const RSC = [{ context: GATE, integration_id: CI }, { context: 'ci', integration_id: CI }]
const gateRuns = () => [run(20, GATE), run(21, 'ai-review / codex / review'), run(22, 'ai-review / local-llm / review', SUITE, { conclusion: 'failure' })]
const gates = (suites = [SUITE], id = CI) => [{ covers: COVERS, app: 'github-actions', id, suites }]

for (const bash of availableBashes()) {
  const tag = `[${bash}]`

  test(`${tag} cov_gate_suites: required に App ID 束縛で載り、同名の最新 attempt が全件その App の success なら成立（suite を返す）。欠ければ成立しない`, () => {
    const evil = { app: { id: 9, slug: 'evil' } }
    const cases = [
      ['成立', RSC, gateRuns(), DECL_ID, 0, J(gates())],
      ['gate が required に無い', [{ context: 'ci', integration_id: CI }], gateRuns(), DECL_ID, 0, '[]'],
      ['gate の integration_id が別 App', [{ context: GATE, integration_id: 9 }], gateRuns(), DECL_ID, 0, '[]'],
      ['gate の integration_id が null', [{ context: GATE, integration_id: null }], gateRuns(), DECL_ID, 0, '[]'],
      ['gate が failure', RSC, gateRuns().map((r) => (r.name === GATE ? { ...r, conclusion: 'failure' } : r)), DECL_ID, 0, '[]'],
      ['gate が skipped', RSC, gateRuns().map((r) => (r.name === GATE ? { ...r, conclusion: 'skipped' } : r)), DECL_ID, 0, '[]'],
      ['gate が in_progress', RSC, gateRuns().map((r) => (r.name === GATE ? { ...r, status: 'in_progress', conclusion: null } : r)), DECL_ID, 0, '[]'],
      ['gate が HEAD に無い', RSC, gateRuns().filter((r) => r.name !== GATE), DECL_ID, 0, '[]'],
      ['同名の gate が別 App だけ', RSC, gateRuns().map((r) => (r.name === GATE ? { ...r, ...evil } : r)), DECL_ID, 0, '[]'],
      ['同名の gate が別 App からも出ている', RSC, [...gateRuns(), run(30, GATE, 95, evil)], DECL_ID, 0, '[]'],
      ['別 suite に cancelled の gate が残る', RSC, [...gateRuns(), run(10, GATE, 89, { conclusion: 'cancelled' })], DECL_ID, 0, '[]'],
      ['同じ suite の再実行（古い failure・新しい success）', RSC, [run(5, GATE, SUITE, { conclusion: 'failure' }), ...gateRuns()], DECL_ID, 0, J(gates())],
      ['同じ suite の再実行（古い success・新しい failure）', RSC, [run(25, GATE, SUITE, { conclusion: 'failure' }), ...gateRuns()], DECL_ID, 0, '[]'],
      ['2 suite で success', RSC, [...gateRuns(), run(40, GATE, 92)], DECL_ID, 0, J(gates([SUITE, 92]))],
      ['成立した suite が 10 件', RSC, Array.from({ length: 10 }, (_, i) => run(100 + i, GATE, 200 + i)), DECL_ID, 0, J(gates(Array.from({ length: 10 }, (_, i) => 200 + i)))],
      ['成立した suite が 11 件', RSC, Array.from({ length: 11 }, (_, i) => run(100 + i, GATE, 200 + i)), DECL_ID, 0, '[]'],
      ['gate の check-run の id が数値でない（判定不能）', RSC, gateRuns().map((r) => (r.name === GATE ? { ...r, id: null } : r)), DECL_ID, 1, ''],
      ['gate の suite id が null（判定不能）', RSC, gateRuns().map((r) => (r.name === GATE ? { ...r, check_suite: { id: null } } : r)), DECL_ID, 1, ''],
      ['required ありで gate.id が無い（判定不能）', RSC, gateRuns(), DECL, 1, ''],
      ['助言的な観測（RSC null）は slug で照合し required を見ない', null, gateRuns(), DECL, 0, J(gates([SUITE], null))],
      ['助言的な観測で slug が違う', null, gateRuns().map((r) => (r.name === GATE ? { ...r, ...evil } : r)), DECL, 0, '[]'],
      ['助言的な観測で gate が未完了', null, gateRuns().map((r) => (r.name === GATE ? { ...r, status: 'queued', conclusion: null } : r)), DECL, 0, '[]'],
      ['runs が配列でない', RSC, { x: 1 }, DECL_ID, 1, ''],
    ]
    const got = table(bash, cases.map(([, rsc, runs, decl]) => ['cov_gate_suites', J(rsc), J(runs), J(decl)]))
    cases.forEach(([name, , , , rc, out], i) => {
      assert.equal(got[i].rc, rc, name)
      if (rc === 0) assert.deepEqual(JSON.parse(got[i].out), JSON.parse(out), name)
      else assert.equal(got[i].out, '', name)
    })
  })

  test(`${tag} cov_drop: covers に一致し、同じ App・成立した suite・required に無い check-run だけを除き、除いた名前を返す`, () => {
    const base = [run(20, GATE), run(1, 'ci', 50)]
    const cases = [
      ['covers の兄弟（failure・pending も）は除く', RSC, [...base, run(21, 'ai-review / codex / review'), run(22, 'ai-review / local-llm / review', SUITE, { conclusion: 'failure' }), run(23, 'ai-review / local-llm / post', SUITE, { status: 'in_progress', conclusion: null })], gates(),
        [20, 1], ['ai-review / codex / review', 'ai-review / local-llm / post', 'ai-review / local-llm / review']],
      ['別 suite の同名は残す', RSC, [...base, run(30, 'ai-review / local-llm / review', 99)], gates(), [20, 1, 30], []],
      ['別 App の同名は残す', RSC, [...base, run(30, 'ai-review / local-llm / review', SUITE, { app: { id: 9, slug: 'github-actions' } })], gates(), [20, 1, 30], []],
      ['covers に一致する required の context は残す', [...RSC, { context: 'ai-review / codex / review', integration_id: CI }], [...base, run(21, 'ai-review / codex / review')], gates(), [20, 1, 21], []],
      ['別の名前空間は残す', RSC, [...base, run(30, 'other / codex / review')], gates(), [20, 1, 30], []],
      ['前方一致は「接頭辞 + " / "」の下だけ（接頭辞そのもの・似た名前は残す）', RSC, [...base, run(30, 'ai-review / codex'), run(31, 'ai-review / codexx / y'), run(32, 'ai-review / codex /y')], gates(), [20, 1, 30, 31, 32], []],
      ['gate 自身は covers に当たらないので残す', RSC, base, gates(), [20, 1], []],
      ['成立した gate が無ければ何も除かない', RSC, [...base, run(21, 'ai-review / codex / review')], [], [20, 1, 21], []],
      ['suite id が null の check-run は残す', RSC, [...base, run(30, 'ai-review / codex / review', null)], gates(), [20, 1, 30], []],
      ['助言的な観測（RSC null・gate.id null）は slug で照合する', null, [...base, run(21, 'ai-review / codex / review'), run(30, 'ai-review / codex / x', SUITE, { app: { id: CI, slug: 'evil' } })], gates([SUITE], null), [20, 1, 30], ['ai-review / codex / review']],
    ]
    const got = table(bash, cases.map(([, rsc, runs, g]) => ['cov_drop', J(rsc), J(runs), J(g)]))
    cases.forEach(([name, , , , keptIds, dropped], i) => {
      assert.equal(got[i].rc, 0, name)
      const o = JSON.parse(got[i].out)
      assert.deepEqual(o.runs.map((r) => r.id), keptIds, name)
      assert.deepEqual(o.dropped, dropped, name)
      const allIds = runs => runs.map((r) => r.id)
      assert.deepEqual(o.ids, allIds(cases[i][2]).filter((x) => !keptIds.includes(x)).sort((a, b) => a - b), `${name}（除いた id）`)
    })
    const bad = table(bash, [['cov_drop', J(RSC), '"x"', J(gates())], ['cov_drop', J(RSC), J([]), '{}']])
    for (const b of bad) assert.deepEqual(b, { rc: 1, out: '' })
  })

  test(`${tag} cov_checks_filter: G0 で除いた名前の行だけを外した state の配列。形の崩れは判定不能`, () => {
    const rows = [{ name: 'ci', state: 'SUCCESS' }, { name: 'ai-review / local-llm / review', state: 'FAILURE' }, { name: 'ai-review / codex / review', state: 'PENDING' }]
    const got = table(bash, [
      ['cov_checks_filter', J(rows), J(['ai-review / local-llm / review'])],
      ['cov_checks_filter', J(rows), J(['ai-review / local-llm / review', 'ai-review / codex / review'])],
      ['cov_checks_filter', J(rows), '[]'],
      ['cov_checks_filter', J([{ state: 'SUCCESS' }]), '[]'],
      ['cov_checks_filter', '"x"', '[]'],
      ['cov_checks_filter', J(rows), 'null'],
    ])
    assert.deepEqual(got.map((g) => g.rc), [0, 0, 0, 1, 1, 1])
    assert.deepEqual(JSON.parse(got[0].out), ['SUCCESS', 'PENDING'])
    assert.deepEqual(JSON.parse(got[1].out), ['SUCCESS'])
    assert.deepEqual(JSON.parse(got[2].out), ['SUCCESS', 'FAILURE', 'PENDING'])
  })

  test(`${tag} cov_valid: aggregateChecks の name と同じ gate は受けない（他の受理条件は merge-gate-covered-parity.test.mjs）`, () => {
    const got = table(bash, [
      ['cov_valid', J(DECL), '[]'],
      ['cov_valid', J(DECL), J([{ name: GATE, path: '.github/workflows/a.yml', sha: 'e1'.repeat(20) }])],
      ['cov_valid', J(DECL), J([{ name: 'ci-complete', path: '.github/workflows/a.yml', sha: 'e1'.repeat(20) }])],
      ['cov_valid', 'x', '[]'],
    ])
    assert.deepEqual(got.map((g) => g.rc), [0, 1, 0, 1])
  })

  test(`${tag} 引数はちょうど 1 個の JSON 値だけを受ける: 宣言の後ろに別のキーを続けて runs・rsc を上書きする値は全関数で非ゼロ`, () => {
    const fake = J([run(99, GATE, 7)])
    const inj = `${J(DECL)},"runs":${fake}`
    const injId = `${J(DECL_ID)},"runs":${fake}`
    const got = table(bash, [
      ['cov_valid', inj, '[]'],
      ['cov_valid', `${J(DECL)} ${J(DECL)}`, '[]'],
      ['cov_valid', J(DECL), '[],"decl":[]'],
      ['cov_gate_suites', 'null', '[]', inj],
      ['cov_gate_suites', 'null', J(gateRuns()), `${J(DECL)},"rsc":null`],
      ['cov_gate_suites', `${J(RSC)},"runs":${fake}`, '[]', J(DECL_ID)],
      ['cov_gate_suites', J(RSC), J(gateRuns()), injId],
      ['cov_drop', 'null', `${J(gateRuns())},"gates":${J(gates())}`, '[]'],
      ['cov_checks_filter', J([{ name: 'ci', state: 'FAILURE' }]), '[],"rows":[]'],
      ['cov_checks_names', '[],"kept":[]', '[]', '[]'],
      ['cov_checks_confirm', '[],"ids":[]', '[]', '[]', '[]'],
      // 正しい形の対照
      ['cov_gate_suites', 'null', J(gateRuns()), J(DECL)],
    ])
    assert.deepEqual(got.map((g) => g.rc), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0])
    assert.deepEqual(got.slice(0, -1).map((g) => g.out), Array(11).fill(''))
  })

  test(`${tag} cov_checks_names: 除外前の全 check-run と status に除いていない同名が残る名前は外さない（checks 段で判定させる）`, () => {
    const codex = 'ai-review / codex / review'
    const llm = 'ai-review / local-llm / review'
    const got = table(bash, [
      ['cov_checks_names', J([codex, llm]), J([run(1, 'ci', 50), run(2, GATE)]), '[]'],
      ['cov_checks_names', J([codex, llm]), J([run(1, 'ci', 50), run(30, codex, 40, { conclusion: 'failure' })]), '[]'],
      ['cov_checks_names', J([codex, llm]), J([run(1, 'ci', 50)]), J([{ context: llm, state: 'failure' }])],
      ['cov_checks_names', J([]), J([run(1, 'ci', 50)]), '[]'],
      ['cov_checks_names', J([1]), '[]', '[]'],
      ['cov_checks_names', J([codex]), '{}', '[]'],
    ])
    assert.deepEqual(got.map((g) => g.rc), [0, 0, 0, 0, 1, 1])
    assert.deepEqual(got.slice(0, 4).map((g) => JSON.parse(g.out)), [[codex, llm], [llm], [codex], []])
  })

  test(`${tag} cov_drop: 除いた check-run の id が数値でなければ判定不能`, () => {
    const got = table(bash, [['cov_drop', J(RSC), J([run(20, GATE), run('x', 'ai-review / codex / review')]), J(gates())]])
    assert.deepEqual(got[0], { rc: 1, out: '' })
  })

  test(`${tag} cov_checks_confirm: 取り直した check-run が 1 件以上あって全部 G0 で除いた id で、同名の status も無い名前だけを返す（P0-2）`, () => {
    const codex = 'ai-review / codex / review'
    const llm = 'ai-review / local-llm / review'
    const names = J([codex, llm])
    const ids = J([21, 22])
    const g0 = [run(1, 'ci', 50), run(20, GATE), run(21, codex), run(22, llm, SUITE, { conclusion: 'failure' })]
    const got = table(bash, [
      ['cov_checks_confirm', names, ids, J(g0), '[]'],
      ['cov_checks_confirm', names, ids, J([...g0, run(30, llm, 99, { conclusion: 'failure' })]), '[]'],
      ['cov_checks_confirm', names, ids, J([...g0, run(30, codex, SUITE, { app: { id: 9, slug: 'evil' } })]), '[]'],
      ['cov_checks_confirm', names, ids, J(g0.map((r) => (r.name === codex ? { ...r, id: 31 } : r))), '[]'],
      ['cov_checks_confirm', names, ids, J(g0), J([{ context: llm, state: 'success' }])],
      ['cov_checks_confirm', names, ids, J(g0.filter((r) => r.name !== llm)), '[]'],
      ['cov_checks_confirm', names, ids, J(g0.map((r) => (r.name === codex ? { ...r, id: null } : r))), '[]'],
      ['cov_checks_confirm', names, '[]', J(g0), '[]'],
      ['cov_checks_confirm', J([1]), ids, J(g0), '[]'],
      ['cov_checks_confirm', names, J(['21']), J(g0), '[]'],
      ['cov_checks_confirm', names, ids, '{}', '[]'],
      ['cov_checks_confirm', names, ids, J(g0), 'null'],
    ])
    assert.deepEqual(got.map((g) => g.rc), [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1])
    assert.deepEqual(got.slice(0, 8).map((g) => JSON.parse(g.out)), [[codex, llm], [codex], [llm], [llm], [codex], [codex], [llm], []])
  })
}
