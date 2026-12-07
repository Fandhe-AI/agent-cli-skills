// comment-scan.test.mjs — 補助 awk（comment-scan.awk）の分類の回帰テスト。
// 契約: strip はコメントと空行だけを落とし、迷う行（ヒアドキュメント・テンプレート・閉じの後のコード・ディレクティブ・
// doc 内のフェンスと doctest・ライセンスと生成物の塊）はコードとして残す。del は削除行の保護語・セキュリティ語を数える。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { SCRIPTS, baseEnv, cleanup, findAwks } from './lib/harness.mjs'

after(cleanup)
const AWK = join(SCRIPTS, 'comment-scan.awk')

function awk(mode, name, input) {
  const r = spawnSync('awk', ['-v', `mode=${mode}`, '-v', `name=${name}`, '-f', AWK], { input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}
const strip = (name, input) => awk('strip', name, input)

describe('strip: 言語ごとの分類', () => {
  const cases = [
    ['// 行コメント（js）', 'a.js', '// c\nx\n  // d\ny\n', 'x\ny\n'],
    ['// 行コメント（rs・go・java・kt・swift・cs・c・php）', 'a.rs', '// c\n/// d\n//! e\nfn f() {}\n', 'fn f() {}\n'],
    ['/* */ 複数行', 'a.ts', '/**\n * doc\n */\nexport const a = 1\n', 'export const a = 1\n'],
    ['/* */ 1 行', 'a.c', '/* c */\nint x;\n', 'int x;\n'],
    ['/* */ の後に // が続く行はコメント', 'a.js', '/* a */ // b\nx\n', 'x\n'],
    ['# コメント（py）', 'a.py', '# c\nx = 1\n', 'x = 1\n'],
    ['# コメント（rb・sh・bash・jq）', 'a.rb', '# c\nputs 1\n', 'puts 1\n'],
    ['shebang は残す', 'a.sh', '#!/usr/bin/env bash\n# c\nx\n', '#!/usr/bin/env bash\nx\n'],
    ['php の属性 #[ はコード', 'a.php', '#[Route]\n# c\nx\n', '#[Route]\nx\n'],
    ['Python docstring（複数行）', 'a.py', 'def f():\n    """d\n    m\n    """\n    return 1\n', 'def f():\n    return 1\n'],
    ['Python docstring（1 行）', 'a.py', 'def f():\n    """d"""\n    return 1\n', 'def f():\n    return 1\n'],
    ['Python の通常の複数行文字列はコード', 'a.py', 'x = """\n# not comment\n"""\n# c\ny = 1\n', 'x = """\n# not comment\n"""\ny = 1\n'],
    ['空行は落とす', 'a.js', 'a\n\n\nb\n', 'a\nb\n'],
    ['行末コメント付きのコード行は残す', 'a.js', 'x(); // c\n', 'x(); // c\n'],
  ]
  for (const [name, file, input, expected] of cases) {
    it(name, () => assert.equal(strip(file, input), expected))
  }
})

describe('strip: 保護語は doc コメントのバッククォート内の言及には反応しない', () => {
  it('Rust の doc（///・//!）で `#[allow(clippy::x)]` に言及する行は保護せず、落とす', () => {
    assert.equal(strip('a.rs', '/// 理由: `#[allow(clippy::too_many_arguments)]` を付けている\nfn f() {}\n'), 'fn f() {}\n')
    assert.equal(strip('a.rs', '//! `#![allow(clippy::x)]` の理由\nfn f() {}\n'), 'fn f() {}\n')
  })
  it('doc の言及は、/** */ とその ` * ` 継続行・Python の docstring の中でも保護しない', () => {
    assert.equal(strip('a.ts', '/**\n * `@ts-ignore` を避ける理由\n */\nx\n'), 'x\n')
    assert.equal(strip('a.js', '/** `eslint-disable` を使う理由 */\nx\n'), 'x\n')
    assert.equal(strip('a.py', 'def f():\n    """\n    `# type: ignore` を避ける\n    """\n    return 1\n'), 'def f():\n    return 1\n')
    assert.equal(strip('a.py', 'def f():\n    """`# noqa` を避ける"""\n    return 1\n'), 'def f():\n    return 1\n')
  })
  it('対照: doc でない普通のコメントは、バッククォート内でも従来どおり保護する（coding 宣言を含む）', () => {
    const keep = [
      ['a.py', '# `coding: latin-1`\nx = 1\n', '# `coding: latin-1`\nx = 1\n'],
      ['a.py', '# -*- `coding: utf-8` -*-\nx = 1\n', '# -*- `coding: utf-8` -*-\nx = 1\n'],
      ['a.js', '// `eslint-disable` を使う理由\nx\n', '// `eslint-disable` を使う理由\nx\n'],
      ['a.go', '// `//nolint` は使わない\nx\n', '// `//nolint` は使わない\nx\n'],
      ['a.py', '# `# type: ignore` を避ける\nx = 1\n', '# `# type: ignore` を避ける\nx = 1\n'],
      ['a.rs', '// `#[allow(clippy::x)]` の理由\nfn f() {}\n', '// `#[allow(clippy::x)]` の理由\nfn f() {}\n'],
      ['a.js', '/* `eslint-disable` の理由 */\nx\n', '/* `eslint-disable` の理由 */\nx\n'],
      ['a.js', '/*\n * `@ts-ignore` を避ける\n */\nx\n', ' * `@ts-ignore` を避ける\nx\n'],
    ]
    for (const [f, input, expected] of keep) assert.equal(strip(f, input), expected, `${f}: ${JSON.stringify(input)}`)
  })
  it('星のバナー（/*** 以上・/**/）と 4 本以上のスラッシュ（////）は doc ではないので、バッククォート内の保護語も保護する', () => {
    const keep = [
      ['a.js', '/*** `// nolint` ***/\nx\n', '/*** `// nolint` ***/\nx\n'],
      ['a.js', '/****** `eslint-disable` ******/\nx\n', '/****** `eslint-disable` ******/\nx\n'],
      ['a.js', '/***\n * `@ts-ignore` を避ける\n ***/\nx\n', ' * `@ts-ignore` を避ける\nx\n'],
      ['a.c', '/**/ // `nolint` の理由\nint x;\n', '/**/ // `nolint` の理由\nint x;\n'],
      ['a.rs', '//// `#[allow(clippy::x)]` の理由\nfn f() {}\n', '//// `#[allow(clippy::x)]` の理由\nfn f() {}\n'],
      ['a.rs', '///// `#[allow(clippy::x)]` の理由\nfn f() {}\n', '///// `#[allow(clippy::x)]` の理由\nfn f() {}\n'],
    ]
    for (const [f, input, expected] of keep) assert.equal(strip(f, input), expected, `${f}: ${JSON.stringify(input)}`)
  })
  it('対照: /** */・///・//! は従来どおり doc として、バッククォート内の言及を保護しない', () => {
    assert.equal(strip('a.js', '/** `// nolint` の理由 */\nx\n'), 'x\n')
    assert.equal(strip('a.js', '/**\n * `// nolint` の理由\n */\nx\n'), 'x\n')
    assert.equal(strip('a.rs', '/// `// nolint` の理由\nfn f() {}\n'), 'fn f() {}\n')
    assert.equal(strip('a.rs', '//! `// nolint` の理由\nfn f() {}\n'), 'fn f() {}\n')
  })
  it('対照: バッククォートの外に出ている本物のディレクティブは保護する', () => {
    assert.equal(strip('a.rs', '// clippy::needless_x\nfn f() {}\n'), '// clippy::needless_x\nfn f() {}\n')
    assert.equal(strip('a.js', '// eslint-disable-next-line no-x `y`\nx\n'), '// eslint-disable-next-line no-x `y`\nx\n')
    assert.equal(strip('a.py', '# type: ignore  # `x`\nx = 1\n'), '# type: ignore  # `x`\nx = 1\n')
  })
  it('対照: doc でも、バッククォートで囲まない地の文の言及は従来どおり保護する（弱めない）', () => {
    assert.equal(strip('a.rs', '/// clippy::too_many_arguments を許可している\nfn f() {}\n'), '/// clippy::too_many_arguments を許可している\nfn f() {}\n')
  })
})

describe('strip: `//` 系の全拡張子', () => {
  for (const ext of ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'rs', 'go', 'java', 'kt', 'swift', 'cs', 'php', 'c', 'cpp', 'h', 'hpp']) {
    it(`.${ext}: // と /* */ を落とす`, () => assert.equal(strip(`a.${ext}`, '// c\n/* d */\nx;\n'), 'x;\n'))
  }
  for (const ext of ['rb', 'sh', 'bash', 'jq', 'php']) {
    it(`.${ext}: # を落とす`, () => assert.equal(strip(`a.${ext}`, '# c\nx\n'), 'x\n'))
  }
  it('.jq は // を落とさない（jq の代替演算子）', () => assert.equal(strip('a.jq', 'a // b\n'), 'a // b\n'))
})

describe('strip: コードとして残す行（fail-closed）', () => {
  it('H3: sh のヒアドキュメント本文（# で始まる行）は残す', () => {
    assert.equal(strip('a.sh', 'cat <<EOF\n# body\n// body2\nEOF\n# c\nx\n'), 'cat <<EOF\n# body\n// body2\nEOF\nx\n')
  })
  it('H3: <<- はタブつきの終端語、引用符つき・バックスラッシュつきの終端語を追う', () => {
    assert.equal(strip('a.bash', 'cat <<-EOF\n\t# in\n\tEOF\n# c\nx\n'), 'cat <<-EOF\n\t# in\n\tEOF\nx\n')
    assert.equal(strip('a.sh', "cat <<'E2'\n# in\nE2\n# c\nx\n"), "cat <<'E2'\n# in\nE2\nx\n")
    assert.equal(strip('a.sh', 'cat <<"E3"\n# in\nE3\n# c\nx\n'), 'cat <<"E3"\n# in\nE3\nx\n')
    assert.equal(strip('a.sh', 'cat <<\\E4\n# in\nE4\n# c\nx\n'), 'cat <<\\E4\n# in\nE4\nx\n')
  })
  it('H3: ヒアドキュメントの本文の空行も残す（空行の増減を検出する）', () => {
    assert.equal(strip('a.sh', 'cat <<EOF\na\n\nb\nEOF\n'), 'cat <<EOF\na\n\nb\nEOF\n')
  })
  it('<<< と算術の << はヒアドキュメントの開始にしない', () => {
    assert.equal(strip('a.sh', 'x <<< y\n# c\nz\n'), 'x <<< y\nz\n')
    assert.equal(strip('a.sh', 'n=$((1 << 2))\n# c\nz\n'), 'n=$((1 << 2))\nz\n')
  })
  it('コメントの中の << は開始にしない', () => {
    assert.equal(strip('a.sh', '# cat <<EOF\nx\n# c\ny\n'), 'x\ny\n')
  })
  it('コード行の行末コメントの中の << は開始にしない', () => {
    assert.equal(strip('a.sh', 'f() { # `1 << k` 形式\n  :\n}\n# c\ny\n'), 'f() { # `1 << k` 形式\n  :\n}\ny\n')
  })
  it('閉じた算術 ((…)) の中の << は、変数名が続いても開始にしない', () => {
    for (const l of ['echo $((1 << BASH_REMATCH[1]))', '(( x = 1 << n ))', 'x=$((1<<n))', 'y=$(( (a<<b) | 1 ))', 'x="$((1 << n))"', 'echo "v=$((1 << n))"']) {
      assert.equal(strip('a.sh', `${l}\n# c\ny\n`), `${l}\ny\n`, l)
    }
  })
  it('同じ行で閉じる引用符・${}（字句だけの区間）と for ((…;…;…)) の中の << は開始にしない', () => {
    const cases = [
      'for ((i = 0; i < 1 << n; i++)); do :; done',
      'x=1; for ((i=0;i<1<<n;i++)); do :; done',
      'echo ${a[1<<n]}',
      'echo "${a[1<<n]}"',
      'let "x=1<<n"',
      "let 'x=1<<n'",
      'x="$(sed \'s/<</x/\')"',
      "echo 'a << b' \"c<<d\"",
    ]
    for (const l of cases) assert.equal(strip('a.sh', `${l}\n# c\ny\n`), `${l}\ny\n`, l)
  })
  it('main が追うヒアドキュメントは、追い切れない文脈（"$(…)" の中の引用符・` ・${} の入れ子・エスケープした空白・前の行から続く文字列）でも見落とさない', () => {
    const cases = [
      'x="$(echo " # "; cat <<EOF\n# in\nEOF\n)"\n',
      'echo `echo a # b` <<EOF\n# in\nEOF\n',
      'echo "${x:-"a # b"}" <<EOF\n# in\nEOF\n',
      'echo a\\ #b <<EOF\n# in\nEOF\n',
      'x="$(echo " # ")\nmore # x" <<EOF\n# in\nEOF\n',
      'x="a\nb\nc # d" <<EOF\n# in\nEOF\n',
      '(( x = 1 +\n2 # c )) <<EOF\n# in\nEOF\n',
      'echo foo\\\n#bar <<EOF\n# in\nEOF\n',
      'echo foo\\ \\\n#bar <<EOF\n# in\nEOF\n',
      'echo foo\\\t\\\n#bar <<EOF\n# in\nEOF\n',
      'echo a \\\n"abc\nd # x" <<EOF\n# in\nEOF\n',
      'echo a \\\n${x:-"abc\nd # x"} <<EOF\n# in\nEOF\n',
      "echo $\\\n'a\\' # b' <<EOF\n# in\nEOF\n",
      'echo "$(cat <<EOF)" \'x\'\n# in\nEOF\n',
      'echo ${x:-<(cat <<EOF)}\n# in\nEOF\n',
      'echo "${x:-<(cat <<EOF)}"\n# in\nEOF\n',
      'x="$(case $v in a) echo "it\'s" <<EOF; echo \'x\'\n# in\nEOF\n;; esac)"\n',
      'x="$(case $v in a) echo "b" <<EOF "c"\n# in\nEOF\n;; esac)"\n',
      'echo @(a|\nb #c) <<EOF\n# in\nEOF\n',
      'x="cat <<EOF\n# in\nEOF\n"\n',
      'x="$(case $v in a) echo "1\nmore" <<EOF "y"\n# in\nEOF\n;; esac)"\n',
      'x="$(case $v in a) echo "1\nmore # x" <<EOF\n# in\nEOF\n;; esac)"\n',
      'case $v in a) echo @( #b) <<EOF\n# in\nEOF\n;; esac\n',
      '(\necho a) && echo @( #b) <<EOF\n# in\nEOF\n',
      '(\necho a\n) && echo @( #b) <<EOF\n# in\nEOF\n',
      'echo @(a| #b) <<EOF\n# in\nEOF\n',
    ]
    for (const input of cases) assert.match(strip('a.sh', `${input}# c\ny\n`), /\n# in\nEOF\n/, input)
  })
  it('対照: 行末コメント・算術・引用符と同じ行の本物のヒアドキュメントは追う', () => {
    const cases = [
      ['cat <<EOF # 1 << k\n# in\nEOF\n# c\nx\n', 'cat <<EOF # 1 << k\n# in\nEOF\nx\n'],
      ['x=$((1<<2)); cat <<EOF\n# in\nEOF\n# c\ny\n', 'x=$((1<<2)); cat <<EOF\n# in\nEOF\ny\n'],
      ['x="$(cat <<EOF\n# in\nEOF\n)"\n# c\ny\n', 'x="$(cat <<EOF\n# in\nEOF\n)"\ny\n'],
      ['echo "a # b" <<EOF\n# in\nEOF\n# c\ny\n', 'echo "a # b" <<EOF\n# in\nEOF\ny\n'],
      ["echo 'a # b' <<EOF\n# in\nEOF\n# c\ny\n", "echo 'a # b' <<EOF\n# in\nEOF\ny\n"],
      ['echo ${#a} $# a#b \\# <<EOF\n# in\nEOF\n# c\ny\n', 'echo ${#a} $# a#b \\# <<EOF\n# in\nEOF\ny\n'],
      ["echo $'a\\' # b' <<EOF\n# in\nEOF\n# c\ny\n", "echo $'a\\' # b' <<EOF\n# in\nEOF\ny\n"],
      ["echo $'a$b # c' <<EOF\n# in\nEOF\n# c\ny\n", "echo $'a$b # c' <<EOF\n# in\nEOF\ny\n"],
      ['echo ${x// #/} <<EOF\n# in\nEOF\n# c\ny\n', 'echo ${x// #/} <<EOF\n# in\nEOF\ny\n'],
      ["bash -c 'cat <<EOF\n# in\nEOF\n'\n# c\ny\n", "bash -c 'cat <<EOF\n# in\nEOF\n'\ny\n"],
      ['echo "((" <<EOF\n# in\nEOF\n# c\ny\n', 'echo "((" <<EOF\n# in\nEOF\ny\n'],
      ['x="$( (cat <<EOF\n# in\nEOF\n) )"\n# c\ny\n', 'x="$( (cat <<EOF\n# in\nEOF\n) )"\ny\n'],
      ['((cat <<EOF); (echo done))\n# in\nEOF\n# c\ny\n', '((cat <<EOF); (echo done))\n# in\nEOF\ny\n'],
      ['((cat <<EOF) | (wc -l))\n# in\nEOF\n# c\ny\n', '((cat <<EOF) | (wc -l))\n# in\nEOF\ny\n'],
      ['x=$((cat <<EOF) | (wc -l))\n# in\nEOF\n# c\ny\n', 'x=$((cat <<EOF) | (wc -l))\n# in\nEOF\ny\n'],
      ["((cat <<EOF; echo '))'); echo done)\n# in\nEOF\n# c\ny\n", "((cat <<EOF; echo '))'); echo done)\n# in\nEOF\ny\n"],
      ['echo ${x:-${y} # $(cat <<EOF\n# in\nEOF\n)}\n# c\ny\n', 'echo ${x:-${y} # $(cat <<EOF\n# in\nEOF\n)}\ny\n'],
      ['[[ a =~ ( #|a) ]] && cat <<EOF\n# in\nEOF\n# c\ny\n', '[[ a =~ ( #|a) ]] && cat <<EOF\n# in\nEOF\ny\n'],
      ['[[ $x =~ ^(#|a) ]] && cat <<EOF\n# in\nEOF\n# c\ny\n', '[[ $x =~ ^(#|a) ]] && cat <<EOF\n# in\nEOF\ny\n'],
      ['[[ $x == @(#|a) ]] && cat <<EOF\n# in\nEOF\n# c\ny\n', '[[ $x == @(#|a) ]] && cat <<EOF\n# in\nEOF\ny\n'],
      ['cat << "EOF"\n# in\nEOF\n# c\ny\n', 'cat << "EOF"\n# in\nEOF\ny\n'],
      ['cat <<-EOF\n\t# in\n\tEOF\n# c\ny\n', 'cat <<-EOF\n\t# in\n\tEOF\ny\n'],
      ['x=$(echo b); case $v in (a) cat <<EOF;; esac # 1 << A\n# in\nEOF\n# c\ny\n', 'x=$(echo b); case $v in (a) cat <<EOF;; esac # 1 << A\n# in\nEOF\ny\n'],
      ["echo 'a'<<EOF \"b\"\n# in\nEOF\n# c\ny\n", "echo 'a'<<EOF \"b\"\n# in\nEOF\ny\n"],
      ['echo "a"<<EOF\n# in\nEOF\n# c\ny\n', 'echo "a"<<EOF\n# in\nEOF\ny\n'],
      ['echo ${a}<<EOF\n# in\nEOF\n# c\ny\n', 'echo ${a}<<EOF\n# in\nEOF\ny\n'],
      ['for ((i=0;i<1<<n;i++)); do cat <<EOF\n# in\nEOF\ndone\n# c\ny\n', 'for ((i=0;i<1<<n;i++)); do cat <<EOF\n# in\nEOF\ndone\ny\n'],
      ['echo "$(sed \'s/<</x/\')" <<EOF\n# in\nEOF\n# c\ny\n', 'echo "$(sed \'s/<</x/\')" <<EOF\n# in\nEOF\ny\n'],
    ]
    for (const [input, expected] of cases) assert.equal(strip('a.sh', input), expected, input)
  })
  it('H3: js・ts・go のテンプレートリテラル（複数行）の本文は残す', () => {
    assert.equal(strip('a.js', 'const a = `\n// in\n\n# in\n`\n// c\nb\n'), 'const a = `\n// in\n\n# in\n`\nb\n')
    assert.equal(strip('a.go', 'var s = `\n// raw\n`\n// c\nx\n'), 'var s = `\n// raw\n`\nx\n')
  })
  it('js のテンプレート内の \\` はエスケープとして数える（Markdown のフェンスを含む本文を壊さない）', () => {
    assert.equal(strip('a.js', 'const h = `\n\\`\\`\\`js\n// x\n\\`\\`\\`\n`\nfoo()\n// y\nbar()\n'), 'const h = `\n\\`\\`\\`js\n// x\n\\`\\`\\`\n`\nfoo()\nbar()\n')
  })
  it('Python: docstring になるのは宣言（def・async def・class・複数行の署名の閉じ）の直後とモジュール先頭だけ', () => {
    assert.equal(strip('a.py', 'd = {\n    "key":\n        """old""",\n}\n'), 'd = {\n    "key":\n        """old""",\n}\n')
    assert.equal(strip('a.py', 'def f(\n    a,\n) -> int:\n    """d"""\n    return 1\n'), 'def f(\n    a,\n) -> int:\n    return 1\n')
    assert.equal(strip('a.py', 'async def f():\n    """d"""\n    return 1\nclass C:\n    """d"""\n'), 'async def f():\n    return 1\nclass C:\n')
    assert.equal(strip('a.py', '"""m"""\n"""second"""\nx = 1\n'), '"""second"""\nx = 1\n')
    assert.equal(strip('a.py', 'if x:\n    """s"""\n'), 'if x:\n    """s"""\n')
    assert.equal(strip('a.py', 'def f(a={\n  "k":\n}):\n    """d"""\n'), 'def f(a={\n  "k":\n}):\n')
  })
  it('sh: 行末 \\ の直後の行（コメント風・空行）はコード。\\\\ は継続ではない', () => {
    assert.equal(strip('a.sh', 'echo a \\\n# c\n\nb\n# d\n'), 'echo a \\\n# c\nb\n')
    assert.equal(strip('a.sh', 'echo a \\\n\nb\n'), 'echo a \\\n\nb\n')
    assert.equal(strip('a.sh', 'echo a \\\\\n# c\nb\n'), 'echo a \\\\\nb\n')
  })
  it('sh: 行末コメントの中の末尾 \\ は継続ではない。次の行をコメントとして落とし、cj で以降を固着させず、コメント中の << をヒアドキュメントにしない', () => {
    assert.equal(strip('a.sh', 'echo hi # note \\\n# real c\necho z\n'), 'echo hi # note \\\necho z\n')
    assert.equal(strip('a.sh', 'echo hi # note\\\n# real c\necho z # <<EOF\n# c2\ny=1\n'), 'echo hi # note\\\necho z # <<EOF\ny=1\n')
    assert.equal(awk('hint', 'a.sh', 'echo hi # note\\\n# real c\necho z # a << b << c\n'), '')
  })
  it('sh: 継続行の行末コメントと、ヒアドキュメント開始行の行末コメントの中の末尾 \\ も継続ではない', () => {
    assert.equal(strip('a.sh', 'echo a \\\nb # c \\\n# d\ny\n'), 'echo a \\\nb # c \\\ny\n')
    assert.equal(strip('a.sh', 'cat <<EOF # n \\\n# in\nEOF\n# c\ny\n'), 'cat <<EOF # n \\\n# in\nEOF\ny\n')
  })
  it('対照: 語が続く行継続（cj）の次の行は行全体のまま見る。コメントの \\ を継続と見る側に倒れても本文を落とさない', () => {
    assert.equal(strip('a.sh', 'echo a\\\nb # c \\\n# d\ny\n'), 'echo a\\\nb # c \\\n# d\ny\n')
  })
  it('対照: 本物の行継続は従来どおり次の行をコードに残す（# が語の途中・引用符の中・追えない形の行）', () => {
    const keep = [
      'echo hi#x \\\n# c\ny=1\n',
      'echo "a # b \\\n# c"\ny=1\n',
      "echo $'a' # n \\\n# c\ny=1\n",
      'echo hi \\\n# c\ny=1\n',
    ]
    for (const input of keep) assert.match(strip('a.sh', input), /\n# c(")?\n/, input)
  })
  it('Python: docstring の終端の後にコードがある行はコード（1 行・複数行の終端行）', () => {
    assert.equal(strip('a.py', 'def f():\n    \"\"\"doc\"\"\"; print(1)\n'), 'def f():\n    \"\"\"doc\"\"\"; print(1)\n')
    assert.equal(strip('a.py', 'def f():\n    \"\"\"a\n    end\"\"\"; print(1)\n    x = 1\n'), 'def f():\n    end\"\"\"; print(1)\n    x = 1\n')
    assert.equal(strip('a.py', "def f():\n    '''a\n    end'''; print(1)\n"), "def f():\n    end'''; print(1)\n")
  })
  it('Python: 終端の後が空白・行末コメントだけならコメント。引用符が 3 組以上の行はコード', () => {
    assert.equal(strip('a.py', 'def f():\n    \"\"\"doc\"\"\"  # c\n    return 1\n'), 'def f():\n    return 1\n')
    assert.equal(strip('a.py', 'def f():\n    \"\"\"a\"\"\" + \"\"\"b\"\"\"\n'), 'def f():\n    \"\"\"a\"\"\" + \"\"\"b\"\"\"\n')
  })
  it('M2: 閉じの後にコードがある行はコード', () => {
    assert.equal(strip('a.js', '/* x */ foo();\n'), '/* x */ foo();\n')
    assert.equal(strip('a.js', ' b */ foo();\nbar();\n'), ' b */ foo();\nbar();\n')
    assert.equal(strip('a.js', '/*\n a\n*/ foo();\n'), '*/ foo();\n')
  })
  it('M4: doc 内のコードフェンスの内側（と境界）は残す', () => {
    assert.equal(strip('a.rs', '/// a\n/// ```\n/// let x = 1;\n///\n/// ```\n/// b\nfn f() {}\n'), '/// ```\n/// let x = 1;\n///\n/// ```\nfn f() {}\n')
    assert.equal(strip('a.js', '/**\n * 説明\n * ```js\n * f()\n * ```\n */\nx\n'), ' * ```js\n * f()\n * ```\nx\n')
  })
  it('M4: Python の doctest（>>> と期待出力）は残し、空行で終わる', () => {
    assert.equal(strip('a.py', 'def f():\n    """d\n\n    >>> f()\n    1\n\n    after\n    """\n    return 1\n'), 'def f():\n    >>> f()\n    1\n    return 1\n')
  })
  it('ディレクティブ行は残し、隣のコメントは落とす', () => {
    assert.equal(strip('a.js', '// eslint-disable-next-line x\n// c\nfoo()\n'), '// eslint-disable-next-line x\nfoo()\n')
  })
  it('ライセンス表記を含む塊と、その後のヘッダ塊は残す', () => {
    assert.equal(strip('a.js', '// Copyright 2020 X\n// Licensed under the MIT\n\n// header2\nx\n// tail\n'), '// Copyright 2020 X\n// Licensed under the MIT\n// header2\nx\n')
  })
  it('生成物の表記があるファイルのコメントは全て残す', () => {
    assert.equal(strip('a.go', '// Code generated by x. DO NOT EDIT.\n// c\npackage a\n// d\n'), '// Code generated by x. DO NOT EDIT.\n// c\npackage a\n// d\n')
  })
  it('stdin が空なら何も出さない', () => assert.equal(strip('a.js', ''), ''))
})

describe('hint: 複数行の引用符・追えないヒアドキュメント', () => {
  const hint = (input) => awk('hint', 'a.sh', input)
  it('sh: 複数行の引用符は枠を持ち越して中の行を strip に残すので、hint は出さない（#1121）', () => {
    assert.equal(hint("x='\n# old\n'\n"), '')
    assert.equal(hint('x="a\n# old\nb"\n'), '')
    assert.equal(strip('a.sh', "x='\n# old\n'\n"), "x='\n# old\n'\n")
    assert.equal(strip('a.sh', 'x="a\n# old\nb"\n'), 'x="a\n# old\nb"\n')
  })
  it('rb・php・js の引用符をまたぐ文字列', () => {
    // 開く行と閉じる行（1 行だけを見るので、閉じる行も引用符が開くと読む）
    assert.equal(awk('hint', 'a.rb', "x = 'a\n# old\nb'\n"), '1:1,3\n')
    assert.equal(awk('hint', 'a.php', "$x = 'a\n# old\nb';\n"), '1:1,3\n')
    assert.equal(awk('hint', 'a.js', "const x = 'a\\\n// old\\\nb'\n"), '1:1,3\n')
  })
  it('対照: 他言語でも、閉じた引用符・コメント内の引用符・Rust の寿命・バッククォートは出さない', () => {
    assert.equal(awk('hint', 'a.js', "const a = 'x' // don't\nconst b = `it's`\n/* it's */ f()\n"), '')
    assert.equal(awk('hint', 'a.rs', "fn f<'a>(x: &'a str) -> &'a str { x } // don't\n"), '')
    assert.equal(awk('hint', 'a.rb', "x = 'a' # don't\ny = \"b\"\n"), '')
    assert.equal(awk('hint', 'a.py', 'x = """a\n# b\n"""\n'), '')
  })
  it('sh: 追えないヒアドキュメント（数字始まりの終端語・1 行に << が 2 つ・終端語の後の文字）は 1', () => {
    for (const l of ['cat <<1\n1\n', 'cat <<A <<B\nA\nB\n', "cat <<'END FILE'\nEND FILE\n", 'cat <<EOF-1\nEOF-1\n']) assert.equal(awk('hint', 'a.sh', l), '1:1\n', l)
  })
  it('sh の対照: 通常のヒアドキュメント・<<<・算術シフトは出さない', () => {
    for (const l of ["cat <<EOF\nit's\nEOF\n", "cat <<-'E'\n\tx\n\tE\n", 'x <<< y\n', 'n=$((1 << 2))\n', 'cat <<EOF >out\nEOF\n']) assert.equal(awk('hint', 'a.sh', l), '', l)
  })
  it('sh の対照: 行末コメント・閉じた算術・同じ行で閉じる引用符と ${}・for ((;;)) の中の << は出さない', () => {
    for (const l of ['x=1 # 1<<18\n', 'x=1 # 1 << k\n', 'echo $((1 << BASH_REMATCH[1]))\n', '(( x = 1 << n ))\n', 'x="$((1 << n))"\n', 'let "x=1<<n"\n', "echo 'a << b'\n", 'echo ${a[1<<n]}\n', 'for ((i = 0; i < 1 << n; i++)); do :; done\n']) assert.equal(awk('hint', 'a.sh', l), '', l)
  })
  it('sh: extglob（@( 等）や (( が開いたまま終わる行は 1（次の行の # がコメントとは限らない）', () => {
    // 2 行目の `<< n` は (( の中で終端語と読む（開始行は hdlate() の対象）
    for (const [l, h] of [['echo @(a|\n#c) <<EOF\n# in\nEOF\n', '1:1\n'], ['echo !(a|\nb)\n', '1:1\n'], ['((\nx = 1 << n\n))\n', '1:1,2\n']]) assert.equal(awk('hint', 'a.sh', l), h, l)
    assert.equal(awk('hint', 'a.sh', '(\n  echo a # c\n)\nx=(\n  a # c\n)\n'), '')
  })
  it('sh: 中に case のある $( ) が閉じる行は 1（a) を閉じと取り違えると引用符の内外が逆になる）。case が $( ) の外なら出さない', () => {
    // 1 は case のある $( ) の開く行、2・5 は openq と読みが合わない行
    assert.equal(awk('hint', 'a.sh', 'x="$(case $v in a) echo "1\nmore" <<EOF "y"\n# in\nEOF\n;; esac)"\n'), '1:1,2,5\n')
    assert.equal(awk('hint', 'a.sh', 'x=$(case $v in (a) echo;; esac)\n'), '1:1\n')
    assert.equal(awk('hint', 'a.sh', 'x=$(echo b); case $v in (a) :;; esac # 1 << A\n'), '')
  })
  it('対照: 閉じた引用符・コメント内の引用符・${#x}・エスケープは出さない', () => {
    assert.equal(hint('echo "it\'s" # don\'t\nn=${#x}\n# a\'b\necho it\\\'s\ncat <<\'EOF\'\nit\'s\nEOF\n'), '')
  })
})

describe('hint: 要目視の行番号（入力の物理行。昇順・重複なし・上限 20）', () => {
  const hint = (input) => awk('hint', 'a.sh', input)
  const nums = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i).join(',')
  it('1 行で複数の箇所が要目視にしても、その行は 1 回だけ出す', () => {
    assert.equal(hint('cat <<1 <<2\n'), '1:1\n')
  })
  it('20 行までは全部出し、超えた分は ;件数 で数だけ出す', () => {
    assert.equal(hint('cat <<1\n'.repeat(20)), `1:${nums(1, 20)}\n`)
    assert.equal(hint('cat <<1\n'.repeat(21)), `1:${nums(1, 20)};1\n`)
    assert.equal(hint('cat <<1\n'.repeat(25)), `1:${nums(1, 20)};5\n`)
  })
  it('ファイル末尾で開いたままの枠は開いた行を出し、それより後の行と混ざっても昇順にする', () => {
    assert.equal(hint('echo a\nx=$(\ncat <<1\n'), '1:2,3\n')
  })
  it('rb: 1:行 と pct は別の行に出す', () => {
    assert.equal(awk('hint', 'a.rb', "x = %q{\n# a\n}\ny = 'b\n# c\nd'\n"), '1:4,6\npct\n')
  })
})

describe('hint: Ruby の % リテラル・C 系の行末 \\ の //', () => {
  it('rb: 同じ行で閉じない % リテラルは pct', () => {
    for (const l of ['x = %q{\n# a\n}\n', 'x = %Q(\na\n)\n', 'x = %w[\na\n]\n', 'x = %(\na\n)\n', 'f(%i<\na\n>)\n']) assert.equal(awk('hint', 'a.rb', l), 'pct\n', l)
  })
  it('rb の対照: 1 行で閉じる % リテラル・書式・剰余・コメント内は出さない', () => {
    for (const l of ['y = %w[a b]\n', 'z = 5 % (2)\n', 'puts "%d" % [1]\n', 'a = "100%(x"\n', '# %q{ は例\n']) assert.equal(awk('hint', 'a.rb', l), '', l)
  })
  it('C 系: 行末が \\ の // は個数によらず bs。末尾に空白がある・他言語・マクロの継続は出さない', () => {
    for (const ext of ['c', 'cpp', 'h', 'hpp']) assert.equal(awk('hint', `a.${ext}`, '// foo \\\nbar();\n'), 'bs\n', ext)
    assert.equal(awk('hint', 'a.c', 'x = 1; // foo \\\ny();\n'), 'bs\n')
    assert.equal(awk('hint', 'a.c', '// foo \\\\\nbar();\n'), 'bs\n')
    assert.equal(awk('hint', 'a.c', '// foo \\ \nbar();\n'), '')
    assert.equal(awk('hint', 'a.js', '// foo \\\nbar();\n'), '')
    assert.equal(awk('hint', 'a.c', '#define X 1 \\\n  2\n'), '')
  })
})

describe('strip: Go の build constraint の後の空行', () => {
  it('`// +build` と `//go:build` の直後の空行は残す（消すと package の doc になる）', () => {
    assert.equal(strip('a.go', '// +build linux\n\npackage x\n'), '// +build linux\n\npackage x\n')
    assert.equal(strip('a.go', '//go:build linux\n// +build linux\n\n\npackage x\n'), '//go:build linux\n// +build linux\n\npackage x\n')
  })
  it('保持した空行は「最初のコード行」に数えない（後ろの package doc は head 上限 15）', () => {
    const doc = Array.from({ length: 5 }, (_, i) => `// d${i}`).join('\n')
    assert.equal(awk('scan', 'a.go', `// +build linux\n\n${doc}\npackage x\n`), '')
    assert.match(awk('scan', 'a.go', `// +build linux\n\n${doc.replace(/d/g, 'e')}\n${Array.from({ length: 11 }, (_, i) => `// f${i}`).join('\n')}\npackage x\n`), /head 16行（上限 15）/)
  })
  it('対照: 通常のコメントの後の空行・他言語は落とす', () => {
    assert.equal(strip('a.go', '// c\n\npackage x\n'), 'package x\n')
    assert.equal(strip('a.js', '// go:build linux\n\nx\n'), '// go:build linux\nx\n')
  })
})

describe('scan: 目安超えの塊', () => {
  it('関数内 3 行・doc 6 行・冒頭 15 行の上限を超えた塊を出す', () => {
    const inline = 'x()\n' + '// a\n// b\n// c\n// d\n' + 'y()\n'
    assert.match(awk('scan', 'a.js', inline), /a\.js:2-5: inline 4行（上限 3）/)
    const doc = 'x()\n' + '/// 1\n/// 2\n/// 3\n/// 4\n/// 5\n/// 6\n/// 7\n' + 'fn f() {}\n'
    assert.match(awk('scan', 'a.rs', doc), /doc 7行（上限 6）/)
    const head = Array.from({ length: 16 }, (_, i) => `// ${i}`).join('\n') + '\nx\n'
    assert.match(awk('scan', 'a.js', head), /head 16行（上限 15）/)
  })
  it('冒頭の塊は shebang・<?php の後ろでも head（上限 15）で数え、inline の 3 で報告しない', () => {
    const c12 = Array.from({ length: 12 }, (_, i) => `# h${i}`).join('\n')
    assert.equal(awk('scan', 'a.sh', `#!/usr/bin/env bash\n${c12}\nx\n`), '')
    const c16 = Array.from({ length: 16 }, (_, i) => `# h${i}`).join('\n')
    assert.match(awk('scan', 'a.sh', `#!/usr/bin/env bash\n${c16}\nx\n`), /a\.sh:2-17: head 16行（上限 15）/)
    assert.equal(awk('scan', 'a.php', `<?php\n${c12.replaceAll('#', '//')}\nx();\n`), '')
  })
  it('冒頭より後の塊は shebang があっても inline のまま', () => {
    assert.match(awk('scan', 'a.sh', '#!/bin/sh\nx\n# a\n# b\n# c\n# d\ny\n'), /inline 4行（上限 3）/)
  })
  it('上限内なら出さない。M4: doc 内のコード例は数えない', () => {
    assert.equal(awk('scan', 'a.js', 'x()\n// a\n// b\n// c\ny()\n'), '')
    const lines = ['x()', '/// 1', '/// ```', ...Array.from({ length: 10 }, (_, i) => `/// c${i}`), '/// ```', 'fn f() {}']
    assert.equal(awk('scan', 'a.rs', lines.join('\n') + '\n'), '')
  })
  it('ライセンスの塊と保護された行は候補に出さない', () => {
    const lic = Array.from({ length: 20 }, (_, i) => `// ${i}`)
    lic[3] = '// Copyright 2020'
    assert.equal(awk('scan', 'a.js', lic.join('\n') + '\nx\n'), '')
  })
  it('Issue 番号が 2 つ以上ある塊を兆候として出す', () => {
    assert.match(awk('scan', 'a.js', 'x()\n// #512 で追加、#530 で変更\ny()\n'), /番号 2 件/)
    assert.equal(awk('scan', 'a.js', 'x()\n// #512 で追加\ny()\n'), '')
  })
})

describe('words: 経緯語', () => {
  const words = (input) => awk('words', 'a.js', input)
  for (const w of ['以前は', 'レビュー指摘', '第3巡', 'previously used', 'formerly', 'used to be', 'originally', 'review feedback', 'round 3', '2026-10-03', 'codex P1 指摘']) {
    it(`コメント内の「${w}」を数える`, () => assert.equal(words(`x()\n// ${w}\n`), '1\ta.js\n'))
  }
  it('コード行・語の無いコメント・保護された行は数えない', () => {
    assert.equal(words('const previously = 1\n// 普通の説明\n'), '')
  })
  it('複合語を除いた残りに「第 N ラウンド」があれば、同じ行でも数える', () => {
    assert.equal(words('x()\n// バックグラウンド 3 件。第 2 ラウンドで追加\n'), '1\ta.js\n')
  })
  for (const w of ['第 2 ラウンドで', '第3ラウンド', '第三ラウンド', '3 巡目の指摘', '3巡目', 'ラウンド2 で追加']) {
    it(`日本語の巡の表記「${w}」を数える`, () => assert.equal(words(`x()\n// ${w}\n`), '1\ta.js\n'))
  }
  for (const w of ['2ラウンドアップデートで直した', '第2ラウンドダウンロード', 'we used to parse', 'it used to be slow']) {
    it(`複合語と重なる経緯語「${w}」を数える`, () => assert.equal(words(`x()\n// ${w}\n`), '1\ta.js\n'))
  }
  for (const w of ['is used to parse', 'they are used to parse', 'was used to build', 'been used to parse']) {
    it(`受け身の「${w}」は数えない`, () => assert.equal(words(`x()\n// ${w}\n`), ''))
  }
  for (const w of ['バックグラウンドで実行する', 'ラウンドトリップを検証する', 'ラウンドロビンで選ぶ', 'ラウンド数は呼び出し側が決める', 'バックグラウンド 3 件', '3 ラウンドトリップ', '3 ラウンドアップ', '5ラウンドダウン', 'グラウンド 2 面', 'ラウンドロビン 4 本', 'around 3 items', 'background 2 workers']) {
    it(`数字と組になっていない語「${w}」は数えない`, () => assert.equal(words(`x()\n// ${w}\n`), ''))
  }
})

describe('words: 単独の codex はプロダクト名として数えない', () => {
  const POS = ['codex の指摘で直した', 'codex P1 指摘', 'codex-review P1 指摘 PR #391', 'PR #851 の codex P0', 'Issue #348 codex-review High 対応', 'codex に指摘された', 'PR #851 の codex レビュー']
  const NEG = ['codex exec を 1 プロセスで起動する', 'Codex の PreToolUse hook のアダプタ', '偽 codex を PATH に置く', 'init-codex の agent-guard.sh と同じ', '未指定なら ~/.codex を使う', 'codex-cli 0.169.0 の hook 入力', 'codex を含むコマンドの auth.json', '.codex/hooks.json を読む']
  const impls = findAwks().filter((i) => i.bin)
  const run = (bin, name, input) => {
    const r = spawnSync(bin, ['-v', 'mode=words', '-v', `name=${name}`, '-f', AWK], { input, encoding: 'utf8', env: baseEnv({ LC_ALL: 'C' }) })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  for (const w of POS) it(`経緯の「${w}」を数える`, () => assert.equal(awk('words', 'a.js', `x()\n// ${w}\n`), '1\ta.js\n'))
  for (const w of NEG) it(`プロダクト名の「${w}」は数えない`, () => assert.equal(awk('words', 'a.js', `x()\n// ${w}\n`), ''))
  it('混在は経緯の行だけ数える', () => assert.equal(awk('words', 'a.js', 'x()\n// codex exec を起動する\n// codex P1 指摘\n'), '1\ta.js\n'))
  it('sh の # コメントでも同じ', () => {
    assert.equal(awk('words', 'a.sh', 'x\n# codex P1 指摘\n'), '1\ta.sh\n')
    assert.equal(awk('words', 'a.sh', 'x\n# codex exec を起動する\n'), '')
  })
  it('見つかった全 awk 実装で期待と一致する', () => {
    assert.ok(impls.length >= 1)
    for (const i of impls) {
      for (const w of POS) assert.equal(run(i.bin, 'a.js', `x()\n// ${w}\n`), '1\ta.js\n', `${i.name}: ${w}`)
      for (const w of NEG) assert.equal(run(i.bin, 'a.js', `x()\n// ${w}\n`), '', `${i.name}: ${w}`)
    }
  })
})

describe('words: ラウンド番号は出現の位置で判定する（#1047）', () => {
  const words = (input) => awk('words', 'a.js', input)
  // 直後の片仮名が続けばアップ・ダウンは別の語の頭なので、ラウンド番号として数える。
  for (const w of ['2ラウンドで直した', '3 ラウンド目で直した', '3ラウンド目', 'ラウンド 2 で追加', 'レビューラウンド 2 で追加',
    '2ラウンドアップロードした', '2ラウンドアップグレード', '3ラウンドダウンタイム', '2ラウンドダウングレード',
    '3 ラウンドアップデート', '第2ラウンドアップロード', '2 ラウンドダウンストリームを直した',
    '3 ラウンドアップ。第 2 ラウンドで直した', '2ラウンドアップデートの後に 3 ラウンドアップ', '5ラウンドダウンして2ラウンドアップロード']) {
    it(`「${w}」を数える`, () => assert.equal(words(`x()\n// ${w}\n`), '1\ta.js\n'))
  }
  // アップ・ダウンで片仮名の連なりが終わる（句読点・中黒・平仮名・ASCII が続く）ときと、トリップ・ロビン・テーブルは複合語。
  for (const w of ['5ラウンドダウン。', '3 ラウンドアップ・ダウン', 'ラウンドアップ 3 桁', '1 ラウンドトリップで済む', '3 ラウンドトリップタイム',
    '3 ラウンドロビン', '2 ラウンドテーブル', '3 ラウンドアップを使う', '5ラウンドダウンする', '3 ラウンドアップ(ceil)',
    '3 ラウンドトリップ。5ラウンドダウン', 'バックグラウンド 3 件、ラウンドロビン 4 本', '3 ラウンドダウンの後に戻した']) {
    it(`「${w}」は数えない`, () => assert.equal(words(`x()\n// ${w}\n`), ''))
  }
})

describe('保護語: rustfmt と coding は指示の形だけを保護する', () => {
  const diff = (...lines) => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +0,0 @@\n${lines.join('\n')}\n`
  const prose = [
    ['a.rs', '// 伴う rustfmt の折り返し。'],
    ['a.rs', '// Encoding::Utf8 を使う'],
    ['a.py', '# encoding: の値を読む'],
    ['a.rb', '# encoding: の値を読む'],
    ['a.rs', '// encoding: utf-8 で保存する'],
    ['a.rs', '// see coding: style guide'],
    ['a.rs', '// Coding::Utf8 の値'],
    ['a.js', '// Issue #235: Content-Encoding: br を付ける'],
    ['a.rs', '// 手順は #12 を参照。encoding: utf-8 で保存する'],
  ]
  const directives = [
    ['a.rs', '// rustfmt::skip'],
    ['a.rs', '// rustfmt_skip'],
    ['a.rs', '#[cfg_attr(rustfmt, rustfmt_skip)]'],
    ['a.rs', '#[rustfmt::skip]'],
    ['a.rs', '// rustfmt-max_width: 80'],
    ['a.rs', '//@ rustfmt-edition: 2018'],
    ['a.rs', '// @generated'],
    ['a.py', '# -*- coding: utf-8 -*-'],
    ['a.py', '# coding=utf-8'],
    ['a.py', '# coding=latin-1'],
    ['a.py', '# vim: set fileencoding=utf-8 :'],
    ['a.py', '# `coding: latin-1`'],
    ['a.py', '# encoding: utf-8'],
    ['a.py', '# This Python file uses the following encoding: utf-8'],
    ['a.rb', '# encoding: utf-8'],
    ['a.py', '  # coding: utf-8'],
  ]
  for (const [f, line] of prose) {
    it(`散文は保護しない（strip で落ち、del で数えない）: ${line}`, () => {
      assert.equal(strip(f, `${line}\nx\n`), 'x\n')
      assert.equal(awk('del', f, diff(`-${line}`)), 'PROT=0 SEC=0\n')
    })
  }
  for (const [f, line] of directives) {
    it(`指示の形は保護する（strip に残り、del で数える）: ${line}`, () => {
      assert.equal(strip(f, `${line}\nx\n`), `${line}\nx\n`)
      assert.equal(awk('del', f, diff(`-${line}`)), 'PROT=1 SEC=0\n')
    })
  }
  it('doc 継続行の `#N）: … Encoding: br` は coding 宣言として保護しない（strip で落ち、del で数えない）', () => {
    const doc = '/**\n * TASK-4.5（Issue #235）: 実配信（Content-Encoding: br）を模す。\n */\nx\n'
    assert.equal(strip('a.mjs', doc), 'x\n')
    assert.equal(awk('del', 'a.mjs', diff('-/**', '- * TASK-4.5（Issue #235）: 実配信（Content-Encoding: br）を模す。', '- */')), 'PROT=0 SEC=0\n')
  })
  it('PEP 263 の宣言はコメントだけの行に限る（コード行の末尾の `# coding:` は del で数えない）', () => {
    assert.equal(awk('del', 'a.py', diff('-x = 1  # coding: utf-8')), 'PROT=0 SEC=0\n')
    assert.equal(awk('del', 'a.py', diff('-# coding: utf-8')), 'PROT=1 SEC=0\n')
  })
})

describe('del: 削除行の保護語とセキュリティ語', () => {
  const diff = (...lines) => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +0,0 @@\n${lines.join('\n')}\n`
  it('保護語を数える。`--- ` で始まる削除行も本文として扱う', () => {
    assert.equal(awk('del', 'x', diff('-// eslint-disable-next-line', '--- sql', '-x')), 'PROT=1 SEC=0\n')
  })
  it('doc の行のバッククォート内の言及は数えない。doc でない行と本物のディレクティブは数える', () => {
    assert.equal(awk('del', 'x', diff('-/// 理由: `#[allow(clippy::too_many_arguments)]` を付けている', '-x')), 'PROT=0 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-//! `#![allow(clippy::x)]` の理由', '- * `@ts-ignore` を避ける', '-/** `eslint-disable` の理由 */')), 'PROT=0 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-# `coding: latin-1`', '-// `eslint-disable` の理由')), 'PROT=2 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-#![allow(clippy::too_many_arguments)]', '-x')), 'PROT=1 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-// clippy::needless_x', '-// nolint: x `y`')), 'PROT=2 SEC=0\n')
  })
  it('星のバナー（/*** 以上・/**/）と ////（4 本以上）は doc ではないので、バッククォート内の保護語も数える', () => {
    assert.equal(awk('del', 'x', diff('-/*** `// nolint` ***/')), 'PROT=1 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-/****** `eslint-disable` ******/')), 'PROT=1 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-/**/ `// nolint`')), 'PROT=1 SEC=0\n')
    assert.equal(awk('del', 'x', diff('-//// `// nolint`', '-///// `// nolint`')), 'PROT=2 SEC=0\n')
  })
  it('対照: /** */・///・//! の行は従来どおり doc としてバッククォート内を数えない', () => {
    assert.equal(awk('del', 'x', diff('-/** `// nolint` */', '-/// `// nolint`', '-//! `// nolint`')), 'PROT=0 SEC=0\n')
  })
  it('M5: セキュリティ語を数える', () => {
    const out = awk('del', 'x', diff('-// 認証済みの呼び出しだけ', '-// Token を検証する', '-// 説明'))
    assert.equal(out, 'PROT=0 SEC=2\n  x:1: 認証\n  x:2: token\n')
  })
  it('セキュリティ語の行は ファイル:行: 検出語 で列挙し、行番号は複数 hunk でも変更前の番号', () => {
    const d = 'diff --git a/s/a.js b/s/a.js\n--- a/s/a.js\n+++ b/s/a.js\n@@ -3,2 +3,0 @@\n-x\n-// 認証済み\n@@ -9 +7,0 @@\n-  // 信頼する\n'
    assert.equal(awk('del', 'x', d), 'PROT=0 SEC=2\n  s/a.js:4: 認証\n  s/a.js:9: 信頼\n')
  })
  it('本文は出さない（Basic 認証・token・secret の値を含む行でも、値は出力に現れない）', () => {
    const out = awk('del', 'x', diff('-// auth: Basic ZHVtbXk6c2VjcmV0cGFzcw==', '-// token: abc123XYZ', '-  const secret = "s3cr3t-value"', '-// Authorization: Bearer zzz.yyy'))
    assert.equal(out, 'PROT=0 SEC=4\n  x:1: auth\n  x:2: token\n  x:3: secret\n  x:4: auth\n')
    for (const v of ['ZHVtbXk6c2VjcmV0cGFzcw', 'abc123XYZ', 's3cr3t-value', 'zzz.yyy', 'Basic']) assert.ok(!out.includes(v), v)
  })
  it('追加行とヘッダは数えない', () => {
    assert.equal(awk('del', 'x', diff('+// eslint-disable', '-y')), 'PROT=0 SEC=0\n')
  })
})

describe('下流の同期で見つかった取りこぼし', () => {
  const lines = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i}`).join('\n')
  it('Python: shebang・エンコーディング宣言の後ろのモジュール docstring を認識する（strip）', () => {
    const head = '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\n'
    assert.equal(strip('a.py', `${head}"""d\nm\n"""\nimport os\n`), `${head}import os\n`)
    assert.equal(strip('a.py', '#!/usr/bin/env python3\n"""d"""\nimport os\n'), '#!/usr/bin/env python3\nimport os\n')
  })
  it('Python: shebang の直後の長い docstring が scan に出る（出力が空にならない）', () => {
    const doc = `#!/usr/bin/env python3\n"""要約\n${lines('l', 20)}\n"""\nimport os\n`
    assert.match(awk('scan', 'a.py', doc), /a\.py:2-23: head 22行（上限 15）/)
  })
  it('Python: 対照: import の後の文字列は docstring にしない', () => {
    const t = '#!/usr/bin/env python3\nimport os\n"""x\n"""\ny = 1\n'
    assert.equal(strip('a.py', t), t)
  })

  it('Go: import "C" の直前のコメントブロック（cgo preamble）は strip に残し、scan に出さない', () => {
    const pre = `// #cgo LDFLAGS: -lm\n// #include <math.h>\n${lines('// int f', 7)}\nimport "C"\n`
    assert.equal(strip('a.go', `package a\n\n${pre}`), `package a\n${pre}`)
    assert.equal(awk('scan', 'a.go', `package a\n\n${pre}`), '')
    const blk = '/*\n#include <stdio.h>\nstatic void f() {}\n*/\nimport "C"\n'
    assert.equal(strip('a.go', `package a\n\n${blk}`), `package a\n${blk}`)
  })
  it('Go: // と /* */ が空行なしで続いてから import "C" でも、連続するコメント行を全部保護する（strip・scan）', () => {
    const pre = `// #include <x.h>\n/* ${lines('int f', 1)} */\n${lines('// int g', 7)}\n/*\nstatic int h;\n*/\nimport "C"\n`
    assert.equal(strip('a.go', `package a\n\n${pre}`), `package a\n${pre}`)
    assert.equal(awk('scan', 'a.go', `package a\n\n${pre}`), '')
    const rev = '/* a */\n// #include <y.h>\nimport "C"\n'
    assert.equal(strip('a.go', `package a\n\n${rev}`), `package a\n${rev}`)
  })
  it('Go: 対照: 空行で離れた前の塊は保護しない（preamble は import "C" に隣接する連続部分だけ）', () => {
    assert.equal(strip('a.go', 'package a\n\n// x\n\n/* y */\n// #include <z.h>\nimport "C"\n'), 'package a\n/* y */\n// #include <z.h>\nimport "C"\n')
  })
  it('Go: 対照: import "C" と離れたコメント・別の import の直前は保護しない', () => {
    assert.equal(strip('a.go', 'package a\n\n// c\n\nimport "C"\n'), 'package a\nimport "C"\n')
    assert.equal(strip('a.go', 'package a\n\n// c\nimport "os"\n'), 'package a\nimport "os"\n')
  })
  it('Go: del は #cgo の行を保護語として数える', () => {
    const d = 'diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1 +0,0 @@\n-// #cgo LDFLAGS: -lm\n'
    assert.match(awk('del', 'a.go', d), /^PROT=1 /)
  })

  it('js: ブロックコメントの閉じの後に始まるバッククォートの複数行文字列の中を落とさない', () => {
    assert.equal(strip('a.js', '/* x */ var s = `a\n// b\n`\n// c\ny\n'), '/* x */ var s = `a\n// b\n`\ny\n')
    assert.equal(strip('a.js', '/* a\n b */ var s = `a\n// b\n`\n// c\ny\n'), ' b */ var s = `a\n// b\n`\ny\n')
  })
  it('js: ブロックコメントの閉じの後に始まる引用符の文字列は hint に出す', () => {
    assert.equal(awk('hint', 'a.js', '/* x */ var s = "a\\\n// b"\n'), '1:1\n')
  })
})

describe('js 系の字句の文脈（テンプレート・正規表現・文字列・コメントを行をまたいで追う。#1134）', () => {
  const T = '`'
  // 本文の // in はテンプレートの中なので残し、閉じた後の // c はコメントとして落とす
  const tmpl = (head) => [`${head}\n// in\n${T}\n// c\ny\n`, `${head}\n// in\n${T}\ny\n`]
  it('正規表現・引用符・コメントの中のバッククォートでテンプレートを開かない', () => {
    for (const l of [`const re = /${T}/`, `const r = /[/${T}]/g`, `const s = '${T}'`, `const s = "a${T}"`, `f() // ${T}x`, `f() /* ${T} */`]) {
      assert.equal(strip('a.js', `${l}\n// c\ny\n`), `${l}\ny\n`, l)
    }
  })
  it('反例: 前置 ! の後の正規表現（行頭・演算子の後）', () => {
    for (const h of [`if (!/${T}/.test(s)) t = ${T}a`, `const ok = x && !/${T}/.test(s); const t = ${T}a`, `!/${T}/.test(s) && f(${T}a`]) {
      const [input, expected] = tmpl(h)
      assert.equal(strip('a.js', input), expected, h)
    }
  })
  it('反例: 行頭の / は前の行の式の続き（除算）と自動セミコロン挿入の後の正規表現の両方で読み、分かれれば何も落とさない', () => {
    for (const input of [`const x = n\n  / ${T}a/b\n// in\n${T}\n// c\ny\n`, `const re = /${T}/; debugger\n/${T}/.test(s); const t = ${T}\n// payload\n${T}; const r = /${T}/;\n`]) {
      assert.equal(strip('a.js', input), input, input)
      assert.equal(awk('hint', 'a.js', input), '1:2\n', input)
    }
    // 対照: 分かれない行頭の除算は何もしない
    assert.equal(strip('a.js', 'const x = a\n  / b\n// c\ny\n'), 'const x = a\n  / b\ny\n')
  })
  it('反例: TS の後置 ! の後の除算はテンプレートを開く', () => {
    let [input, expected] = tmpl(`const x = n! / ${T}a/b`)
    assert.equal(strip('a.ts', input), expected)
    ;[input, expected] = tmpl(`const x = a[0]! / ${T}a/b`)
    assert.equal(strip('a.ts', input), expected)
  })
  it('反例: 正規表現の終わりの /、同じ行の複数の正規表現と除算、正規表現とコメントの中のバッククォート', () => {
    for (const h of [
      `function f() { return /a?/; } const s = ${T}a/b`,
      `const a = /${T}/; const q = n / 2; const b = /${T}/; const s = ${T}`,
      `const r = /${T}/; /* ${T} */ const s = ${T}`,
      `x = y +\n  / ${T}a`,
    ]) {
      const [input, expected] = tmpl(h)
      assert.equal(strip('a.js', input), expected, h)
    }
  })
  it('${ } の入れ子（中のテンプレート・波括弧・行をまたぐ式）を追う', () => {
    for (const h of [`const s = ${T}a \${f(${T}b${T})} \${ {k: 1}.k }`, `const s = ${T}a \${\n  x\n}`, `const s = ${T}\${${T}\${a}${T}}`]) {
      const [input, expected] = tmpl(h)
      assert.equal(strip('a.js', input), expected, h)
    }
  })
  it('行の途中で開いた /* */ の中から閉じた後に始まるテンプレートを落とさない', () => {
    assert.equal(strip('a.js', `f() /* a\n// b */ const s = ${T}\n// in\n${T}\n// c\ny\n`), `f() /* a\n// b */ const s = ${T}\n// in\n${T}\ny\n`)
  })
  it('テンプレート・/* */ が開いたままファイル末尾に達したら、何も落とさず開いた行を hint に出す', () => {
    for (const [input, line] of [[`// a\nconst s = ${T}\n// in\n`, 2], ['// a\nf() /* b\n// c\n', 2], ['x\n/*\n * a\n', 2], [`// a\nconst s = ${T}\${\n// in\n`, 2]]) {
      assert.equal(strip('a.js', input), input, input)
      assert.equal(awk('hint', 'a.js', input), `1:${line}\n`, input)
    }
    // 候補（scan・words）にも出さない
    const long = `const s = ${T}\n${Array.from({ length: 5 }, (_, i) => `// 以前は ${i}`).join('\n')}\n`
    assert.equal(awk('scan', 'a.js', `x\n${Array.from({ length: 5 }, (_, i) => `// 以前は ${i}`).join('\n')}\n${long}`), '')
    assert.equal(awk('words', 'a.js', `x\n// 以前は a\n${long}`), '')
    assert.match(awk('words', 'a.js', 'x\n// 以前は a\ny\n'), /^1\t/)
  })
  it(') と } の後の / は除算と読み、正規表現と読んだときと行末の文脈が分かれれば、何も落とさず hint に出す', () => {
    // 除算と読むと 4・5 行目のバッククォートが開いたままファイル末尾に達するので、その行も出る
    for (const [input, lines] of [[`// a\nif (x) /${T}/.test(s); const t = ${T}\n// in\n${T}\n// c\ny\n`, '2,4'], [`// a\n}\n/${T}/.test(s); const t = ${T}\n// in\n${T}\n`, '3,5']]) {
      assert.equal(strip('a.js', input), input, input)
      assert.equal(awk('hint', 'a.js', input), `1:${lines}\n`, input)
    }
  })
  it('読みが行末の jl だけで分かれたら、次の行頭の / も両方で読む（正規表現の後の行頭の除算）', () => {
    const input = `if (x) /a/\n/ ${T}b/c\n// in\n${T}\n`
    assert.equal(strip('a.js', input), input)
    assert.equal(awk('hint', 'a.js', input), '1:2\n')
  })
  it('正規表現として書けない形（先頭が + ?・( ) の対が合わない）は除算と読む', () => {
    const l = "const s = Math.round((a - b) / 1000), t = 'x/y/*.js'"
    assert.equal(strip('a.js', `${l}\n// c\ny\n`), `${l}\ny\n`)
    assert.equal(awk('hint', 'a.js', `${l}\n`), '')
  })
  it('< の後の / は比較の後の正規表現と JSX の閉じタグのどちらにも読み、分かれれば何も落とさない', () => {
    for (const input of [`const re = /${T}/; const ok = x < /${T}/.test(s); const t = ${T}\n// payload\n${T}; const r = /${T}/;\n`, `const e = <p>a</p><Code c={${T}/x\n// in\n${T}} />\n// c\ny\n`]) {
      assert.equal(strip('a.jsx', input), input, input)
      assert.equal(awk('hint', 'a.jsx', input), '1:1\n', input)
    }
  })
  it('キーワードの直後の ! は前置（後に続く / は正規表現）', () => {
    const [input, expected] = tmpl(`const re = /${T}/; function f(){return!/${T}/.test(s)} const t = ${T}`)
    assert.equal(strip('a.ts', input), expected)
  })
  it('空白を挟む後置 ! の後と、識別子として使った of・yield・await の後の / を除算と読む（正規表現の読みと分かれれば何も落とさない）', () => {
    const [input, expected] = tmpl(`const x = n ! / ${T}a/b`)
    assert.equal(strip('a.ts', input), expected)
    for (const l of [`const of = 2; const x = of / ${T}a/b`, `const x = await / ${T}a/b`]) {
      const i = `${l}\n// payload\n${T}; const r = /${T}/;\n`
      assert.equal(strip('a.js', i), i, l)
      assert.equal(awk('hint', 'a.js', i), '1:1\n', l)
    }
    // 対照: キーワードの of の後の正規表現も、読みが分かれるので何も落とさない
    const [i2] = tmpl(`for (const x of /${T}/.exec(s)) t = ${T}`)
    assert.equal(strip('a.js', i2), i2)
    assert.equal(awk('hint', 'a.js', i2), '1:1,3\n')
  })
  it('行頭の判定はコメントを除いた最初のトークンで行い、JS の空白（\\f・\\v・NBSP・行区切り）はトークンの区切りにする', () => {
    const i1 = `const re = /${T}/; debugger\n/* note */ /${T}/.test(s); const t = ${T}\n// payload\n${T}; const r = /${T}/;\n`
    assert.equal(strip('a.js', i1), i1)
    assert.equal(awk('hint', 'a.js', i1), '1:2\n')
    for (const sp of ['\f', '\v', '\u00a0', '\u1680', '\u3000']) {
      const [input, expected] = tmpl(`const re = /${T}/; function f(){return${sp}/${T}/.test(s)} const t = ${T}`)
      assert.equal(strip('a.js', input), expected, JSON.stringify(sp))
    }
  })
  it('行の途中の JS の改行（U+2028・U+2029・単独の CR）があるファイルは何も落とさない', () => {
    for (const nl of ['\u2028', '\u2029', '\r']) {
      const input = `const re = /${T}/; debugger${nl}/${T}/.test(s); const t = ${T}\n// payload\n${T}; const r = /${T}/;\n// c\n`
      assert.equal(strip('a.js', input), input, JSON.stringify(nl))
      assert.equal(awk('hint', 'a.js', input), '1:1\n', JSON.stringify(nl))
    }
    // 対照: 行末の CR（CRLF）はそのまま読む
    assert.equal(strip('a.js', 'x\r\n// c\r\ny\r\n'), 'x\r\ny\r\n')
  })
  it('前置の ++・--（演算子の後と行頭）の後の / は正規表現、後置の後は除算', () => {
    for (const h of [`const re = /${T}/; ++/${T}/.lastIndex; const t = ${T}`, `const re = /${T}/; x\n--/${T}/.lastIndex; const t = ${T}`, `const x = i++ / ${T}a/b`]) {
      const [input, expected] = tmpl(h)
      assert.equal(strip('a.js', input), expected, h)
    }
    // ) の後の ++ は前置・後置のどちらにも読めるので、読みが分かれれば何も落とさない
    for (const op of ['++', '--']) {
      const i = `const re = /${T}/; if (x) ${op}/${T}/.lastIndex; const t = ${T}\n// payload\n${T}; const r = /${T}/;\n`
      assert.equal(strip('a.js', i), i, op)
      assert.equal(awk('hint', 'a.js', i), '1:1\n', op)
    }
  })
  it('HTML 形式のコメント（<!-- と行頭の -->）は、演算子と読んだときと分かれれば何も落とさない', () => {
    for (const i of [`const re = /${T}/; <!-- ${T}\nconst t = ${T}\n// payload\n${T}; const r = /${T}/;\n`, `const re = /${T}/; x\n--> ${T}\nconst t = ${T}\n// payload\n${T}; const r = /${T}/;\n`]) {
      assert.equal(strip('a.js', i), i, i)
    }
    // 対照: 分かれない比較・デクリメントは何もしない
    assert.equal(strip('a.js', 'if (a <!--b) x\n// c\ny\n'), 'if (a <!--b) x\ny\n')
  })
  it('スプレッドの ... の後の予約語はキーワード（続く / は正規表現）', () => {
    const [input, expected] = tmpl(`const re = /${T}/; const a = [...typeof /${T}/.source]; const t = ${T}`)
    assert.equal(strip('a.js', input), expected)
  })
  it('JSX: テキストの src/*.ts のような /* は、コメントと読んだときと分かれれば何も落とさない（{/* */} は従来どおり）', () => {
    const input = `const a = <code>src/*.ts</code>\nconst t = ${T}\n// payload\n${T}\n/** doc */\nexport default a\n`
    assert.equal(strip('a.tsx', input), input)
    assert.equal(awk('hint', 'a.tsx', input), '1:1\n')
    assert.equal(strip('a.tsx', 'const a = <div>{/* a\n b */}</div>\n// c\ny\n'), 'const a = <div>{/* a\n b */}</div>\ny\n')
  })
  it('export default の後の / は正規表現、数値の末尾の小数点の後の / は除算', () => {
    for (const h of [`export default /${T}/; const t = ${T}`, `const a = 1./2; const b = .5/2; const t = ${T}a/b`]) {
      const [input, expected] = tmpl(h)
      assert.equal(strip('a.js', input), expected, h)
    }
  })
  it('JSX: テキストの引用符の対・// がテンプレートの開きを飲み得る行は何も落とさない', () => {
    for (const input of [`const e = <p>Don't</p><Code c={${T}it's\n// in\n${T}} />\n`, `const e = <a>http://x</a><B c={${T}a\n// in\n${T}} />\n`]) {
      assert.equal(strip('a.tsx', input), input, input)
      assert.equal(awk('hint', 'a.tsx', input), '1:1,3\n', input)
    }
  })
  it('対照: 読みが分かれない ) の後の / は何もしない', () => {
    assert.equal(strip('a.js', 'const m = (a + b) / 2 // half\nconst n = f(x) / g(y) / 2\n// c\ny\n'), 'const m = (a + b) / 2 // half\nconst n = f(x) / g(y) / 2\ny\n')
    assert.equal(awk('hint', 'a.js', 'const m = (a + b) / 2 // half\n'), '')
  })
  it('引用符: 正規表現の中の引用符は hint に出さず、閉じない引用符（JSX のテキスト等）は従来どおり出す', () => {
    assert.equal(awk('hint', 'a.js', `const r = /'/\nconst q = /"[^"]*/g\n`), '')
    assert.equal(awk('hint', 'a.jsx', "const e = <p>Don't</p>\n// c\ny\n"), '1:1\n')
    assert.equal(strip('a.jsx', "const e = <p>Don't</p>\n// c\ny\n"), "const e = <p>Don't</p>\ny\n")
  })
  it('対照: Go は従来どおりバッククォートの数で raw string を追う', () => {
    assert.equal(strip('a.go', 'var s = `a/b\n// raw\n`\n// c\nx\n'), 'var s = `a/b\n// raw\n`\nx\n')
  })
})

describe('strip: 行の途中で開いたブロックコメント（js 系以外）', () => {
  const OPEN = 'int i; /* open\n/* a */\nint b = 1;\n'
  const impls = findAwks().filter((i) => i.bin)
  const run = (bin, name, input) => {
    const r = spawnSync(bin, ['-v', 'mode=strip', '-v', `name=${name}`, '-f', AWK], { input, encoding: 'utf8', env: baseEnv({ LC_ALL: 'C' }) })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  // [名前, ファイル, 元, 削除後, 期待（true: strip が違う＝NG になる）]
  const cases = [
    ['再現入力（c）', 'x.c', OPEN, 'int i; /* open\nint b = 1;\n', true],
    ['再現入力（go）', 'x.go', OPEN, 'int i; /* open\nint b = 1;\n', true],
    ['再現入力（java）', 'x.java', OPEN, 'int i; /* open\nint b = 1;\n', true],
    ['2 行目が // a */ の変種', 'x.c', 'int i; /* open\n// a */\nint b = 1;\n', 'int i; /* open\nint b = 1;\n', true],
    ['行頭の /*/ は開いたまま', 'x.c', '/*/\nint a;\n/* x */\nint b;\n', '/*/\nint a;\n/* x */\n', true],
    ['Go の raw string を閉じた行の後ろで開く', 'x.go', 's := `a\nb` /* open\n/* a */\nint b = 1\n', 's := `a\nb` /* open\nint b = 1\n', true],
    ['閉じたブロックの後の /* b */ 行の削除は合格', 'x.c', 'int i; /* a */\n/* b */\nint b = 1;\n', 'int i; /* a */\nint b = 1;\n', false],
    ['閉じた複数行ブロックの丸ごとの削除は合格', 'x.c', '/*\n a\n*/\nint b = 1;\n', 'int b = 1;\n', false],
    ['文字列中の "/*" の後の /* q */ 行の削除は合格', 'x.c', 'p("/*");\n/* q */\nint b;\n', 'p("/*");\nint b;\n', false],
  ]
  for (const [name, file, before, afterText, differs] of cases) {
    it(name, () => {
      const outs = impls.map((i) => ({ n: i.name, b: run(i.bin, file, before), a: run(i.bin, file, afterText) }))
      for (const o of outs) assert.equal(o.b !== o.a, differs, `${o.n}: ${JSON.stringify(o)}`)
      for (const o of outs) assert.deepEqual(o, { ...outs[0], n: o.n }, '実装間で出力が一致する')
    })
  }
})

describe('rtdoc と del: 実行時に読まれる doc の印・指示コメントの保護語（awk 実装ごと）', () => {
  const impls = findAwks().filter((i) => i.bin)
  const run = (bin, mode, name, input) => {
    const r = spawnSync(bin, ['-v', `mode=${mode}`, '-v', `name=${name}`, '-f', AWK], { input, encoding: 'utf8', env: baseEnv({ LC_ALL: 'C' }) })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const rt = [
    ['py: typer の docstring を出す', 'a.py', 'import typer\ndef f():\n    """d"""\n    return 1\n# c\n', '    """d"""\n'],
    ['py: __doc__ の参照', 'a.py', '"""Usage"""\nx = __doc__\n', '"""Usage"""\n'],
    ['py: 印がなければ空', 'a.py', 'def f():\n    """d"""\n    return 1\n', ''],
    ['py: コメントの中の __doc__ は印ではない', 'a.py', '# __doc__\ndef f():\n    """d"""\n    return 1\n', ''],
    ['rs: clap の /// を出す', 'a.rs', 'use clap::Parser;\nstruct A {\n    /// 入力\n    // 通常\n    i: u8,\n}\n', '    /// 入力\n'],
    ['rs: 印がなければ空', 'a.rs', '/// 説明\nfn f() {}\n', ''],
  ]
  for (const [name, file, input, want] of rt) {
    it(`rtdoc: ${name}`, () => {
      for (const i of impls) assert.equal(run(i.bin, 'rtdoc', file, input), want, i.name)
    })
  }
  const dels = ['// swiftlint:disable x', '// clang-format off', '# yapf: disable', '/* c8 ignore next */', '// tslint:disable', '// deno-lint-ignore x',
    '/* global foo */', '// CHECKSTYLE:OFF', '// ktlint-disable', '# pytype: disable=x', '// Deprecated: use Y.']
  for (const line of dels) {
    it(`del: ${line} は保護語`, () => {
      const diff = `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,1 @@\n-${line}\n x\n`
      for (const i of impls) assert.equal(run(i.bin, 'del', 'x', diff).split('\n')[0], 'PROT=1 SEC=0', i.name)
    })
  }
  it('del: 散文の global・deprecated・clang-format は保護語ではない', () => {
    const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,4 +1,1 @@\n-// global な状態を持たない\n-// deprecated な API を避ける\n-// clang-format の設定に合わせる\n x\n'
    for (const i of impls) assert.equal(run(i.bin, 'del', 'x', diff).split('\n')[0], 'PROT=0 SEC=0', i.name)
  })
})
