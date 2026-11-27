// scripts/lib/fix-overlap-lib.sh（observe-pr.sh の fix-overlap モードの判定だけの純関数）を、表で単体検査する回帰テスト（Issue #910）。
//
// patch の追加行（新側の行番号）の数え方、スレッドの範囲との交差、新しいスレッドの条件（右側・line 非 null・コミットが範囲内）、
// threadIds の検証と上限、truncated（patch の無いファイル・capped）を、git・gh を呼ばず 1 回の bash 起動で表の全ケースに当てる。
// 利用できる bash（macOS の 3.2 と Homebrew の 5 など）をすべて回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, toolExists } from './lib/signed-output.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib', 'fix-overlap-lib.sh')

// 1 行 1 ケース（入力 JSON）を読み、`<番号> <rc> [<出力>]` を返す
const DRIVER = `
set -u
LC_ALL=C
export LC_ALL
. "$1" || exit 9
i=0
while IFS= read -r input; do
  rc=0
  out=$(printf '%s' "$input" | fix_overlap_count) || rc=$?
  printf '%s %s [%s]\\n' "$i" "$rc" "$out"
  i=$((i + 1))
done
`
// patch: 新側 10 行目から 4 行（文脈 10・削除・追加 11,12・文脈 13）
const PATCH = '@@ -1,3 +10,4 @@\n ctx\n-old\n+new1\n+new2\n ctx2'
const th = (id, line, over = {}) => ({ id, path: 'a.md', side: 'RIGHT', start: null, line, commit: 'c2', ...over })
const inp = (threads, files = [{ filename: 'a.md', patch: PATCH }], over = {}) => ({ threads, commits: ['c2'], files, capped: 0, ...over })
const res = (newThreads, overlap, threadIds = [], truncated = 0) => ({ newThreads, overlap, threadIds, truncated })

const CASES = [
  ['追加行に付いた新しいスレッドは重なり', inp([th('T1', 12)]), res(1, 1, ['T1'])],
  ['文脈行（10・13）は追加行ではない', inp([th('T1', 10), th('T2', 13)]), res(2, 0)],
  ['削除行は新側の番号を進めない（最初の追加は 11）', inp([th('T1', 11)]), res(1, 1, ['T1'])],
  ['hunk の外の行は重なりではない', inp([th('T1', 3), th('T2', 40)]), res(2, 0)],
  ['範囲 [start, line] が追加行と交わる（境界 start == 追加行）', inp([th('T1', 20, { start: 12 })]), res(1, 1, ['T1'])],
  ['範囲 [start, line] の end が追加行（境界 line == 追加行）', inp([th('T1', 11, { start: 5 })]), res(1, 1, ['T1'])],
  ['範囲が追加行に届かなければ重ならない', inp([th('T1', 9, { start: 5 })]), res(1, 0)],
  ['start が line より大きい不正な範囲は line だけで見る', inp([th('T1', 12, { start: 20 })]), res(1, 1, ['T1'])],
  ['左側（LEFT）のスレッドは新しいスレッドに数えない', inp([th('T1', 12, { side: 'LEFT' })]), res(0, 0)],
  ['line が null（ファイル単位）は数えない', inp([th('T1', null)]), res(0, 0)],
  ['最初のコメントのコミットが範囲外・null は新しくない', inp([th('T1', 12, { commit: 'c1' }), th('T2', 12, { commit: null })]), res(0, 0)],
  ['別のパスのスレッドは重ならない', inp([th('T1', 12, { path: 'b.md' })]), res(1, 0)],
  [
    '複数 hunk と +c だけの見出し（d 省略）',
    inp([th('T1', 1), th('T2', 31), th('T3', 32)], [{ filename: 'a.md', patch: '@@ -0,0 +1 @@\n+x\n@@ -30,2 +30,3 @@\n a\n+y\n b' }]),
    res(3, 2, ['T1', 'T2']),
  ],
  [
    '改行なしマーカー（\\）は行を進めない',
    inp([th('T1', 2)], [{ filename: 'a.md', patch: '@@ -1 +1,2 @@\n-a\n\\ No newline at end of file\n+a\n+b\n\\ No newline at end of file' }]),
    res(1, 1, ['T1']),
  ],
  ['patch の無いファイルに付いた新しいスレッドは truncated', inp([th('T1', 12)], [{ filename: 'a.md', patch: null }]), res(1, 0, [], 1)],
  ['変更ファイルに無いパスは truncated にも重なりにも数えない', inp([th('T1', 12)], []), res(1, 0)],
  ['capped は truncated に足す', inp([th('T1', 12)], [{ filename: 'a.md', patch: PATCH }], { capped: 1 }), res(1, 1, ['T1'], 1)],
  ['threadIds は文字集合を満たす ID だけ', inp([th('ok_1-A', 12), th('bad id!', 12)]), res(2, 2, ['ok_1-A'])],
  ['threadIds は 20 件まで（overlap は全件）', inp(Array.from({ length: 25 }, (_, i) => th(`T${i}`, 12))), res(25, 25, Array.from({ length: 20 }, (_, i) => `T${i}`))],
  ['空の入力は 0', inp([], []), res(0, 0)],
]

for (const bash of availableBashes()) {
  test(`[${bash}] fix_overlap_count: 新しいスレッドと追加行の重なりを表で数える`, { skip: !toolExists('jq') }, () => {
    const lines = CASES.map(([, input]) => JSON.stringify(input)).join('\n') + '\n'
    const r = spawnSync(bash, ['-c', DRIVER, 'driver', LIB], { input: lines, encoding: 'utf8' })
    assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
    const out = r.stdout.split('\n').filter((l) => l !== '')
    assert.equal(out.length, CASES.length, r.stdout)
    CASES.forEach(([name, , want], i) => {
      assert.equal(out[i], `${i} 0 [${JSON.stringify(want)}]`, name)
    })
  })

  test(`[${bash}] fix_overlap_count: 壊れた入力は rc 非 0（0 件に畳まない）`, { skip: !toolExists('jq') }, () => {
    const r = spawnSync(bash, ['-c', DRIVER, 'driver', LIB], { input: 'not json\n[1]\n', encoding: 'utf8' })
    assert.equal(r.status, 0)
    for (const l of r.stdout.split('\n').filter((x) => x !== '')) assert.match(l, /^\d+ [1-9]\d* \[\]$/, l)
  })
}
