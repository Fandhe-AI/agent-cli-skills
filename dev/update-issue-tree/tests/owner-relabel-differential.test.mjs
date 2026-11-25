// owner-relabel-differential.test.mjs — 片方向の差分テスト。
//
// 本文の語彙は、依存抽出の実物（declared-deps-lib.sh の `def neg`）から除外語を読んで作る。除外語が増えても、
// 生成器が自動でその語を（同じ行・継続行・コードスパンで割った形・case folding の字へ置いた形で）踏む。
// 継続行は依存抽出が項目へ結合して扱う行（字下げ・lazy・除外語あり・複数行・空行を挟んだもの）。lib は宣言に数える行を
// 許可リスト（`- #N` だけの行で継続行を伴わないもの）に限るので、番号以外の文字がある行や継続行を伴う項目は、依存抽出が
// 拾う番号でも数えない（数えないだけなので違反にならない）。規則自体の変異は owner-relabel-lib.test.mjs で固定する。
//
// 契約: (1) owner-relabel-lib.sh の orl_declared が 0（番号 N が前提として宣言済み）を返す本文は、
// implement-issue-tree の declared-deps.sh --print-filter の実フィルタを通した deps に必ず N を含む。
// 逆（deps に N があるのに orl が受理しない）は許す。lib は declared-deps より厳しい側にだけずれてよい。
// ずれると、ラベルを外したのに依存が効かず、人の結果を待たずに自動実装へ進む。
// (2) 数えられなかった番号は orl_add が独立した `- #N` として追記する。orl_add の出力は、orl_declared が 0 を返し、
// 実フィルタでも N が依存になる（追記した行が実際に効く）。
//
// (3) owner-relabel-lib.sh の orl_deps_bound は、実フィルタ（兄弟のタスク ID の表と「前の工程」を含む）が抽出する件数を
// 下回らない。下回ると、依存宣言が上限を超える本文へ追記し、implement-issue-tree のラン全体が止まる。
//
// (4) owner-relabel-lib.sh の orl_refers は、実フィルタ（兄弟のタスク ID の表と「前の工程」を含む）が前提の本文から対象を
// 抽出するなら none を返さない（コードスパンを取り除くと対象を指す本文を含む）。none を返すと、対象 → 前提 → 対象の循環を
// 見落として前提を書き、implement-issue-tree が前提の辺を外しうる。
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
const BT = '\x60'
const RANDOM_COUNT = 3600

const H = '## 前提\n'
// 固定の表。名前は失敗時の手がかり。レビューで見つかった危険な本文（コメント内の見出し・フェンス、情報文字列のバッククォート）を含む。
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
  ['番号の後ろに字 optıonal', `${H}- #5 optıonal\n`],
  ['番号の後ろに字 İ', `${H}- #5 İ\n`],
  ['番号の後ろに字 İnone', `${H}- #5 İnone\n`],
  ['番号の後ろに字 ı', `${H}- #5 nıt\n`],
  ['番号の後ろにコメント', `${H}- #5 <!-- c -->\n`],
  ['番号の後ろに括弧', `${H}- #5)\n`],
  ['番号の後ろにカンマ', `${H}- #5, #6\n`],
  ['行末の空白', `${H}- #5   \n`],
  ['タブ', `${H}-\t#5\t\n`],
  // BSD awk は行を NUL で切り捨てる。lib が `- #5` と読み、依存抽出は除外語や見出しの続きまで読む本文
  ['NUL の後ろに除外語', `${H}- #5\0 related\n`],
  ['見出しの後ろに NUL', `## 前提\0junk\n- #5\n`],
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
    if (w.includes('i')) add('非 ASCII', `ドットなし i ${w}`, `- #5 ${w.replaceAll('i', 'ı')}`)
    if (w.includes('i')) add('非 ASCII', `ドット付き İ ${w}`, `- #5 ${w.toUpperCase().replaceAll('I', 'İ')}`)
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

// 本文の列に orl_add（番号 N の追記）を適用し、追記できた（exit 0）本文だけを [名前, 追記後の本文] で返す。
function addOutputs(cases, bash = 'bash') {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'owner-relabel-diff-add-')))
  const files = cases.map(([, body], i) => {
    const f = join(dir, `b${i}.md`)
    writeFileSync(f, body)
    return f
  })
  const loop = 'source "$1"; shift; for f in "$@"; do orl_add "$f" 5 > "$f.add" 2> /dev/null; echo "$?"; done'
  const o = spawnSync(bash, ['-c', loop, '_', LIB, ...files], { encoding: 'utf8', maxBuffer: 1 << 26 })
  assert.equal(o.status, 0, o.stderr)
  const rcs = o.stdout.split('\n').filter(Boolean).map(Number)
  assert.equal(rcs.length, cases.length, 'orl_add が全本文の結果を返さなかった')
  return cases.flatMap(([name], i) => (rcs[i] === 0 ? [[`追記後 ${name}`, readFileSync(`${files[i]}.add`, 'utf8')]] : []))
}

// orl_add の出力は、orl_declared が 0 を返し、実フィルタでも N が依存になる（追記した行が実際に効く）。違反した本文を返す。
function addViolations(cases) {
  const added = addOutputs(cases)
  const rs = evaluate(added)
  return { added, bad: rs.filter((r) => r.rc !== 0 || !r.deps.includes(N)) }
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
  // NUL を含む本文は、awk が行を切り捨てる前に止まる（違反 0 だけでは、NUL で切り捨てない awk の環境で修正を固定できない）
  for (const name of ['NUL の後ろに除外語', '見出しの後ろに NUL']) assert.equal(rs.find((r) => r.name === name).rc, 4, `${name} は NUL で止まる`)
  // 継続行を伴う項目・コードスパンで割った除外語・case folding の字は、依存抽出が #5 を拾う本文でも宣言に数えない（厳しい側）
  const counted = ['継続: 次の項目', '継続: 引用が続く', '継続: 見出しが続く', '継続: フェンスが続く', '継続: 空行を挟んだ字下げ行', '継続: 継続行の後の項目']
  const strict = rs.filter((r) => /^(継続|継続行|コードスパン|畳み込み|同じ行|境界|非 ASCII): /.test(r.name) && !counted.includes(r.name))
  assert.ok(strict.length >= 60, `厳しい側の本文が少ない（${strict.length}）。語彙が効いていない`)
  for (const r of strict) assert.equal(r.rc, 1, `${r.name}: ${JSON.stringify(r.body)}`)
  // 継続行ではない形は、これまでどおり宣言に数える（陽性対照。厳しくしすぎて何も受理しない lib を通さない）
  for (const name of counted) assert.equal(rs.find((r) => r.name === name).rc, 0, name)
  // 番号の後ろに字がある行は、除外語に当たらない形（optıonal・İ・コメント・括弧・カンマ）でも数えない。行末の空白とタブは数える
  for (const name of ['番号の後ろに字 optıonal', '番号の後ろに字 İ', '番号の後ろに字 İnone', '番号の後ろに字 ı', '番号の後ろにコメント', '番号の後ろに括弧', '番号の後ろにカンマ']) {
    assert.equal(rs.find((r) => r.name === name).rc, 1, name)
  }
  for (const name of ['行末の空白', 'タブ']) assert.equal(rs.find((r) => r.name === name).rc, 0, name)
  // 依存抽出が #5 を拾うのに lib が数えない本文が実在する（継続行の規則が踏まれている）
  assert.ok(rs.some((r) => r.name === '継続: 字下げの継続行' && r.deps.includes(N) && r.rc === 1))
})

test('固定の表: orl_add の出力は orl_declared が 0 で、実フィルタでも #5 が依存になる', { skip }, () => {
  const cases = fixedCases()
  const { added, bad } = addViolations(cases)
  console.log(`差分テスト: 固定の表の追記 ${added.length} 件・違反 ${bad.length}`)
  assert.deepEqual(bad.map((v) => v.name), [], show(bad))
  // 陽性対照: 数えられなかった行を持つ本文（orl_declared が 1）に実際に追記している
  const unc = evaluate(cases).filter((r) => r.rc === 1).length
  assert.ok(unc >= 100 && added.length >= unc, `追記の対象が少ない（未宣言 ${unc}・追記 ${added.length}）`)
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
  // 追記側: 数えられなかった番号の追記は、orl_declared が 0 で、実フィルタでも依存になる
  const { added, bad } = addViolations(randomBodies(RANDOM_COUNT))
  console.log(`差分テスト: 乱数本文の追記 ${added.length} 件・違反 ${bad.length}`)
  assert.deepEqual(bad.map((v) => v.name), [], show(bad))
  assert.ok(added.length >= 1000, `追記できた本文が少なすぎる（${added.length}）`)
})

// 本文の列の各本文へ、chars の各字を 1 字ずつ差し込んだ本文を作る（位置は乱数。半分は `#5` の直後、残りは任意の位置。
// CRLF の間に入れば LF を伴わない CR になる）。
function injectControl(cases, chars, seed) {
  const next = rng(seed)
  return cases.flatMap(([name, body]) =>
    chars.map((ch) => {
      const hit = body.indexOf('#5')
      const at = hit >= 0 && next() < 0.5 ? hit + 2 : Math.floor(next() * (body.length + 1))
      return [`${name}+${JSON.stringify(ch)}@${at}`, body.slice(0, at) + ch + body.slice(at)]
    }),
  )
}

test('制御文字を差し込んだ本文: NUL は必ず exit 4、ほかの制御文字は止めずに片方向の契約を守る', { skip }, () => {
  const base = [...fixedCases(), ...randomBodies(600)]
  const nul = evaluate(injectControl(base.slice(0, 300), ['\0'], 20261125))
  console.log(`差分テスト: NUL を差し込んだ本文 ${nul.length} 件・exit 4 ${nul.filter((r) => r.rc === 4).length}`)
  assert.deepEqual(nul.filter((r) => r.rc !== 4).map((r) => r.name), [], 'NUL を含むのに止まらない本文がある')
  // NUL 以外は拒否しない。差し込み先は lib が受理する本文に限り（受理されない本文は違反になりえない）、
  // BSD awk と依存抽出の読みが揃っていること（違反 0）と、差し込んだ後も受理される本文が残ることを確かめる
  const ok = evaluate(base).filter((r) => r.rc === 0).map((r) => [r.name, r.body])
  const ctl = evaluate(injectControl(ok, ['\x01', '\x08', '\x0b', '\x0c', '\x1b', '\x7f'], 20261126))
  const accepted = ctl.filter((r) => r.rc === 0).length
  console.log(`差分テスト: ほかの制御文字を差し込んだ本文 ${ctl.length} 件・受理 ${accepted}・違反 ${violations(ctl).length}`)
  assert.deepEqual(violations(ctl).map((v) => v.name), [], show(violations(ctl)))
  // 構造の位置（見出しの前後・見出し記号の間・行頭・リスト記号の直後）に置いた制御文字。awk が空白と読み、依存抽出が
  // 空白と読まない字があれば、ここで違反になる（その字も NUL と同じく止める必要がある）
  const slots = (c) => [`## 前提${c}\n- #5\n`, `##${c}前提\n- #5\n`, `${c}## 前提\n- #5\n`, `${H}-${c}#5\n`, `${H}${c}- #5\n`, `${H}- ${c}#5\n`]
  const CTL = ['\x01', '\x08', '\x0b', '\x0c', '\x1b', '\x7f']
  const slotted = evaluate(CTL.flatMap((c) => slots(c).map((b, i) => [`位置 ${i}+${JSON.stringify(c)}`, b])))
  console.log(`差分テスト: 構造の位置の制御文字 ${slotted.length} 件・受理 ${slotted.filter((r) => r.rc === 0).length}・違反 ${violations(slotted).length}`)
  assert.deepEqual(violations(slotted).map((v) => v.name), [], show(violations(slotted)))
  assert.deepEqual(evaluate(slots('\0').map((b, i) => [`位置 ${i}+NUL`, b])).filter((r) => r.rc !== 4).map((r) => r.name), [])
  assert.ok(ok.length >= 30 && accepted >= 60, `受理が少なすぎる（差し込み前 ${ok.length}・後 ${accepted}）。差し込みの検査が空振りしている`)
})

// ---- 依存宣言の件数の上界 ----
// 兄弟のタスク ID の表（どの本文も同じ兄弟を持つ。番号は本文中の番号と重ならない 900 番台）と、前の工程の番号 990
const SIBS = [['AB-1', 901], ['AB-2', 902], ['AB-12', 903], ['AB-1-2', 904], ['TASK-97-5', 905], ['TASK-97-6', 906], ['X-9', 907]]
const PREV = 990
// 番号・ID・前の工程を、そのまま・コードスパンで割った形・隣り合う形で置く断片
const BOUND_PARTS = [
  '#1', '#2', '#12', '#1`x`2', '#1`x`3', '#`x`4', '#`a``b`5', '``#6``', '#007', '#0', '#', '##', 'and', '、', ', ', ' ', ' ', '(', '（', '）',
  'AB-1', 'AB-2', 'AB-12', 'AB`x`-1', 'AB-`x`2', 'AB-1`x`2', 'A`x`B-2', 'AB-1-2', 'TASK-97-5', 'TASK`a b`-97-6', 'TASK-97`-`-6', 'X-9', 'X`-`-9', '`x', '`', '`AB-2', 'AB-1`AB-2', 'の後', ' を前提', ' の結果を踏まえ', ' 完了後',
  'after ', 'depends on ', 'Blocked by: ', 'requires ', '前の工程', '前`x`の工程', '前段', '前の工程（', '-', '-1', 'n', 'not depends on #8', "n't depends on #9",
]
const BOUND_HEADS = ['- ', '- ', '* ', '1. ', '- [ ] ', '', '  ', '> ', '### ']
const UNPAIRED = ['requires AB-1`AB-2 の後\n', '## 前提\n- AB-1`AB-2 の後\n', '## 前提\n- AB-1`X-9 の後\n- after AB-2`AB-12 完了後\n']
const BOUND_FIXED = [
  ...['- #`x`1\n- #`x`2\n- #`x`3', '- #1`x`1\n- #1`x`2\n- #1`x`3', '- AB`x`-1\n- AB-`x`2\n- AB-1`x`2', '- AB-1\n- AB-2\n- X-9', '前の工程', '前`x`の工程', '前段 を使う', 'AB-1 の後、AB-2 の後、TASK-97-5 完了後',
    '（前の工程（AB-1）、前段（X-9））', 'depends on #1 and #2, #3、#4', '- #1\n  #2\n  depends on #3\n- `a\nb`#4', 'TASK-97`-`-6 の後', "#1n't depends on #5n't depends on #67 #8", '- #1#2 depends on #1and#3'].map((b) => `## 前提\n${b}\n`),
  // 組にならないバッククォートは取り除かれず、タスク ID の切れ目になる（1 つの語に見える並びから 2 件以上出る）
  ...UNPAIRED,
  `## 前提\n${Array.from({ length: 130 }, (_, i) => `- #${i + 1}\n`).join('')}`,
  `## 前提\n${Array.from({ length: 130 }, (_, i) => `- #${BT}x${BT}${i + 1}\n`).join('')}`,
]

function boundBodies(count) {
  const next = rng(20261127)
  const pick = (xs) => xs[Math.floor(next() * xs.length)]
  return Array.from({ length: count }, () => {
    const lines = Array.from({ length: 2 + Math.floor(next() * 5) }, () => pick(BOUND_HEADS) + Array.from({ length: 1 + Math.floor(next() * 5) }, () => pick(BOUND_PARTS)).join(''))
    return `${next() < 0.8 ? '## 前提\n' : ''}${lines.join('\n')}\n`
  })
}

test('上界 orl_deps_bound は、兄弟のタスク ID と前の工程を含む実フィルタの抽出件数を下回らない（固定の表と乱数）', { skip }, () => {
  const bodies = [...BOUND_FIXED, ...boundBodies(500), ...FIXED.map(([, b]) => b), ...randomBodies(60).map(([, b]) => b)].filter((b) => !b.includes('\0'))
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'owner-relabel-bound-')))
  const table = { f: { 1: SIBS }, n: { 7: ['1', PREV] } }
  const filter = spawnSync('bash', [DEPS, '--print-filter', '--table', JSON.stringify(table)], { encoding: 'utf8' })
  assert.equal(filter.status, 0, filter.stderr)
  writeFileSync(join(dir, 'deps.jq'), filter.stdout)
  const j = spawnSync('jq', ['-c', '-f', join(dir, 'deps.jq')], { input: bodies.map((body) => JSON.stringify({ number: 7, body })).join('\n'), encoding: 'utf8', maxBuffer: 1 << 28 })
  assert.equal(j.status, 0, `jq が失敗した: ${j.stderr}`)
  // 1 入力につき 1 行が入力の順に出る（本文ごとの表を作ると、フィルタに埋め込む表が大きくなって遅い）
  const deps = j.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).deps)
  assert.equal(deps.length, bodies.length)
  const files = bodies.map((body, i) => {
    const f = join(dir, `b${i}.md`)
    writeFileSync(f, body)
    return f
  })
  for (const bash of ['bash', '/bin/bash'].filter((b) => b === 'bash' || existsSync(b))) {
    const list = bash === 'bash' ? files : files.slice(0, 60)
    const o = spawnSync(bash, ['-c', 'source "$1"; shift; for f in "$@"; do orl_deps_bound "$f" || exit 1; done', '_', LIB, ...list], { encoding: 'utf8', maxBuffer: 1 << 26 })
    assert.equal(o.status, 0, o.stderr)
    const bounds = o.stdout.split('\n').filter(Boolean).map(Number)
    assert.equal(bounds.length, list.length)
    const bad = bounds.flatMap((b, i) => (b < deps[i].length ? [`上界 ${b} < 抽出 ${deps[i]}: ${JSON.stringify(bodies[i])}`] : []))
    assert.deepEqual(bad.slice(0, 5), [], bash)
  }
  // 空振りでない: タスク ID・前の工程・コードスパンでつながった番号から抽出された本文と、100 件を超える本文がある
  for (const b of UNPAIRED) assert.ok(deps[bodies.indexOf(b)].length >= 2, `${JSON.stringify(b)}: ${deps[bodies.indexOf(b)]}`)
  const has = (f) => deps.filter(f).length
  const counts = { id: has((d) => d.some((n) => n >= 901 && n <= 907)), ids: has((d) => d.filter((n) => n >= 901 && n <= 907).length >= 3), prev: has((d) => d.includes(PREV)), joined: has((d) => d.some((n) => n === 4 || n === 13)), over: has((d) => d.length > 100) }
  console.log(`差分テスト: 上界 ${bodies.length} 件・${JSON.stringify(counts)}`)
  assert.ok(counts.id >= 100 && counts.ids >= 3 && counts.prev >= 60 && counts.joined >= 25 && counts.over >= 2, JSON.stringify(counts))
})

test('固定の表と乱数本文は /bin/bash（3.2）でも同じ結果になる', { skip }, () => {
  if (!existsSync('/bin/bash')) return
  const cases = [...fixedCases(), ...randomBodies(300)]
  const a = evaluate(cases, 'bash').map((r) => r.rc)
  const b = evaluate(cases, '/bin/bash').map((r) => r.rc)
  assert.deepEqual(b, a)
})

// ---- 直接の循環の検査（orl_refers） ----
// 契約 (4): 前提（番号 20）の本文を実フィルタに通して deps に対象（番号 5）が出るなら、orl_refers は none を返さない（ref・task-id・
// prev-step のどれかで止める）。依存抽出はブロックごとにコードスパンを取り除いて前後をつなぐ（stripcode）ので、`#` と数字の間・
// タスク ID の途中・「前」と「工程」の間にコードスパンがある本文は、取り除いた後に初めて対象を指す。生の本文だけを照合すると見落とす。
// 兄弟の表は、前提 20 の兄弟に対象のタスク ID（AB-1 → 5）があり、20 の直前の兄弟が 5 である形にする（前の工程も対象を指す）。
const REF_TABLE = { f: { 1: [['AB-1', 5], ['TASK-97-6', 5]] }, n: { 20: ['1', 5] } }
const REF_TITLE = 'feat: AB-1 TASK-97-6 手順書を作る'
// つながる形（どれも実フィルタの deps に 5 が出る）と、つながらない形（陰性対照）
const REF_JOINED = [
  `## 前提\n- #${BT}x${BT}5`, `## 前提\n- #0${BT}x${BT}5`, `## 前提\n- #${BT}a b${BT}0${BT}c${BT}5`, `depends on #${BT}x${BT}5`, `Blocked by: #${BT}x${BT}5 を待つ`,
  `メモ ${BT}x、\n\n## 前提\n- #${BT}y${BT}5`, `AB${BT}x${BT}-1 の後`, `AB-${BT}x${BT}1 の後`, `after A${BT}x y${BT}B-1`,
  `TASK-97${BT}-${BT}-6 の後`, `TASK${BT}a b${BT}-97-6 完了後`, `前${BT}x${BT}の工程の結果を使う`, `前の工${BT}x${BT}程を受ける`, `前${BT}x${BT}段（AB-1）を使う`,
]
// 乱数本文: 文脈（前提の節・depends on・after・箇条書き）+ 形（対象の番号・タスク ID・前の工程と、紛らわしい別の番号）+ 後ろの語。
// 形の字の間へ乱数でコードスパン・組にならないバッククォート・空白を差し込み、前に組にならないバッククォートや空行のある行を置く。
const REF_SHAPES = ['#5', '#05', '#5', 'AB-1', 'TASK-97-6', '前の工程', '前工程', '前段', '#50', '#15', 'AB-12', 'B-1']
const REF_CTX = ['## 前提\n- ', '## 前提\n', 'depends on ', 'Blocked by: ', 'after ', 'requires ', '- ', '', '前段（']
const REF_TAIL = ['', '\n', ' の後', ' 完了後', 'の結果を使う', 'を受ける', '）を使う', '5', ' x']
const REF_GAPS = [`${BT}x${BT}`, `${BT}${BT}y${BT}${BT}`, `${BT}a b${BT}`, BT, ' ', `${BT}\n${BT}`]
const REF_LEAD = ['', '', `メモ ${BT}x\n\n`, `${BT}\n`, '本文\n', `${BT}a${BT}\n`]

function refBodies(count) {
  const next = rng(20261126)
  const pick = (xs) => xs[Math.floor(next() * xs.length)]
  return Array.from({ length: count }, () => {
    const shape = [...pick(REF_SHAPES)].map((ch, i) => (i > 0 && next() < 0.35 ? pick(REF_GAPS) : '') + ch).join('')
    return pick(REF_LEAD) + pick(REF_CTX) + shape + pick(REF_TAIL) + (next() < 0.3 ? BT : '')
  })
}

// 本文の列を実フィルタ（兄弟の表つき）と orl_refers に通し、本文ごとに { body, deps, why } を返す
function evaluateRefs(bodies, bash = 'bash') {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'owner-relabel-refs-')))
  const filter = spawnSync('bash', [DEPS, '--print-filter', '--table', JSON.stringify(REF_TABLE)], { encoding: 'utf8' })
  assert.equal(filter.status, 0, filter.stderr)
  writeFileSync(join(dir, 'deps.jq'), filter.stdout)
  const j = spawnSync('jq', ['-c', '-f', join(dir, 'deps.jq')], { input: bodies.map((body) => JSON.stringify({ number: 20, body })).join('\n'), encoding: 'utf8', maxBuffer: 1 << 28 })
  assert.equal(j.status, 0, `jq が失敗した: ${j.stderr}`)
  const deps = j.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l).deps)
  assert.equal(deps.length, bodies.length)
  const parent = 'https://api.github.com/repos/o/r/issues/2'
  const target = join(dir, 'target.json')
  writeFileSync(target, JSON.stringify({ number: 5, title: REF_TITLE, parent_issue_url: parent }))
  const files = bodies.map((body, i) => {
    const f = join(dir, `p${i}.json`)
    writeFileSync(f, JSON.stringify({ number: 20, body, parent_issue_url: parent }))
    return f
  })
  const loop = 'source "$1"; t="$2"; shift 2; for f in "$@"; do orl_refers "$f" "$t" 5 || echo "rc=$?"; done'
  const o = spawnSync(bash, ['-c', loop, '_', LIB, target, ...files], { encoding: 'utf8', maxBuffer: 1 << 26 })
  assert.equal(o.status, 0, o.stderr)
  const why = o.stdout.split('\n').filter(Boolean)
  assert.equal(why.length, bodies.length, 'orl_refers が全本文の結果を返さなかった')
  return bodies.map((body, i) => ({ body, deps: deps[i], why: why[i] }))
}

test('直接の循環: コードスパンを取り除くと対象を指す本文（実フィルタの deps に対象が出る）を orl_refers は none にしない（固定の表と乱数）', { skip }, () => {
  const rs = evaluateRefs([...REF_JOINED, ...refBodies(600)])
  const bad = rs.filter((r) => r.deps.includes(N) && r.why === 'none')
  assert.deepEqual(bad.slice(0, 5).map((r) => JSON.stringify(r.body)), [])
  assert.ok(rs.every((r) => ['ref', 'task-id', 'prev-step', 'none'].includes(r.why)), '判定できない本文がある')
  // 陽性対照: 固定のつながる形は、どれも実フィルタが対象を抽出する（つながらないなら表が効いていない）
  for (const r of rs.slice(0, REF_JOINED.length)) assert.ok(r.deps.includes(N), `${JSON.stringify(r.body)}: ${r.deps}`)
  // 空振りでない: コードスパンを除いて初めて対象を指す本文（生の本文に #5・AB-1・TASK-97-6・前の工程・前段が無い）が乱数にも十分ある
  const raw = /#0*5(?![0-9])|AB-1|TASK-97-6|前の?工程|前段/
  const joined = rs.filter((r) => r.deps.includes(N) && !raw.test(r.body)).length
  console.log(`差分テスト: 直接の循環 ${rs.length} 件・対象を抽出 ${rs.filter((r) => r.deps.includes(N)).length}・つながって初めて指す ${joined}`)
  assert.ok(joined >= REF_JOINED.length + 20, `つながって初めて対象を指す本文が少ない（${joined}）`)
})

test('直接の循環: インラインコードと接しない本文は、対象を指さなければ none のまま（陰性対照）', { skip }, () => {
  const rs = evaluateRefs([`${BT}x${BT} と #50`, `#15 と ${BT}AB${BT}`, `A${BT}x${BT} B-1`, `前 ${BT}x${BT} 段`, '#50\n`5`', `${BT}-1${BT}`])
  assert.deepEqual(rs.map((r) => r.why), Array(rs.length).fill('none'))
})
