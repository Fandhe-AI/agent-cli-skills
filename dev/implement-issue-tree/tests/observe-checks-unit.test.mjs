// scripts/lib/observe-checks-lib.sh（observe-pr.sh の checks --until settled の分類だけの純関数）を、表で単体検査する回帰テスト
// （Issue #603 第 8 弾）。
//
// check-run の配列と commit status の配列を「合格 未完了 不合格」の件数に分類する規則を、git・gh を呼ばずに 1 回の bash 起動で
// 表の全ケースに当てる（スクリプト全体を偽 gh で走らせるケースは tests/observe-pr-checks-settled.test.mjs）。
// 契約: 合格 = success / neutral / skipped、未完了 = queued 系、それ以外（未知の語彙を含む）はすべて不合格。形の違う入力は件数を出さず rc 1。
// 利用できる bash（macOS の 3.2 と Homebrew の 5 など）をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, toolExists } from './lib/signed-output.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib', 'observe-checks-lib.sh')
const US = '\u001f'

const DRIVER = `
set -u
LC_ALL=C
export LC_ALL
. "$1" || exit 9
US=$(printf '\\037')
i=0
while IFS="$US" read -r runs sts; do
  rc=0
  out=$(checks_classify "$runs" "$sts") || rc=$?
  printf '%s %s [%s]\\n' "$i" "$rc" "$out"
  i=$((i + 1))
done
`

function table(bash, rows) {
  const lines = rows.map(([runs, sts]) => `${typeof runs === 'string' ? runs : JSON.stringify(runs)}${US}${typeof sts === 'string' ? sts : JSON.stringify(sts)}`).join('\n') + '\n'
  const r = spawnSync(bash, ['-c', DRIVER, 'driver', LIB], { input: lines, encoding: 'utf8' })
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  const out = r.stdout.split('\n').filter((l) => l !== '')
  assert.equal(out.length, rows.length, `行数が合わない:\n${r.stdout}`)
  return out.map((l, i) => {
    const m = /^(\d+) (\d+) \[(.*)\]$/.exec(l)
    assert.ok(m && Number(m[1]) === i, l)
    return { rc: Number(m[2]), out: m[3] }
  })
}

const run = (status, conclusion = null) => ({ status, conclusion })
const st = (state) => ({ state })

for (const bash of availableBashes()) {
  const tag = `[${bash}]`
  const t = (name, fn) => test(`${tag} ${name}`, { skip: !toolExists('jq') }, fn)

  t('checks_classify: check-run は conclusion（無ければ status）で 合格 / 未完了 / 不合格 に分かれる', () => {
    // [runs, statuses, 期待「合格 未完了 不合格」]
    const cases = [
      [[run('completed', 'success')], [], '1 0 0'],
      [[run('completed', 'neutral')], [], '1 0 0'],
      [[run('completed', 'skipped')], [], '1 0 0'],
      [[run('queued')], [], '0 1 0'],
      [[run('in_progress')], [], '0 1 0'],
      [[run('waiting')], [], '0 1 0'],
      [[run('pending')], [], '0 1 0'],
      [[run('requested')], [], '0 1 0'],
      [[run('completed', 'failure')], [], '0 0 1'],
      [[run('completed', 'cancelled')], [], '0 0 1'],
      [[run('completed', 'timed_out')], [], '0 0 1'],
      [[run('completed', 'action_required')], [], '0 0 1'],
      [[run('completed', 'stale')], [], '0 0 1'],
      [[run('completed', 'startup_failure')], [], '0 0 1'],
      // 未知の語彙は合格にも未完了にも倒さない（不合格側）
      [[run('completed', 'some_new_conclusion')], [], '0 0 1'],
      [[run('some_new_status')], [], '0 0 1'],
      // completed なのに conclusion が無い（想定外）も合格にしない
      [[run('completed')], [], '0 0 1'],
      // 混在
      [[run('completed', 'success'), run('in_progress'), run('completed', 'failure'), run('completed', 'skipped')], [], '2 1 1'],
      [[], [], '0 0 0'],
    ]
    const got = table(bash, cases.map(([a, b]) => [a, b]))
    cases.forEach(([a], i) => assert.deepEqual(got[i], { rc: 0, out: cases[i][2] }, JSON.stringify(a)))
  })

  t('checks_classify: commit status は state が success なら合格、pending なら未完了、それ以外は不合格（commit status だけの CI も数える）', () => {
    const cases = [
      [[], [st('success')], '1 0 0'],
      [[], [st('pending')], '0 1 0'],
      [[], [st('failure')], '0 0 1'],
      [[], [st('error')], '0 0 1'],
      [[], [st('something_else')], '0 0 1'],
      [[], [st('success'), st('success'), st('pending'), st('error')], '2 1 1'],
      // check-run と commit status は合算する
      [[run('completed', 'success')], [st('pending')], '1 1 0'],
    ]
    const got = table(bash, cases.map(([a, b]) => [a, b]))
    cases.forEach(([a, b], i) => assert.deepEqual(got[i], { rc: 0, out: cases[i][2] }, JSON.stringify([a, b])))
  })

  t('checks_classify: 進行中（status が未完了）の check-run は conclusion を持っていても未完了に数える', () => {
    const cases = [
      [[run('in_progress', 'success')], [], '0 1 0'],
      [[run('queued', 'failure')], [], '0 1 0'],
      [[run('completed', 'success'), run('in_progress', 'cancelled')], [], '1 1 0'],
    ]
    const got = table(bash, cases.map(([a, b]) => [a, b]))
    cases.forEach(([a], i) => assert.deepEqual(got[i], { rc: 0, out: cases[i][2] }, JSON.stringify(a)))
  })

  t('checks_classify: 同じ (app.id, name) の重複は id 最大の 1 件だけを数える。別 app・別名・id か名前が無い要素は畳まない', () => {
    const r = (id, name, conclusion, appId = 1) => ({ id, name, app: { id: appId }, status: 'completed', conclusion })
    const s = (id, context, state) => ({ id, context, state })
    const cases = [
      // cancelled が古く success が新しい → 合格 1
      [[r(1, 'build', 'cancelled'), r(2, 'build', 'success')], [], '1 0 0'],
      // 並び順が逆でも id 最大が勝つ
      [[r(2, 'build', 'success'), r(1, 'build', 'cancelled')], [], '1 0 0'],
      // 新しい方が failure なら不合格のまま
      [[r(1, 'build', 'success'), r(2, 'build', 'failure')], [], '0 0 1'],
      // 最新が進行中なら未完了
      [[r(1, 'build', 'cancelled'), { id: 2, name: 'build', app: { id: 1 }, status: 'in_progress', conclusion: null }], [], '0 1 0'],
      // app.id が違えば別の check
      [[r(1, 'build', 'cancelled', 1), r(2, 'build', 'success', 2)], [], '1 0 1'],
      // app.id が null・欠落（外部の check-run など）の同名は発行元を確かめられないので畳まず数える（新しい success が古い failure を消さない）
      [[{ id: 1, name: 'build', app: { id: null }, status: 'completed', conclusion: 'failure' }, { id: 2, name: 'build', app: { id: null }, status: 'completed', conclusion: 'success' }], [], '1 0 1'],
      [[{ id: 1, name: 'build', app: null, status: 'completed', conclusion: 'failure' }, { id: 2, name: 'build', app: null, status: 'completed', conclusion: 'success' }], [], '1 0 1'],
      [[{ id: 1, name: 'build', status: 'completed', conclusion: 'failure' }, { id: 2, name: 'build', status: 'completed', conclusion: 'success' }], [], '1 0 1'],
      // app 不明と app あるものも同じ check とみなさない
      [[{ id: 1, name: 'build', app: { id: null }, status: 'completed', conclusion: 'failure' }, r(2, 'build', 'success')], [], '1 0 1'],
      // 名前が違えば別の check
      [[r(1, 'a', 'cancelled'), r(2, 'b', 'success')], [], '1 0 1'],
      // id か名前が無い要素は畳まない
      [[{ name: 'x', status: 'completed', conclusion: 'cancelled' }, { name: 'x', status: 'completed', conclusion: 'success' }], [], '1 0 1'],
      [[{ id: 1, status: 'completed', conclusion: 'cancelled' }, { id: 2, status: 'completed', conclusion: 'success' }], [], '1 0 1'],
      // commit status は同じ context の id 最大
      [[], [s(1, 'ci', 'failure'), s(2, 'ci', 'success')], '1 0 0'],
      [[], [s(2, 'ci', 'success'), s(1, 'ci', 'failure'), s(3, 'other', 'pending')], '1 1 0'],
    ]
    const got = table(bash, cases.map(([a, b]) => [a, b]))
    cases.forEach(([a, b], i) => assert.deepEqual(got[i], { rc: 0, out: cases[i][2] }, JSON.stringify([a, b])))
  })

  t('checks_classify / checks_latest: id が null の commit status（GraphQL の rollup 由来）は context ごとに createdAt が最大の 1 件へ畳む。createdAt が無い・空・型が違う・同時刻は畳まない', () => {
    const g = (context, state, createdAt) => ({ id: null, context, state, ...(createdAt === undefined ? {} : { createdAt }) })
    const T1 = '2026-01-01T00:00:00Z'
    const T2 = '2026-01-02T00:00:00Z'
    const cases = [
      // 古い failure / pending は新しい success に負ける（並び順に依らない）
      [[], [g('ci', 'failure', T1), g('ci', 'success', T2)], '1 0 0'],
      [[], [g('ci', 'success', T2), g('ci', 'failure', T1)], '1 0 0'],
      [[], [g('ci', 'pending', T1), g('ci', 'success', T2)], '1 0 0'],
      // 新しい方が failure なら不合格
      [[], [g('ci', 'success', T1), g('ci', 'failure', T2)], '0 0 1'],
      // 別の context は別
      [[], [g('a', 'failure', T1), g('b', 'success', T2)], '1 0 1'],
      // 畳めない（createdAt が無い・空・文字列でない）ものは両方数える
      [[], [g('ci', 'failure'), g('ci', 'success')], '1 0 1'],
      [[], [g('ci', 'failure', ''), g('ci', 'success', '')], '1 0 1'],
      [[], [g('ci', 'failure', 1), g('ci', 'success', 2)], '1 0 1'],
      // 同時刻は先後が分からないので両方数える
      [[], [g('ci', 'failure', T1), g('ci', 'success', T1)], '1 0 1'],
      // 3 件で最新の 1 件
      [[], [g('ci', 'failure', T1), g('ci', 'pending', T2), g('ci', 'success', '2026-01-03T00:00:00Z')], '1 0 0'],
      // 数値 id の status は従来どおり id 最大の 1 件
      [[], [{ id: 1, context: 'ci', state: 'failure' }, { id: 2, context: 'ci', state: 'success' }], '1 0 0'],
    ]
    const got = table(bash, cases.map(([a, b]) => [a, b]))
    cases.forEach(([, b], i) => assert.deepEqual(got[i], { rc: 0, out: cases[i][2] }, JSON.stringify(b)))
    const latest = spawnSync(bash, ['-c', '. "$1" || exit 9; checks_latest statuses "$2"', 'x', LIB, JSON.stringify([g('ci', 'failure', T1), g('ci', 'success', T2), g('z', 'failure')])], { encoding: 'utf8' })
    assert.equal(latest.status, 0, latest.stderr)
    assert.deepEqual(JSON.parse(latest.stdout), [g('ci', 'success', T2), g('z', 'failure')])
  })

  t('checks_failed_names: 名前の検査は文字列の両端に固定する。末尾の改行・途中の改行・CR を含む名前は names に入れず unsafe に数える（#1137）', () => {
    const fn = (names) => {
      const runs = names.map((name, i) => ({ id: i + 1, name, app: { id: 1 }, status: 'completed', conclusion: 'failure' }))
      const r = spawnSync(bash, ['-c', '. "$1" || exit 9; checks_failed_names "$2" "[]"', 'x', LIB, JSON.stringify(runs)], { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(r.stdout)
    }
    assert.deepEqual(fn(['ok']), { failed: 1, names: ['ok'], unsafe: 0 })
    for (const bad of ['ok\n', 'a\nb', '\nok', 'ok\r', 'a\rb', 'ok\n\n', 'ok\r\n']) {
      assert.deepEqual(fn([bad]), { failed: 1, names: [], unsafe: 1 }, JSON.stringify(bad))
    }
    assert.deepEqual(fn(['ok', 'ok\n', 'fine']), { failed: 3, names: ['fine', 'ok'], unsafe: 1 })
    // 100 文字ちょうどは通り、101 文字・末尾の改行つきの 100 文字は通らない
    assert.deepEqual(fn(['a'.repeat(100)]), { failed: 1, names: ['a'.repeat(100)], unsafe: 0 })
    assert.deepEqual(fn(['a'.repeat(101)]), { failed: 1, names: [], unsafe: 1 })
    assert.deepEqual(fn(['a'.repeat(100) + '\n']), { failed: 1, names: [], unsafe: 1 })
  })

  t('checks_classify: 標準入力で渡すので 1 引数 128 KiB を超える入力（150 件 × 長い output.text）でも分類できる', () => {
    const big = 'x'.repeat(10000)
    const many = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: `job-${i}`, status: 'completed', conclusion: 'success', output: { text: big } }))
    const got = table(bash, [[many, []]])
    assert.deepEqual(got[0], { rc: 0, out: '150 0 0' })
  })

  t('checks_classify: 形の違う入力は件数を出さず rc 1 を返す（0 件に畳まない）', () => {
    const bad = [
      ['null', '[]'],
      ['[]', 'null'],
      ['{}', '[]'],
      ['[]', '{"state":"success"}'],
      ['["success"]', '[]'],
      [[{ conclusion: 'success' }], []], // status が無い
      [[{ status: 3 }], []],
      [[{ status: 'completed', conclusion: 5 }], []],
      [[], [{ context: 'ci' }]], // state が無い
      [[], [{ state: 1 }]],
      [[], ['success']],
      ['', ''],
    ]
    const got = table(bash, bad)
    got.forEach((g, i) => assert.deepEqual(g, { rc: 1, out: '' }, JSON.stringify(bad[i])))
  })
}
