// comment-scan-sh.test.mjs — sh・bash の文脈追跡（comment-scan.awk の shcode・trk）の再現テスト（#1118）。
// 契約: 状態機械への置き換え（#1118 の PR B）の前後で変えてはならない出力を、main の挙動のまま固定する。
// todo は main で誤る既知の形（Bugbot の 7 件と、局所化・#1101 類型の新しい期待）で、PR B が通常のテストへ戻す。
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
const TODO = { todo: '#1118 PR B（状態機械）で通常のテストへ戻す' }

// 見つかった awk 実装。同じ実体は 1 つにまとめる（ubuntu の awk は mawk へのリンク）。
function findAwks() {
  const found = []
  const seen = new Map()
  for (const name of ['awk', 'gawk', 'mawk']) {
    const r = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' })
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
  ['1\': $( ) の後の "${z} <<EOF"（main は hint 1 を出す）', `x=$(echo a); y="\${z} <<EOF"\n# c1\n${PROBE}`, `x=$(echo a); y="\${z} <<EOF"\n${TAIL}`, ''],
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

// 以前の Bugbot 指摘（#1100・#1112）と #1101 の許容類型のうち、main が既に正しい形。PR B の後も変えない。
// hint が null の行は strip だけを固定する（main の hint 1 は中に case の語がある $( ) の閉じの保守側で、B の互換規則で変わり得る）。
const PINNED = [
  ['#1100: $((…)) を含む for の算術', `for ((i=0; i<$((1<<n)); i++)); do :; done\n# c1\n${PROBE}`, `for ((i=0; i<$((1<<n)); i++)); do :; done\n${TAIL}`, ''],
  ['#1100: [[ ]] の後の行末コメント', `[[ a == a ]] # x <<EOF\n# c1\n${PROBE}`, `[[ a == a ]] # x <<EOF\n${TAIL}`, ''],
  ['#1100: 関数定義の後の行末コメント', `f() { :; } # 1 << k\n# c1\n${PROBE}`, `f() { :; } # 1 << k\n${TAIL}`, ''],
  ['#1100: サブシェルの後の行末コメント', `(echo a) # 1 << k\n# c1\n${PROBE}`, `(echo a) # 1 << k\n${TAIL}`, ''],
  ...[
    ['&& for', ': && for ((i=0;i<1<<n;i++)); do :; done'],
    ['$(for', 'x=$(for ((i=0;i<1<<n;i++)); do :; done)'],
  ].map(([n, line]) => [`6 の前置き: ${n}（main は既に正しい）`, `${line}\n# c1\n${PROBE}`, `${line}\n${TAIL}`, '']),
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
      describe('#1118 の再現（main は誤る。PR B で正しい strip と空の hint にする）', () => {
        for (const [name, input, expStrip, expHint] of REPRO) {
          it(name, TODO, () => {
            assert.equal(strip(input), expStrip)
            assert.equal(hint(input), expHint)
          })
        }
      })

      describe('局所化と #1101 類型の新しい期待（main は固着・見落としのまま）', () => {
        it('曖昧な (( の 2 行後でも固着しない。その行は hint 1', TODO, () => {
          const input = `(( x = 1 +\n2 ))\n# c1\n${PROBE}`
          assert.equal(strip(input), `(( x = 1 +\n2 ))\n${TAIL}`)
          assert.equal(hint(input), '1\n')
        })
        it('case の行末コメントは、コメントとして切る（#1101 の許容類型の精度向上）', TODO, () => {
          assert.equal(strip(`case $x in a) echo # 1 << k\n# c1\n${PROBE}`), `case $x in a) echo # 1 << k\n${TAIL}`)
        })
        it('持ち越した extglob の中の行頭 # は行ごとコメントにせず、本文を残す。hint は 1', TODO, () => {
          const input = 'echo !(a|\n#c) <<EOF\n# in\nEOF\n# c\ny\n'
          assert.equal(strip(input), 'echo !(a|\n#c) <<EOF\n# in\nEOF\ny\n')
          assert.equal(hint(input), '1\n')
        })
      })

      describe('main の fail-open（固着の後の複数行 extglob。ヒアドキュメントの本文を落とし、hint も空）', () => {
        it('実例: バッククォートの行で shu が立った後の `echo @(a|` の次の行頭 # は、本文を落とさず hint 1', TODO, () => {
          const input = 'echo "`date`"\necho @(a|\n#c) <<EOF\n# in\nEOF\n# c\ny\n'
          assert.ok(strip(input).includes('\n# in\nEOF\n'))
          assert.equal(hint(input), '1\n')
        })
        it('対照: 固着が無い同じ形は main でも hint 1（本文は strip では落ちる。#1101 の許容類型）', () => {
          assert.equal(hint('echo a\necho @(a|\n#c) <<EOF\n# in\nEOF\n# c\ny\n'), '1\n')
        })
      })

      describe('main の挙動の固定（PR B の後も変えない）', () => {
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
          assert.equal(hint(`x="a\n# c1\n${PROBE}`), '1\n')
        })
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
        it('本物のヒアドキュメント・文字列の本文を strip で落とし、かつ hint も空にする形は、main で既知のもの以外に無い（I1）', () => {
          const bad = real.filter((e) => !e.mainFailOpen && failOpen(e)).map((e) => e.id)
          assert.deepEqual(bad, [])
        })
        it('main で既知の fail-open が 0 件になる', TODO, () => {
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
    for (const [name, input] of [...REPRO, ...PINNED]) {
      for (const bash of BASHES) {
        const r = spawnSync(bash, ['-O', 'extglob', '-n', '-c', `f() {\n${input}}\n`], { encoding: 'utf8', env: baseEnv() })
        assert.equal(r.status, 0, `${bash}: ${name}: ${r.stderr}`)
      }
    }
  })

  it('実装間で出力が一致する（再現・固定の入力の strip・hint）', () => {
    const impls = IMPLS.filter((i) => i.bin)
    if (impls.length < 2) return
    const inputs = [...REPRO, ...PINNED].map((c) => c[1]).concat(REAL)
    const [base, ...rest] = impls.map((i) => awkOf(i.bin))
    for (const input of inputs) {
      const want = JSON.stringify([base('strip', SH, input), base('hint', SH, input)])
      for (const r of rest) assert.equal(JSON.stringify([r('strip', SH, input), r('hint', SH, input)]), want, input)
    }
  })
})
