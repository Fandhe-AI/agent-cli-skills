// lib/audit-classify.sh（audit.sh の判定だけの純関数）を表で単体検査する。1 回の bash 起動で表全体を流す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASHES } from './lib/sandbox.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'manage-worktrees', 'scripts', 'lib', 'audit-classify.sh')
const US = '\u001f'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const NL = '@@'

// 各行 [関数名, 引数...]。出力は `<rc> <結果>`。
const DRIVER = `
set -u
LC_ALL=C
export LC_ALL
. "$1" || exit 9
US=$(printf '\\037')
nl() { printf '%s' "$1" | sed 's/@@/\\
/g'; }
while IFS="$US" read -r fn a b c d e f g h; do
  rc=0
  case "$fn" in
    repo) wa_github_repo "$a" || rc=$?; res=$WA_REPO ;;
    pr) wa_pr_summary "$a" "$b" "$(nl "$c")" || rc=$?; res="$WA_PR $WA_PR_MATCH" ;;
    merged) wa_merged "$a" "$b" "$c"; res=$WA_MERGED ;;
    class) wa_classify "$a" "$b" "$c" "$d" "$e" "$f" "$g" "$h"; res=$WA_CLASS ;;
    *) echo "unknown fn $fn" >&2; exit 8 ;;
  esac
  printf '%s %s\\n' "$rc" "$res"
done
`

function table(bash, rows) {
  const input = rows.map((r) => r.slice(0, -1).join(US)).join('\n') + '\n'
  const r = spawnSync(bash, ['-c', DRIVER, 'driver', LIB], { input, encoding: 'utf8' })
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  const lines = r.stdout.split('\n').filter((l) => l !== '')
  assert.equal(lines.length, rows.length, r.stdout)
  rows.forEach((row, i) => assert.equal(lines[i], row[row.length - 1], `行 ${i}: ${JSON.stringify(row)}`))
}

const row = (n, st, oid = A, base = 'main') => `${n} ${st} ${oid} ${base}`
const J = (...r) => r.join(NL)

// class: DIRTY UNTR IGN LOCKED PRUNABLE PR MERGED → 期待（HIDDEN は省略時 no）
const C = (d, u, i, l, p, pr, m, exp, h = 'no') => ['class', d, u, i, l, p, pr, m, h, exp]

const CASES = [
  // wip
  C('1', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 wip'),
  C('0', 'yes', 'no', 'no', 'no', 'none', 'ancestor', '0 wip'),
  C('0', 'no', 'yes', 'no', 'no', 'none', 'ancestor', '0 wip'),
  C('?', 'yes', 'no', 'no', 'no', 'none', 'ancestor', '0 wip'),
  C('3', 'no', 'no', 'no', 'no', 'open:5', 'no', '0 wip'),
  // open-pr
  C('0', 'no', 'no', 'no', 'no', 'open:5', 'no', '0 open-pr'),
  C('0', 'no', 'no', 'no', 'no', 'open:5', 'ancestor', '0 open-pr'),
  C('?', 'no', 'no', 'no', 'no', 'open:5', 'ancestor', '0 open-pr'),
  // safe
  C('0', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 safe'),
  C('0', 'no', 'no', 'no', 'no', 'merged:7', 'pr', '0 safe'),
  C('0', 'no', 'no', 'no', 'no', '-', 'ancestor', '0 safe'),
  C('0', 'no', 'no', 'no', 'no', 'closed:3', 'ancestor', '0 safe'),
  // review（fail-closed）
  C('0', 'no', 'no', 'no', 'no', '?', 'ancestor', '0 review'),
  C('?', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 review'),
  C('0', '?', 'no', 'no', 'no', 'none', 'ancestor', '0 review'),
  C('0', 'no', '?', 'no', 'no', 'none', 'ancestor', '0 review'),
  C('0', 'no', 'no', '?', 'no', 'none', 'ancestor', '0 review'),
  C('0', 'no', 'no', 'no', '?', 'none', 'ancestor', '0 review'),
  C('0', 'no', 'no', 'no', 'no', 'none', '?', '0 review'),
  C('0', 'no', 'no', 'no', 'no', 'none', 'no', '0 review'),
  C('0', 'no', 'no', 'yes', 'no', 'none', 'ancestor', '0 review'),
  C('0', 'no', 'no', 'no', 'yes', 'none', 'ancestor', '0 review'),
  C('', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 review'),
  C('0', 'no', 'no', 'no', 'no', 'bogus', 'ancestor', '0 review'),
  // assume-unchanged・skip-worktree（HIDDEN）は yes・不明・空なら safe にしない。wip・open-pr の優先は変えない
  C('0', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 review', 'yes'),
  C('0', 'no', 'no', 'no', 'no', '-', 'ancestor', '0 review', 'yes'),
  C('0', 'no', 'no', 'no', 'no', 'merged:7', 'pr', '0 review', '?'),
  C('0', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 review', ''),
  C('1', 'no', 'no', 'no', 'no', 'none', 'ancestor', '0 wip', 'yes'),
  C('0', 'no', 'no', 'no', 'no', 'open:5', 'no', '0 open-pr', 'yes'),
  // wa_merged
  ['merged', 'yes', 'none', 'no', '0 ancestor'],
  ['merged', 'yes', '?', 'no', '0 ancestor'],
  ['merged', 'no', 'merged:7', 'yes', '0 pr'],
  ['merged', '?', 'merged:7', 'yes', '0 pr'],
  ['merged', 'no', 'none', 'no', '0 no'],
  ['merged', 'no', 'open:2', 'no', '0 no'],
  ['merged', 'no', '?', 'no', '0 ?'],
  ['merged', 'no', '?', 'yes', '0 ?'],
  ['merged', '?', 'none', 'no', '0 ?'],
  ['merged', '?', '-', 'yes', '0 ?'],
  // wa_pr_summary
  ['pr', A, 'main', '', '0 none no'],
  ['pr', A, 'main', J(row(9, 'OPEN'), row(5, 'OPEN'), row(3, 'MERGED', A)), '0 open:5 no'],
  ['pr', A, 'main', row(7, 'MERGED', A, 'main'), '0 merged:7 yes'],
  ['pr', A, 'main', row(7, 'MERGED', B, 'main'), '0 merged:7 no'],
  ['pr', A, 'main', row(7, 'MERGED', A, 'dev'), '0 merged:7 no'],
  ['pr', A, '', row(7, 'MERGED', A, 'main'), '0 merged:7 no'],
  ['pr', A, 'main', J(row(8, 'MERGED', B), row(4, 'MERGED', A)), '0 merged:4 yes'],
  ['pr', A, 'main', J(row(8, 'CLOSED'), row(4, 'CLOSED')), '0 closed:4 no'],
  ['pr', A, 'main', row('x', 'OPEN'), '1 ? no'],
  ['pr', A, 'main', row(1, 'DRAFT'), '1 ? no'],
  ['pr', A, 'main', row(1, 'OPEN', 'a'.repeat(39)), '1 ? no'],
  ['pr', A, 'main', J(row(1, 'OPEN'), 'bad'), '1 ? no'],
  ['pr', A, 'main', `${row(1, 'OPEN')} extra`, '1 ? no'],
  // wa_github_repo
  ['repo', 'https://github.com/o/r.git', '0 o/r'],
  ['repo', 'https://github.com/o/r', '0 o/r'],
  ['repo', 'git@github.com:o/r.git', '0 o/r'],
  ['repo', 'git@github.com:o/r', '0 o/r'],
  ['repo', 'ssh://git@github.com/o/r.git', '0 o/r'],
  ['repo', 'https://github.com/o/r/', '1 '],
  ['repo', 'https://gitlab.com/o/r.git', '1 '],
  ['repo', 'https://ghe.example.com/o/r.git', '1 '],
  ['repo', '/tmp/o/r.git', '1 '],
  ['repo', 'https://github.com/o/r/extra', '1 '],
  ['repo', 'https://github.com/../r', '1 '],
  ['repo', 'https://github.com/o/..', '1 '],
  ['repo', 'https://github.com/o/r;x', '1 '],
  ['repo', 'https://github.com/o/r.git.git', '0 o/r.git'],
]

for (const bash of BASHES) {
  test(`audit-classify 純関数の表 (${bash})`, () => table(bash, CASES))
}
