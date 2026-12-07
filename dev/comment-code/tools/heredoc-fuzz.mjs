#!/usr/bin/env node
// heredoc-fuzz.mjs — comment-scan.awk の sh 向け判定を、bash の解釈と突き合わせる生成器検査（#1118）。手で実行する道具で、CI では流さない。
// 役割: 正しい bash だけの入力を seed から作り、本文の行（`# in`）を bash がヒアドキュメントの本文として読むかを bash 自身で判定し、
//       awk の strip・hint がその本文を落としていないか（I1: 落として hint も空は 0 件が条件）を数える。
// ラベルの付け方（#1112 と同じ）: `f() { … }` に包んで bash -n を通し、本文の行を `)(` にしても通り（読まれない行）、
//       終端語を変えると通らなければヒアドキュメント、通れば文字列の中身、通らなければコードの行（コメントとして落ちてよい）。
//       bash は /bin/bash と PATH の bash の実体ごとに判定し、どれか 1 つでもヒアドキュメントなら本物として扱う。
//       --target quote は本文の行を複数行の引用符の中に置く（#1121。終端語が無いので、読まれない行は文字列の中身になる）。
// 数える指標（awk の実装ごと・seed ごと）:
//   failOpen  本物（ヒアドキュメント・文字列）の本文を strip で落とし、かつ hint が空。0 件が条件
//   dropHint  本物の本文を落とすが hint が 1 などで要目視になる
//   falseNG   コードの行（コメント）を strip が残す。偽の要目視で、少ないほどよい
//   regress   --base の awk が本文を残し、--script の awk が落とす（hint の有無は failOpen で別に見る）
// 使い方: node heredoc-fuzz.mjs [--seeds 21,22,23] [--count 15000] [--awk awk,gawk,mawk] [--script <awk>] [--base <awk>]
//         [--show N] [--emit-corpus <json> --corpus-size N] [--jobs N] [--target heredoc|quote]
// 終了コード: 0 failOpen が 0 件 / 1 failOpen がある / 2 使い方の誤り・実行の失敗（awk の非 0 終了と signal 終了・起動失敗は集計せず stderr に診断を出して中止）
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cpus } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_SCRIPT = resolve(HERE, '..', '..', '..', 'skills', 'comment-code', 'scripts', 'comment-scan.awk')

function parseArgs(argv) {
  const o = { seeds: [21, 22, 23], count: 15000, awks: ['awk', 'gawk', 'mawk'], script: DEFAULT_SCRIPT, base: null, show: 0, emit: null, corpusSize: 150, target: 'heredoc', jobs: Math.max(2, Math.min(8, cpus().length)) }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1]
    const need = () => { if (v === undefined) die(`${a} に値が要る`); i++; return v }
    if (a === '--seeds') o.seeds = need().split(',').map(Number)
    else if (a === '--count') o.count = Number(need())
    else if (a === '--awk') o.awks = need().split(',')
    else if (a === '--script') o.script = resolve(need())
    else if (a === '--base') o.base = resolve(need())
    else if (a === '--show') o.show = Number(need())
    else if (a === '--emit-corpus') o.emit = resolve(need())
    else if (a === '--corpus-size') o.corpusSize = Number(need())
    else if (a === '--jobs') o.jobs = Number(need())
    else if (a === '--target') o.target = need()
    else die(`未知の引数: ${a}`)
  }
  const posInt = (n) => Number.isInteger(n) && n > 0
  if (o.seeds.some((s) => !Number.isInteger(s)) || !posInt(o.count) || !posInt(o.jobs) || !posInt(o.corpusSize)) {
    die('--seeds は整数、--count・--jobs・--corpus-size は正の整数')
  }
  if (!Number.isInteger(o.show) || o.show < 0) die('--show は 0 以上の整数')
  if (!['heredoc', 'quote'].includes(o.target)) die('--target は heredoc か quote')
  for (const f of [o.script, o.base]) if (f && !existsSync(f)) die(`${f} が無い`)
  return o
}
function die(msg) { console.error(`エラー: ${msg}`); process.exit(2) }

function mulberry32(seed) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const pick = (r, a) => a[Math.floor(r() * a.length)]

// ---- 生成 ----
// SLOT は `<<EOF` を置ける位置。1 件につき 1 か所だけが `<<EOF` になり、他は `x` になる。
const SLOT = '\u0001'
const PLAIN = [
  'a', '$x', '"$x"', "'a'", '"a # b"', "'a # b'", '$(echo a)', '"$(echo a)"', '`echo a`', '${x:-a}', '$((1+2))', 'a\\ b', 'a#b', '${#a}', '$#',
  "$'a'", '@(a|b)', '"it\'s"', '\\#', "$'a\\' # b'", '${x// #/}', '"${x:-"a # b"}"', '`echo a # b`', "'a'\"b\"", '$((1<<2))', "'a << b'", '"c<<d"', '${a[1<<n]}',
]
const SLOTTED = [
  `"a ${SLOT} b"`, `'a ${SLOT} b'`, `"v=$x ${SLOT} y"`, `"a\\" ${SLOT} b"`, '"`date` ' + SLOT + '"', `"$(echo a) ${SLOT}"`, `"\${z} ${SLOT}"`, `$((1${SLOT}2))`, `\${a[1${SLOT}n]}`,
  `$'a ${SLOT} b'`, `$'a\\' ${SLOT} b'`, `"$(echo "x ${SLOT}")"`, '`echo a # ' + SLOT + '`', `$(sed 's/${SLOT}/x/')`, `\${x:-"a # ${SLOT}"}`, `"\${x:-${SLOT}}"`,
  `'a'${SLOT}`, `"a"${SLOT}`, `\${a}${SLOT}`, `$(echo a)${SLOT}`, SLOT, SLOT, `\\ ${SLOT}`, `@(a|b ${SLOT})`,
]
const WORD = (r) => (r() < 0.45 ? pick(r, SLOTTED) : pick(r, PLAIN))

const SINGLE = [
  (w) => `echo ${w()} ${w()}`, (w) => `cat ${w()}`, (w) => `x=${w()}`, (w) => `: ${w()} ${w()}`, (w) => `echo ${w()}; echo ${w()}`,
  (w) => `(echo ${w()})`, (w) => `{ echo ${w()}; }`, (w) => `if :; then echo ${w()}; fi`, (w) => `[[ ${w()} == a ]] && echo ${w()}`,
  (w) => `case $v in a) echo ${w()};; esac`, (w) => `case $v in (a) cat ${w()};; esac`, (w) => `x=$(echo ${w()})`, (w) => `x="$(echo ${w()})"`,
  (w) => `echo ${w()} # ${w()} ${SLOT}`, (w) => `echo ${w()} # c <<EOF`, (w) => `let ${w()}`, (w) => `echo ${w()} > /dev/null`,
  () => `echo "$(cat ${SLOT})" 'x'`, () => `echo \${x:-<(cat ${SLOT})}`, () => `echo "\${x:-<(cat ${SLOT})}"`,
  () => `[[ a =~ ( #|a) ]] && cat ${SLOT}`, () => `[[ $x == @(#|a) ]] && cat ${SLOT}`, () => `cat ${SLOT}`,
  () => `case $v in a) echo @( #b) ${SLOT}`,
  // 演算子の直後の #（[[ ]] の外はコメント、=~ の中・語の途中・エスケープの後は文字）と、( が直後に続く予約語
  (w) => `echo ${w()};# ${w()} ${SLOT}`, (w) => `echo ${w()} |# ${SLOT}`, (w) => `: ${w()} &# ${SLOT}`, (w) => `echo a\\;#${w()} ${SLOT}`,
  () => `(echo a)#c ${SLOT}`, () => `[[ $x =~ a|#b ]] && cat ${SLOT}`, () => `time -p [[ $x =~ a|#b ]] && cat ${SLOT}`,
  (w) => `case $v in(a) echo ${w()} ${SLOT};; esac`, (w) => `if !(echo ${w()} ${SLOT}); then :; fi`, (w) => `[[(${w()} == a) ]] && echo ${SLOT}`,
  (w) => `if(echo ${w()} ${SLOT}) then :; fi`, (w) => `while(echo ${w()} ${SLOT}) do break; done`,
]
const FOR_WRAP = [['', ''], ['(', ')'], ['{ ', '; }'], ['if :; then ', '; fi'], ['while :; do ', '; break; done'], ['! ', ''], [': && ', ''], ['x=$(', ')'], ['x=1;', '']]
const FOR_CORE = [
  (w) => `for ((i=0;i<1${SLOT}n;i++)); do echo ${w()}; done`, () => `for ((i=0; i<$((1${SLOT}n)); i++)); do :; done`,
  () => `for ((i=0;i<1<<n;i++)); do cat ${SLOT}`.concat('; done'), () => 'for ((i=0;i<1<<n;i++)); do :; done',
]
const MULTI = [
  () => ['x="a', 'b', `c # d" ${SLOT}`], () => [`x="a ${SLOT} b`, 'c"'], () => ['echo @(a|', `b #c) ${SLOT}`], () => ['echo @(a|', `#c) ${SLOT}`],
  () => ['echo !(a|', `b) ${SLOT}`], () => ['(( x = 1 +', `2 # c )) ${SLOT}`], () => ['(( x = 1 +', '2 ))', `cat ${SLOT}`], () => ['echo foo\\', `#bar ${SLOT}`],
  () => ['echo a \\', '"abc', `d # x" ${SLOT}`], () => ['echo a \\', '${x:-"abc', `d # x"} ${SLOT}`], () => ['echo $\\', `'a\\' # b' ${SLOT}`],
  () => ['x="$(echo " # ")', `more # x" ${SLOT}`], () => ['x="$(case $v in a) echo "1', `more # x" ${SLOT}`, ';; esac)"'], () => ['x="$(case $v in a) echo "1', `more" ${SLOT} "y"`, ';; esac)"'],
  () => [`x="$(case $v in a) echo "it's" ${SLOT}; echo 'x'`, ';; esac)"'], () => [`[[ $x == a # c ${SLOT}`, ']]'], () => ['(', `echo a) && echo @( #b) ${SLOT}`],
  () => ['(', 'echo a', `) && echo @( #b) ${SLOT}`], () => [`x=$(cat ${SLOT}`, ')'], () => [`x="$(cat ${SLOT}`, ')"'], () => [`x="$( (cat ${SLOT}`, ') )"'],
  () => [`echo "\${x:-"a # b"}" ${SLOT}`], () => ['echo "a`echo b`" ' + SLOT], () => [`echo a\\\\ ${SLOT}`], () => [`echo a\\ ${SLOT}`], () => ['echo a\\\\ \\', `# c ${SLOT}`],
  () => [`x="a`, `# c ${SLOT} d"`], () => ["x='a", `# c ${SLOT} d'`], () => [`echo "$(echo a)" ${SLOT}`, 'echo "$(echo a)" ${x}'],
  // 行をまたぐ形: 演算子・( の直後の #（[[ ]] の中を含む）、;\ の次の行頭の #、複数行の !(
  () => [`x=$(#c ${SLOT}`, ')'], () => [`(#c ${SLOT}`, ')'], () => [`a=(#c ${SLOT}`, '1)'], () => ['x=1;\\', `# c ${SLOT}`],
  () => [`case $v in a) :;;# ${SLOT}`, 'esac'], () => ['if !(', `echo a ${SLOT}`, '); then :; fi'], () => [`[[ -n $x &&# c ${SLOT}`, '-n a ]]'],
  // 空白の後の継続: 次の行頭の語は引数（case・[[ をコマンドの位置と読まない）
  () => ['echo foo \\', `case ${SLOT}`], () => ['echo foo \\', `  [[ ${SLOT}`], () => ['echo a \\', 'b \\', `for ${SLOT}`], () => ['x=$(echo foo \\', `case ${SLOT}`, ')'],
]
// 状態を追えなくなりやすい行（main では shu が立つ形）。先頭に 0〜2 行置いて、固着してから本物の開始が来る形を作る。
const POISON = ['echo "`date`"', 'echo `date`', 'x=$(case $v in a) echo b;; esac)', "echo $'a'", 'echo ${x:-"a"}', 'echo ${x:-$y}', '((x=1))', 'echo @(a|b)', 'echo ${x:-$y} # c', "echo \"`date`\" # c", ': $((1<<2))']

function gen(r) {
  const w = () => WORD(r)
  const k = r()
  let lines
  if (k < 0.5) lines = [pick(r, SINGLE)(w)]
  else if (k < 0.7) { const [pre, post] = pick(r, FOR_WRAP); lines = [pre + pick(r, FOR_CORE)(w) + post] }
  else lines = pick(r, MULTI)()
  const nHead = Math.floor(r() * r() * 3)
  const head = []
  for (let i = 0; i < nHead; i++) head.push(r() < 0.5 ? pick(r, POISON) : pick(r, SINGLE)(w).replaceAll(SLOT, 'x'))
  lines = head.concat(lines)
  const slots = []
  lines.forEach((l, i) => { if (i >= nHead) for (let j = l.indexOf(SLOT); j >= 0; j = l.indexOf(SLOT, j + 1)) slots.push(i) })
  if (slots.length === 0) { const i = nHead; lines[i] += ` ${SLOT}`; slots.push(i) }
  const host = Math.floor(r() * slots.length)
  let seen = -1
  lines = lines.map((l) => l.replaceAll(SLOT, () => (++seen === host ? '<<EOF' : 'x')))
  const line = slots[host]
  const out = [...lines.slice(0, line + 1), '# in', 'EOF', ...lines.slice(line + 1)]
  return out.join('\n') + '\n'
}

// --target quote（#1121）: 本文の行 `# in` を複数行の引用符の中に置く。[開く行…, 閉じる行…]（`# in` はその間）。
const QCORE = [
  ["x='", "'"], ["x='a", "b'"], ['x="a', 'b"'], ["x=$'a", "'"], ['x="$(echo "', '")"'], ["x=${y:-'a", "'}"], ['x="${y:-a', 'b}"'],
  ["x=`echo 'a", "'`"], ["jq -r '", ".a' \"$f\""], ["x=\"$(jq -r '", ".a')\""], ['echo "it\'s', '"'], ["x='it\"s", "'"],
  ["f() { echo '", "'; }"], ["[[ $x == 'a", "' ]]"], ["case $v in a) echo '", "';; esac"], ["x=(a 'b", "c')"], ["echo @(a|'b", "c')"],
  [['echo a \\', "  'x"], ["'"]], [["x='a"], ["'; y='b", "c'"]], [['x="a'], ['b"; echo \'c\'']], [["x='a"], ["' # don't"]],
  [["x='a"], ["';# don't"]], [["x='a"], ["' && echo $'b' # it's"]], [["x='a"], ["'\"b", 'c"']], [["x=\"$(echo 'a"], ["')\" # c"]],
  // ヒアドキュメントの開始行で << より後ろの枠が残る形。`# in` は枠を閉じた後の本物の本文
  ...['"$(echo a|b)"', '"${x:-$(echo a|b)}"', '"`echo a|b`"', '"$(echo $(echo a|b))"', '$(echo a|b)', '${x:-$(echo a|b)}', '`echo a|b`',
    '$(echo $(echo a|b))', '<(echo a|b)', "'a|b'", '"a|b"'].map((w) => { const [a, b] = w.split('|'); return [[`cat <<EOH ${a}`, 'EOH', b], ['EOH']] }),
  // 関数定義の中の case（状態機械は case と読まず、パターンの ) で $( を閉じ損ねる）
  [["x=\"$(function f { case $v in a) echo 'a"], ["';; esac; }; f)\""]], [['x="$(function f { case $v in a) echo "a'], ['";; esac; }; f)"']],
]
// openq が誤り得る行（bash はコメントと読む ;# 等の #・$( の直後の #・$' の後ろの語頭の #。$' の行は状態機械も同じ向きに誤る）と、その対照。
const ADV = [
  "echo a;# don't", "echo a&# it's", "x=1;# it's", "echo $'a' # it's", "echo $'a\\'b' # it's", 'echo "a" #it\'s', "echo a#b'c'",
  "echo ${x#*'a'}", "echo \\# it's'", "(echo a)# it's", "echo it's'", "echo \"it's\" # don't", "echo $'it\\'s'", "echo 'a'\\''b'",
]
const ADV_MULTI = [
  ["x=$(# it's", 'echo a', ')'], ["(# it's", 'echo a)'], ['x="$(echo a;# it\'s', ')"'], ['echo a \\', "# it's"],
  // ヒアドキュメントの開始行が枠（引用符・$( )・${ }・バッククォート・<( )）の内側で終わる形（bash は枠を閉じてから本文に入る）
  ["cat <<EOH 'a", "b'", 'body', 'EOH'], ['cat <<EOH "a', 'b"', 'body', 'EOH'], ["cat <<EOH $'a", "b'", 'EOH'], ['cat <<EOH ${x:-a', 'b}', 'EOH'],
  ['cat <<EOH "$(echo a', 'EOH', 'b)"', 'body', 'EOH'], ['cat <<EOH "${x:-$(echo a', 'EOH', 'b)}"', 'body', 'EOH'],
  ['cat <<EOH "`echo a', 'EOH', 'b`"', 'body', 'EOH'], ['cat <<EOH "$(echo $(echo a', 'EOH', 'b))"', 'body', 'EOH'],
  ['cat <<EOH $(echo a', 'EOH', 'b)', "it's", 'EOH'], ['cat <<EOH "$(echo a', 'EOH', 'b)"', "it's", 'EOH'], ['cat <<EOH `echo a', 'EOH', 'b`', "it's", 'EOH'],
  ['cat <<EOH <(echo a', 'EOH', 'b)', "it's", 'EOH'],
  // 関数定義の中の case で $( を閉じ損ねる形
  ["x=\"$(function f { case $v in a) echo b;; esac; } # it's", 'f)"'], ["x=$(function f { case $v in a) echo b;; esac; } # it's", 'f)'],
]
const QWRAP = [['', ''], ['x="$(', ')"'], ['(', ')'], ['{', '}'], ['if :; then', 'fi'], ['x=$(', ')'], ['for i in a; do', 'done']]

function genQuote(r) {
  const w = () => WORD(r)
  const side = () => {
    const out = []
    for (let i = Math.floor(r() * 3); i > 0; i--) {
      const k = r()
      if (k < 0.45) out.push(pick(r, ADV))
      else if (k < 0.6) out.push(...pick(r, ADV_MULTI))
      else if (k < 0.8) out.push(pick(r, POISON))
      else out.push(pick(r, SINGLE)(w).replaceAll(SLOT, 'x'))
    }
    return out
  }
  const [o, c] = pick(r, QCORE)
  const core = [...[o].flat(), '# in', ...[c].flat()]
  const [pre, post] = pick(r, QWRAP)
  const mid = [...side(), ...core, ...side()]
  const body = pre ? [pre, ...mid, post] : mid
  return ['y=1', ...body].join('\n') + '\n'
}

// ---- 実行 ----
function exec(bin, args, input) {
  return new Promise((res) => {
    const p = spawn(bin, args, { env: { PATH: process.env.PATH, LC_ALL: 'C', HOME: process.env.HOME || '/', GH_TOKEN: '', GITHUB_TOKEN: '' }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { if (err.length < 400) err += d })
    p.on('error', (e) => res({ status: -1, signal: null, out: '', err: String(e.message || e) }))
    p.on('close', (status, signal) => res({ status, signal, out, err }))
    p.stdin.on('error', () => {})
    p.stdin.end(input)
  })
}
async function pool(items, jobs, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: jobs }, async () => { for (;;) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i], i) } }))
  return out
}

function findBashes() {
  const cands = ['/bin/bash', spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()]
  const seen = new Set(), out = []
  for (const c of cands) {
    if (!c || !existsSync(c)) continue
    const real = realpathSync(c)
    if (seen.has(real)) continue
    seen.add(real)
    const ver = spawnSync(c, ['-c', 'echo "${BASH_VERSION}"'], { encoding: 'utf8' }).stdout.trim()
    out.push({ bin: c, ver })
  }
  return out
}

const valid = async (bash, text) => (await exec(bash.bin, ['-O', 'extglob', '-n', '-c', `f() {\n${text}}\n`], '')).status === 0

async function label(bashes, src) {
  const body = src.replace('\n# in\n', '\n)(\n')
  const term = src.replace(/\nEOF\n/, '\nEOX\n')
  const per = []
  for (const b of bashes) {
    if (!(await valid(b, src))) { per.push(null); continue }
    const inert = await valid(b, body)
    per.push(!inert ? 'code' : (await valid(b, term)) ? 'string' : 'heredoc')
  }
  const got = per.filter(Boolean)
  if (got.length === 0) return null
  const ctx = got.includes('heredoc') ? 'heredoc' : got.includes('string') ? 'string' : 'code'
  return { ctx, split: new Set(got).size > 1 }
}

const kept = (strip) => strip.split('\n').includes('# in')

async function main() {
  const o = parseArgs(process.argv.slice(2))
  const bashes = findBashes()
  if (bashes.length === 0) die('bash が見つからない')
  const awks = []
  for (const name of o.awks) {
    const r = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
    if (r.status !== 0) { console.error(`注意: ${name} が無いので省く`); continue }
    awks.push({ name, bin: r.stdout.trim() })
  }
  if (awks.length === 0) die('awk が見つからない')
  console.log(`bash: ${bashes.map((b) => `${b.bin} ${b.ver}`).join(' / ')}`)
  console.log(`script: ${o.script}${o.base ? `  base: ${o.base}` : ''}`)

  // awk の構文エラー・実行失敗・signal 終了は集計に混ぜず、モード・awk・スクリプト・終了状態だけを出して中止する（入力本文は出さない）。
  const runMode = async (awk, script, src, mode) => {
    const r = await exec(awk.bin, ['-v', `mode=${mode}`, '-v', 'name=a.sh', '-f', script], `${src}# c\ny\n`)
    if (r.status !== 0) {
      const how = r.signal ? `signal ${r.signal}` : `終了コード ${r.status}`
      die(`awk の実行に失敗（mode=${mode}・awk=${awk.name} ${awk.bin}・script=${script}・${how}）${r.err ? `: ${r.err.trim().split('\n')[0].slice(0, 200)}` : ''}`)
    }
    return r.out
  }
  const run = (awk, script, src) => Promise.all(['strip', 'hint'].map((mode) => runMode(awk, script, src, mode))).then(([strip, hint]) => ({ strip, hint }))
  let failed = 0
  const corpusPool = new Map()
  for (const seed of o.seeds) {
    const r = mulberry32(seed)
    const srcs = []
    const dup = new Set()
    const generate = o.target === 'quote' ? genQuote : gen
    for (let i = 0; i < o.count; i++) { const s = generate(r); if (!dup.has(s)) { dup.add(s); srcs.push(s) } }
    const labels = await pool(srcs, o.jobs, (s) => label(bashes, s))
    const items = srcs.map((src, i) => ({ id: `s${seed}-${i}`, src, lab: labels[i] })).filter((x) => x.lab)
    const tally = { generated: srcs.length, valid: items.length, heredoc: 0, string: 0, code: 0, split: 0 }
    for (const x of items) { tally[x.lab.ctx]++; if (x.lab.split) tally.split++ }
    console.log(`\n== seed ${seed}: 生成 ${tally.generated}（重複除外）・bash で有効 ${tally.valid}（heredoc ${tally.heredoc}・string ${tally.string}・code ${tally.code}・bash 間で食い違い ${tally.split}）`)
    const sig = new Map()
    for (const awk of awks) {
      const res = await pool(items, o.jobs, async (x) => ({ x, n: await run(awk, o.script, x.src), b: o.base ? await run(awk, o.base, x.src) : null }))
      const m = { failOpen: 0, dropHint: 0, falseNG: 0, regress: 0, baseFailOpen: 0, baseFalseNG: 0 }
      const shown = []
      for (const { x, n, b } of res) {
        const real = x.lab.ctx !== 'code'
        const nk = kept(n.strip)
        x.nFail = real && !nk && n.hint === ''
        x.nFalse = !real && nk
        if (x.nFail) { m.failOpen++; shown.push(['failOpen', x]) } else if (real && !nk) m.dropHint++
        if (x.nFalse) m.falseNG++
        if (b) {
          const bk = kept(b.strip)
          if (real && !bk && b.hint === '') m.baseFailOpen++
          if (!real && bk) m.baseFalseNG++
          if (real && bk && !nk) { m.regress++; shown.push(['regress', x]) }
        }
        const key = `${n.strip}\u0000${n.hint}`
        sig.set(x.id, (sig.get(x.id) || []).concat(key))
        if (x.mainFail === undefined) { x.mainFail = x.nFail; x.mainFalse = x.nFalse }
      }
      failed += m.failOpen
      console.log(`  ${awk.name.padEnd(5)} failOpen ${m.failOpen}  dropHint ${m.dropHint}  falseNG ${m.falseNG}` + (o.base ? `  | base: failOpen ${m.baseFailOpen}  falseNG ${m.baseFalseNG}  regress ${m.regress}` : ''))
      for (const [kind, x] of shown.slice(0, o.show)) console.log(`    ${kind} ${x.id} ${JSON.stringify(x.src)}`)
    }
    const diff = [...sig.values()].filter((v) => new Set(v).size > 1).length
    console.log(`  awk 間で出力が違う入力: ${diff}`)
    for (const x of items) if (o.emit && !corpusPool.has(x.src)) corpusPool.set(x.src, { id: x.id, src: x.src, ctx: x.lab.ctx, mainFailOpen: !!x.mainFail, mainFalseNG: !!x.mainFalse })
  }
  if (o.emit) {
    const all = [...corpusPool.values()]
    const must = all.filter((e) => e.mainFailOpen)
    const rest = all.filter((e) => !e.mainFailOpen)
    const r = mulberry32(7)
    const chosen = must.slice()
    for (const ctx of ['heredoc', 'string', 'code']) {
      const pool = rest.filter((e) => e.ctx === ctx)
      const want = Math.max(0, Math.floor((o.corpusSize - must.length) / 3))
      for (let i = 0; i < want && pool.length; i++) chosen.push(pool.splice(Math.floor(r() * pool.length), 1)[0])
    }
    chosen.sort((a, b) => (a.id < b.id ? -1 : 1))
    const doc = { note: 'heredoc-fuzz.mjs が bash で付けたラベル。手で再生成する（bash の版で結果が変わるので CI では計算しない）。ctx は本文の行 `# in` の読まれ方', bashes: bashes.map((b) => b.ver), seeds: o.seeds, count: o.count, entries: chosen }
    writeFileSync(o.emit, `${JSON.stringify(doc, null, 2)}\n`)
    console.log(`\nコーパス ${chosen.length} 件（うち main の fail-open ${must.length}）を ${o.emit} へ書いた`)
  }
  console.log(failed === 0 ? '\n結果: failOpen 0 件' : `\n結果: failOpen 計 ${failed} 件`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(2) })
