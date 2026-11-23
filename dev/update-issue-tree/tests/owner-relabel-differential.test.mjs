// owner-relabel-differential.test.mjs — Issue #897。片方向の差分テスト。
//
// 本文の語彙は、依存抽出の実物（declared-deps-lib.sh の `def neg`）から除外語を読んで作る。除外語が増えても、
// 生成器が自動でその語を（同じ行・継続行・コードスパンで割った形・case folding の字へ置いた形で）踏む。
// 継続行は依存抽出が項目へ結合して扱う行（字下げ・lazy・除外語あり・複数行・空行を挟んだもの）。lib は継続行を伴う項目を
// 宣言に数えない（依存抽出が拾う番号でも、数えないだけなので違反にならない）ため、継続行の規則自体の変異は
// owner-relabel-lib.test.mjs で固定する。
//
// 契約: owner-relabel-lib.sh の orl_declared が 0（番号 N が前提として宣言済み）を返す本文は、
// implement-issue-tree の declared-deps.sh --print-filter の実フィルタを通した deps に必ず N を含む。
// 逆（deps に N があるのに orl が受理しない）は許す。lib は declared-deps より厳しい側にだけずれてよい。
// ずれると、ラベルを外したのに依存が効かず、人の結果を待たずに自動実装へ進む。
//
// 本文は固定の表と、シード固定の乱数本文（フェンス・コメント・見出しを多めに）。フィルタは本文ごとに
// 起動せず、jq 1 プロセスへ {number, body} の列を流す。lib も 1 つの bash の中で本文ごとに呼ぶ。
// 「何も受理しない lib でも通る」空振りを避けるため、受理（0）と構造の不整合（4）の件数に下限を置く。
// implement-issue-tree が同梱されていない配置・jq が無い環境では skip する（既存の依存抽出テストと同じ）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-issue-tree', 'scripts', 'owner-relabel-lib.sh')
const DEPS = join(dirname(LIB), '..', '..', 'implement-issue-tree', 'scripts', 'declared-deps.sh')
const DEPS_LIB = join(dirname(DEPS), 'lib', 'declared-deps-lib.sh')
const jqOk = spawnSync('jq', ['--version']).status === 0
const N = 5
const RANDOM_COUNT = 3600

const H = '## 前提\n'
// 固定の表。名前は失敗時の手がかり。#897 で見つかった危険な本文（コメント内の見出し・フェンス、情報文字列のバッククォート）を含む。
const FIXED = [
  ['基本', `${H}- #5\n`],
  ['コメント内の見出し', `${H}<!--\n## x\n-->\n- #5\n`],
  ['コメント開始行が見出し', `${H}## 実装 <!--\n-->\n- #5\n`],
  ['コメント内のフェンス', `${H}<!--\n\`\`\`\n-->\n- #5\n`],
  ['コメント内の ~~~', `${H}<!--\n~~~\n-->\n- #5\n`],
  ['節より前のコメントのフェンス', `<!--\n\`\`\`\n-->\n${H}- #5\n`],
  ['節より前のコメントの ~~~', `<!--\n~~~\n-->\n${H}- #5\n`],
  ['情報文字列にバッククォートのフェンス', `${H}\`\`\`a\`b\n- #5\n`],
  ['情報文字列にバッククォートのフェンスを閉じる', `${H}\`\`\` \`x\`\n- #5\n\`\`\`\n`],
  ['--> <!-- の再開', `${H}<!--\nx\n--> <!--\n- #5\n-->\n`],
  ['再開したコメント内の見出し', `${H}<!--\nx\n--> <!--\n## y\n-->\n- #5\n`],
  ['再開したコメント内のフェンス', `${H}<!--\nx\n--> <!--\n\`\`\`\n-->\n- #5\n`],
  ['混在トークンのフェンス終了', `\`\`\`\n\`\`\`~\n\`\`\`\n${H}- #5\n`],
  ['混在トークン ~', `~~~\n~~~\`\n~~~\n${H}- #5\n`],
  ['フェンス内の宣言', `${H}\`\`\`\n- #5\n\`\`\`\n`],
  ['フェンス後の宣言', `${H}\`\`\`\nx\n\`\`\`\n- #5\n`],
  ['別の見出しの後', `${H}- #6\n## 実装\n- #5\n`],
  ['CRLF', '## 前提\r\n\r\n- #5\r\n'],
  ['コメント内の宣言', `${H}<!--\n- #5\n-->\n`],
  ['関連の行', `${H}- #5 関連\n`],
  ['インデント 4 字', `${H}    - #5\n`],
  ['## 前提 が 2 つ', `${H}- #6\n${H}- #5\n`],
]

// 除外語を依存抽出の `def neg` から取り出す。形が変わって読めなければ throw する（生成器が空の語彙で空振りしない）。
function negWords() {
  const src = readFileSync(DEPS_LIB, 'utf8')
  const m = /def neg: test\("\(\?i\)([^"]*)"\);/.exec(src)
  assert.ok(m, 'declared-deps-lib.sh の def neg を読めない。除外語の取り出しを直す')
  const body = m[1]
  const g = /\\\\b\(([^)]*)\)\\\\b/.exec(body)
  assert.ok(g, 'def neg の ASCII の語の群を読めない')
  const ascii = g[1].split('|')
  const cjk = body.slice(0, body.indexOf('\\\\b')).split('|').filter(Boolean)
  assert.ok(body.includes('n\\\\x27t'), "def neg に n't が無い")
  assert.ok(ascii.length >= 6 && cjk.length >= 5, `除外語が少なすぎる: ${ascii} / ${cjk}`)
  assert.ok(ascii.includes('not') && ascii.includes('see also') && cjk.includes('関連'))
  return { ascii: [...ascii, "can't"], cjk }
}

// Unicode の case folding で ASCII に畳み込まれる字（jq の (?i) が ASCII と同一視する）と、その畳み込み先。
const FOLDS = [['ß', 'ss'], ['ſ', 's'], ['ẞ', 'ss'], ['\u212a', 'k'], ['ﬀ', 'ff'], ['ﬁ', 'fi'], ['ﬂ', 'fl'], ['ﬃ', 'ffi'], ['ﬄ', 'ffl'], ['ﬅ', 'st'], ['ﬆ', 'st']]

// 除外語ごとの本文の形。group は固定の表の期待に使う（lib はどれも宣言に数えない側へ倒す）。
function wordShapes() {
  const { ascii, cjk } = negWords()
  const out = []
  const add = (group, name, text) => out.push({ group, name, text })
  for (const w of ascii) {
    add('同じ行', `同じ行 ${w}`, `- #5 ${w}`)
    add('同じ行', `大文字 ${w}`, `- #5 ${w.toUpperCase()}`)
    add('継続行', `字下げの継続行 ${w}`, `- #5\n  ${w}`)
    add('継続行', `lazy の継続行 ${w}`, `- #5\n${w}`)
    add('境界', `前に字 ${w}`, `- #5 x${w}`)
    add('境界', `後ろに字 ${w}`, `- #5 ${w}x`)
    for (let k = 1; k < w.length; k++) add('コードスパン', `コードスパンで割る ${w}@${k}`, `- #5 ${w.slice(0, k)}\`x\`${w.slice(k)}`)
    for (const [ch, seq] of FOLDS) if (w.includes(seq)) add('畳み込み', `畳み込み ${w} ${ch}`, `- #5 ${w.replace(seq, ch)}`)
  }
  for (const w of cjk) {
    add('同じ行', `同じ行 ${w}`, `- #5 ${w}`)
    add('継続行', `字下げの継続行 ${w}`, `- #5\n  ${w}`)
    add('継続行', `lazy の継続行 ${w}`, `- #5\n${w}`)
    add('コードスパン', `コードスパンで割る ${w}`, `- #5 ${w[0]}\`x\`${w.slice(1)}`)
  }
  return out
}

// 継続行の形（依存抽出が項目のブロックへ結合する行と、結合しない行の両方）
const CONTINUATIONS = [
  ['字下げの継続行', '- #5\n  続きの説明'],
  ['lazy の継続行', '- #5\n続きの説明'],
  ['4 字の字下げの継続行', '- #5\n    続き'],
  ['タブの継続行', '- #5\n\t続き'],
  ['複数行の継続', '- #5\n  続き 1\n  続き 2\n続き 3'],
  ['継続行の除外語', '- #5\n  参考資料は別紙'],
  ['lazy の除外語', '- #5\nsee also x'],
  ['継続行にバッククォート', '- #5\n  `x` と続く'],
  ['行をまたぐコードスパン', '- #5 `a\n  b` c'],
  ['行をまたぐコードスパンで除外語', '- #5 no`\n  x`t'],
  ['継続行に別の番号', '- #6\n  #5'],
  ['継続行の後の項目', '- #6\n  続き\n- #5'],
  ['空行を挟んだ字下げ行', '- #5\n\n  続き'],
  ['次の項目', '- #5\n- #6'],
  ['引用が続く', '- #5\n> 引用'],
  ['見出しが続く', '- #5\n## 次'],
  ['フェンスが続く', '- #5\n```\nx\n```'],
  ['コメントが続く', '- #5\n<!-- メモ -->'],
]

// シード固定の乱数（mulberry32）。同じシードなら毎回同じ本文になる。
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// 厳密な `## 前提` は 1 本文に 1 つ（まれに 2 つ）だけ差し込む。ここに入れるのは節の判定を揺らす別の見出し。
const HEADS = ['## 前提:', '## 概要', '## 実装', '### x', '# x', '## 前提条件', '  ## 前提', '    ## 前提', '## 実装 <!--', '## 前提 <!-- x']
const ITEMS = ['- #5', '- #5', '* #5', '+ #5', '- #6', '- #6, #5', '- [ ] #5', '  - #5', '    - #5', '- #5abc', '- #5 関連', '- #5 optional', 'text #5', '- #5 <!-- c -->', '> - #5', '1. #5']
// 通常の行（構造に影響しない）と、フェンス・コメントの行（構造を変える）。後者は混ぜる割合を低めにして、
// フィルタと lib の両方が節を最後まで読める本文（受理される本文）を十分な件数に保つ。
const PLAIN = ['', '', '本文', '> q', '---', '## 実装']
const STRUCT = [
  '```', '```', '~~~', '~~~', '````', '```a`b', '``` `x`', '```~', '~~~`', '```md', '   ```', '    ```',
  '<!--', '<!--', '-->', '--> <!--', '<!-- x -->', '<!-- a --> <!--', 'x <!-- y', '--> z',
]

// 継続行の形と除外語の形（複数行の要素は行に分けて入れる）。項目の約 1/4 をここから引く。
const extraItems = () => [...CONTINUATIONS.map(([, t]) => t), ...wordShapes().map((w) => w.text)]

function randomBodies(count) {
  const next = rng(20261124)
  const pick = (xs) => xs[Math.floor(next() * xs.length)]
  const extra = extraItems()
  const out = []
  for (let k = 0; k < count; k++) {
    const lines = []
    const len = 2 + Math.floor(next() * 6)
    for (let i = 0; i < len; i++) {
      const r = next()
      if (r < 0.22) lines.push(pick(HEADS))
      else if (r < 0.62) lines.push(...(next() < 0.25 ? pick(extra) : pick(ITEMS)).split('\n'))
      else lines.push(r < 0.84 ? pick(PLAIN) : pick(STRUCT))
    }
    const sections = next() < 0.85 ? (next() < 0.06 ? 2 : 1) : 0
    for (let c = 0; c < sections; c++) lines.splice(Math.floor(next() * (lines.length + 1)), 0, '## 前提')
    const eol = next() < 0.2 ? '\r\n' : '\n'
    out.push([`乱数${k}`, lines.join(eol) + (next() < 0.85 ? eol : '')])
  }
  return out
}

// 本文の列を、フィルタ（jq 1 プロセス）と lib（bash 1 プロセス）に通し、本文ごとの結果を返す。
function evaluate(cases, bash = 'bash') {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'owner-relabel-diff-')))
  const filter = spawnSync('bash', [DEPS, '--print-filter'], { encoding: 'utf8' })
  assert.equal(filter.status, 0, filter.stderr)
  const filterFile = join(dir, 'deps.jq')
  writeFileSync(filterFile, filter.stdout)
  // number は本文ごとに一意（出力の突き合わせに使う。途中の入力が壊れても位置がずれない）
  const input = cases.map(([, body], i) => JSON.stringify({ number: 1000 + i, body })).join('\n')
  const j = spawnSync('jq', ['-c', '-f', filterFile], { input, encoding: 'utf8', maxBuffer: 1 << 28 })
  assert.equal(j.status, 0, `jq が失敗した: ${j.stderr}`)
  const deps = new Map()
  for (const line of j.stdout.split('\n').filter(Boolean)) {
    const o = JSON.parse(line)
    deps.set(o.number, o.deps)
  }
  assert.equal(deps.size, cases.length, 'フィルタが全本文の結果を返さなかった')

  const files = cases.map(([, body], i) => {
    const f = join(dir, `b${i}.md`)
    writeFileSync(f, body)
    return f
  })
  const loop = 'source "$1"; shift; for f in "$@"; do orl_declared "$f" 5 > /dev/null 2>&1; echo "$?"; done'
  const o = spawnSync(bash, ['-c', loop, '_', LIB, ...files], { encoding: 'utf8', maxBuffer: 1 << 26 })
  assert.equal(o.status, 0, o.stderr)
  const rcs = o.stdout.split('\n').filter(Boolean).map(Number)
  assert.equal(rcs.length, cases.length, 'lib が全本文の結果を返さなかった')
  return cases.map(([name, body], i) => ({ name, body, rc: rcs[i], deps: deps.get(1000 + i) }))
}

// orl が受理（0）したのに deps に N が無い本文を返す（あってはならないもの）
const violations = (rs) => rs.filter((r) => r.rc === 0 && !r.deps.includes(N))
const show = (vs) => vs.slice(0, 5).map((v) => `${v.name}: ${JSON.stringify(v.body)}`).join('\n')

const skip = (!existsSync(DEPS) || !jqOk) && 'declared-deps.sh または jq が無い配置'

// 固定の表に、継続行の形と除外語の形（実物の `def neg` から生成）を足したもの
function fixedCases() {
  return [
    ...FIXED,
    ...CONTINUATIONS.map(([name, text]) => [`継続: ${name}`, `${H}${text}\n`]),
    ...wordShapes().map((w) => [`${w.group}: ${w.name}`, `${H}${w.text}\n`]),
  ]
}

test('固定の表: orl_declared が 0 の本文は、declared-deps のフィルタの deps に必ず #5 を含む', { skip }, () => {
  const rs = evaluate(fixedCases())
  console.log(`差分テスト: 固定の表 ${rs.length} 件・受理 ${rs.filter((r) => r.rc === 0).length}・違反 ${violations(rs).length}`)
  assert.deepEqual(violations(rs).map((v) => v.name), [], show(violations(rs)))
  // 陽性対照: 受理される本文と、構造の不整合で止まる本文が両方ある（空振りでない）
  assert.equal(rs.find((r) => r.name === '基本').rc, 0)
  for (const name of ['コメント内の見出し', 'コメント開始行が見出し', 'コメント内のフェンス', '情報文字列にバッククォートのフェンス', '再開したコメント内の見出し']) {
    assert.equal(rs.find((r) => r.name === name).rc, 4, `${name} は構造の不整合で止まる`)
  }
  // 継続行を伴う項目・コードスパンで割った除外語・case folding の字は、依存抽出が #5 を拾う本文でも宣言に数えない（厳しい側）
  const counted = ['継続: 次の項目', '継続: 引用が続く', '継続: 見出しが続く', '継続: フェンスが続く', '継続: 空行を挟んだ字下げ行', '継続: 継続行の後の項目']
  const strict = rs.filter((r) => /^(継続|継続行|コードスパン|畳み込み|同じ行): /.test(r.name) && !counted.includes(r.name))
  assert.ok(strict.length >= 60, `厳しい側の本文が少ない（${strict.length}）。語彙が効いていない`)
  for (const r of strict) assert.equal(r.rc, 1, `${r.name}: ${JSON.stringify(r.body)}`)
  // 継続行ではない形は、これまでどおり宣言に数える（陽性対照。厳しくしすぎて何も受理しない lib を通さない）
  for (const name of counted) assert.equal(rs.find((r) => r.name === name).rc, 0, name)
  // 依存抽出が #5 を拾うのに lib が数えない本文が実在する（継続行の規則が踏まれている）
  assert.ok(rs.some((r) => r.name === '継続: 字下げの継続行' && r.deps.includes(N) && r.rc === 1))
})

test(`乱数本文 ${RANDOM_COUNT} 件（シード固定）: orl_declared が 0 の本文は deps に必ず #5 を含む`, { skip }, () => {
  const started = Date.now()
  const rs = evaluate(randomBodies(RANDOM_COUNT))
  const elapsed = Date.now() - started
  const accepted = rs.filter((r) => r.rc === 0).length
  const stopped = rs.filter((r) => r.rc === 4).length
  console.log(`差分テスト: 乱数本文 ${rs.length} 件・受理 ${accepted}・exit 4 ${stopped}・${elapsed} ms`)
  assert.deepEqual(violations(rs).map((v) => v.name), [], show(violations(rs)))
  assert.ok(accepted >= 150, `受理が少なすぎる（${accepted}）。生成が偏って検査が空振りしている`)
  assert.ok(stopped >= 100, `exit 4 が少なすぎる（${stopped}）。コメント・フェンスの語彙が効いていない`)
  // 継続行・コードスパン・畳み込みの形が踏まれている: 依存抽出は #5 を拾うのに lib が数えない（厳しい側にずれた）本文が多数ある
  const stricter = rs.filter((r) => r.rc === 1 && r.deps.includes(N)).length
  assert.ok(stricter >= 100, `厳しい側にずれた本文が少なすぎる（${stricter}）。継続行・除外語の語彙が効いていない`)
})

test('固定の表と乱数本文は /bin/bash（3.2）でも同じ結果になる', { skip }, () => {
  if (!existsSync('/bin/bash')) return
  const cases = [...fixedCases(), ...randomBodies(300)]
  const a = evaluate(cases, 'bash').map((r) => r.rc)
  const b = evaluate(cases, '/bin/bash').map((r) => r.rc)
  assert.deepEqual(b, a)
})
