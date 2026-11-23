// owner-relabel-differential.test.mjs — Issue #897。片方向の差分テスト。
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
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-issue-tree', 'scripts', 'owner-relabel-lib.sh')
const DEPS = join(dirname(LIB), '..', '..', 'implement-issue-tree', 'scripts', 'declared-deps.sh')
const jqOk = spawnSync('jq', ['--version']).status === 0
const N = 5
const RANDOM_COUNT = 2400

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

function randomBodies(count) {
  const next = rng(20261124)
  const pick = (xs) => xs[Math.floor(next() * xs.length)]
  const out = []
  for (let k = 0; k < count; k++) {
    const lines = []
    const len = 2 + Math.floor(next() * 6)
    for (let i = 0; i < len; i++) {
      const r = next()
      lines.push(r < 0.22 ? pick(HEADS) : r < 0.62 ? pick(ITEMS) : r < 0.84 ? pick(PLAIN) : pick(STRUCT))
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

test('固定の表: orl_declared が 0 の本文は、declared-deps のフィルタの deps に必ず #5 を含む', { skip }, () => {
  const rs = evaluate(FIXED)
  assert.deepEqual(violations(rs).map((v) => v.name), [], show(violations(rs)))
  // 陽性対照: 受理される本文と、構造の不整合で止まる本文が両方ある（空振りでない）
  assert.equal(rs.find((r) => r.name === '基本').rc, 0)
  for (const name of ['コメント内の見出し', 'コメント開始行が見出し', 'コメント内のフェンス', '情報文字列にバッククォートのフェンス', '再開したコメント内の見出し']) {
    assert.equal(rs.find((r) => r.name === name).rc, 4, `${name} は構造の不整合で止まる`)
  }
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
})

test('固定の表と乱数本文は /bin/bash（3.2）でも同じ結果になる', { skip }, () => {
  if (!existsSync('/bin/bash')) return
  const cases = [...FIXED, ...randomBodies(300)]
  const a = evaluate(cases, 'bash').map((r) => r.rc)
  const b = evaluate(cases, '/bin/bash').map((r) => r.rc)
  assert.deepEqual(b, a)
})
