// fence-self-contained.test.mjs — Issue #1065 の回帰テスト。
//
// SKILL.md の各 bash フェンスは別のシェルで実行され得るため、前のフェンスで代入した変数に頼ってはならない。
// (a) 全フェンスを静的に走査し、自分で代入していない変数の使用を検出する
// (b) プレースホルダは単一引用符で埋め、形式を検証する
// (c) 次のフェンスへ運ぶ値を出力する
// (d) Step 1・2.5・3 のフェンスを環境変数を引き継がない別々の bash で偽 gh と実行する
// 実物の gh に届かないよう HOME・GH_CONFIG_DIR を一時ディレクトリにし、トークンを空にし、command -v gh で偽物を確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync, realpathSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSkillDoc } from './lib/skill-doc.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL_MD = join(HERE, '..', '..', '..', 'skills', 'create-issue-tree', 'SKILL.md')
const MD = readSkillDoc(SKILL_MD)

function uniqueBashes(paths) {
  const seen = new Set()
  const out = []
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  return out.length ? out : ['bash']
}
const BASH_IN_PATH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
const BASHES = uniqueBashes([BASH_IN_PATH, '/bin/bash'])

// ---- フェンスの抽出 ----
function extractFences(md) {
  const out = []
  const re = /^([ \t]*)```bash\n([\s\S]*?)^\1```/gm
  let m
  while ((m = re.exec(md)) !== null) {
    const ind = m[1]
    const body = m[2].split('\n').map((l) => (l.startsWith(ind) ? l.slice(ind.length) : l)).join('\n')
    out.push({ index: out.length, line: md.slice(0, m.index).split('\n').length, text: body })
  }
  return out
}
const FENCES = extractFences(MD)
function fenceWith(...needles) {
  const hit = FENCES.filter((f) => needles.every((n) => f.text.includes(n)))
  assert.equal(hit.length, 1, `フェンスが 1 本に決まらない: ${needles.join(' / ')}（${hit.length} 本）`)
  return hit[0].text
}

// ---- 字句解析: 単一引用符・$'..'・引用符付き heredoc の本文・コメントを空白にし、二重引用符の中は残す ----
export function blank(src) {
  const out = src.split('')
  const wipe = (a, b) => {
    for (let i = a; i < b; i++) if (out[i] !== '\n') out[i] = ' '
  }
  const stack = [{ t: 'code', depth: 0, sub: false }]
  const pending = []
  let i = 0
  const n = src.length
  const top = () => stack[stack.length - 1]
  while (i < n) {
    const c = src[i]
    const t = top()
    if (t.t === 'dq') {
      if (c === '\\') { i += 2; continue }
      if (c === '"') { stack.pop(); i++; continue }
      if (c === '$' && src[i + 1] === '(' && src[i + 2] !== '(') { stack.push({ t: 'code', depth: 0, sub: true }); i += 2; continue }
      i++
      continue
    }
    if (c === '\\') { i += 2; continue }
    if (c === "'") {
      const e = src.indexOf("'", i + 1)
      const end = e < 0 ? n : e + 1
      wipe(i, end)
      i = end
      continue
    }
    if (c === '$' && src[i + 1] === "'") {
      let j = i + 2
      while (j < n && src[j] !== "'") j += src[j] === '\\' ? 2 : 1
      wipe(i, j + 1)
      i = j + 1
      continue
    }
    if (c === '"') { stack.push({ t: 'dq' }); i++; continue }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(src[i - 1]))) {
      let j = i
      while (j < n && src[j] !== '\n') j++
      wipe(i, j)
      i = j
      continue
    }
    if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = /^<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(src.slice(i))
      if (m) pending.push({ word: m[2], quoted: m[1] !== '' })
      i += m ? m[0].length : 2
      continue
    }
    if (c === '$' && src[i + 1] === '(' && src[i + 2] !== '(') { stack.push({ t: 'code', depth: 0, sub: true }); i += 2; continue }
    if (c === '(') { t.depth++; i++; continue }
    if (c === ')') {
      if (t.depth > 0) t.depth--
      else if (t.sub) stack.pop()
      i++
      continue
    }
    if (c === '\n' && pending.length) {
      i++
      for (const h of pending.splice(0)) {
        const start = i
        while (i < n) {
          let e = src.indexOf('\n', i)
          if (e < 0) e = n
          const line = src.slice(i, e)
          i = Math.min(e + 1, n)
          if (line.trim() === h.word) break
        }
        if (h.quoted) wipe(start, i)
      }
      continue
    }
    i++
  }
  return out.join('')
}

const ENV_VARS = new Set(['HOME', 'PATH', 'TMPDIR', 'BASH_ENV', 'ZSH_VERSION', 'BASH_VERSION', 'BASH_REMATCH', 'PIPESTATUS', 'IFS', 'PWD', 'OLDPWD', 'RANDOM', 'LINENO'])

// 自分で代入する前に使われている変数名を返す
export function usedBeforeAssigned(fence) {
  const s = blank(fence)
  const first = new Map()
  const note = (name, pos) => { if (!first.has(name) || first.get(name) > pos) first.set(name, pos) }
  const assigned = new Map()
  const asg = (name, pos) => { if (!assigned.has(name) || assigned.get(name) > pos) assigned.set(name, pos) }
  let m
  const reA = /(?:^|[\n;&|({]|\b(?:then|do|else|elif|if))[ \t]*(?:(?:local|export|readonly|declare)[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/g
  while ((m = reA.exec(s)) !== null) asg(m[1], m.index + m[0].length - m[1].length)
  const reF = /\bfor[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]+in\b/g
  while ((m = reF.exec(s)) !== null) asg(m[1], m.index)
  const reC = /\bfor[ \t]*\(\([ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/g
  while ((m = reC.exec(s)) !== null) asg(m[1], m.index)
  const reR = /\bread\b((?:[ \t]+-[A-Za-z]+)*)[ \t]+([A-Za-z_][A-Za-z0-9_]*)/g
  while ((m = reR.exec(s)) !== null) asg(m[2], m.index)
  const reU = /\$(?:\{[!#]?)?([A-Za-z_][A-Za-z0-9_]*)/g
  while ((m = reU.exec(s)) !== null) note(m[1], m.index)
  const bad = []
  for (const [name, pos] of first) {
    if (ENV_VARS.has(name)) continue
    if (!assigned.has(name) || assigned.get(name) > pos) bad.push(name)
  }
  return bad.sort()
}

// ---- (a) 静的検査 ----
test('(a1) 全フェンスは自分で代入していない変数を使わない', () => {
  assert.equal(FENCES.length, 16, `bash フェンスの本数が変わった: ${FENCES.length}（増減したら走査の対象に入っているか確かめてこの数を直す）`)
  for (const f of FENCES) {
    assert.deepEqual(usedBeforeAssigned(f.text), [], `SKILL.md ${f.line} 行目のフェンスが未代入の変数を使っている`)
  }
})

test('(a2) 検出器の確認: 代入行を消すと検出し、単一引用符の jq 変数と引用符付き heredoc は誤検出しない', () => {
  const step3 = fenceWith("ROOT_ARGS=(--repo", "<!-- granularity: %s -->")
  assert.deepEqual(usedBeforeAssigned(step3), [])
  const mut = step3.split('\n').filter((l) => !/^GRANULARITY=/.test(l)).join('\n')
  assert.deepEqual(usedBeforeAssigned(mut), ['GRANULARITY'])
  const mut2 = step3.split('\n').filter((l) => !/^MILESTONE_NUMBER=/.test(l)).join('\n')
  assert.ok(usedBeforeAssigned(mut2).includes('MILESTONE_NUMBER'))
  assert.deepEqual(usedBeforeAssigned("gh api x --jq '.[] | select(.n == $x) | $y'\ncat <<'EOF'\n$HEREDOC_VAR\nEOF\n# $COMMENT_VAR\n"), [])
  assert.deepEqual(usedBeforeAssigned('A=1\necho "${A} ${B}"\n'), ['B'])
  assert.deepEqual(usedBeforeAssigned('echo "$(printf %s "${C}")"\n'), ['C'])
  assert.deepEqual(usedBeforeAssigned("echo 'it' \"${D}\"\n"), ['D'])
})

// ---- (b) プレースホルダの書き方 ----
test('(b1) どのフェンスにも二重引用符のプレースホルダ（NAME="<...>"）が無い', () => {
  for (const f of FENCES) {
    const bad = f.text.split('\n').filter((l) => /^\s*[A-Za-z_][A-Za-z0-9_]*="<[^"]*>"\s*$/.test(l))
    assert.deepEqual(bad, [], `SKILL.md ${f.line} 行目のフェンス`)
  }
})

test('(b2) Step 1・2.5・3 のフェンスは使う値を単一引用符のプレースホルダで受け、形式を検証する', () => {
  const need = [
    [['GRANULARITY_ARG=\'<', 'ROOT_ARG=\'<'], [/\$\{ROOT_ARG\}" =~ \^\[1-9\]\[0-9\]\*\$/, /\$\{GRANULARITY_ARG\}" =~ \^\[1-9\]\[0-9\]\*h\$/]],
    [['ROOT_NUMBER=\'<', 'ROOT_STATE='], [/\$\{ROOT_NUMBER\}" =~ \^\[1-9\]\[0-9\]\*\$/]],
    [['ROOT_NUMBER=\'<', "--json milestone --jq '.milestone.number"], [/\$\{ROOT_NUMBER\}" =~ \^\[1-9\]\[0-9\]\*\$/]],
    [['ROOT_NUMBER=\'<', 'MILESTONE_NUMBER=\'<', 'gh issue edit'], [/\$\{ROOT_NUMBER\}" =~ \^\[1-9\]\[0-9\]\*\$/, /\$\{MILESTONE_NUMBER\}" =~ \^\[1-9\]\[0-9\]\*\$/]],
    [['MILESTONE_NUMBER=\'<', 'GRANULARITY=\'<', 'gh issue create'], [/-z "\$\{MILESTONE_NUMBER\}" \|\| "\$\{MILESTONE_NUMBER\}" =~ \^\[1-9\]\[0-9\]\*\$/, /\$\{GRANULARITY\}" =~ \^\[1-9\]\[0-9\]\*h\$/]],
    [['MILESTONE_TITLE=\'<'], [/MILESTONE_TITLE\}" != /]],
  ]
  for (const [needles, pats] of need) {
    const f = fenceWith(...needles)
    for (const p of pats) assert.match(f, p, `${needles.join(' / ')} に ${p} が無い`)
  }
})

// ---- (c) 次のフェンスへ運ぶ値の出力 ----
test('(c) 非運用ガード・継承・新規作成のフェンスは次のフェンスへ運ぶ値を出力する', () => {
  assert.match(fenceWith('MILESTONE_COUNT='), /echo "MILESTONE_COUNT=\$\{MILESTONE_COUNT\}"/)
  assert.match(fenceWith("--json milestone --jq '.milestone.number"), /echo "MILESTONE_NUMBER=\$\{MILESTONE_NUMBER\}"/)
  assert.match(fenceWith('MILESTONE_TITLE=\'<'), /echo "MILESTONE_NUMBER=\$\{MILESTONE_NUMBER\}"/)
  assert.match(fenceWith('ROOT_ARG=\'<'), /echo "粒度基準: \$\{GRANULARITY\}/)
  assert.match(fenceWith('gh issue create'), /echo "ルート issue: \$\{ROOT_NUMBER\}"/)
})

// ---- (d) 別シェルでの実行 ----
const FAKE_GH = `#!/bin/bash
dir="\${GH_LOG_DIR:?}"
n=$(ls "$dir" | wc -l | tr -d ' ')
: > "$dir/$n"
for a in "$@"; do printf '%s\\0' "$a" >> "$dir/$n"; done
all=" $* "
case "$1 $2" in
  "issue view")
    case "$all" in
      *"--json state"*) echo "\${FAKE_ROOT_STATE:-OPEN}" ;;
      *"--json milestone"*) case "$all" in *".milestone.number"*) echo "\${FAKE_MS_NUMBER-7}" ;; *) echo "Sprint 7" ;; esac ;;
      *"--json body"*) printf '%s\\n' "\${FAKE_ROOT_BODY:-<!-- granularity: 6h -->}" ;;
    esac ;;
  "issue create") echo "https://github.com/o/r/issues/321" ;;
  "issue edit") ;;
  "api --hostname")
    case "$all" in
      *"--method POST"*"milestones"*) echo "9" ;;
      *"milestones/7"*) echo "Sprint 7" ;;
      *"state=all"*"--jq length"*) echo "3" ;;
      *) echo "unexpected: $*" >&2; exit 9 ;;
    esac ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'fence-self-'))
  const bin = join(dir, 'bin')
  const logs = join(dir, 'logs')
  const home = join(dir, 'home')
  for (const d of [bin, logs, home]) spawnSync('mkdir', ['-p', d])
  writeFileSync(join(bin, 'gh'), FAKE_GH)
  chmodSync(join(bin, 'gh'), 0o755)
  return { dir, bin, logs, home }
}
function calls(ctx) {
  return readdirSync(ctx.logs).sort((a, b) => a - b).map((f) => readFileSync(join(ctx.logs, f), 'utf8').split('\0').slice(0, -1))
}
function runFence(ctx, bash, text, extraEnv = {}) {
  const env = {
    PATH: `${ctx.bin}:/usr/bin:/bin`,
    HOME: ctx.home,
    GH_CONFIG_DIR: join(ctx.home, '.config', 'gh'),
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GH_LOG_DIR: ctx.logs,
    ...extraEnv,
  }
  const chk = spawnSync(bash, ['-c', 'command -v gh'], { encoding: 'utf8', env })
  assert.equal(chk.stdout.trim(), join(ctx.bin, 'gh'), '偽 gh が PATH の先頭にない（実物の gh に届く恐れ）')
  return spawnSync(bash, ['-c', text], { cwd: ctx.dir, encoding: 'utf8', env })
}
function fill(text, values) {
  let t = text
  for (const [k, v] of Object.entries(values)) {
    const re = new RegExp(`^(\\s*)${k}='<[^\\n]*>'$`, 'm')
    assert.match(t, re, `${k} のプレースホルダが無い`)
    t = t.replace(re, (_, sp) => `${sp}${k}='${v}'`)
  }
  return t
}
function withCtx(fn) {
  const ctx = setup()
  try {
    for (const b of BASHES) {
      for (const f of readdirSync(ctx.logs)) rmSync(join(ctx.logs, f))
      fn(ctx, b)
    }
  } finally {
    rmSync(ctx.dir, { recursive: true, force: true })
  }
}
const REPO_V = { REPO: 'github.com/o/r' }

test('(d1) Step 3: 番号から題名を取り直して --milestone を渡し、本文の粒度マーカーを空にしない', () => {
  const t = fenceWith('ROOT_ARGS=(--repo', 'MILESTONE_NUMBER=\'<')
  withCtx((ctx, bash) => {
    const r = runFence(ctx, bash, fill(t, { ...REPO_V, MILESTONE_NUMBER: '7', GRANULARITY: '4h' }))
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^ルート issue: 321$/m)
    const c = calls(ctx)
    const create = c.find((a) => a[0] === 'issue' && a[1] === 'create')
    assert.ok(create)
    assert.equal(create[create.indexOf('--milestone') + 1], 'Sprint 7')
    assert.ok(create[create.indexOf('--body') + 1].startsWith('<!-- granularity: 4h -->\n'))
  })
  withCtx((ctx, bash) => {
    const r = runFence(ctx, bash, fill(t, { ...REPO_V, MILESTONE_NUMBER: '', GRANULARITY: '2h' }))
    assert.equal(r.status, 0, r.stderr)
    const create = calls(ctx).find((a) => a[0] === 'issue' && a[1] === 'create')
    assert.ok(create && !create.includes('--milestone'))
  })
})

test('(d2) Step 3: 不正・未置換の値は gh を呼ばずに exit 1', () => {
  const t = fenceWith('ROOT_ARGS=(--repo', 'MILESTONE_NUMBER=\'<')
  const cases = [
    { ...REPO_V, MILESTONE_NUMBER: '7' }, // GRANULARITY 未置換
    { ...REPO_V, MILESTONE_NUMBER: '7', GRANULARITY: '2h;id' },
    { ...REPO_V, MILESTONE_NUMBER: '7', GRANULARITY: '0h' },
    { ...REPO_V, MILESTONE_NUMBER: '$(id)', GRANULARITY: '2h' },
    { ...REPO_V, MILESTONE_NUMBER: '01', GRANULARITY: '2h' },
    { ...REPO_V, MILESTONE_NUMBER: '0', GRANULARITY: '2h' },
    { ...REPO_V, GRANULARITY: '2h' }, // MILESTONE_NUMBER 未置換
  ]
  withCtx((ctx, bash) => {
    for (const v of cases) {
      const only = { ...v }
      const text = fill(t, only)
      const r = runFence(ctx, bash, text)
      assert.equal(r.status, 1, `${JSON.stringify(v)}: ${r.stderr}`)
      assert.deepEqual(calls(ctx), [], JSON.stringify(v))
    }
  })
})

const VERIFY = () => fenceWith('ROOT_STATE=')
const INHERIT = () => fenceWith("--json milestone --jq '.milestone.number")
const REFLECT = () => fenceWith('gh issue edit', 'MILESTONE_NUMBER=\'<')
const CREATE_MS = () => fenceWith('MILESTONE_TITLE=\'<')
const GUARD = () => fenceWith('MILESTONE_COUNT=')

test('(d3) Step 2.5: 各フェンスが別シェルで自己完結し、次へ運ぶ値を出力する', () => {
  withCtx((ctx, bash) => {
    const v = runFence(ctx, bash, fill(VERIFY(), { ...REPO_V, ROOT_NUMBER: '100' }))
    assert.equal(v.status, 0, v.stderr)
    const g = runFence(ctx, bash, fill(GUARD(), REPO_V))
    assert.equal(g.status, 0, g.stderr)
    assert.match(g.stdout, /^MILESTONE_COUNT=3$/m)
    const i = runFence(ctx, bash, fill(INHERIT(), { ...REPO_V, ROOT_NUMBER: '100' }))
    assert.equal(i.status, 0, i.stderr)
    assert.match(i.stdout, /^MILESTONE_NUMBER=7$/m)
    const c = runFence(ctx, bash, fill(CREATE_MS(), { ...REPO_V, MILESTONE_TITLE: 'v2' }))
    assert.equal(c.status, 0, c.stderr)
    assert.match(c.stdout, /^MILESTONE_NUMBER=9$/m)
    const before = calls(ctx).length
    const e = runFence(ctx, bash, fill(REFLECT(), { ...REPO_V, ROOT_NUMBER: '100', MILESTONE_NUMBER: '7' }))
    assert.equal(e.status, 0, e.stderr)
    const edit = calls(ctx).slice(before).find((a) => a[0] === 'issue' && a[1] === 'edit')
    assert.deepEqual(edit.slice(0, 3), ['issue', 'edit', '100'])
    assert.equal(edit[edit.indexOf('--milestone') + 1], 'Sprint 7')
  })
})

test('(d4) Step 2.5: 不正・未置換の値は書き込みの gh を呼ばずに exit 1', () => {
  const bad = ['', '0', '01', '$(id)', '2h;id', '-1']
  withCtx((ctx, bash) => {
    for (const b of bad.filter((x) => x !== '')) {
      for (const [name, t, key] of [['verify', VERIFY(), 'ROOT_NUMBER'], ['inherit', INHERIT(), 'ROOT_NUMBER']]) {
        const r = runFence(ctx, bash, fill(t, { ...REPO_V, [key]: b }))
        assert.equal(r.status, 1, `${name} ${b}: ${r.stderr}`)
      }
      const r = runFence(ctx, bash, fill(REFLECT(), { ...REPO_V, ROOT_NUMBER: '100', MILESTONE_NUMBER: b }))
      assert.equal(r.status, 1, `reflect ${b}`)
      const r2 = runFence(ctx, bash, fill(REFLECT(), { ...REPO_V, ROOT_NUMBER: b, MILESTONE_NUMBER: '7' }))
      assert.equal(r2.status, 1, `reflect root ${b}`)
    }
    // 空の MILESTONE_NUMBER ではルートを書き換えない（反映のフェンスは両方必須）
    const e = runFence(ctx, bash, fill(REFLECT(), { ...REPO_V, ROOT_NUMBER: '100', MILESTONE_NUMBER: '' }))
    assert.equal(e.status, 1)
    // 未置換のプレースホルダ
    const u = runFence(ctx, bash, fill(REFLECT(), { ...REPO_V, ROOT_NUMBER: '100' }).replace(/^MILESTONE_NUMBER=.*$/m, "MILESTONE_NUMBER='<決定した milestone 番号>'"))
    assert.equal(u.status, 1)
    // 空の新規題名・未置換の題名
    for (const title of ['', '<新規 milestone 名>']) {
      const r = runFence(ctx, bash, fill(CREATE_MS(), { ...REPO_V, MILESTONE_TITLE: title }))
      assert.equal(r.status, 1, `title=${title}`)
    }
    assert.deepEqual(calls(ctx).filter((a) => (a[0] === 'issue' && a[1] === 'edit') || a.includes('POST')), [])
  })
})

test('(d6) Step 2.5: milestone 一覧は題名を @tsv に通さず、/・タブ・改行を含む題名も欠けずに照合できる', () => {
  const t = fenceWith('milestones?state=all"', '--paginate')
  assert.ok(!t.includes('@tsv'), '@tsv は題名の \\・タブ・改行をエスケープして照合を壊す')
  const m = /--jq '([^']+)'/.exec(t)
  assert.ok(m, 'jq 式を取り出せない')
  const titles = ['plain', 'a/b', 'tab\there', 'line\nbreak', 'back\\slash']
  const input = JSON.stringify(titles.map((title, i) => ({ number: i + 1, state: 'open', title })))
  const r = spawnSync('jq', ['-r', m[1]], { input, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const lines = r.stdout.split('\n').filter(Boolean)
  assert.equal(lines.length, titles.length, '1 件 1 行にならない')
  titles.forEach((title, i) => {
    const [num, state, quoted] = lines[i].split('\t')
    assert.equal(num, String(i + 1))
    assert.equal(state, 'open')
    assert.equal(JSON.parse(quoted), title, `題名が復元できない: ${JSON.stringify(title)}`)
  })
})

test('(d5) Step 1: 引数の検証は gh より前。ルートの粒度マーカーを継承する', () => {
  const t = fenceWith('ROOT_ARG=\'<')
  withCtx((ctx, bash) => {
    const ok = runFence(ctx, bash, fill(t, { ...REPO_V, GRANULARITY_ARG: '', ROOT_ARG: '100' }))
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /粒度基準: 6h/)
    const arg = runFence(ctx, bash, fill(t, { ...REPO_V, GRANULARITY_ARG: '4h', ROOT_ARG: '' }))
    assert.equal(arg.status, 0, arg.stderr)
    assert.match(arg.stdout, /粒度基準: 4h/)
    for (const [g, r] of [['', '0'], ['', '1;id'], ['', '$(id)'], ['2h;id', ''], ['0h', ''], ['$(id)', '']]) {
      const n = calls(ctx).length
      const x = runFence(ctx, bash, fill(t, { ...REPO_V, GRANULARITY_ARG: g, ROOT_ARG: r }))
      assert.equal(x.status, 1, `${g}/${r}: ${x.stderr}`)
      assert.equal(calls(ctx).length, n, `${g}/${r}: gh を呼んだ`)
    }
  })
})

test('(e) Step 2.5: 新規 milestone 名を MILESTONE_NUMBER に直接入れる記述がなく、作成フェンスの番号を使う', () => {
  assert.doesNotMatch(MD, /新規 milestone 名の\s*入力を受け付けて `MILESTONE_NUMBER` に設定/)
  assert.match(MD, /名前を `MILESTONE_NUMBER` に入れず、下の作成フェンスで作成して返った番号を設定する/)
})
