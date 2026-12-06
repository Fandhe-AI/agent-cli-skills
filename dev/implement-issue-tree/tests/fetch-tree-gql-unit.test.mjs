// scripts/lib/fetch-tree-lib.sh の GraphQL 一括取得の部品（ft_batch_size・ft_gql_query・ft_gql_cursor_ok・FT_JQ_GQL）を表で単体検査する（Issue #1081）。
// 利用できる bash（macOS の 3.2 と Homebrew の 5 など）をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes } from './lib/signed-output.mjs'

const LIBDIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib')

function sh(bash, body) {
  const script = `set -u\nLC_ALL=C\n. "${LIBDIR}/signed-output.sh" || exit 9\n. "${LIBDIR}/base-merge-lib.sh" || exit 9\n. "${LIBDIR}/fetch-tree-lib.sh" || exit 9\n${body}`
  const r = spawnSync(bash, ['-c', script], { encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

const nodeOf = (n, state = 'OPEN', total = 0) => ({ number: n, state, title: `t${n}`, body: '', subIssuesSummary: { total } })
const resp = (parents) => ({ data: { repository: Object.fromEntries(parents.map((p, i) => [`p${i}`, p])) } })
const sub = (nodes, hasNextPage = false, endCursor = null) => ({ subIssues: { pageInfo: { hasNextPage, endCursor }, nodes } })

for (const bash of availableBashes()) {
  const tag = `fetch-tree-lib GraphQL [${bash}]`

  test(`${tag}: ft_batch_size は先頭の親から、エイリアス 20 個・子の見込み 100 件の小さい方で区切る（最低 1 個）`, () => {
    const cases = [
      ['5', ' 5:3 ', 1],
      ['1 2 3', ' 1:10 2:10 3:10 ', 3],
      ['1 2 3 4', ' 1:50 2:50 3:1 4:1 ', 2],
      ['1 2', ' 1:100 2:1 ', 1],
      ['1 2', ' 1:500 2:1 ', 1],
      ['1', ' 1:500 ', 1],
      [Array.from({ length: 25 }, (_, i) => i + 1).join(' '), ` ${Array.from({ length: 25 }, (_, i) => `${i + 1}:1`).join(' ')} `, 20],
    ]
    for (const [pending, totals, want] of cases) {
      const r = sh(bash, `ft_batch_size '${pending}' '${totals}'`)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(Number(r.stdout), want, `${pending} / ${totals}`)
    }
  })

  test(`${tag}: ft_gql_query の形（番号は検査済みの整数だけ・owner・name・カーソルは変数）`, () => {
    let r = sh(bash, 'ft_gql_query children "11 12"')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stdout.startsWith('query($owner:String!,$name:String!){repository(owner:$owner,name:$name){p0:issue(number:11){subIssues(first:100){'), r.stdout)
    assert.match(r.stdout, /p1:issue\(number:12\)/)
    r = sh(bash, 'ft_gql_query root 7')
    assert.match(r.stdout, /p0:issue\(number:7\)\{number state title body subIssuesSummary\{total\} repository\{nameWithOwner\} subIssues\(first:100\)/)
    r = sh(bash, 'ft_gql_query cont 7')
    assert.match(r.stdout, /^query\(\$owner:String!,\$name:String!,\$c0:String!\)/)
    assert.match(r.stdout, /subIssues\(first:100,after:\$c0\)/)
    for (const bad of ['ft_gql_query children "1 x"', 'ft_gql_query children ""', 'ft_gql_query children "1;2"', 'ft_gql_query root 0', 'ft_gql_query root "1)"', 'ft_gql_query cont 01', 'ft_gql_query nope 1']) {
      const b = sh(bash, bad)
      assert.notEqual(b.status, 0, bad)
      assert.equal(b.stdout, '', `${bad}: 不正な入力ではクエリを出さない`)
    }
  })

  test(`${tag}: ft_gql_cursor_ok は許可文字と長さ 200 まで`, () => {
    for (const [c, want] of [['Y3Vyc29yOjE=', true], ['a+b/c=_-', true], ['', false], ['a b', false], ['a"b', false], ['a{b', false], ['a$b', false], ['x'.repeat(200), true], ['x'.repeat(201), false]]) {
      const r = sh(bash, `ft_gql_cursor_ok '${c}'`)
      assert.equal(r.status === 0, want, JSON.stringify(c))
    }
  })

  const jqRun = (parents, nums, root = false) => {
    const input = JSON.stringify(resp(parents))
    const script = `printf '%s' "$1" | jq -r --argjson nums '${JSON.stringify(nums)}' --argjson root ${root} "$FT_JQ_GQL"`
    const r = sh(bash, `${script.replace('"$1"', `'${input.replace(/'/g, "'\\''")}'`)}`)
    return r
  }

  test(`${tag}: FT_JQ_GQL は親ごとに 1 行（親・hasNext・c+カーソル・-・-・REST 形の子の配列）へ正規化し、OPEN → open・CLOSED → closed に写す`, () => {
    const r = jqRun([sub([nodeOf(2), nodeOf(3, 'CLOSED', 1)], true, 'abc='), sub([])], [10, 11])
    assert.equal(r.status, 0, r.stderr)
    const lines = r.stdout.split('\n').filter((l) => l !== '')
    assert.equal(lines.length, 2)
    const f = lines[0].split('\t')
    assert.deepEqual(f.slice(0, 5), ['10', 'true', 'cabc=', '-', '-'])
    assert.deepEqual(JSON.parse(f[5]), [
      { number: 2, state: 'open', title: 't2', body: '', sub_issues_summary: { total: 0 } },
      { number: 3, state: 'closed', title: 't3', body: '', sub_issues_summary: { total: 1 } },
    ])
    assert.deepEqual(lines[1].split('\t').slice(0, 3), ['11', 'false', 'c'])
  })

  test(`${tag}: FT_JQ_GQL はルートの問い合わせで親自身の REST 形とリポジトリ名も出す`, () => {
    const p = { ...nodeOf(7, 'OPEN', 2), repository: { nameWithOwner: 'o/r' }, ...sub([nodeOf(8), nodeOf(9)]) }
    const r = jqRun([p], [7], true)
    assert.equal(r.status, 0, r.stderr)
    const f = r.stdout.trim().split('\t')
    assert.equal(f[3], 'o/r')
    assert.deepEqual(JSON.parse(f[4]), { number: 7, state: 'open', title: 't7', body: '', sub_issues_summary: { total: 2 } })
  })

  test(`${tag}: FT_JQ_GQL は errors・null ノード・未知の state・型の崩れを jq の error にする`, () => {
    const bads = [
      { ...resp([sub([])]), errors: [{ message: 'x' }] },
      { data: null },
      { data: { repository: { p0: null } } },
      resp([sub([null])]),
      resp([sub([nodeOf(2, 'MERGED')])]),
      resp([sub([nodeOf(2, 'open')])]),
      resp([sub([{ ...nodeOf(2), subIssuesSummary: undefined }])]),
      resp([sub([{ number: 2, state: 'OPEN', title: 't', subIssuesSummary: { total: 0 } }])]),
      resp([{ subIssues: { pageInfo: { hasNextPage: 'yes', endCursor: null }, nodes: [] } }]),
      resp([{ subIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: {} } }]),
    ]
    for (const b of bads) {
      const input = JSON.stringify(b)
      const r = sh(bash, `printf '%s' '${input.replace(/'/g, "'\\''")}' | jq -r --argjson nums '[1]' --argjson root false "$FT_JQ_GQL"`)
      assert.notEqual(r.status, 0, input)
    }
  })
}
