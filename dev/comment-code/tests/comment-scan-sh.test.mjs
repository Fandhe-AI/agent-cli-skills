// comment-scan-sh.test.mjs — sh・bash の文脈追跡（comment-scan.awk の shscan。規則は references/sh-scan.md）の回帰テスト（#1118）。
// 契約: 追跡不能を後続の行へ持ち越さず（固着しない）、本物のヒアドキュメントの本文を strip で落として hint も空にする形（fail-open）を作らない。
// 再現（Bugbot の 7 件と、局所化・#1101 類型）の期待は、状態機械への置き換えの前後で変えていない。
// 判定は awk の実装ごと（PATH の awk・gawk・mawk のうち見つかったもの）に流し、実装間で出力が一致することも見る。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { SCRIPTS, REPO, BASHES, baseEnv, cleanup } from './lib/harness.mjs'

after(cleanup)
const AWK = join(SCRIPTS, 'comment-scan.awk')
const CORPUS = join(REPO, 'dev', 'comment-code', 'tests', 'fixtures', 'sh-corpus', 'corpus.json')

// 見つかった awk 実装。同じ実体は 1 つにまとめる（ubuntu の awk は mawk へのリンク）。
function findAwks() {
  const found = []
  const seen = new Map()
  for (const name of ['awk', 'gawk', 'mawk']) {
    const r = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
    const bin = r.status === 0 ? r.stdout.trim() : ''
    if (!bin) { found.push({ name, bin: null }); continue }
    const real = realpathSync(bin)
    if (seen.has(real)) { found.push({ name, bin: null, same: seen.get(real) }); continue }
    seen.set(real, name)
    found.push({ name, bin })
  }
  return found
}
const IMPLS = findAwks()

function awkOf(bin) {
  const env = baseEnv({ LC_ALL: 'C' })
  return (mode, name, input) => {
    const r = spawnSync(bin, ['-v', `mode=${mode}`, '-v', `name=${name}`, '-f', AWK], { input, encoding: 'utf8', env })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
}

// 末尾の固着の検出用。`y=1 # z <<EOF` は行末コメントの中なので開始ではなく、`# c2` はコメントとして消える。
const PROBE = 'y=1 # z <<EOF\n# c2\nw=1\n'
const TAIL = 'y=1 # z <<EOF\nw=1\n'
const SH = 'a.sh'

// [名前, 入力, 期待する strip, 期待する hint]
const REPRO = [
  ['1: $( ) を閉じた後の "…<<EOF…"', `x=$(echo a); echo "a <<EOF b"\n# c1\n${PROBE}`, `x=$(echo a); echo "a <<EOF b"\n${TAIL}`, ''],
  ['1\': $( ) の後の "${z} <<EOF"（hint は空）', `x=$(echo a); y="\${z} <<EOF"\n# c1\n${PROBE}`, `x=$(echo a); y="\${z} <<EOF"\n${TAIL}`, ''],
  ['1\'\': "a$b <<EOF"（同上）', `echo "a$b <<EOF"\n# c1\n${PROBE}`, `echo "a$b <<EOF"\n${TAIL}`, ''],
  ['2: [[ の中の # はコメント', `[[ $x == a # c <<EOF\n]]\n# c1\n${PROBE}`, `[[ $x == a # c <<EOF\n]]\n${TAIL}`, ''],
  ['3: $ を含む "…<<EOF…"', `echo "v=$x <<EOF y"\n# c1\n${PROBE}`, `echo "v=$x <<EOF y"\n${TAIL}`, ''],
  ['4a: \\" を含む "…<<EOF…"', `echo "a\\" <<EOF b"\n# c1\n${PROBE}`, `echo "a\\" <<EOF b"\n${TAIL}`, ''],
  ['4b: 引用符の中のバッククォートで固着しない', 'echo "`date`" # c\n# c1\n' + PROBE, 'echo "`date`" # c\n' + TAIL, ''],
  ['5: 偶数個の \\ の後の空白は語の途中ではない', `echo a\\\\\\\\ \\\n# c1\n${PROBE}`, `echo a\\\\\\\\ \\\n# c1\n${TAIL}`, ''],
  ...[
    ['(for', '(for ((i=0;i<1<<n;i++)); do :; done)'],
    ['{ for', '{ for ((i=0;i<1<<n;i++)); do :; done; }'],
    ['if x; then for', 'if :; then for ((i=0;i<1<<n;i++)); do :; done; fi'],
    ['while :; do for', 'while :; do for ((i=0;i<1<<n;i++)); do :; done; break; done'],
    ['! for', '! for ((i=0;i<1<<n;i++)); do :; done'],
  ].map(([n, line]) => [`6: ${n} ((…;…<<n;…))`, `${line}\n# c1\n${PROBE}`, `${line}\n${TAIL}`, '']),
  ['7: for の算術の << を終端語にしない', `{ for ((i=0;i<1<<EOF;i++)); do :; done; }\n# c1\n${PROBE}`, `{ for ((i=0;i<1<<EOF;i++)); do :; done; }\n${TAIL}`, ''],
]

// 以前の Bugbot 指摘（#1100・#1112）と #1101 の許容類型のうち、状態機械への置き換え前から正しかった形。変えない。
// hint が null の行は strip だけを固定する（hint 1 は中に case の語がある $( ) の閉じの保守側の規則による）。
const PINNED = [
  ['#1100: $((…)) を含む for の算術', `for ((i=0; i<$((1<<n)); i++)); do :; done\n# c1\n${PROBE}`, `for ((i=0; i<$((1<<n)); i++)); do :; done\n${TAIL}`, ''],
  ['#1100: [[ ]] の後の行末コメント', `[[ a == a ]] # x <<EOF\n# c1\n${PROBE}`, `[[ a == a ]] # x <<EOF\n${TAIL}`, ''],
  ['#1100: 関数定義の後の行末コメント', `f() { :; } # 1 << k\n# c1\n${PROBE}`, `f() { :; } # 1 << k\n${TAIL}`, ''],
  ['#1100: サブシェルの後の行末コメント', `(echo a) # 1 << k\n# c1\n${PROBE}`, `(echo a) # 1 << k\n${TAIL}`, ''],
  ...[
    ['&& for', ': && for ((i=0;i<1<<n;i++)); do :; done'],
    ['$(for', 'x=$(for ((i=0;i<1<<n;i++)); do :; done)'],
  ].map(([n, line]) => [`6 の前置き: ${n}（置き換え前から正しい）`, `${line}\n# c1\n${PROBE}`, `${line}\n${TAIL}`, '']),
  ['語の途中の for は前置きに限らず従来どおり（x=1;for）', `x=1;for ((i=0;i<1<<n;i++)); do :; done\n# c1\n${PROBE}`, `x=1;for ((i=0;i<1<<n;i++)); do :; done\n${TAIL}`, ''],
  ['#1112: case の語を含む $( ) の後の本物のヒアドキュメント', 'x=$(echo case); cat <<EOF # 1 << k\n# in\nEOF\n# c\ny\n', 'x=$(echo case); cat <<EOF # 1 << k\n# in\nEOF\ny\n', null],
  ['#1112: 対応の無い ) の後でも中和済みの << が終端語を奪わない', "case $v in a) echo 'a <<X'; cat <<EOF\n# in\nEOF\n;; esac\n# c\ny\n", "case $v in a) echo 'a <<X'; cat <<EOF\n# in\nEOF\n;; esac\ny\n", ''],
]

// 本物のヒアドキュメント（bash で本文が読まれる形）。strip は本文を残す。fail-open の対照で、PR B の後も変えない。
const REAL = [
  'x=$(echo a); cat <<EOF\n# in\nEOF\n',
  'x=$(echo a); echo "v=$x" <<EOF\n# in\nEOF\n',
  'echo "a <<X" "$y"; cat <<EOF\n# in\nEOF\n',
  '[[ $x == a ]] && cat <<EOF\n# in\nEOF\n',
  '{ for ((i=0;i<1<<n;i++)); do cat <<EOF\n# in\nEOF\ndone; }\n',
  '(for ((i=0;i<1<<n;i++)); do cat <<EOF\n# in\nEOF\ndone)\n',
  'echo "`date`" ; cat <<EOF\n# in\nEOF\n',
  'echo a\\\\\\\\ ; cat <<EOF\n# in\nEOF\n',
  'x=$(cat <<EOF\n# in\nEOF\n)\n',
  'case $v in a) cat <<EOF\n# in\nEOF\n;; esac\n',
]

// 空白の後の行継続（引数の途中）。次の行頭の語はコマンドの位置ではないので、case・[[ 等も引数で、<<EOF は本物の開始。本文は残り、hint は空。
// bash では `echo foo \<改行>case <<EOF` は `echo foo case <<EOF` と同じ（#1118・Bugbot）。
const CONT = [
  ['空白の後の継続 + case', 'echo foo \\\ncase <<EOF\n# in\nEOF\n'],
  ['TAB の後の継続 + case', 'echo foo\t\\\ncase <<EOF\n# in\nEOF\n'],
  ['次の行が字下げされた case', 'echo foo \\\n  case <<EOF\n# in\nEOF\n'],
  ['複数行の継続 + case', 'echo a \\\n  b \\\n  case <<EOF\n# in\nEOF\n'],
  ['空白だけの継続行をはさむ + case', 'echo a \\\n\\\ncase <<EOF\n# in\nEOF\n'],
  ['$( ) の中の継続 + case', 'x=$(echo foo \\\ncase <<EOF\n# in\nEOF\n)\n'],
  ...['[[', 'for', 'select', 'if', 'while', 'until', '{', '!', 'then', 'time'].map((k) => [`空白の後の継続 + ${k}`, `echo foo \\\n${k} <<EOF\n# in\nEOF\n`]),
  ['空白なしの継続 + case（語の続き）', 'echo foo\\\ncase <<EOF\n# in\nEOF\n'],
  ['継続の次がコメント行で、その次の行は新しいコマンド', 'echo foo \\\n# c\ncat <<EOF\n# in\nEOF\n'],
]
// 継続の前がコマンドの位置なら、次の行頭もコマンドの位置のまま（持ち越しの対照。本物の case）。
const CONT_CP = [
  ['&& の後の継続 + case', 'true && \\\ncase $v in a) cat <<EOF\n# in\nEOF\n;; esac\n'],
  ['if の後の継続 + case', 'if \\\ncase $v in a) cat <<EOF\n# in\nEOF\n;; esac\nthen :; fi\n'],
  ['; の後の継続 + case', 'true; \\\ncase $v in a) cat <<EOF\n# in\nEOF\n;; esac\n'],
]

// 複数行の引用符（#1121）。中の行 `# in` は文字列の中身。枠を行をまたいで持ち越すので strip に残り、変更は照合で NG になる。hint は空。
const MLQ = [
  ["'…'", "x='\n# in\n'\n"],
  ['"…"', 'x="a\n# in\nb"\n'],
  ["$'…'", "x=$'a\n# in\n'\n"],
  ['"$( "…" )"', 'x="$(echo "\n# in\n")"\n'],
  ["${y:-'…'}", "x=${y:-'a\n# in\n'}\n"],
  ["\"$(jq '…')\"", "x=\"$(jq -r '\n# in\n.a')\"\n"],
  ["閉じ行で次の引用符を開く（'; y='）", "x='a\n# in\n'; y='b\n# in\n'\n"],
  ['空白の後の継続行で開く', "echo a \\\n  'x\n# in\n'\n"],
]
// 要目視（hint 1）を残す形。openq と状態機械が食い違う行（;# と $( の直後の # は、状態機械がコメント、openq が文字と読む）・判定不能の行と、
// bash がコメントと読む # を状態機械も openq も文字と読む形（$' のある行。両方が同じ向きに誤る。引用符の内外が反転し得る）。
// 3 つ目は hint。一度合わない行があると（qbad）、以降は openq が真の行をすべて出す。
const MLQ_KEEP = [
  ["食い違い: $'…' の中の \\'（openq は開いたと読み、状態機械は閉じたと読む）", "echo $'it\\'s'\n", '1:1\n'],
  ["判定不能の行で開く（\"${y:-'…）", "x=\"${y:-'a\n# in\n'}\"\n", '1:1,3\n'],
  ["メタ文字の直後の #（;#）に ' がある", "echo a;# don't\nx='\n# in\n'\necho b;# don't\n", '1:1,2,4,5\n'],
  ["$' のある行の行末コメントに ' がある", "echo $'a' # it's\nx='\n# in\n'\necho $'b' # it's\n", '1:2,4\n'],
  ["$( の直後の # に ' がある", "x=$(# it's\necho a\n)\ny='\n# in\n'\n", '1:1,4,6\n'],
  // 生成器の例: 1 行目でずれた後、openq に見えないバッククォートの中で閉じ、ずれたまま別の行で読みが合う。ずれた後は外さない（qbad）
  ["ずれた後に読みが合う行（$' の行・バッククォート）", "echo $'a' # it's\nx=`echo 'a\n# in\n'`\nx=1;# it's\n", '1:4,5\n'],
  ...["'", '"'].map((q) => [`ヒアドキュメントの開始行が ${q} の内側で終わる`, `cat <<EOF ${q}a\nb${q}\nbody\nEOF\ny='\n# in\n'\nx=1 # it's\n`, '1:1,5,7\n']),
]
// ヒアドキュメントの開始行で、<< より後ろに開いた枠（引用符・$( )・${ }・バッククォート・<( )）が行末に残る形。
// bash は枠を閉じてから本文に入るが、状態機械は次の行から本文として読み、本物の本文（# in）を落とす。要目視（hint 1）にする。
// 3 つ目は hint。引用符で終わる開始行は以降の openq と合わなくなり（qbad）、閉じる 3 行目も出る。
const HD_LATE = [
  ['"$(', 'cat <<EOH "$(echo a\nEOH\nb)"\n# in\nEOH\n', '1:1\n'],
  ['"${x:-$(', 'cat <<EOH "${x:-$(echo a\nEOH\nb)}"\n# in\nEOH\n', '1:1\n'],
  ['"`', 'cat <<EOH "`echo a\nEOH\nb`"\n# in\nEOH\n', '1:1\n'],
  ['"$(echo $(', 'cat <<EOH "$(echo $(echo a\nEOH\nb))"\n# in\nEOH\n', '1:1\n'],
  ['$(', 'cat <<EOH $(echo a\nEOH\nb)\n# in\nEOH\n', '1:1\n'],
  ['${x:-$(', 'cat <<EOH ${x:-$(echo a\nEOH\nb)}\n# in\nEOH\n', '1:1\n'],
  ['`', 'cat <<EOH `echo a\nEOH\nb`\n# in\nEOH\n', '1:1\n'],
  ['$(echo $(', 'cat <<EOH $(echo $(echo a\nEOH\nb))\n# in\nEOH\n', '1:1\n'],
  ['<(', 'cat <<EOH <(echo a\nEOH\nb)\n# in\nEOH\n', '1:1\n'],
  ['"（引用符だけ）', 'cat <<EOH "a\nEOH\nb"\n# in\nEOH\n', '1:1,3\n'],
  ['$( を閉じてから開く', 'x=$(cat <<EOH) "a\nEOH\nb"\n# in\nEOH\n', '1:1,3\n'],
]
// << と同じ枠の中で次の行へ進む形は、本文が次の行から始まる。今までどおり本文を残し、hint は空。
const HD_SAME = [
  ['x="$(cat <<EOH', 'x="$(cat <<EOH\n# in\nEOH\n)"\n'],
  ['x=$(cat <<EOH', 'x=$(cat <<EOH\n# in\nEOH\n)\n'],
  ['cat <<EOH; case a in', 'cat <<EOH; case a in\n# in\nEOH\na) ;; esac\n'],
  ['cat <<EOH | (while', 'cat <<EOH | (while read x; do\n# in\nEOH\necho; done)\n'],
]
// $( の中の function 名前 { の中の case。状態機械はパターンの ) で外側の $( を閉じ、次の " で引用符まで閉じたと読む（openq も同じ向きに誤る）。
// 読みは変えず（strip は main と同じ）、要目視（hint 1）にする。
const FN_CASE = ['x="$(function f { case $v in a) echo "a\n# in\n";; esac; }; f)"\n', "x=\"$(function f { case $v in a) echo 'a\n# in\n';; esac; }; f)\"\n"]

// 演算子の直後の #（bash はコメントと読む）と、( が直後に続く予約語。どの形も bash は `# in` をヒアドキュメントの本文として読む。
// 期待は本文を strip に残すこと。hint は空か、bash の解釈が分かれる形だけ 1（3 つ目）。
const OP_HASH = [
  [';#', 'x=1;# c <<X\ncat <<EOF\nX\n# in\nEOF\n', ''],
  ['|#', 'x=1 |# c <<X\ncat <<EOF\nX\n# in\nEOF\n', ''],
  ['&#', 'x=1 &# c <<X\nwait; cat <<EOF\nX\n# in\nEOF\n', ''],
  [';;#', 'case a in a) :;;# c <<X\nesac\ncat <<EOF\nX\n# in\nEOF\n', ''],
  ['<(#', 'cat <(#c <<X\ncat <<EOF\nX\n# in\nEOF\n)\n', ''],
  ['"$(#', 'echo "$(#c <<X\ncat <<EOF\nX\n# in\nEOF\n)"\n', ''],
  ['=(#', 'a=(#c <<X\n1)\ncat <<EOF\nX\n# in\nEOF\n', ''],
  [';\\ の次の行頭の #', 'x=1;\\\n# c <<X\ncat <<EOF\nX\n# in\nEOF\n', ''],
]
const PAREN_KW = [
  ['in(', 'case a in(a) cat <<EOF\n# in\nEOF\n;; esac\ncase b in b) :;; esac\n', ''],
  ['[[(', '[[(a == a) || case == x ]] && cat <<EOF\n# in\nEOF\n', ''],
  ['if(', 'if(cat <<EOF\n# in\nEOF\n) then :; fi\n', ''],
  ['!(（extglob が有効なら語になるので要目視）', 'if !(cat <<EOF); then :; fi\n# in\nEOF\n', '1:1\n'],
]
// 文字として読む #（[[ ]] の =~ の中・語の途中・エスケープの後）。後ろの << を開始として採り、本文を残して要目視にする。
const OP_HASH_CHAR = [
  ['[[ ]] の =~ の |#', '[[ ab =~ a|#b ]] && cat <<EOF\n# in\nEOF\n', '1:1\n'],
  ['$( ) の閉じの直後の #', 'cat $(:)#x - <<EOF\n# in\nEOF\n', '1:1\n'],
  ['エスケープした ; の直後の #', 'cat - a\\;#x <<EOF\n# in\nEOF\n', '1:1\n'],
  ...['time -p', 'time --', 'time -p --', 'coproc'].map((k) => [`${k} [[ ]] の =~ の |#`, `${k} [[ ab =~ a|#b ]] && cat <<EOF\n# in\nEOF\n`, '1:1\n']),
]

describe('sh の文脈追跡（comment-scan.awk）', () => {
  const outputs = new Map()
  for (const impl of IMPLS) {
    if (!impl.bin) {
      it(`${impl.name}: ${impl.same ? `${impl.same} と同じ実体のため省く` : '見つからないため省く'}`, { skip: true }, () => {})
      continue
    }
    const run = awkOf(impl.bin)
    const strip = (input) => run('strip', SH, input)
    const hint = (input) => run('hint', SH, input)

    describe(`${impl.name}`, () => {
      describe('#1118 の再現（正しい strip と空の hint）', () => {
        for (const [name, input, expStrip, expHint] of REPRO) {
          it(name, () => {
            assert.equal(strip(input), expStrip)
            assert.equal(hint(input), expHint)
          })
        }
      })

      describe('空白の後の行継続は、次の行頭をコマンドの位置にしない（#1118・Bugbot）', () => {
        for (const [name, input] of CONT) {
          it(name, () => {
            assert.match(strip(`${input}# c\ny\n`), /\n# in\nEOF\n/)
            assert.equal(hint(input), '')
          })
        }
        it('継続の前に # が付く行（コメントの中の \\ は継続ではない）は、次の行をコマンドの位置のまま読む', () => {
          assert.match(strip('echo foo # c \\\ncase $v in a) cat <<EOF\n# in\nEOF\n;; esac\n# c\ny\n'), /\n# in\nEOF\n/)
        })
        for (const [name, input] of CONT_CP) {
          it(`持ち越し: ${name}`, () => {
            assert.match(strip(`${input}# c\ny\n`), /\n# in\nEOF\n/)
            assert.equal(hint(input), '')
          })
        }
      })

      describe('局所化と #1101 類型の期待（判定不能は行の中だけ。固着しない）', () => {
        it('曖昧な (( の 2 行後でも固着しない。その行は hint 1', () => {
          const input = `(( x = 1 +\n2 ))\n# c1\n${PROBE}`
          assert.equal(strip(input), `(( x = 1 +\n2 ))\n${TAIL}`)
          assert.equal(hint(input), '1:1\n')
        })
        it('case の行末コメントは、コメントとして切る（#1101 の許容類型の精度向上）', () => {
          assert.equal(strip(`case $x in a) echo # 1 << k\n# c1\n${PROBE}`), `case $x in a) echo # 1 << k\n${TAIL}`)
        })
        it('持ち越した extglob の中の行頭 # は行ごとコメントにせず、本文を残す。hint は 1', () => {
          const input = 'echo !(a|\n#c) <<EOF\n# in\nEOF\n# c\ny\n'
          assert.equal(strip(input), 'echo !(a|\n#c) <<EOF\n# in\nEOF\ny\n')
          assert.equal(hint(input), '1:1\n')
        })
      })

      describe('固着の後の複数行 extglob（本文を落とさず hint 1。以前は本文を落とし、hint も空だった）', () => {
        it('実例: バッククォートの行の後の `echo @(a|` の次の行頭 # は、本文を落とさず hint 1', () => {
          const input = 'echo "`date`"\necho @(a|\n#c) <<EOF\n# in\nEOF\n# c\ny\n'
          assert.ok(strip(input).includes('\n# in\nEOF\n'))
          assert.equal(hint(input), '1:2\n')
        })
        it('対照: 前の行にバッククォートが無い同じ形も hint 1（#1101 の許容類型）', () => {
          assert.equal(hint('echo a\necho @(a|\n#c) <<EOF\n# in\nEOF\n# c\ny\n'), '1:2\n')
        })
      })

      describe('既に正しかった形の固定（状態機械の後も変えない）', () => {
        for (const [name, input, expStrip, expHint] of PINNED) {
          it(name, () => {
            assert.equal(strip(input), expStrip)
            if (expHint !== null) assert.equal(hint(input), expHint)
          })
        }
        it('本物のヒアドキュメントは本文を残す（fail-open の対照）', () => {
          for (const input of REAL) assert.match(strip(`${input}# c\ny\n`), /\n# in\nEOF\n/, input)
        })
        it('固着の対照: 後続の行末コメントの << は、PROBE の前に何があっても開始ではない（引用符・算術が閉じた行）', () => {
          for (const head of ['echo "a" # c', 'echo $((1<<2))', 'x=$(echo a)', "echo 'a <<EOF'", 'let "x=1<<n"']) {
            assert.equal(strip(`${head}\n# c1\n${PROBE}`), `${head}\n${TAIL}`, head)
          }
        })
        it('ファイル末尾で引用符が開いたままなら hint 1', () => {
          assert.equal(hint(`x="a\n# c1\n${PROBE}`), '1:1\n')
        })
      })

      describe('枠のスタックの規則（references/sh-scan.md）', () => {
        it('複数行の引用符の中は、行頭が # の行も空行も V として残す', () => {
          assert.equal(strip("x='a\n\n# in\n'\n# c\ny\n"), "x='a\n\n# in\n'\ny\n")
          assert.equal(strip('x="a\n\n# in\n"\n# c\ny\n'), 'x="a\n\n# in\n"\ny\n')
        })
        it('複数行の $( )・サブシェル・配列の中の行頭 # はコメント。閉じた後の # も同じ', () => {
          assert.equal(strip('x=$(\n# c1\necho a\n)\n# c2\ny\n'), 'x=$(\necho a\n)\ny\n')
          assert.equal(strip('(\n# c1\necho a\n)\n# c2\ny\n'), '(\necho a\n)\ny\n')
          assert.equal(strip('a=(\n# c1\nb\n)\n# c2\ny\n'), 'a=(\nb\n)\ny\n')
        })
        it('複数行の case はパターンの ) と esac で枠を閉じる。hint は出さない', () => {
          const input = 'case $v in\n# c1\na|b)\n  echo x # c2 <<EOF\n  ;;\n(c) echo y ;;\n*) : ;;\nesac\n# c3\nz\n'
          assert.equal(strip(input), 'case $v in\na|b)\n  echo x # c2 <<EOF\n  ;;\n(c) echo y ;;\n*) : ;;\nesac\nz\n')
          assert.equal(hint(input), '')
        })
        it('複数行の [[ ]] の深さ 0 の # はコメント。括弧の中の # は文字で、その行は hint 1', () => {
          assert.equal(strip('[[ a == b &&\n# c1\n  c == d ]]\n# c2\ny\n'), '[[ a == b &&\n  c == d ]]\ny\n')
          assert.equal(hint('[[ a =~ ( #|a) ]]\n'), '1:1\n')
        })
        it('開いたままの枠でファイルが終わると hint 1（行は最も外側の枠が開いた行）。閉じていれば出さない', () => {
          assert.equal(hint('x=$(\necho a\n'), '1:1\n')
          assert.equal(hint('echo a\nx="$(\necho a\n'), '1:2\n')
          assert.equal(hint('echo @(a|\n'), '1:1\n')
          assert.equal(hint('x=$(\necho a\n)\n'), '')
        })
        it('対応の無い ) の行は hint 1。その次の行からは通常どおり追う', () => {
          const input = 'echo a)\n# c1\n' + PROBE
          assert.equal(hint(input), '1:1\n')
          assert.equal(strip(input), 'echo a)\n' + TAIL)
        })
        it('偶数個の \\ の後の行末 \\ は継続ではない（次の行頭の # はコメント）', () => {
          assert.equal(strip('echo a\\\\\n# c\ny\n'), 'echo a\\\\\ny\n')
        })
      })

      describe('演算子の直後の # と、( が直後に続く予約語（本文を落とさない）', () => {
        for (const [name, input, expHint] of [...OP_HASH, ...PAREN_KW, ...OP_HASH_CHAR]) {
          it(name, () => {
            const out = strip(`${input}# c\ny\n`)
            assert.ok(out.includes('\n# in\n') && out.endsWith('\ny\n') && !out.includes('\n# c\n'), out)
            assert.equal(hint(input), expHint)
          })
        }
        it('case のパターン部の |# は文字として読み、後ろの開始を採って hint 1（bash では構文エラーになる形）', () => {
          const input = 'case $v in a|#b) cat <<EOF\n# in\nEOF\n;; esac\n'
          assert.ok(strip(`${input}# c\ny\n`).includes('\n# in\n'))
          assert.equal(hint(input), '1:1\n')
        })
        it('限界: [[ ]] の中で文字として読んだ # の後ろの偽の開始が本物の開始を隠す形は、本文を落とすが hint 1', () => {
          assert.equal(hint('[[ -n a &&# c <<X\n-n b ]] && cat <<EOF\nX\n# in\nEOF\n'), '1:1\n')
        })
        it('演算子の直後の # の後ろの << は開始にしない（後続のコメントを落とす）', () => {
          assert.equal(strip(`echo a;# x <<EOF\n# c1\n${PROBE}`), `echo a;# x <<EOF\n${TAIL}`)
          assert.equal(hint(`echo a;# x <<EOF\n# c1\n${PROBE}`), '')
        })
      })

      describe('複数行の引用符（#1121。枠を持ち越せる行は要目視にしない）', () => {
        for (const [name, input] of MLQ) {
          it(`${name}: 中の行を strip に残し、hint は空`, () => {
            const ins = (s) => s.split('\n').filter((l) => l === '# in').length
            const out = strip(`${input}# c\ny\n`)
            assert.equal(ins(out), ins(input))
            assert.ok(out.endsWith('\ny\n') && !out.includes('# c\n'), out)
            assert.equal(hint(input), '')
          })
        }
        it('引用符の外のコメントは落とす', () => {
          assert.equal(strip("x='\n# in\n'\n# out\ny=1\n"), "x='\n# in\n'\ny=1\n")
        })
        for (const [name, input, expHint] of MLQ_KEEP) {
          it(`${name}: hint 1`, () => assert.equal(hint(input), expHint))
        }
        it('ファイル末尾で閉じない引用符は hint 1', () => assert.equal(hint("x='\n# in\n"), '1:1\n'))
      })

      describe('ヒアドキュメントの開始行で、<< より後ろの枠が行末に残る（要目視を外さない）', () => {
        for (const [name, input, expHint] of HD_LATE) it(`${name}: hint 1`, () => assert.equal(hint(input), expHint))
        for (const input of FN_CASE) {
          it(`function の中の case（${JSON.stringify(input.split('\n')[0])}）: hint 1`, () => assert.equal(hint(input), '1:1\n'))
        }
        for (const [name, input] of HD_SAME) {
          it(`${name}: 本文を strip に残し、hint は空`, () => {
            assert.ok(strip(input).split('\n').includes('# in'))
            assert.equal(hint(input), '')
          })
        }
      })

      describe('ラベル付きコーパス（bash の判定結果。fixtures/sh-corpus）', () => {
        const corpus = existsSync(CORPUS) ? JSON.parse(readFileSync(CORPUS, 'utf8')) : null
        it('コーパスがある', () => assert.ok(corpus && corpus.entries.length > 0))
        const entries = corpus ? corpus.entries : []
        // 生成器（heredoc-fuzz.mjs）の failOpen と同じ契約: heredoc・string のどちらも本文（`# in`）を保護する。code だけがコメントとして落ちてよい。
        const real = entries.filter((e) => e.ctx !== 'code')
        const failOpen = (e) => {
          const input = `${e.src}# c\ny\n`
          return !strip(input).includes('# in\n') && hint(input) === ''
        }
        it('mainFailOpen の印の無い本物の本文を、strip で落として hint も空にする形は無い（I1）', () => {
          const bad = real.filter((e) => !e.mainFailOpen && failOpen(e)).map((e) => e.id)
          assert.deepEqual(bad, [])
        })
        it('以前の実装で fail-open だった形（mainFailOpen の印）が 0 件になる', () => {
          const bad = real.filter((e) => e.mainFailOpen && failOpen(e)).map((e) => e.id)
          assert.deepEqual(bad, [])
        })
        it('コーパスのラベルは awk の実装によらず同じ出力になる', () => {
          for (const e of entries) {
            const input = `${e.src}# c\ny\n`
            const out = JSON.stringify([strip(input), hint(input), run('scan', SH, input), run('words', SH, input)])
            if (!outputs.has(e.id)) outputs.set(e.id, out)
            else assert.equal(out, outputs.get(e.id), e.id)
          }
        })
      })
    })
  }

  it('再現・固定の入力は、どの bash でも構文として正しい（関数に包んで bash -n）', () => {
    for (const [name, input] of [...REPRO, ...PINNED, ...CONT, ...CONT_CP, ...MLQ, ...MLQ_KEEP, ...HD_LATE, ...HD_SAME, ...OP_HASH, ...PAREN_KW, ...OP_HASH_CHAR, ...FN_CASE.map((x) => ['function の中の case', x])]) {
      for (const bash of BASHES) {
        const r = spawnSync(bash, ['-O', 'extglob', '-n', '-c', `f() {\n${input}}\n`], { encoding: 'utf8', env: baseEnv() })
        assert.equal(r.status, 0, `${bash}: ${name}: ${r.stderr}`)
      }
    }
  })

  it('実装間で出力が一致する（再現・固定の入力の strip・hint）', () => {
    const impls = IMPLS.filter((i) => i.bin)
    if (impls.length < 2) return
    const inputs = [...REPRO, ...PINNED, ...CONT, ...CONT_CP, ...OP_HASH, ...PAREN_KW, ...OP_HASH_CHAR].map((c) => c[1]).concat(REAL)
    const [base, ...rest] = impls.map((i) => awkOf(i.bin))
    for (const input of inputs) {
      const want = JSON.stringify([base('strip', SH, input), base('hint', SH, input)])
      for (const r of rest) assert.equal(JSON.stringify([r('strip', SH, input), r('hint', SH, input)]), want, input)
    }
  })
})
