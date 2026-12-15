// resume-guards.test.mjs — Issue #930 の回帰テスト（create-phase-issues.sh の再開時の照合と前提の確認）。
//
// 再開・照合・前提確認の失敗は、GitHub への最初の書き込みより前に止める（fail-closed）。ここでは create-phase-issues.test.mjs と
// 同じ作りで偽 gh（lib/fake-gh.cjs）を PATH の先頭に置き、書き込みの回数（writes）と状態ファイルのバイトで判定する。
// 実物の gh と認証に届かないよう HOME・GH_CONFIG_DIR を一時ディレクトリにし、トークン系の環境変数を渡さない。
// 項目: (1) created:false は phase 行だけ (2) 再開時のラベル・前提の照合 (3) --phase-number の phase:N ラベル
// (4) depends_on_issues の案内 (5) --repo と Step 0 (6) jq の前提 (7) 検証フェンスの子の順序。
// (8) 閉じた人手 issue での再開・HTML コメントと前提外の追記（#999）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, realpathSync, symlinkSync, statSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeSkillDir, fillSkillDir } from './lib/skill-dir.mjs'
import { readSkillDoc } from './lib/skill-doc.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPT = join(REPO, 'skills', 'create-issue-tree', 'scripts', 'create-phase-issues.sh')
const SKILL_MD = join(REPO, 'skills', 'create-issue-tree', 'SKILL.md')
const FAKE_GH = join(HERE, 'lib', 'fake-gh.cjs')
const DECLARED_DEPS = join(REPO, 'skills', 'implement-issue-tree', 'scripts', 'declared-deps.sh')

// 回す bash。/bin/bash が無い環境では PATH の bash だけ
const BASH_IN_PATH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// 実体（realpathSync）で重複を除き、先に並べたパスを残す。ubuntu の /bin は /usr/bin へのリンクで PATH の bash と同じ実体なので
// 1 つだけ回し、macOS の /bin/bash（3.2）と PATH の bash（5 系）は別物なので両方回す（イシュー #989）。
// implement-issue-tree の tests/lib/signed-output.mjs の availableBashes と同じ考え方。スキルは個別に配布されるため import せず複製する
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
  if (out.length === 0) out.push('bash')
  return out
}
const BASHES = uniqueBashes([BASH_IN_PATH, '/bin/bash'])

const ROOT = 100

// jq 1.7 以降は入力の数値の表記を保ち（0.0 の tostring は "0.0"）、1.6 以前は 0 へ正規化する。表記を保つ jq では
// スクリプトが小数表記を拒否し、正規化する jq では整数として通る（どちらでも本文・キーに小数表記は出ない）
const JQ_KEEPS_LITERAL = (() => {
  const r = spawnSync('jq', ['-c', 'map(tostring)'], { input: '[0.0]', encoding: 'utf8' })
  assert.equal(r.status, 0, `jq の表記の確認に失敗: ${r.stderr}`)
  return JSON.parse(r.stdout)[0] === '0.0'
})()

function newDb(extra = {}) {
  return {
    next: 500,
    issues: { [ROOT]: { number: ROOT, title: 'chore: トラッキング', body: '', labels: [], milestone: null, state: 'open' } },
    links: {},
    labels: [],
    // 偽 gh は open な milestone だけを受け付ける。テストが spec・引数に書く値を既定で用意する
    milestones: ['v1', 'v2', 'v1.0', 'v2.0', 'v9'].map((title) => ({ title, state: 'open' })),
    ops: [],
    fail: {},
    ...extra,
  }
}

// depends_on_issues が指すツリー外の既存 issue を db に足す（newDb の issues を置き換えない。既定の DB には入れない:
// issue の件数・milestone を全件で見るテストがあるため）
function withIssues(d, nums, extra = {}) {
  for (const n of nums) d.issues[String(n)] = { number: n, title: `chore: 既存 ${n}`, body: '', labels: [], milestone: null, state: 'open', ...extra }
  return d
}

function setup(db = newDb()) {
  const dir = mkdtempSync(join(tmpdir(), 'cpi-'))
  const bin = join(dir, 'bin')
  const tmp = join(dir, 'tmp')
  for (const d of [bin, tmp, join(dir, 'home'), join(dir, 'ghconf')]) mkdirSync(d)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })
  const ctx = { dir, bin, tmp, dbPath: join(dir, 'db.json'), logPath: join(dir, 'gh.log'), spec: join(dir, 'spec.json'), state: join(dir, 'state.jsonl') }
  writeFileSync(ctx.dbPath, JSON.stringify(db))
  writeFileSync(ctx.logPath, '')
  return ctx
}

const cleanup = (ctx) => rmSync(ctx.dir, { recursive: true, force: true })
const db = (ctx) => JSON.parse(readFileSync(ctx.dbPath, 'utf8'))
const patchDb = (ctx, f) => { const d = db(ctx); f(d); writeFileSync(ctx.dbPath, JSON.stringify(d)) }
const ghCalls = (ctx) => readFileSync(ctx.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

function baseEnv(ctx, path) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GH_|GITHUB_)/.test(k) || /TOKEN/.test(k) || ['BASH_ENV', 'ENV', 'ZDOTDIR', 'CDPATH'].includes(k)) continue
    env[k] = v
  }
  return { ...env, PATH: path, HOME: join(ctx.dir, 'home'), GH_CONFIG_DIR: join(ctx.dir, 'ghconf'), TMPDIR: ctx.tmp, FAKE_DB: ctx.dbPath, FAKE_LOG: ctx.logPath, WRITE_INTERVAL_SEC: '0' }
}

// umask を渡すと、その umask の親シェルからスクリプトを起動する（継承した値に頼らず明示する）
const withUmask = (bash, umask, argv) => (umask === undefined ? argv : ['-c', `umask ${umask}; exec "$0" "$@"`, bash, ...argv])

function run(ctx, { spec, args, bash = BASH_IN_PATH, path, script = SCRIPT, umask } = {}) {
  if (spec !== undefined) writeFileSync(ctx.spec, typeof spec === 'string' ? spec : JSON.stringify(spec))
  const argv = args ?? ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
  const r = spawnSync(bash, withUmask(bash, umask, [script, ...argv]), {
    cwd: ctx.dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: baseEnv(ctx, path ?? `${ctx.bin}:${process.env.PATH}`),
  })
  return { ...r, lastLine: r.stdout.trimEnd().split('\n').pop(), leftovers: readdirSync(ctx.tmp) }
}

// ルートから sub_issues を辿って届く issue 番号の集合
function reachable(d, from = ROOT) {
  const seen = new Set()
  const walk = (n) => { for (const c of d.links[n] || []) if (!seen.has(c)) { seen.add(c); walk(c) } }
  walk(from)
  return seen
}

// GitHub へ書き込む呼び出し（ラベル作成・issue 作成と編集・POST）。読み取り（repo view・GET）は含めない
const writes = (ctx) => ghCalls(ctx).filter((a) => (a[0] === 'label' && a[1] === 'create') || (a[0] === 'issue' && ['create', 'edit'].includes(a[1])) || (a[0] === 'api' && a.includes('POST')))
const byTitle = (d, title) => Object.values(d.issues).find((i) => i.title === title)
const ops = (d) => d.ops.map((o) => (o.op === 'create' ? `create:${o.title}` : o.op === 'link' ? `link:${d.issues[o.child].title}>${d.issues[o.parent].title}` : `edit:${o.number}`))

const PHASE = { title: 'feat(phase-1): Phase 1 基盤整備', body: '## 概要\n\nPhase 1 の親。\n' }
const node = (title, extra = {}) => ({ title, body: `## 概要\n\n${title} の本文。\n`, ...extra })
const LEAF_SPEC = () => ({ phase: { ...PHASE }, children: [node('feat: A'), node('feat: B')] })

// PATH の先頭の gh が偽 gh であることを確かめる（実物の gh で public リポジトリに書いた事故の再発防止）
function assertFakeGh(ctx) {
  const r = spawnSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8', env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
  assert.equal(r.stdout.trim(), join(ctx.bin, 'gh'))
}

// 3 件目の issue 作成で止め（phase #500・c0 #501 が作成済み）、再開できる状態にする
function stopAfterFirst(ctx, spec, failAt = 3) {
  patchDb(ctx, (d) => { d.fail = { createFrom: failAt } })
  const first = run(ctx, { spec })
  assert.equal(first.status, 3, first.stderr)
  patchDb(ctx, (d) => { d.fail = {} })
  writeFileSync(ctx.logPath, '')
}

// ---- 項目 1: created:false を許すのは phase 行だけ ----
for (const bash of BASHES) {
  test(`(r1) 状態ファイルの子の行が created:false なら、spec との照合を素通りさせず gh を呼ばずに exit 1 [${bash}]`, () => {
    const ctx = setup()
    try {
      assertFakeGh(ctx)
      stopAfterFirst(ctx, LEAF_SPEC())
      const rows = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      const c0 = rows.find((r) => r.key === 'c0')
      assert.ok(c0, '前提: c0 は作成済み')
      const forged = rows.map((r) => (r.key === 'c0' ? { key: 'c0', number: c0.number, created: false } : r))
      writeFileSync(ctx.state, `${forged.map((r) => JSON.stringify(r)).join('\n')}\n`)
      const before = readFileSync(ctx.state)
      const r = run(ctx, { bash })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /created:false は phase 行/)
      assert.deepEqual(ghCalls(ctx), [], 'gh を呼んだ')
      assert.ok(readFileSync(ctx.state).equals(before), '状態ファイルが変わった')
    } finally { cleanup(ctx) }
  })
}

// ---- 項目 2: 再開時に作成済みの issue のラベル・前提を書き込み前に照合する ----
const DEPS_SPEC = () => ({ phase: { ...PHASE }, children: [node('feat: A'), node('feat: B', { depends_on: ['c0'] }), node('feat: C')] })
const OWNER_SPEC = () => ({ phase: { ...PHASE }, children: [node('feat: A', { owner: 'owner:human' }), node('feat: B')] })

for (const bash of BASHES) {
  test(`(r2a) 再開: 作成済みの子の phase:N ラベルが外れていれば書き込まずに exit 1。大小の違い（Phase:1）は通る [${bash}]`, () => {
    const ctx = setup()
    try {
      stopAfterFirst(ctx, LEAF_SPEC())
      const a = byTitle(db(ctx), 'feat: A').number
      patchDb(ctx, (d) => { d.issues[a].labels = [] })
      const r = run(ctx, { bash })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /phase:1 ラベルが無い/)
      assert.deepEqual(writes(ctx), [], '書き込んだ')
      patchDb(ctx, (d) => { d.issues[a].labels = ['Phase:1'] })
      writeFileSync(ctx.logPath, '')
      const ok = run(ctx, { bash })
      assert.equal(ok.status, 0, ok.stderr)
      assert.equal(Object.values(db(ctx).issues).filter((i) => i.title === 'feat: A').length, 1, '二重に作った')
    } finally { cleanup(ctx) }
  })

  test(`(r2b) 再開: owner ラベルが spec と違えば（外れた・余分に付いた）書き込まずに exit 1。大小の違いは通る [${bash}]`, () => {
    const ctx = setup()
    try {
      stopAfterFirst(ctx, OWNER_SPEC())
      const a = byTitle(db(ctx), 'feat: A').number
      patchDb(ctx, (d) => { d.issues[a].labels = ['phase:1'] })
      const missing = run(ctx, { bash })
      assert.equal(missing.status, 1, missing.stderr)
      assert.match(missing.stderr, /owner ラベルが spec と違う/)
      assert.deepEqual(writes(ctx), [], '書き込んだ')
      patchDb(ctx, (d) => { d.issues[a].labels = ['phase:1', 'owner:human', 'owner:joint'] })
      writeFileSync(ctx.logPath, '')
      const extra = run(ctx, { bash })
      assert.equal(extra.status, 1, extra.stderr)
      assert.deepEqual(writes(ctx), [], '書き込んだ')
      patchDb(ctx, (d) => { d.issues[a].labels = ['Phase:1', 'Owner:Human'] })
      writeFileSync(ctx.logPath, '')
      const ok = run(ctx, { bash })
      assert.equal(ok.status, 0, ok.stderr)
    } finally { cleanup(ctx) }
  })

  test(`(r2c) 再開: 本文の ## 前提 の依存が spec と違えば書き込まずに exit 1。前提以外の書き換えは通る [${bash}]`, () => {
    const ctx = setup()
    try {
      stopAfterFirst(ctx, DEPS_SPEC(), 4)
      const d0 = db(ctx)
      const a = byTitle(d0, 'feat: A').number
      const b = byTitle(d0, 'feat: B')
      assert.ok(b.body.endsWith(`## 前提\n\n- #${a}\n`), '前提: B の本文に前提がある')
      const orig = b.body
      for (const [label, body] of [['前提を消した', '## 概要\n\nB の本文。\n'], ['別の番号へ書き換えた', orig.replace(`- #${a}`, '- #424242')]]) {
        patchDb(ctx, (d) => { d.issues[b.number].body = body })
        writeFileSync(ctx.logPath, '')
        const r = run(ctx, { bash })
        assert.equal(r.status, 1, `${label}: ${r.stderr}`)
        assert.match(r.stderr, /## 前提 の依存が spec と違う/)
        assert.deepEqual(writes(ctx), [], `${label}: 書き込んだ`)
      }
      // 対照: 前提以外（チェックボックス・追記）の書き換えでは止まらず、C だけを作る
      patchDb(ctx, (d) => { d.issues[b.number].body = `${orig}\n- [x] 確認済み\n` })
      writeFileSync(ctx.logPath, '')
      const ok = run(ctx, { bash })
      assert.equal(ok.status, 0, ok.stderr)
      assert.equal(Object.values(db(ctx).issues).filter((i) => i.title === 'feat: B').length, 1, '二重に作った')
    } finally { cleanup(ctx) }
  })
}

// ---- 項目 3: --phase-number の phase:N ラベル ----
function treeWithPhaseParents() {
  const d = newDb({ labels: ['phase:1'] })
  d.issues[1004] = { number: 1004, title: 'feat(phase-1): ラベル無し', body: '', labels: [], milestone: null, state: 'open' }
  d.issues[1005] = { number: 1005, title: 'feat(phase-1): 大小違い', body: '', labels: ['Phase:1'], milestone: null, state: 'open' }
  d.links[ROOT] = [1004, 1005]
  return d
}

test('(r3) --phase-number で指定した親に phase:N ラベルが無ければ、書き込まずに exit 1 して付け方を案内する。大小違いのラベルは通る', () => {
  const ctx = setup(treeWithPhaseParents())
  try {
    const base = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
    const ng = run(ctx, { spec: LEAF_SPEC(), args: [...base, '--phase-number', '1004'] })
    assert.equal(ng.status, 1, ng.stderr)
    assert.match(ng.stderr, /phase:1 ラベルがありません/)
    assert.match(ng.stderr, /--add-label phase:1/)
    assert.deepEqual(writes(ctx), [], '書き込んだ')
    assert.equal(existsSync(ctx.state), false, '状態ファイルを作った')
    const ok = run(ctx, { args: [...base, '--phase-number', '1005'] })
    assert.equal(ok.status, 0, ok.stderr)
  } finally { cleanup(ctx) }
})

test('(r3b) 状態ファイルが再利用した既存の Phase 親（created:false）にも phase:N ラベルを求める', () => {
  const ctx = setup(treeWithPhaseParents())
  try {
    const base = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
    writeFileSync(ctx.spec, JSON.stringify(LEAF_SPEC()))
    writeFileSync(ctx.state, `${JSON.stringify({ v: 3, root: ROOT, phase: '1', milestone: '', repo: 'github.com/o/r' })}\n${JSON.stringify({ key: 'phase', number: 1004, created: false })}\n`)
    const r = run(ctx, { args: base })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /phase:1 ラベルがありません/)
    assert.deepEqual(writes(ctx), [], '書き込んだ')
  } finally { cleanup(ctx) }
})

// ---- 項目 4: 存在しない depends_on_issues の案内 ----
test('(r4) 存在しない depends_on_issues は書き込み 0 件で exit 3 にし、spec の要素なら depends_on にパスで書くよう案内する', () => {
  const ctx = setup()
  try {
    const spec = { phase: { ...PHASE }, children: [node('feat: A', { depends_on_issues: [987654] })] }
    const r = run(ctx, { spec })
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /987654/)
    assert.match(r.stderr, /depends_on にパスで書く/)
    assert.deepEqual(writes(ctx), [], '書き込んだ')
  } finally { cleanup(ctx) }
})

// ---- 項目 5: フロー全体で同じリポジトリを使う ----
test('(r5a) --repo が起動時の解決先と違えば書き込まずに exit 1。形式の誤りは gh を呼ばずに exit 1。大小の違いは通る', () => {
  const ctx = setup()
  try {
    assertFakeGh(ctx)
    const base = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
    writeFileSync(ctx.spec, JSON.stringify(LEAF_SPEC()))
    const bad = run(ctx, { args: [...base, '--repo', 'github.com/x/y'] })
    assert.equal(bad.status, 1, bad.stderr)
    assert.match(bad.stderr, /--repo github\.com\/x\/y/)
    assert.deepEqual(writes(ctx), [], '書き込んだ')
    assert.equal(existsSync(ctx.state), false, '状態ファイルを作った')
    writeFileSync(ctx.logPath, '')
    const fmt = run(ctx, { args: [...base, '--repo', 'o/r'] })
    assert.equal(fmt.status, 1, fmt.stderr)
    assert.deepEqual(ghCalls(ctx), [], 'gh を呼んだ')
    const ok = run(ctx, { args: [...base, '--repo', 'GitHub.com/O/R'] })
    assert.equal(ok.status, 0, ok.stderr)
  } finally { cleanup(ctx) }
})

// Step 6 のスクリプトは --repo の形式を gh より前に確かめる
for (const script of ['create-root-body.sh', 'merge-root-body.sh']) {
  test(`(r5b) ${script}: --repo の形式が不正なら gh を呼ばずに exit 1`, () => {
    const ctx = setup()
    try {
      const path = join(REPO, 'skills', 'create-issue-tree', 'scripts', script)
      const argv = script === 'create-root-body.sh'
        ? [path, '--root', '100', '--granularity', '2h', '--repo', 'x;id']
        : [path, '--root', '100', '--granularity', '2h', '--phase', '1', '--phase-number', '101', '--repo', 'x;id']
      const r = spawnSync(BASH_IN_PATH, argv, { cwd: ctx.dir, encoding: 'utf8', env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /--repo は host\/owner\/repo/)
      assert.deepEqual(ghCalls(ctx), [], 'gh を呼んだ')
    } finally { cleanup(ctx) }
  })
}

test('(r5c) SKILL.md の Step 1〜3 の gh は {owner}/{repo} の解決や引数なしの gh issue に頼らず、--repo か --hostname で明示する', () => {
  const md = readSkillDoc(SKILL_MD)
  const a = md.indexOf('### Step 1:')
  const b = md.indexOf('### Step 4:')
  assert.ok(a > 0 && b > a)
  const sec = md.slice(a, b)
  assert.doesNotMatch(sec, /\{owner\}\/\{repo\}/, '{owner}/{repo} の解決に頼っている')
  const bad = sec.split('\n').filter((l) => /^\s*(?:[A-Z_]+=\$\()?gh (issue (view|edit)|api)\b/.test(l) && !/--repo|--hostname/.test(l))
  assert.deepEqual(bad, [])
  // gh issue create は引数の配列に --repo を持つ
  assert.match(sec, /ROOT_ARGS=\(--repo "\$\{REPO\}"/)
})

// ---- 項目 6: Step 0 の jq の確認（実行する）----
function step0Fence() {
  const md = readSkillDoc(SKILL_MD)
  const a = md.indexOf('### Step 0:')
  const b = md.indexOf('### Step 1:')
  assert.ok(a > 0 && b > a, 'Step 0 が無い')
  const f = [...md.slice(a, b).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(f.length, 1)
  return f[0]
}

test('(r6) Step 0 のフェンスは、外部の jq が無ければ gh を呼ばずに exit 2。あれば対象リポジトリを出す', () => {
  const ctx = setup()
  try {
    const ok = spawnSync(BASH_IN_PATH, ['-c', step0Fence()], { cwd: ctx.dir, encoding: 'utf8', env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /^対象リポジトリ: github\.com\/o\/r$/m)
    assert.deepEqual(writes(ctx), [])
    // jq の無い PATH（偽 gh と bash だけ）
    const nojq = join(ctx.dir, 'nojq')
    mkdirSync(nojq)
    symlinkSync(BASH_IN_PATH, join(nojq, 'bash'))
    writeFileSync(join(nojq, 'gh'), readFileSync(join(ctx.bin, 'gh')), { mode: 0o755 })
    writeFileSync(ctx.logPath, '')
    const ng = spawnSync(BASH_IN_PATH, ['-c', step0Fence()], { cwd: ctx.dir, encoding: 'utf8', env: baseEnv(ctx, nojq) })
    assert.equal(ng.status, 2, ng.stderr)
    assert.match(ng.stderr, /jq/)
    assert.deepEqual(ghCalls(ctx), [], 'gh を呼んだ')
  } finally { cleanup(ctx) }
})

// ---- 項目 7: 検証フェンスで子の相対順序を見る ----
function verifyFence() {
  const md = readSkillDoc(SKILL_MD)
  const a = md.indexOf('\n## 検証\n')
  const b = md.indexOf('\n## よくある失敗\n')
  const f = [...md.slice(a, b).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(f.length, 1)
  return f[0]
}

function runVerify(ctx) {
  const src = verifyFence()
    .replace(/^SPEC_FILE='<[^'\n]*>'$/m, `SPEC_FILE='${ctx.spec}'`)
    .replace(/^STATE_FILE='<[^'\n]*>'$/m, `STATE_FILE='${ctx.state}'`)
  writeFileSync(ctx.logPath, '')
  const r = spawnSync('bash', ['-c', src], { cwd: ctx.dir, encoding: 'utf8', env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
  assert.deepEqual(writes(ctx), [], '検証が書き込んだ')
  return r
}

test('(r7) 検証フェンスは、今回記録した子の Phase 親の中での相対順序を spec と比べる。再利用した親の既存の子が挟まるのは許す', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    const d0 = db(ctx)
    const p = byTitle(d0, PHASE.title).number
    const [a, b] = [byTitle(d0, 'feat: A').number, byTitle(d0, 'feat: B').number]
    assert.deepEqual(d0.links[p], [a, b])
    const v0 = runVerify(ctx)
    assert.equal(v0.status, 0, `対照: 順序どおりなら一致 ${v0.stdout}${v0.stderr}`)
    // 既存の子（状態ファイルに無い番号）が間に挟まっても一致する
    patchDb(ctx, (d) => {
      d.issues[9999] = { number: 9999, title: 'feat: 既存の子', body: '', labels: ['phase:1'], milestone: null, state: 'open' }
      d.links[p] = [a, 9999, b]
    })
    const mid = runVerify(ctx)
    assert.equal(mid.status, 0, mid.stdout + mid.stderr)
    // 順序が入れ替わっていれば不一致
    patchDb(ctx, (d) => { d.links[p] = [b, 9999, a] })
    const sw = runVerify(ctx)
    assert.equal(sw.status, 1, sw.stdout + sw.stderr)
    assert.match(sw.stdout, /^不一致: Phase 親 #\d+: 子の順序/m)
  } finally { cleanup(ctx) }
})

// ---- 項目 8: 閉じた人手 issue での再開（#999）と HTML コメント・前提外の追記 ----
const SUBS_SPEC = () => ({
  phase: { ...PHASE },
  children: [{ ...node('feat: A'), subs: [node('chore: 人手 s0', { owner: 'owner:human' }), node('feat: s1')] }, node('feat: B')],
})
const closeIssue = (ctx, title) => patchDb(ctx, (d) => { byTitle(d, title).state = 'closed' })

for (const bash of BASHES) {
  test(`(r8a) 閉じた人手の child で再開すると、二重に作らず完走して Phase 親から辿れる [${bash}]`, () => {
    const ctx = setup()
    try {
      assertFakeGh(ctx)
      stopAfterFirst(ctx, OWNER_SPEC())
      closeIssue(ctx, 'feat: A')
      const r = run(ctx, { bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      assert.equal(Object.values(d.issues).filter((i) => i.title === 'feat: A').length, 1, '二重に作った')
      const reach = reachable(d)
      assert.ok(reach.has(byTitle(d, 'feat: A').number) && reach.has(byTitle(d, 'feat: B').number), 'ルートから辿れない')
    } finally { cleanup(ctx) }
  })

  for (const linkFail of [false, true]) {
    test(`(r8b) 閉じた人手の sub で再開しても完走する（紐付けの失敗で未紐付けの closed sub を含む: ${linkFail}。偽 gh 上の確認） [${bash}]`, () => {
      const ctx = setup()
      try {
        if (linkFail) {
          // c0 の sub の紐付け（s0・s1 の 2 件。どちらも紐付かない）で止める
          patchDb(ctx, (d) => { d.fail = { link: [1, 2] } })
          const first = run(ctx, { spec: SUBS_SPEC(), bash })
          assert.equal(first.status, 3, first.stderr)
          patchDb(ctx, (d) => { d.fail = {} })
          writeFileSync(ctx.logPath, '')
        } else {
          stopAfterFirst(ctx, SUBS_SPEC(), 4)
        }
        closeIssue(ctx, 'chore: 人手 s0')
        const r = run(ctx, { bash })
        assert.equal(r.status, 0, r.stderr)
        const d = db(ctx)
        assert.equal(Object.values(d.issues).filter((i) => i.title === 'chore: 人手 s0').length, 1, '二重に作った')
        const reach = reachable(d)
        for (const t of ['feat: A', 'chore: 人手 s0', 'feat: s1', 'feat: B']) assert.ok(reach.has(byTitle(d, t).number), `${t} がルートから辿れない`)
      } finally { cleanup(ctx) }
    })
  }

  test(`(r8c) 陰性: 閉じた非人手の child は exit 1・書き込み 0 件・状態ファイル不変 [${bash}]`, () => {
    const ctx = setup()
    try {
      stopAfterFirst(ctx, LEAF_SPEC())
      closeIssue(ctx, 'feat: A')
      const before = readFileSync(ctx.state)
      const r = run(ctx, { bash })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /open ではない（closed/)
      assert.deepEqual(writes(ctx), [], '書き込んだ')
      assert.ok(readFileSync(ctx.state).equals(before), '状態ファイルが変わった')
    } finally { cleanup(ctx) }
  })

  test(`(r8d) 陰性: 閉じた人手 issue でも題名・owner ラベル・前提の違いでは exit 1・書き込み 0 件 [${bash}]`, () => {
    const spec = () => ({ phase: { ...PHASE }, children: [node('feat: A', { owner: 'owner:human' }), node('feat: B', { owner: 'owner:human', depends_on: ['c0'] }), node('feat: C')] })
    const ctx = setup()
    try {
      stopAfterFirst(ctx, spec(), 4)
      const d0 = db(ctx)
      const a = byTitle(d0, 'feat: A')
      const b = byTitle(d0, 'feat: B')
      for (const t of ['feat: A', 'feat: B']) closeIssue(ctx, t)
      const cases = [
        ['題名', (d) => { d.issues[a.number].title = 'feat: A 改' }, /題名が spec と違う/],
        ['owner ラベル', (d) => { d.issues[a.number].labels = ['phase:1'] }, /owner ラベルが spec と違う/],
        ['前提', (d) => { d.issues[b.number].body = '## 概要\n\nB の本文。\n' }, /## 前提 の依存が spec と違う/],
      ]
      for (const [label, mut, re] of cases) {
        const snapshot = db(ctx)
        patchDb(ctx, mut)
        writeFileSync(ctx.logPath, '')
        const r = run(ctx, { bash })
        assert.equal(r.status, 1, `${label}: ${r.stderr}`)
        assert.match(r.stderr, re)
        assert.deepEqual(writes(ctx), [], `${label}: 書き込んだ`)
        writeFileSync(ctx.dbPath, JSON.stringify(snapshot))
      }
      writeFileSync(ctx.logPath, '')
      const ok = run(ctx, { bash })
      assert.equal(ok.status, 0, `対照: ${ok.stderr}`)
    } finally { cleanup(ctx) }
  })

  test(`(r8e) state が open・closed 以外の値なら人手でも exit 1 [${bash}]`, () => {
    const ctx = setup()
    try {
      stopAfterFirst(ctx, OWNER_SPEC())
      patchDb(ctx, (d) => { byTitle(d, 'feat: A').state = 'merged' })
      const r = run(ctx, { bash })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /open ではない（merged/)
      assert.deepEqual(writes(ctx), [], '書き込んだ')
    } finally { cleanup(ctx) }
  })

  // コメントの外の追記・閉じていないコメントは止まり、閉じたコメントの中の #N は止まらない
  const R9 = [
    ['コメントの外の Depends on #99', (o) => `${o}\n追記: Depends on #99\n`, false],
    ['前提の手前の閉じていない <!--', (o) => o.replace('## 前提', '<!-- 閉じていない\n## 前提'), false],
    ['閉じたコメントの中の Depends on #99', (o) => `${o}\n<!-- Depends on #99 -->\n`, true],
    ['閉じたコメントの中の箇条書き #99', (o) => `${o}\n<!--\n- #99\n-->\n`, true],
    ['閉じたコメントの中の ## 前提 見出しと #99', (o) => `${o}\n<!--\n## 前提\n\n- #99\n-->\n`, true],
  ]
  for (const [label, edit, passes] of R9) {
    test(`(r9) 再開: ${label} は${passes ? '通る' : '止まる（書き込み 0 件）'} [${bash}]`, () => {
      const ctx = setup()
      try {
        stopAfterFirst(ctx, DEPS_SPEC(), 4)
        const b = byTitle(db(ctx), 'feat: B')
        patchDb(ctx, (d) => { d.issues[b.number].body = edit(b.body) })
        const r = run(ctx, { bash })
        if (passes) {
          assert.equal(r.status, 0, r.stderr)
          assert.equal(Object.values(db(ctx).issues).filter((i) => i.title === 'feat: B').length, 1, '二重に作った')
        } else {
          assert.equal(r.status, 1, r.stderr)
          assert.match(r.stderr, /## 前提 の依存が spec と違う/)
          assert.deepEqual(writes(ctx), [], '書き込んだ')
        }
      } finally { cleanup(ctx) }
    })
  }
}
