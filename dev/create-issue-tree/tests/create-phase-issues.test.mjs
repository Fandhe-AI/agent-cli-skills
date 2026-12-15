// create-phase-issues.test.mjs — Issue #918（#904 を含む）の回帰テスト。
//
// SKILL.md Step 4・Step 5 は題名・本文をシェルのフェンスへ埋め込んで起票していた。scripts/create-phase-issues.sh は
// エージェントが書いた spec（JSON）を読み、全件を検証してから下から順に起票・紐付けする。ここでは偽 gh（lib/fake-gh.cjs）を
// PATH の先頭に置いてスクリプトを実プロセスとして動かし、偽 gh の DB とログ（全呼び出し）で副作用を判定する。
// 実物の gh と認証に届かないよう、HOME・GH_CONFIG_DIR を一時ディレクトリにし、トークン系の環境変数とシェルの起動ファイル
// （BASH_ENV・ENV）を渡さない。中核のテストは PATH の bash と /bin/bash（macOS 標準の 3.2）の両方で回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, copyFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, realpathSync, symlinkSync, statSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeSkillDir, fillSkillDir } from './lib/skill-dir.mjs'
import { readSkillDoc } from './lib/skill-doc.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPT = join(REPO, 'skills', 'create-issue-tree', 'scripts', 'create-phase-issues.sh')
const TREE_LIB = join(REPO, 'skills', 'create-issue-tree', 'scripts', 'tree-lib.sh')
// 変異テストはスクリプトを別ディレクトリへ複製して流すので、同じディレクトリから読む tree-lib.sh の実物も添える
const withLib = (mdir) => { copyFileSync(TREE_LIB, join(mdir, 'tree-lib.sh')); return join(mdir, 'create-phase-issues.sh') }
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
  // <dir>/trace があれば、書き込み（W <件数>）と読み取り（R）を sleep（S <秒>）と同じ順で <dir>/trace.log へ 1 行ずつ記録する
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
if [ -e "${dir}/trace" ]; then
  f=''; p=0
  for a in "$@"; do [ "$p" = 1 ] && f=$a; p=0; [ "$a" = --input ] && p=1; done
  case "$*" in
    *"label create"*|*"issue edit"*) echo "W 1" >> "${dir}/trace.log" ;;
    *) if [ -n "$f" ] && grep -q 'mutation(' "$f"; then echo "W $(grep -oE 'createIssue\\(|addSubIssue\\(' "$f" | wc -l | tr -d ' ')" >> "${dir}/trace.log"; else echo R >> "${dir}/trace.log"; fi ;;
  esac
fi
exec "${process.execPath}" "${FAKE_GH}" "$@"
`, { mode: 0o755 })
  // 実時間を待たない sleep。引数を <dir>/sleep.log へ 1 行ずつ追記して即終了する（<dir>/sleep.block があれば本物の sleep で長く待つ）
  // <dir>/sleep.hook があれば、待ちの最中に起きる実物の変化を再現するために /bin/sh で実行する
  writeFileSync(join(bin, 'sleep'), `#!/bin/sh\necho "$1" >> "${dir}/sleep.log"\nif [ -e "${dir}/trace" ]; then echo "S $1" >> "${dir}/trace.log"; fi\nif [ -e "${dir}/sleep.hook" ]; then /bin/sh "${dir}/sleep.hook"; fi\nif [ -e "${dir}/sleep.block" ]; then exec /bin/sleep 30; fi\nexit 0\n`, { mode: 0o755 })
  const ctx = { dir, bin, tmp, dbPath: join(dir, 'db.json'), logPath: join(dir, 'gh.log'), spec: join(dir, 'spec.json'), state: join(dir, 'state.jsonl') }
  writeFileSync(ctx.dbPath, JSON.stringify(db))
  writeFileSync(ctx.logPath, '')
  return ctx
}

const cleanup = (ctx) => rmSync(ctx.dir, { recursive: true, force: true })
const db = (ctx) => JSON.parse(readFileSync(ctx.dbPath, 'utf8'))
const patchDb = (ctx, f) => { const d = db(ctx); f(d); writeFileSync(ctx.dbPath, JSON.stringify(d)) }
const ghCalls = (ctx) => readFileSync(ctx.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

// WRITE_INTERVAL_SEC は既定で 0（実時間を待たない）。間隔のテストだけ extra で上書きする
function baseEnv(ctx, path, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GH_|GITHUB_)/.test(k) || /TOKEN/.test(k) || ['BASH_ENV', 'ENV', 'ZDOTDIR', 'CDPATH'].includes(k)) continue
    env[k] = v
  }
  return { ...env, PATH: path, HOME: join(ctx.dir, 'home'), GH_CONFIG_DIR: join(ctx.dir, 'ghconf'), TMPDIR: ctx.tmp, FAKE_DB: ctx.dbPath, FAKE_LOG: ctx.logPath, WRITE_INTERVAL_SEC: '0', ...extra }
}

// umask を渡すと、その umask の親シェルからスクリプトを起動する（継承した値に頼らず明示する）
const withUmask = (bash, umask, argv) => (umask === undefined ? argv : ['-c', `umask ${umask}; exec "$0" "$@"`, bash, ...argv])

function run(ctx, { spec, args, bash = BASH_IN_PATH, path, script = SCRIPT, umask, timeout, env } = {}) {
  if (spec !== undefined) writeFileSync(ctx.spec, typeof spec === 'string' ? spec : JSON.stringify(spec))
  const argv = args ?? ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
  const r = spawnSync(bash, withUmask(bash, umask, [script, ...argv]), {
    cwd: ctx.dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: baseEnv(ctx, path ?? `${ctx.bin}:${process.env.PATH}`, env),
    ...(timeout ? { timeout, killSignal: 'SIGKILL' } : {}),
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
// 起票マーカー（1 行目）と空行 1 行を確かめて取り除いた、spec 由来の本文（Issue #921）
const MARKER_RE = /^<!-- create-issue-tree:node root=[1-9][0-9]* phase=[1-9][0-9]* key=(phase|c[0-9]+|c[0-9]+\.s[0-9]+) -->\n\n/
const bodyOf = (issue) => {
  const m = MARKER_RE.exec(issue.body)
  assert.ok(m, `本文の先頭に起票マーカーが無い: ${JSON.stringify(issue.body.slice(0, 80))}`)
  return issue.body.slice(m[0].length)
}
const ops = (d) => d.ops.map((o) => (o.op === 'create' ? `create:${o.title}` : o.op === 'link' ? `link:${d.issues[o.child].title}>${d.issues[o.parent].title}` : `edit:${o.number}`))

const PHASE = { title: 'feat(phase-1): Phase 1 基盤整備', body: '## 概要\n\nPhase 1 の親。\n' }
const node = (title, extra = {}) => ({ title, body: `## 概要\n\n${title} の本文。\n`, ...extra })

const LEAF_SPEC = () => ({ milestone: 'v2.0', phase: { ...PHASE }, children: [node('feat: A'), node('feat: B')] })
const SUBS_SPEC = () => ({
  phase: { ...PHASE },
  children: [
    node('feat: 親 A', { owner: '', subs: [node('chore: 人手 a1', { owner: 'owner:human' }), node('feat: a2', { depends_on: ['c0.s0'] })] }),
    node('feat: B', { owner: 'owner:human', depends_on: ['c0'] }),
  ],
})

// ---- 起票と紐付けの順序 ----

for (const bash of BASHES) {
  test(`(a) 末端の子だけ: Phase 親 → 子の順に作り、子を Phase 親へ、最後に Phase 親をルートへ紐付ける [${bash}]`, () => {
    const ctx = setup()
    try {
      const r = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      assert.deepEqual(ops(d), [
        'create:feat(phase-1): Phase 1 基盤整備', 'create:feat: A', 'create:feat: B',
        'link:feat: A>feat(phase-1): Phase 1 基盤整備', 'link:feat: B>feat(phase-1): Phase 1 基盤整備', 'link:feat(phase-1): Phase 1 基盤整備>chore: トラッキング',
      ])
      const p = byTitle(d, PHASE.title)
      assert.equal(r.lastLine, `result=created root=${ROOT} phase=1 phase_number=${p.number} children=2`)
      for (const t of [PHASE.title, 'feat: A', 'feat: B']) {
        assert.deepEqual(byTitle(d, t).labels, ['phase:1'], t)
        assert.equal(byTitle(d, t).milestone, 'v2.0', t)
      }
      assert.deepEqual(d.links[p.number], [byTitle(d, 'feat: A').number, byTitle(d, 'feat: B').number], 'spec 順に並ぶ')
      // ラベルは最初の issue 作成より前に確保する
      const calls = ghCalls(ctx).map((a) => a.slice(0, 2).join(' '))
      const firstMutation = ghCalls(ctx).findIndex((a) => a.includes('--input'))
      assert.ok(calls.lastIndexOf('label create') < firstMutation, 'ラベルは最初の作成 mutation より前に確保する')
      assert.ok(ghCalls(ctx).findIndex((a) => a.includes('graphql') && a.includes('-f')) < firstMutation, 'ID の query は最初の作成 mutation より前')
      assert.ok(!calls.includes('issue create'), 'REST の gh issue create は使わない')
      assert.deepEqual(r.leftovers, [], '一時ファイルが残っていない')
      assert.ok(!existsSync(`${ctx.state}.lock`), 'ロックが残っている')
      assert.equal(JSON.parse(readFileSync(ctx.state, 'utf8').split('\n')[0]).repo, 'github.com/o/r', 'ヘッダに対象リポジトリが無い')
    } finally { cleanup(ctx) }
  })

  test(`(b) sub を持つ子: sub → 子 → Phase 親 → ルートの順に紐付け、owner は sub ごとの値だけを付ける [${bash}]`, () => {
    const ctx = setup()
    try {
      const r = run(ctx, { spec: SUBS_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      assert.deepEqual(ops(d), [
        'create:feat(phase-1): Phase 1 基盤整備', 'create:feat: 親 A', 'create:chore: 人手 a1',
        'create:feat: a2', 'create:feat: B',
        'link:chore: 人手 a1>feat: 親 A', 'link:feat: a2>feat: 親 A',
        'link:feat: 親 A>feat(phase-1): Phase 1 基盤整備', 'link:feat: B>feat(phase-1): Phase 1 基盤整備',
        'link:feat(phase-1): Phase 1 基盤整備>chore: トラッキング',
      ])
      assert.deepEqual(byTitle(d, 'feat: 親 A').labels, ['phase:1'], 'sub を持つ子に owner を付けない')
      assert.deepEqual(byTitle(d, 'chore: 人手 a1').labels, ['phase:1', 'owner:human'])
      assert.deepEqual(byTitle(d, 'feat: a2').labels, ['phase:1'], '親や兄弟の owner を複写しない')
      assert.deepEqual(byTitle(d, 'feat: B').labels, ['phase:1', 'owner:human'])
      assert.equal(byTitle(d, 'feat: B').milestone, null, 'milestone 未指定なら付けない')
      assert.deepEqual(d.labels.sort(), ['owner:human', 'phase:1'])
    } finally { cleanup(ctx) }
  })
}

// ---- 題名・本文を評価しない ----

test('(c) 題名・本文の $(...)・バッククォート・EOF 行・引用符は評価されず逐語で渡る（陽性の対照つき）', () => {
  const ctx = setup()
  try {
    // 印はスクリプトと対照のカレントディレクトリ（ctx.dir）からの相対名にする（絶対パスだと TMPDIR の長さで題名が 256 文字を超える）
    const mk = (n) => join(ctx.dir, `mark${n}`)
    const title = `feat: $(touch mark1) \`touch mark2\` it's "q"`
    const body = `## 概要\n\n$(touch mark3)\n\`touch mark4\`\nit's "q"\nEOF\ntouch mark5\n`
    // 陽性の対照: 旧 Step 4・Step 5 の形（二重引用符の --title と引用符付き heredoc の本文）に入れると実行される。
    // heredoc は $(...) に入れない（bash 3.2 は $(...) 内の heredoc でも引用符を数え、対照そのものが構文エラーになる）
    const controlEnv = { cwd: ctx.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: join(ctx.dir, 'home') } }
    const control = spawnSync(BASH_IN_PATH, ['-c', `T="${title}"\ncat > /dev/null <<'EOF'\n${body}EOF\n: "$T"`], controlEnv)
    // 本文側の $(...)・バッククォートの対照: 本文を二重引用符（旧形の --body "..."）で渡すと実行される
    const control2 = spawnSync(BASH_IN_PATH, ['-c', `B="${body}"\n: "$B"`], controlEnv)
    const made = [1, 2, 3, 4, 5].filter((n) => existsSync(mk(n)))
    assert.deepEqual(made, [1, 2, 3, 4, 5], `対照で評価されない印がある: ${control.stderr}${control2.stderr}`)
    for (const n of [1, 2, 3, 4, 5]) rmSync(mk(n), { force: true })

    const r = run(ctx, { spec: { phase: { ...PHASE }, children: [{ title, body }] } })
    assert.equal(r.status, 0, r.stderr)
    for (const n of [1, 2, 3, 4, 5]) assert.ok(!existsSync(mk(n)), `mark${n} が作られた（評価された）`)
    const issue = byTitle(db(ctx), title)
    assert.ok(issue, '題名が逐語で渡っていない')
    assert.equal(bodyOf(issue), body, '本文が逐語で渡っていない')
  } finally { cleanup(ctx) }
})

// ---- 依存の ## 前提 ----

function depsOf(body) {
  const filter = spawnSync('bash', [DECLARED_DEPS, '--print-filter'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(filter.status, 0, filter.stderr)
  const r = spawnSync('jq', ['-c', filter.stdout], { input: JSON.stringify({ number: 1, body }), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout).deps
}

test('(d) 複数の依存はすべて末尾の ## 前提 の行頭 - #N に出て、implement-issue-tree の依存抽出がその番号だけを拾う', () => {
  const ctx = setup(withIssues(newDb(), [9999, 77, 5]))
  try {
    const fenced = '## 概要\n\n````md\n```\n## 前提\n- #9\n```\n````\n\n~~~\n## 前提\n- #8\n~~~\n\n## 前提条件\n\n- #7 の画面\n'
    const spec = {
      phase: { ...PHASE },
      children: [
        node('feat: c0'),
        node('feat: c1'),
        { title: 'feat: c2', body: fenced, depends_on: ['c1', 'c0', 'c1'], depends_on_issues: [9999, 77] },
        node('feat: c3', { subs: [node('feat: s0'), { title: 'feat: s1', body: '末尾に改行なし', depends_on: ['c3.s0'], depends_on_issues: [5] }] }),
      ],
    }
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    const n = (t) => byTitle(d, t).number
    const c2 = bodyOf(byTitle(d, 'feat: c2'))
    // spec の並び（c1, c0, c1, 9999, 77）ではなく、重複を除いた番号の昇順で出る（SKILL.md Step 4 の例と同じ）。
    // 期待値は並べ替えずに書く（前提として c0 < c1 の番号は 77 と 9999 の間にある）
    assert.ok(77 < n('feat: c0') && n('feat: c0') < n('feat: c1') && n('feat: c1') < 9999, '前提: 採番')
    const want = [77, n('feat: c0'), n('feat: c1'), 9999]
    assert.equal(c2, `${fenced}\n## 前提\n\n${want.map((x) => `- #${x}`).join('\n')}\n`)
    assert.deepEqual(depsOf(c2), want)
    const s1 = bodyOf(byTitle(d, 'feat: s1'))
    assert.equal(s1, `末尾に改行なし\n\n## 前提\n\n- #5\n- #${n('feat: s0')}\n`)
    assert.deepEqual(depsOf(s1), [5, n('feat: s0')])
    assert.equal(bodyOf(byTitle(d, 'feat: c0')), node('feat: c0').body, '依存の無い本文は変えない')
  } finally { cleanup(ctx) }
})

// ---- 検証: gh を 1 回も呼ばずに拒否する ----

const BAD = [
  ['閉じていない ``` フェンス', (s) => { s.children[0].body = '## 概要\n\n```bash\necho x\n' }],
  ['閉じていない ~~~ フェンス', (s) => { s.children[0].body = '~~~\nx\n' }],
  ['```` の中の ``` では閉じない', (s) => { s.children[0].body = '````\n```\nx\n```\n' }],
  ['sub の本文の閉じていないフェンス', (s) => { s.children[0].subs = [{ title: 'x', body: '```\n' }] }],
  ['本文に ## 前提 見出し', (s) => { s.children[0].body = '## 前提\n\n- #3\n' }],
  ['本文に ## Depends on 見出し', (s) => { s.children[0].body = 'x\n\n### Depends on:\n- #3\n' }],
  ['不正な owner', (s) => { s.children[0].owner = 'owner:evil' }],
  ['owner が文字列でない', (s) => { s.children[0].owner = null }],
  ['sub を持つ子に owner', (s) => { s.children[0].owner = 'owner:human'; s.children[0].subs = [node('x')] }],
  ['sub の不正な owner', (s) => { s.children[0].subs = [node('x', { owner: 'owner:robot' })] }],
  // #905: owner:joint は新規に発行しない（既存ツリーの owner:joint は skipLabels で待たせる）
  ['子の owner:joint', (s) => { s.children[0].owner = 'owner:joint' }],
  ['sub の owner:joint', (s) => { s.children[0].subs = [node('x', { owner: 'owner:joint' })] }],
  ['自己参照の依存', (s) => { s.children[1].depends_on = ['c1'] }],
  ['前方参照の依存', (s) => { s.children[0].depends_on = ['c1'] }],
  ['負の数', (s) => { s.children[1].depends_on = [-1] }],
  ['小数', (s) => { s.children[1].depends_on = [0.5] }],
  ['添字の文字列', (s) => { s.children[1].depends_on = ['0'] }],
  ['sub の自己参照', (s) => { s.children[0].subs = [node('x', { depends_on: ['c0.s0'] })] }],
  ['depends_on_issues に 0', (s) => { s.children[0].depends_on_issues = [0] }],
  ['depends_on_issues に文字列', (s) => { s.children[0].depends_on_issues = ['#5'] }],
  ['空の題名', (s) => { s.children[0].title = '' }],
  ['空白だけの題名', (s) => { s.children[1].title = '  \t' }],
  ['改行を含む題名', (s) => { s.children[0].title = 'a\nb' }],
  ['257 文字の題名', (s) => { s.children[0].title = 'x'.repeat(257) }],
  ['空の本文', (s) => { s.children[0].body = '\n\n' }],
  ['未知のキー', (s) => { s.children[0].depends = [0] }],
  ['sub の下の subs', (s) => { s.children[0].subs = [node('x', { subs: [] })] }],
  ['children が空', (s) => { s.children = [] }],
  ['Phase 親の題名規約違反', (s) => { s.phase.title = 'feat: Phase 1' }],
  ['milestone に改行', (s) => { s.milestone = 'v1\nv2' }],
]

test('(e) 不正な spec は gh を 1 回も呼ばず、状態ファイルも作らずに exit 1 で止まる', () => {
  for (const [name, mutate] of BAD) {
    const ctx = setup()
    try {
      const spec = LEAF_SPEC()
      mutate(spec)
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
      assert.match(r.stderr, /spec/, name)
    } finally { cleanup(ctx) }
  }
})

test('(e1) 小数・指数の表記の issue 番号は child・sub とも gh を呼ばずに exit 1（jq は表記を保つので #5.0 になる）。depends_on の数値は表記によらず拒否する', () => {
  // JSON.stringify では 5.0 が 5 になるので spec は文字列で組み立てる
  const P = '"phase":{"title":"feat(phase-1): P","body":"p"}'
  const sub = (extra) => `{"title":"feat: s0","body":"s"},{"title":"feat: s1","body":"s"${extra}}`
  // depends_on は要素のパス（文字列）だけを受け付けるので、整数・小数の表記はどの jq でも拒否する
  for (const [name, spec] of [
    ['child の depends_on 0.0', `{${P},"children":[{"title":"feat: A","body":"a"},{"title":"feat: B","body":"b","depends_on":[0.0]}]}`],
    ['sub の depends_on 0', `{${P},"children":[{"title":"feat: A","body":"a","subs":[${sub(',"depends_on":[0]')}]}]}`],
  ]) {
    const ctx = setup()
    try {
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    } finally { cleanup(ctx) }
  }
  const cases = [
    ['child の depends_on_issues 5.0', `{${P},"children":[{"title":"feat: A","body":"a","depends_on_issues":[5.0]}]}`],
    ['child の depends_on_issues 1e1', `{${P},"children":[{"title":"feat: A","body":"a","depends_on_issues":[1e1]}]}`],
    ['sub の depends_on_issues 5.0', `{${P},"children":[{"title":"feat: A","body":"a","subs":[${sub(',"depends_on_issues":[5.0]')}]}]}`],
  ]
  for (const [name, spec] of cases) {
    const ctx = setup()
    try {
      JSON.parse(spec)
      const r = run(ctx, { spec })
      if (JQ_KEEPS_LITERAL) {
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
        assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
      } else {
        // 表記を保たない jq（1.6 以前）では整数として通る。本文の依存行と状態ファイルのキーに小数表記が出ないこと
        assert.equal(r.status, 0, `${name}: ${r.stderr}`)
        for (const i of Object.values(db(ctx).issues)) {
          for (const l of i.body.split('\n').filter((x) => x.startsWith('- #'))) assert.match(l, /^- #[1-9][0-9]*$/, `${name}: ${l}`)
        }
      }
    } finally { cleanup(ctx) }
  }
  // 対照: 同じ位置の整数表記は通り、本文には - #N だけが出る
  const ctx = setup(withIssues(newDb(), [5, 7]))
  try {
    const r = run(ctx, { spec: `{${P},"children":[{"title":"feat: A","body":"a"},{"title":"feat: B","body":"b","depends_on":["c0"],"depends_on_issues":[5],"subs":[${sub(',"depends_on":["c1.s0"],"depends_on_issues":[7]')}]}]}` })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(bodyOf(byTitle(d, 'feat: B')), `b\n\n## 前提\n\n- #5\n- #${byTitle(d, 'feat: A').number}\n`)
    assert.equal(bodyOf(byTitle(d, 'feat: s1')), `s\n\n## 前提\n\n- #7\n- #${byTitle(d, 'feat: s0').number}\n`)
  } finally { cleanup(ctx) }
})

test('(e2) 対照: 閉じたフェンス・見出しでない前提・空の owner は受け付ける', () => {
  const ctx = setup()
  try {
    const spec = LEAF_SPEC()
    spec.children[0].body = '```\n## 前提\n```\n\n## 前提条件\n\n本文の 前提 は見出しでない。\n'
    spec.children[1].owner = ''
    spec.children[1].subs = []
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
  } finally { cleanup(ctx) }
})

test('(e3) JSON でない・値が 2 つの spec、--milestone と spec の食い違いは gh を呼ばずに exit 1', () => {
  const cases = [
    ['{"children": [', undefined],
    [`${JSON.stringify(LEAF_SPEC())}\n{}`, undefined],
    [LEAF_SPEC(), ['--milestone', 'v9']],
  ]
  for (const [spec, extra] of cases) {
    const ctx = setup()
    try {
      const args = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state, ...(extra ?? [])]
      const r = run(ctx, { spec, args })
      assert.equal(r.status, 1, r.stderr)
      assert.deepEqual(ghCalls(ctx), [])
    } finally { cleanup(ctx) }
  }
})

// ---- 途中の失敗: 非ゼロで止まり、作りかけはルートから辿れない ----

// exit 3 で止まった後、ルートから届く issue を 1 件ずつ見て、sub を持つ子（親 A）は spec の sub が揃っていることを確かめる。
// reusedPhase を渡さなければ新設 Phase 親がルートへ紐付いていないことを、渡せばその親がルートから届くことを確かめる。
// 戻り値は見た件数（visited）と、そのうち親 A を検査した件数（checkedA）。ループが空回りしていないかを呼び出し側で確かめる
function assertStoppedUnreachable(ctx, r, { reusedPhase } = {}) {
  assert.equal(r.status, 3, r.stderr)
  const d = db(ctx)
  const reach = reachable(d)
  if (reusedPhase === undefined) {
    const phase = byTitle(d, PHASE.title)
    assert.ok(phase, '新設 Phase 親が作られていない')
    assert.ok(!reach.has(phase.number), '新設 Phase 親がルートへ紐付いた')
  } else {
    assert.ok(reach.has(reusedPhase), '前提: 再利用する Phase 親はルートから届く')
  }
  let visited = 0
  let checkedA = 0
  for (const n of reach) {
    visited++
    if (d.issues[n].title === 'feat: 親 A') {
      checkedA++
      assert.equal((d.links[n] || []).length, 2, 'sub の揃わない子がルートから届く')
    }
  }
  assert.ok(!r.stdout.includes('result=created'))
  return { visited, checkedA }
}

test('(f) sub の作成失敗・紐付け失敗・番号抽出失敗は exit 3 で止まり、新設 Phase 親はルートに紐付かない', () => {
  // 作成の通し番号: 1 phase, 2 親 A, 3 a1, 4 a2, 5 B / 紐付けの通し番号: 1 a1>A, 2 a2>A, 3 A>phase, 4 B>phase, 5 phase>root
  for (const fail of [{ createFrom: 4 }, { link: [2] }, { createNoUrl: [3] }, { link: [3] }]) {
    const ctx = setup(newDb({ fail }))
    try {
      const r = run(ctx, { spec: SUBS_SPEC() })
      // 新設 Phase 親がルートへ紐付かないので、ルートから届く issue は 1 件も無い
      assert.deepEqual(assertStoppedUnreachable(ctx, r), { visited: 0, checkedA: 0 }, JSON.stringify(fail))
      assert.deepEqual(r.leftovers, [], '一時ファイルが残っていない')
    } finally { cleanup(ctx) }
  }
  // 既存の Phase 親（ルートから届く）を再利用し、親 A が揃って紐付いた後に止める。ループが親 A を実際に検査する
  // 作成（全件を先に作る）: 1 親 A, 2 a1, 3 a2, 4 B / 紐付け: 1 a1>A, 2 a2>A, 3 A>phase, 4 B>phase
  {
    const ctx = setup({ ...treeWithPhases(5, 2), fail: { link: [4] } })
    try {
      const r = run(ctx, { spec: SUBS_SPEC() })
      const seen = assertStoppedUnreachable(ctx, r, { reusedPhase: 1002 })
      // ルート直下の既存 5 件 + 親 A + a1 + a2（B はどこにも紐付いていない）
      assert.deepEqual(seen, { visited: 8, checkedA: 1 }, 'link:[4]')
    } finally { cleanup(ctx) }
  }
  // 作成を全部終えてから紐付けるので、B の作成の失敗（記録されない）では紐付けが 1 件も行われない
  for (const fail of [{ createFrom: 4 }, { createNoUrl: [4] }]) {
    const ctx = setup({ ...treeWithPhases(5, 2), fail })
    try {
      const r = run(ctx, { spec: SUBS_SPEC() })
      assert.deepEqual(assertStoppedUnreachable(ctx, r, { reusedPhase: 1002 }), { visited: 5, checkedA: 0 }, JSON.stringify(fail))
      assert.equal(db(ctx).ops.filter((o) => o.op === 'link').length, 0, '作成が止まったら紐付けは 1 件も行わない')
    } finally { cleanup(ctx) }
  }
  // a2 の作成で止めると、親 A はまだ Phase 親に紐付いていない（届くのはルート直下の既存 5 件だけ）
  const ctx = setup({ ...treeWithPhases(5, 2), fail: { createFrom: 3 } })
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.deepEqual(assertStoppedUnreachable(ctx, r, { reusedPhase: 1002 }), { visited: 5, checkedA: 0 })
  } finally { cleanup(ctx) }
})

test('(f2) ルートに紐付いた既存の Phase 親を再利用するとき、sub が揃っていない子はルートから辿れない位置に留まる', () => {
  // Phase を作らずルートへの紐付けも無いので、通し番号は 作成: 1 親 A, 2 a1, 3 a2, 4 B / 紐付け: 1 a1>A, 2 a2>A, 3 A>phase, 4 B>phase
  for (const fail of [{ createFrom: 3 }, { link: [2] }, { createNoUrl: [2] }]) {
    const ctx = setup({ ...treeWithPhases(5, 2), fail })
    try {
      const r = run(ctx, { spec: SUBS_SPEC() })
      assert.equal(r.status, 3, `${JSON.stringify(fail)}: ${r.stderr}`)
      let d = db(ctx)
      const reach = reachable(d)
      assert.ok(reach.has(1002), '前提: 既存の Phase 親はルートから届く')
      const a = byTitle(d, 'feat: 親 A')
      assert.ok(a && !reach.has(a.number), `${JSON.stringify(fail)}: sub の揃わない子がルートから届く`)
      for (const t of ['chore: 人手 a1', 'feat: a2', 'feat: B']) {
        const i = byTitle(d, t)
        if (i) assert.ok(!reach.has(i.number), `${JSON.stringify(fail)}: ${t} がルートから届く`)
      }
      patchDb(ctx, (x) => { x.fail = {} })
      const again = run(ctx)
      assert.equal(again.status, 0, again.stderr)
      d = db(ctx)
      assert.deepEqual(d.links[1002], [a.number, byTitle(d, 'feat: B').number])
      assert.equal(d.links[a.number].length, 2)
    } finally { cleanup(ctx) }
  }
})

// ---- 起票マーカー（Issue #921） ----

const markerLine = (key, phase = 1) => `<!-- create-issue-tree:node root=${ROOT} phase=${phase} key=${key} -->`

for (const bash of BASHES) {
  test(`(mk1) 新設した Phase 親・child・sub の本文は 1 行目が正しい起票マーカーで 2 行目が空行 [${bash}]`, () => {
    const ctx = setup()
    try {
      const r = run(ctx, { spec: SUBS_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      const want = { [PHASE.title]: 'phase', 'feat: 親 A': 'c0', 'chore: 人手 a1': 'c0.s0', 'feat: a2': 'c0.s1', 'feat: B': 'c1' }
      for (const [title, key] of Object.entries(want)) {
        const lines = byTitle(d, title).body.split('\n')
        assert.equal(lines[0], markerLine(key), title)
        assert.equal(lines[1], '', `${title}: 2 行目が空行でない`)
        assert.ok(!/#[0-9]/.test(lines[0]) && !/前提|依存|depends|after/i.test(lines[0]), 'マーカー行に #N・依存の語が入っている')
      }
      // マーカーを付けても spec の本文は逐語で後ろに続き、依存の抽出は HTML コメントを数えない
      assert.equal(bodyOf(byTitle(d, 'feat: B')), `${node('feat: B').body}\n## 前提\n\n- #${byTitle(d, 'feat: 親 A').number}\n`)
      if (HAS_DD) for (const t of Object.keys(want)) assert.ok(!depsOf(byTitle(d, t).body).includes(ROOT), `${t}: マーカーの root が依存に数えられた`)
    } finally { cleanup(ctx) }
  })
}

test('(mk2) 再利用した既存の Phase 親の本文は変えず、再実行でも作成済みの issue の本文を変えない', () => {
  const ctx = setup({ ...treeWithPhases(5, 2) })
  try {
    const before = db(ctx).issues[1002].body
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    let d = db(ctx)
    assert.equal(d.issues[1002].body, before, '既存の Phase 親の本文が変わった')
    assert.ok(!(d.issues[1002].body ?? '').includes('create-issue-tree:node'), '既存の Phase 親にマーカーが付いた')
    assert.equal(byTitle(d, 'feat: 親 A').body.split('\n')[0], markerLine('c0'))
    const bodies = Object.fromEntries(Object.values(d.issues).map((i) => [i.number, i.body]))
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    d = db(ctx)
    for (const [n, b] of Object.entries(bodies)) assert.equal(d.issues[n].body, b, `#${n} の本文が再実行で変わった`)
  } finally { cleanup(ctx) }
})

test('(g) 同じ spec と状態ファイルで再実行すると作成済みを再利用し、二重に作らず二重に紐付けない', () => {
  // 失敗の注入は PATH の bash で全種、/bin/bash（3.2）では状態ファイルの再利用と紐付けの読み直しを通る 1 種だけ回す（実行時間を抑える）
  for (const bash of BASHES) {
    const fails = bash === BASH_IN_PATH ? [{ createFrom: 4 }, { link: [2] }, { link: [5] }] : [{ link: [2] }]
    for (const fail of fails) {
      const ctx = setup(newDb({ fail }))
      try {
        const first = run(ctx, { spec: SUBS_SPEC(), bash })
        assert.equal(first.status, 3, first.stderr)
        patchDb(ctx, (d) => { d.fail = {} })
        const before = db(ctx).ops.length
        const second = run(ctx, { bash })
        assert.equal(second.status, 0, second.stderr)
        const d = db(ctx)
        const titles = Object.values(d.issues).map((i) => i.title)
        assert.equal(titles.length, new Set(titles).size, `二重に作った: ${JSON.stringify(fail)}`)
        assert.equal(titles.length, 6)
        const links = d.ops.filter((o) => o.op === 'link').map((o) => `${o.parent}>${o.child}`)
        assert.equal(links.length, new Set(links).size, '二重に紐付けた')
        assert.equal(links.length, 5)
        assert.ok(d.ops.length > before)
        assert.ok(reachable(d).has(byTitle(d, 'feat: a2').number))
        // 3 回目は何も作らず何も紐付けない
        const n = d.ops.length
        const third = run(ctx, { bash })
        assert.equal(third.status, 0, third.stderr)
        assert.equal(db(ctx).ops.length, n, '完了後の再実行で書き込んだ')
        assert.equal(linkedPairs(db(ctx)), 5 + (fail.link ? 1 : 0), '紐付け済みの組を送り直した')
        assert.equal(third.lastLine, second.lastLine)
      } finally { cleanup(ctx) }
    }
  }
})

test('(h) 紐付けが失敗を返しても、読み直して紐付いていれば成功とみなして続ける', () => {
  const ctx = setup(newDb({ fail: { linkAfterSave: [1, 3] } }))
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(d.ops.filter((o) => o.op === 'link').length, 5)
    assert.match(r.stdout, /紐付けは失敗を返したが紐付いていることを確認/)
  } finally { cleanup(ctx) }
})

test('(i) 番号を取り出せなかった issue は、再実行が照合して記録し、二重に作らない', () => {
  const ctx = setup(newDb({ fail: { createNoUrl: [2] } }))
  try {
    const first = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3)
    assert.match(first.stderr, /番号を作成の応答から取り出せません/)
    patchDb(ctx, (d) => { d.fail = {} })
    const second = run(ctx)
    assert.equal(second.status, 0, second.stderr)
    const d = db(ctx)
    const as = Object.values(d.issues).filter((i) => i.title === 'feat: A')
    assert.equal(as.length, 1, '照合して記録し、二重に作らない')
    assert.ok(reachable(d).has(as[0].number), 'ルートから辿れる')
  } finally { cleanup(ctx) }
})

// ---- 状態ファイルと spec の食い違い ----

test('(j) 状態ファイルが spec・引数と食い違えば gh を呼ばずに exit 1。末尾への追加は新しい分だけ作る', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
    const cases = [
      ['子を減らす', (s) => { s.children.pop() }, null],
      ['sub を減らす', (s) => { s.children[0].subs.pop() }, null],
      ['作成済みの題名を変える', (s) => { s.children[1].title = 'feat: B2' }, null],
      ['作成済みの本文を変える', (s) => { s.children[0].subs[1].body = 'x' }, null],
      ['作成済みの依存を変える', (s) => { s.children[1].depends_on = [] }, null],
      ['並べ替える', (s) => { s.children.reverse(); s.children[0].depends_on = []; s.children[1].depends_on = [] }, null],
      ['Phase 親の題名を変える', (s) => { s.phase.title = 'feat(phase-1): 別名' }, null],
      ['別のルート', null, ['--root', '101']],
      ['別の Phase', null, ['--phase', '2']],
    ]
    for (const [name, mutate, argPatch] of cases) {
      const spec = SUBS_SPEC()
      if (mutate) mutate(spec)
      if (name === '別の Phase') spec.phase.title = 'feat(phase-2): x'
      writeFileSync(ctx.logPath, '')
      const args = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
      if (argPatch) args.splice(args.indexOf(argPatch[0]), 2, ...argPatch)
      const r = run(ctx, { spec, args })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    }
    const grown = SUBS_SPEC()
    grown.children.push(node('feat: C', { depends_on: ['c1'] }))
    const before = db(ctx)
    const r = run(ctx, { spec: grown })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(Object.keys(d.issues).length, Object.keys(before.issues).length + 1)
    assert.match(byTitle(d, 'feat: C').body, new RegExp(`## 前提\\n\\n- #${byTitle(d, 'feat: B').number}\\n$`))
    assert.match(r.lastLine, /children=3$/)

    // 手で記録した番号が小数表記（5.0）なら、本文に - #5.0 を出さないよう解析できない行として止める
    const good = readFileSync(ctx.state, 'utf8')
    const d3 = good.replace(/("key":"c2","number":)(\d+)/, '$1$2.0')
    assert.notEqual(d3, good, '前提: c2 の行がある')
    writeFileSync(ctx.state, d3)
    writeFileSync(ctx.logPath, '')
    const decimal = run(ctx, { spec: grown })
    if (JQ_KEEPS_LITERAL) {
      assert.equal(decimal.status, 1, decimal.stderr)
      assert.match(decimal.stderr, /解析できない行/)
      assert.deepEqual(ghCalls(ctx), [])
    } else {
      // 表記を保たない jq では整数として読まれ、完了済みなので何も書かない
      assert.equal(decimal.status, 0, decimal.stderr)
      assert.ok(!ghCalls(ctx).some((a) => a[0] === 'issue' || a.includes('POST')), '書き込みを呼んだ')
    }

    writeFileSync(ctx.state, good + '{"key":"c0","number":')
    writeFileSync(ctx.logPath, '')
    const broken = run(ctx, { spec: grown })
    assert.equal(broken.status, 1)
    assert.deepEqual(ghCalls(ctx), [])
  } finally { cleanup(ctx) }
})

test('(j2) 作成済みの子の sub の有無・件数を変えた再実行は gh を呼ばずに exit 1。変えなければ再実行できる', () => {
  // 葉で完走した子に sub を足すと、子は Phase 親に紐付いたまま sub が揃わない状態でルートから辿れてしまう
  const leaf = () => ({ phase: { ...PHASE }, children: [node('feat: 親 A'), node('feat: B')] })
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: leaf() }).status, 0)
    const grown = leaf()
    grown.children[0].subs = [node('feat: a1'), node('feat: a2')]
    writeFileSync(ctx.logPath, '')
    const r = run(ctx, { spec: grown })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /c0.*sub/)
    assert.deepEqual(ghCalls(ctx), [], '葉 → sub あり: gh を呼んだ')
  } finally { cleanup(ctx) }

  // sub 2 件の子を作り、2 件目の sub の作成で止まった後に 3 件目を足す（作成の通し番号: 1 phase, 2 親 A, 3 a1, 4 a2）
  const ctx2 = setup(newDb({ fail: { createFrom: 4 } }))
  try {
    assert.equal(run(ctx2, { spec: SUBS_SPEC() }).status, 3)
    patchDb(ctx2, (d) => { d.fail = {} })
    const more = SUBS_SPEC()
    more.children[0].subs.push(node('feat: a3'))
    writeFileSync(ctx2.logPath, '')
    const r = run(ctx2, { spec: more })
    assert.equal(r.status, 1, r.stderr)
    assert.deepEqual(ghCalls(ctx2), [], '2 件 → 3 件: gh を呼んだ')
    // 対照: spec を変えなければ再実行で完走する
    const again = run(ctx2, { spec: SUBS_SPEC() })
    assert.equal(again.status, 0, again.stderr)
    const d = db(ctx2)
    assert.equal(d.links[byTitle(d, 'feat: 親 A').number].length, 2)
  } finally { cleanup(ctx2) }
})

test('(j3) 状態ファイルに記録した milestone と今回の milestone が違えば gh を呼ばずに exit 1', () => {
  // [1 回目の spec の milestone, 2 回目の spec の milestone, 2 回目の --milestone]
  const cases = [['v1', 'v2', undefined], [undefined, 'v1', undefined], ['v1', undefined, undefined], ['v1', 'v1', 'v1'], ['v1', undefined, 'v2']]
  for (const [first, second, arg] of cases) {
    const name = `${first ?? '(なし)'} → ${second ?? '(なし)'}${arg ? ` --milestone ${arg}` : ''}`
    const ctx = setup(newDb({ fail: { createFrom: 3 } }))
    try {
      const s1 = LEAF_SPEC()
      if (first === undefined) delete s1.milestone; else s1.milestone = first
      assert.equal(run(ctx, { spec: s1 }).status, 3, name)
      patchDb(ctx, (d) => { d.fail = {} })
      const s2 = LEAF_SPEC()
      if (second === undefined) delete s2.milestone; else s2.milestone = second
      const args = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state, ...(arg ? ['--milestone', arg] : [])]
      writeFileSync(ctx.logPath, '')
      const r = run(ctx, { spec: s2, args })
      const same = (arg ?? second ?? '') === (first ?? '')
      if (same) {
        assert.equal(r.status, 0, `${name}: ${r.stderr}`)
        assert.ok(Object.values(db(ctx).issues).filter((i) => i.number !== ROOT).every((i) => i.milestone === (first ?? null)), `${name}: milestone が混在`)
      } else {
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.match(r.stderr, /milestone/, name)
        assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      }
    } finally { cleanup(ctx) }
  }
})

// ---- 既存の Phase 親の再利用 ----

function treeWithPhases(count, phaseAt) {
  const d = newDb({ labels: ['phase:1'] })
  const kids = []
  for (let i = 0; i < count; i++) {
    const n = 1000 + i
    let title = `feat: 既存 ${i}`
    let labels = ['phase:1']
    let state = 'open'
    if (i === 3) title = 'feat(phase-1): closed の親'
    if (i === 3) state = 'closed'
    if (i === 4) { title = 'feat(phase-1): ラベル無し'; labels = [] }
    if (i === phaseAt) title = 'feat(phase-1): 既存の Phase 1'
    d.issues[n] = { number: n, title, body: '', labels, milestone: null, state }
    kids.push(n)
  }
  d.links[ROOT] = kids
  return d
}

test('(k) ルート直下の 100 件超を全ページ読み、open・題名規約・phase ラベルの揃う既存の Phase 親を再利用する', () => {
  for (const bash of BASHES) {
    const ctx = setup(treeWithPhases(150, 120))
    try {
      const spec = LEAF_SPEC()
      const r = run(ctx, { spec, bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      assert.ok(!byTitle(d, PHASE.title), 'spec の phase で新設した')
      assert.equal(r.lastLine, `result=created root=${ROOT} phase=1 phase_number=1120 children=2`)
      assert.deepEqual(d.links[1120], [byTitle(d, 'feat: A').number, byTitle(d, 'feat: B').number])
      assert.equal(d.issues[1120].milestone, 'v2.0', '再利用する Phase 親の milestone を揃える')
      assert.equal(d.ops.filter((o) => o.op === 'link' && o.parent === ROOT).length, 0, 'ルートへ二重に紐付けた')
      assert.match(r.stdout, /既存の Phase 親を再利用: #1120/)
    } finally { cleanup(ctx) }
  }
})

test('(k2) --phase-number で明示した Phase 親を使う。ルート直下の open でなければ書き込まずに exit 1', () => {
  const ctx = setup(treeWithPhases(10, 7))
  try {
    const base = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
    const ng = run(ctx, { spec: LEAF_SPEC(), args: [...base, '--phase-number', '1003'] })
    assert.equal(ng.status, 1, ng.stderr)
    assert.deepEqual(writes(ctx), [], '読み取り以外を呼んだ')
    assert.equal(db(ctx).ops.length, 0)
    const ok = run(ctx, { args: [...base, '--phase-number', '1005'] })
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.lastLine, /phase_number=1005 /)
  } finally { cleanup(ctx) }
})

test('(k4) 再利用する Phase 親に別の milestone が付いていれば上書きせず、子には spec の milestone を付ける', () => {
  const d0 = treeWithPhases(5, 2)
  d0.issues[1002].milestone = 'v1.0'
  const ctx = setup(d0)
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(d.issues[1002].milestone, 'v1.0', '既存の milestone を上書きした')
    assert.equal(d.ops.filter((o) => o.op === 'edit').length, 0)
    assert.equal(byTitle(d, 'feat: A').milestone, 'v2.0')
    assert.match(r.stdout, /別の milestone が付いているので変えない/)
    // 同じ値なら何もしない
    const d1 = treeWithPhases(5, 2)
    d1.issues[1002].milestone = 'v2.0'
    const ctx2 = setup(d1)
    try {
      assert.equal(run(ctx2, { spec: LEAF_SPEC() }).status, 0)
      assert.equal(db(ctx2).ops.filter((o) => o.op === 'edit').length, 0)
    } finally { cleanup(ctx2) }
  } finally { cleanup(ctx) }
})

test('(k3) Phase 親が無く spec に phase も無ければ書き込まずに exit 1', () => {
  const ctx = setup()
  try {
    const spec = LEAF_SPEC()
    delete spec.phase
    const r = run(ctx, { spec })
    assert.equal(r.status, 1, r.stderr)
    assert.equal(db(ctx).ops.length, 0)
    assert.ok(!ghCalls(ctx).some((a) => a[0] === 'label' || a[0] === 'issue'))
  } finally { cleanup(ctx) }
})

// ---- ラベル ----

test('(l) owner ラベルを確保できなければ issue を 1 件も作らずに exit 3。既存のラベルは確保済みとみなす', () => {
  const ctx = setup(newDb({ fail: { labelCreate: ['owner:human'] } }))
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.equal(db(ctx).ops.length, 0)
    assert.ok(!ghCalls(ctx).some((a) => a[0] === 'issue'))
  } finally { cleanup(ctx) }
  const ctx2 = setup(newDb({ labels: ['phase:1', 'Owner:Human'] }))
  try {
    const r = run(ctx2, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
  } finally { cleanup(ctx2) }
})

test('(l2) owner を使わない spec では owner ラベルを作らない', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    assert.deepEqual(db(ctx).labels, ['phase:1'])
  } finally { cleanup(ctx) }
})

// ---- 一時ファイル ----

test('(l3) 一時ファイルは TMPDIR に作られ、残存検査は trap を外した変異で失敗する', () => {
  // macOS の mktemp は引数無しだと TMPDIR を無視して /var/folders に作るため、雛形で場所を明示していないと
  // 他のテストの「TMPDIR に残っていない」は常に通ってしまう。trap を外した複製で、残存を実際に検出できることを確かめる
  const src = readFileSync(SCRIPT, 'utf8')
  const trapLine = 'trap cleanup EXIT\n'
  assert.ok(src.includes(trapLine), 'trap の行が見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace(trapLine, ''))
    for (const [script, label] of [[SCRIPT, '実物'], [mutant, 'trap を外した変異']]) {
      for (const [name, spec, code] of [['成功', LEAF_SPEC(), 0], ['不正な spec', { children: [] }, 1]]) {
        const ctx = setup()
        try {
          const r = run(ctx, { spec, script })
          assert.equal(r.status, code, `${label} ${name}: ${r.stderr}`)
          if (script === SCRIPT) assert.deepEqual(r.leftovers, [], `${label} ${name}: 一時ファイルが残った`)
          // spec の写し・要求・応答・照合の走査の応答の 4 つ
          else assert.equal(r.leftovers.length, 4, `${label} ${name}: TMPDIR に一時ファイルが作られていない（${r.leftovers}）`)
        } finally { cleanup(ctx) }
      }
    }
  } finally { rmSync(mdir, { recursive: true, force: true }) }
})

// ---- 引数と前提 ----

test('(m) 引数の不正は gh を呼ばずに exit 1、gh が無ければ exit 2', () => {
  const ctx = setup()
  try {
    writeFileSync(ctx.spec, JSON.stringify(LEAF_SPEC()))
    const ok = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
    const bad = [
      ['--root', '0', '--phase', '1', '--spec', ctx.spec, '--state', ctx.state],
      ['--root', '1;id', '--phase', '1', '--spec', ctx.spec, '--state', ctx.state],
      ['--root', String(ROOT), '--phase', 'x', '--spec', ctx.spec, '--state', ctx.state],
      ['--root', String(ROOT), '--phase', '1', '--spec', join(ctx.dir, 'none.json'), '--state', ctx.state],
      ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec],
      ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', join(ctx.dir, 'no-dir', 's.jsonl')],
      ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.spec],
      [...ok, '--phase-number', 'abc'],
      [...ok, '--extra'],
    ]
    for (const args of bad) {
      const r = run(ctx, { args })
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`)
      assert.deepEqual(ghCalls(ctx), [], args.join(' '))
    }
    // gh の無い PATH（jq と基本コマンドだけを置く）
    const nogh = join(ctx.dir, 'nogh')
    mkdirSync(nogh)
    for (const c of ['jq', 'dirname', 'mktemp', 'rm', 'sed', 'grep', 'tail', 'tr']) {
      const w = spawnSync('bash', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim()
      if (w) symlinkSync(w, join(nogh, c))
    }
    const r = run(ctx, { args: ok, path: nogh })
    assert.equal(r.status, 2, r.stderr)
  } finally { cleanup(ctx) }
})

// ---- SKILL.md の静的検査と呼び出しフェンス ----

function stepSection(md, n) {
  const start = md.indexOf(`### Step ${n}:`)
  const end = md.indexOf(`### Step ${n + 1}:`)
  assert.ok(start >= 0 && end > start, `Step ${n} が見つからない`)
  return md.slice(start, end)
}

test('(n) SKILL.md の Step 4・Step 5 に題名・本文をシェルへ埋め込む形が残っていない', () => {
  const md = readSkillDoc(SKILL_MD)
  const s45 = stepSection(md, 4) + stepSection(md, 5)
  assert.ok(!s45.includes('gh issue create'), 'gh issue create を直接呼んでいる')
  assert.ok(!/<<-?\s*'?EOF/.test(s45), 'heredoc が残っている')
  assert.ok(!/--title "|--body "/.test(s45), '--title / --body の二重引用符が残っている')
  // Step 4 は作業ディレクトリを作るフェンスだけ（(x3)）、Step 5 は呼び出しのフェンスだけ
  const bash = [...s45.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(bash.length, 2, 'Step 4・Step 5 の bash フェンスは作業ディレクトリと呼び出しの 2 つだけ')
  assert.ok(bash[0].includes('mktemp -d') && !bash[0].includes('create-phase-issues.sh'))
  assert.ok(bash[1].includes('create-phase-issues.sh'))
  for (const b of bash) assert.ok(!/="</.test(b), 'プレースホルダを二重引用符で書いている')
  // spec の例は実際にスクリプトの検証を通る
  const json = [...stepSection(md, 4).matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(json.length, 1)
  const ctx = setup(withIssues(newDb(), [123]))
  try {
    writeFileSync(ctx.spec, json[0])
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.deepEqual(byTitle(d, 'feat: 認証 API を実装する').labels, ['phase:1'])
    assert.deepEqual(byTitle(d, 'chore: 本番環境の API キーを発行して登録する').labels, ['phase:1', 'owner:human'])
    // 例の depends_on: ["c1"] と depends_on_issues: [123] は、番号の昇順（#123 が先）で本文の末尾に出る
    const api = byTitle(d, 'feat: 認証 API を実装する').number
    assert.ok(api > 123, '前提: 採番')
    assert.ok(byTitle(d, 'docs: 認証の使い方を書く').body.endsWith(`\n## 前提\n\n- #123\n- #${api}\n`))
    // 人手の API キー登録（"c0"）への依存は、実装を行う sub が自身の depends_on で持つ（親に付けた依存は子へ継承されない）
    const key = byTitle(d, 'chore: 本番環境の API キーを発行して登録する').number
    assert.ok(!byTitle(d, 'feat: 認証 API を実装する').body.includes('## 前提'), 'sub を持つ親に依存を書いている')
    assert.ok(byTitle(d, 'feat: トークン検証を実装する').body.endsWith(`\n## 前提\n\n- #${key}\n`))
    const token = byTitle(d, 'feat: トークン検証を実装する').number
    assert.ok(byTitle(d, 'feat: ログイン API を実装する').body.endsWith(`\n## 前提\n\n- #${key}\n- #${token}\n`))
    // 例の反映（人の作業 "c0" に依存する sub）の本文の雛形の節は、implement-issue-tree の依存抽出に読まれない
    if (existsSync(DECLARED_DEPS)) {
      assert.deepEqual(depsOf(byTitle(d, 'feat: トークン検証を実装する').body), [key])
      assert.deepEqual(depsOf(byTitle(d, 'feat: ログイン API を実装する').body), [key, token])
    }
  } finally { cleanup(ctx) }
})

function invokeFence() {
  const md = readSkillDoc(SKILL_MD)
  return [...stepSection(md, 5).matchAll(/```bash\n([\s\S]*?)```/g)][0][1]
}

function runFence(values, layout, stubExit = '0') {
  const dir = mkdtempSync(join(tmpdir(), 'cpi-inv-'))
  try {
    // スキルは作業ディレクトリ（dir/work）の外に置く。layout は SKILL_DIR の配置の違い（null はスクリプトの無いスキル）
    const work = join(dir, 'work')
    mkdirSync(work)
    const skillDir = makeSkillDir(join(dir, layout ?? 'skills'), layout ? { 'create-phase-issues.sh': '#!/usr/bin/env bash\necho "ARGS $*"\nexit "${STUB_EXIT:-0}"\n' } : {})
    let src = fillSkillDir(invokeFence(), skillDir)
    for (const [name, v] of Object.entries(values)) {
      const re = new RegExp(`^${name}='<[^'\n]*>'$`, 'm')
      assert.match(src, re, `${name} のプレースホルダ`)
      src = src.replace(re, `${name}='${v}'`)
    }
    assert.ok(!/='</.test(src), '置き換え忘れのプレースホルダ')
    return spawnSync('bash', ['-c', src], { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: dir, STUB_EXIT: stubExit } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const VALUES = { ROOT_NUMBER: '100', PHASE: '2', SPEC_FILE: '/tmp/cit-100-phase-2.spec.json', STATE_FILE: '/tmp/cit-100-phase-2.state.jsonl', PHASE_NUMBER_ARG: '', REPO: 'github.com/o/r' }

test('(o) 呼び出しフェンスは SKILL_DIR の配置（3 通り）を問わず引数を渡し、終了コードを伝播し、不正な値では起動しない', () => {
  for (const layout of ['skills', '.agents/skills', '.claude/skills']) {
    const r = runFence(VALUES, layout)
    assert.equal(r.status, 0, `${layout}: ${r.stderr}`)
    assert.match(r.stdout, /^ARGS --root 100 --phase 2 --spec \/tmp\/cit-100-phase-2\.spec\.json --state \/tmp\/cit-100-phase-2\.state\.jsonl --repo github\.com\/o\/r$/m)
  }
  const withPhase = runFence({ ...VALUES, PHASE_NUMBER_ARG: '205' }, 'skills')
  assert.match(withPhase.stdout, /--phase-number 205$/m)
  assert.equal(runFence(VALUES, 'skills', '3').status, 3)
  assert.equal(runFence(VALUES, null).status, 1)
  for (const [k, v] of [['ROOT_NUMBER', '1 2'], ['ROOT_NUMBER', ''], ['PHASE', 'x'], ['PHASE', '01'], ['PHASE', '0'], ['SPEC_FILE', '/tmp/a b.json'], ['STATE_FILE', '/tmp/$x'], ['PHASE_NUMBER_ARG', '0'], ['REPO', 'o/r'], ['REPO', 'github.com/o/r;id']]) {
    const r = runFence({ ...VALUES, [k]: v }, 'skills')
    assert.notEqual(r.status, 0, `${k}=${v}`)
    assert.ok(!r.stdout.includes('ARGS'), `${k}=${v} で起動した`)
  }
})

// ---- 型: キーがある場合は配列だけを受け付ける（`// []` で false・null を空配列にしない）----

test('(r) depends_on・depends_on_issues・subs の null・false・0・""・{} は gh を呼ばずに exit 1', () => {
  const where = [
    ['child', 'subs', (s, v) => { s.children[1].subs = v }],
    ['child', 'depends_on', (s, v) => { s.children[1].depends_on = v }],
    ['child', 'depends_on_issues', (s, v) => { s.children[1].depends_on_issues = v }],
    ['sub', 'depends_on', (s, v) => { s.children[1].subs = [node('feat: s0'), node('feat: s1', { depends_on: v })] }],
    ['sub', 'depends_on_issues', (s, v) => { s.children[1].subs = [node('feat: s0', { depends_on_issues: v })] }],
  ]
  for (const [pos, key, put] of where) {
    for (const v of [null, false, 0, '', {}]) {
      const name = `${pos} の ${key}: ${JSON.stringify(v)}`
      const ctx = setup()
      try {
        const spec = LEAF_SPEC()
        put(spec, v)
        const r = run(ctx, { spec })
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.match(r.stderr, new RegExp(`${key}: 配列ではない`), name)
        assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      } finally { cleanup(ctx) }
    }
  }
  // 対照: 空配列は受け付ける
  const ctx = setup()
  try {
    const spec = LEAF_SPEC()
    spec.children[1] = node('feat: B', { depends_on: [], depends_on_issues: [], subs: [node('feat: s0', { depends_on: [], depends_on_issues: [] })] })
    assert.equal(run(ctx, { spec }).status, 0)
  } finally { cleanup(ctx) }
})

// ---- sub から先行する child への依存（depends_on に child のパス）----

const KEY_SPEC = () => ({
  phase: { ...PHASE },
  children: [
    node('chore: 鍵を登録する', { owner: 'owner:human' }),
    node('feat: 認証', { subs: [node('feat: 検証', { depends_on: ['c0'] }), node('feat: ログイン', { depends_on: ['c1.s0', 'c0'], depends_on_issues: [42] })] }),
  ],
})

test('(q) sub の depends_on に書いた先行する child は、その作成時の番号で ## 前提 に出る。親には依存を書かない', () => {
  for (const bash of BASHES) {
    const ctx = setup(withIssues(newDb(), [42]))
    try {
      const r = run(ctx, { spec: KEY_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      const key = byTitle(d, 'chore: 鍵を登録する').number
      const check = byTitle(d, 'feat: 検証').number
      assert.equal(bodyOf(byTitle(d, 'feat: 検証')), `${node('feat: 検証').body}\n## 前提\n\n- #${key}\n`)
      assert.equal(bodyOf(byTitle(d, 'feat: ログイン')), `${node('feat: ログイン').body}\n## 前提\n\n- #42\n- #${key}\n- #${check}\n`)
      assert.equal(bodyOf(byTitle(d, 'feat: 認証')), node('feat: 認証').body, '親に依存を足した')
      if (existsSync(DECLARED_DEPS)) {
        assert.deepEqual(depsOf(byTitle(d, 'feat: 検証').body), [key])
        assert.deepEqual(depsOf(byTitle(d, 'feat: ログイン').body), [42, key, check])
      }
    } finally { cleanup(ctx) }
  }
})

test('(q2) 廃止した depends_on_children（child・sub とも）は新しい書き方を示して gh を呼ばずに exit 1。作成済みの sub の依存を変えた再実行は止める', () => {
  for (const [name, mutate] of [
    ['child に depends_on_children', (s) => { s.children[1].depends_on_children = [0] }],
    ['sub に depends_on_children', (s) => { s.children[1].subs[0].depends_on_children = [0] }],
  ]) {
    const ctx = setup()
    try {
      const spec = KEY_SPEC()
      mutate(spec)
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /depends_on_children: 未知のキー（廃止。依存は depends_on に要素のパス/, name)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    } finally { cleanup(ctx) }
  }
  // 作成済みの sub の依存を変えた再実行は食い違いとして止める
  const ctx = setup(withIssues(newDb(), [42]))
  try {
    assert.equal(run(ctx, { spec: KEY_SPEC() }).status, 0)
    const changed = KEY_SPEC()
    changed.children[1].subs[0].depends_on = []
    writeFileSync(ctx.logPath, '')
    const r = run(ctx, { spec: changed })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /c1\.s0/)
    assert.deepEqual(ghCalls(ctx), [])
  } finally { cleanup(ctx) }
})

// ---- 本文から依存として読まれる表現（implement-issue-tree の抽出規則）----

// implement-issue-tree の titleTaskId（dev/implement-issue-tree/scripts/implement-issue-tree.src.js の TITLE_TASK_ID_RE）と同じ判定
const WS = '[ \\t\\n\\r\\f\\v\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]'
const TITLE_TASK_ID_RE = new RegExp(`^${WS}*(?:[a-z]+(?:\\([^()\\n]{0,64}\\))?!?:${WS}*)?[[【]?([A-Z][A-Z0-9]{0,19}(?:-[0-9]{1,6}){1,4})(?=$|${WS.slice(0, -1)}\\]】:：])`, 'u')
const taskId = (title) => TITLE_TASK_ID_RE.exec(title)?.[1] ?? ''

// implement-issue-tree の buildSiblingTaskTable / siblingTaskTableFor と同じ形の、number 1 件分の兄弟の表（無ければ空の表）
function siblingTable(d, number) {
  const parent = Object.keys(d.links).find((p) => d.links[p].includes(number))
  if (!parent) return { f: {}, n: {} }
  const ids = new Map()
  for (const k of d.links[parent]) {
    const id = taskId(d.issues[k].title)
    if (id) ids.set(id, ids.has(id) ? 0 : k)
  }
  const entries = [...ids].filter(([, n]) => n > 0)
  if (entries.length === 0) return { f: {}, n: {} }
  const m = /^([A-Z][A-Z0-9]*(?:-[0-9]+)+)-([0-9]+)$/.exec(taskId(d.issues[number].title))
  const step = m ? Number(m[2]) : 0
  const idMap = new Map(entries)
  const prevStep = String(step - 1)
  const padded = m ? idMap.get(`${m[1]}-${prevStep.padStart(m[2].length, '0')}`) ?? 0 : 0
  const prev = step >= 2 ? padded || (idMap.get(`${m[1]}-${prevStep}`) ?? 0) : 0
  return { f: { [parent]: entries }, n: { [String(number)]: [parent, prev === number ? 0 : prev] } }
}

// 実物の declared-deps.sh（--print-filter --table）で本文から抽出した依存
function depsWithTable(body, number, table) {
  const filter = spawnSync('bash', [DECLARED_DEPS, '--print-filter', '--table', JSON.stringify(table)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(filter.status, 0, filter.stderr)
  const r = spawnSync('jq', ['-c', filter.stdout], { input: JSON.stringify({ number, body }), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout).deps
}

const HAS_DD = existsSync(DECLARED_DEPS)

// 兄弟 T-1（#501）と自分 T-2（#502）の表。前の工程は T-1
const T_TABLE = { f: { [ROOT]: [['T-1', 501], ['T-2', 502]] }, n: { 502: [String(ROOT), 501] } }

const DEP_BODIES = [
  ['Depends on #5', '## 概要\n\nこの作業は Depends on #5 とする。\n'],
  ['blocked by: #5 #6', '## 概要\n\nblocked by: #5 #6\n'],
  ['見出し行の depends on', '## 概要 depends on #5\n\n本文。\n'],
  ['リスト項目の Blocked by', '## 概要\n\n- Blocked by #5\n'],
  ['兄弟のタスク ID の完了後', '## 概要\n\nT-1 の完了後に着手する。\n'],
  ['after タスク ID', '## 概要\n\nStart after T-1 is merged.\n'],
  ['タスク ID を前提', '## 概要\n\nT-1 を前提とする。\n'],
  ['前の工程（タスク ID）', '## 概要\n\n前の工程（T-1）の結果を使う。\n'],
  ['前の工程', '## 概要\n\n前の工程の成果物を使う。\n'],
  ['requires タスク ID', '## 概要\n\n- requires T-1\n'],
]

test('(p) 本文に依存として読まれる表現（Depends on #N・タスク ID の完了後・前の工程 等）があれば gh を呼ばずに exit 1', () => {
  for (const [name, body] of DEP_BODIES) {
    // 陽性の対照: 実物の抽出はこの本文から依存を拾う（拒否しなければ spec に無い依存が足される）
    if (HAS_DD) assert.notDeepEqual(depsWithTable(body, 502, T_TABLE), [], `${name}: 対照で依存が抽出されない`)
    for (const put of [(s) => { s.children[1].body = body }, (s) => { s.children[1].subs = [node('feat: s0', { body })] }, (s) => { s.phase.body = body }]) {
      const ctx = setup()
      try {
        const spec = LEAF_SPEC()
        put(spec)
        const r = run(ctx, { spec })
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.match(r.stderr, /依存として読まれる/, name)
        assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      } finally { cleanup(ctx) }
    }
  }
})

test('(p2) 受け付けた本文は、実物の抽出（兄弟の表つき）で spec の依存と同じ番号だけを返す', { skip: !HAS_DD && 'implement-issue-tree の declared-deps.sh が無い配置' }, () => {
  // 抽出されない形の対照（コード・引用・フェンス・否定・言及だけ・段落をまたぐコードスパン・参考の行）
  const spec = {
    phase: { ...PHASE },
    children: [
      { title: 'feat: T-1 準備', body: '## 概要\n\n`Depends on #5` はコード。\n\n> Depends on #5 は引用。\n\n~~~\nblocked by #6\n~~~\n\na <!-- x --> b\n\n<!-- Depends on #5 -->\n\n<!--\n## 前提\n- #7\n-->\n' },
      { title: 'feat: T-2 本体', body: '## 概要\n\nThis is not blocked by #5.\n\n#5 に触れるだけ。\n\n前置き `x\nDepends on #6` 後ろ。\n', depends_on: ['c0'] },
      {
        title: 'feat: T-3 仕上げ',
        body: '関連: T-1 の完了後に見直す。\n\n## 前提条件\n\n- #7\n',
        subs: [
          { title: 'feat: S-1 a', body: 'S-1 の説明。参考: S-2 の後\n' },
          { title: 'feat: S-2 b', body: 'API を実装する。\n', depends_on: ['c2.s0', 'c1'], depends_on_issues: [42] },
        ],
      },
    ],
  }
  const ctx = setup(withIssues(newDb(), [42]))
  try {
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    const n = (t) => byTitle(d, t).number
    const want = {
      [PHASE.title]: [],
      'feat: T-1 準備': [],
      'feat: T-2 本体': [n('feat: T-1 準備')],
      'feat: T-3 仕上げ': [],
      'feat: S-1 a': [],
      'feat: S-2 b': [42, n('feat: S-1 a'), n('feat: T-2 本体')].sort((a, b) => a - b),
    }
    for (const [title, deps] of Object.entries(want)) {
      const i = byTitle(d, title)
      const table = siblingTable(d, i.number)
      assert.deepEqual(depsWithTable(i.body, i.number, table), deps, `${title}: 本文由来の依存が spec と違う（表 ${JSON.stringify(table)}）`)
    }
    assert.ok(Object.keys(siblingTable(d, n('feat: T-2 本体')).f).length === 1, '前提: 兄弟の表が作られている')
  } finally { cleanup(ctx) }
})

// (p3) scanbody の写しと正本の差分検査。写しの jq 定義をスクリプトから切り出し、同じ本文を実物の declared-deps.sh の抽出と比べる。
// 規則を変える側（正本）か写しのどちらかだけを直すと、ここで落ちる（写しの更新漏れの再発防止）。
// コーパスはタスク ID の形と「前の工程」を含まないものに限る（写しは兄弟の表を ddme に固定しており、そこだけ正本と違う）
function scanbodyDefs() {
  const src = readFileSync(SCRIPT, 'utf8')
  const m = /IFS= read -r -d '' JQ_DEFS <<'JQ' \|\| true\n([\s\S]*?)\nJQ\n/.exec(src)
  assert.ok(m, 'JQ_DEFS を切り出せない')
  assert.match(m[1], /def scanbody:/, 'scanbody が無い')
  return m[1]
}
function copyScan(body) {
  const r = spawnSync('jq', ['-c', `${scanbodyDefs()}\n(.body | scanbody)`], { input: JSON.stringify({ body }), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}
const REAL_FILTER = HAS_DD ? spawnSync('bash', [DECLARED_DEPS, '--print-filter'], { encoding: 'utf8' }).stdout : ''
function realDeps(body) {
  const r = spawnSync('jq', ['-c', REAL_FILTER], { input: JSON.stringify({ number: 1, body }), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout).deps
}
const P3_CORPUS = [
  'Depends on #5', 'x\nDepends on #5\ny', 'blocked by: #5 #6', '## 前提\n\n- #7\n- #8\n', '## 前提\n<!-- 説明 -->\n- #5',
  'x\n<!-- Depends on #5 -->\ny', '<!--\n## 前提\n- #7\n-->', 'a <!-- x --> Depends on #5', 'Depends on #3 <!-- Depends on #4 -->',
  'a <!-- Depends on #5 --> b <!-- c --> Depends on #6', '<!--\nx\n--> Depends on #10', '## 前提\n<!--\n- #8\n-->\n- #9',
  '<!-- ``` -->\nDepends on #12', 'Depends on #3\r\n<!-- Depends on #4\r\n-->\r\n', '`<!--` Depends on #5 `-->`',
  '```\n<!--\n```\nDepends on #11', '~~~\n<!--\n~~~\nDepends on #11', '> <!--\nDepends on #2', '`example\n<!--\n`\n\nDepends on #5',
  '`a\n<!-- Depends on #7 -->\nb`\nDepends on #6', '`x\n<!-- c --> y` <!-- Depends on #9 -->\nDepends on #3',
  '<!-- `example --> <!-- Depends on #5 --> `', '<!-- ` --> <!-- Depends on #5 -->\nDepends on #3', 'text `\n- <!-- Depends on #5 --> example `',
  'text `\n## <!-- Depends on #5 --> example `', 'Depends on #1\n<!--\nDepends on #2\n## 前提\n- #3', 'Depends on #1 <!-- Depends on #2\nDepends on #3',
  'This is not blocked by #5.\n\n#5 に触れるだけ。', '`Depends on #5` はコード。\n\n> Depends on #5 は引用。\n', '関連: #5\n\n## 依存関係\n\n- #4 #6\n',
  '- [ ] #3\n- [x] #4\n', '## Dependencies\n\n1. #9\n2) #10\n', '```\nDepends on #5\n', '<!-- 閉じていない\nDepends on #5',
]
test('(p3) scanbody の写しは、正本の抽出（declared-deps.sh --print-filter）と同じ番号を返す', { skip: !HAS_DD && 'implement-issue-tree の declared-deps.sh が無い配置' }, () => {
  assert.ok(REAL_FILTER.length > 100, '正本のフィルタを取れない')
  for (const body of P3_CORPUS) assert.deepEqual(copyScan(body).deps, realDeps(body), `本文 ${JSON.stringify(body)} の抽出が正本と違う`)
})

test('(p3b) scanbody は .dep・.fence・.cmt を返す（コメントの中の見出し・フェンス記号は数えず、閉じていない <!-- は .cmt が真）', () => {
  const t = (body) => copyScan(body)
  assert.equal(t('## 前提\n- #3').dep, true)
  assert.equal(t('<!--\n## 前提\n-->').dep, false, 'コメントの中の見出しは .dep にならない')
  assert.equal(t('<!-- ``` -->\nx').fence, null, 'コメントの中のフェンス記号は .fence にならない')
  assert.equal(t('```\nx').fence, '```')
  assert.equal(t('x <!-- 閉じていない').cmt, true)
  assert.equal(t('x <!-- 閉じている -->').cmt, false)
  assert.equal(t('`<!--` x').cmt, false, 'コードの中の <!-- は開始にしない')
  assert.deepEqual(t('## 前提\n\n- #3\n<!-- Depends on #99 -->').deps, [3])
})

test('(p4) 本文の HTML コメントが閉じていない spec は gh を呼ばずに exit 1。閉じたコメントは受け付ける', () => {
  for (const [name, put] of [
    ['child', (s, b) => { s.children[1].body = b }],
    ['sub', (s, b) => { s.children[1].subs = [node('feat: s0', { body: b })] }],
    ['phase', (s, b) => { s.phase.body = b }],
  ]) {
    const ctx = setup()
    try {
      const spec = LEAF_SPEC()
      put(spec, '## 概要\n\n本文。<!-- 閉じていない\n')
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /HTML コメント（<!--）が閉じていない/, name)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    } finally { cleanup(ctx) }
    const ok = setup()
    try {
      const spec = LEAF_SPEC()
      put(spec, '## 概要\n\n本文。<!-- 閉じている -->\n\n<!--\nDepends on #5\n## 前提\n- #7\n-->\n')
      const r = run(ok, { spec })
      assert.equal(r.status, 0, `${name}（閉じたコメント）: ${r.stderr}`)
    } finally { cleanup(ok) }
  }
})

// ---- 同時実行の排他 ----

function runAsync(ctx, { spec, bash = BASH_IN_PATH, umask } = {}) {
  if (spec !== undefined) writeFileSync(ctx.spec, JSON.stringify(spec))
  const argv = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
  return new Promise((resolve) => {
    const c = spawn(bash, withUmask(bash, umask, [SCRIPT, ...argv]), { cwd: ctx.dir, stdio: ['ignore', 'pipe', 'pipe'], env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
    let stdout = ''
    let stderr = ''
    c.stdout.on('data', (b) => { stdout += b })
    c.stderr.on('data', (b) => { stderr += b })
    c.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

test('(s) 状態ファイルのロックが既にあれば gh を呼ばず状態ファイルも読まずに exit 1 で止まり、他人のロックは消さない', () => {
  for (const bash of BASHES) {
    const ctx = setup()
    try {
      const lock = `${ctx.state}.lock`
      mkdirSync(lock)
      const r = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /ロック/)
      assert.match(r.stderr, /別の実行中か、異常終了の残り/)
      assert.deepEqual(ghCalls(ctx), [])
      assert.ok(existsSync(lock), '他人のロックを消した')
      assert.ok(!existsSync(ctx.state), '状態ファイルを作った')
      // ロックを消せば実行できる。失敗（exit 3）・食い違い（exit 1）でも自分のロックは消す
      rmSync(lock, { recursive: true })
      patchDb(ctx, (d) => { d.fail = { createFrom: 2 } })
      assert.equal(run(ctx, { bash }).status, 3)
      assert.ok(!existsSync(lock), 'exit 3 でロックが残った')
      // 1 回目の作成（Phase 親）は済み、2 回目（c0）で失敗している。作成済みの Phase 親を書き換えて食い違わせる
      const other = LEAF_SPEC()
      other.phase.body = '別の本文'
      const r2 = run(ctx, { spec: other, bash })
      assert.equal(r2.status, 1, r2.stderr)
      assert.match(r2.stderr, /Phase 親 #\d+ の内容が spec の phase と違う/)
      assert.ok(!existsSync(lock), 'exit 1 でロックが残った')
    } finally { cleanup(ctx) }
  }
})

test('(s2) 同じ状態ファイルで並行に起動すると、後から来た方は exit 1 で止まり二重に作らない', async () => {
  const ctx = setup(newDb({ delayMs: 1500 }))
  try {
    const first = runAsync(ctx, { spec: LEAF_SPEC() })
    const lock = `${ctx.state}.lock`
    const until = Date.now() + 10000
    while (!existsSync(lock) && Date.now() < until) await new Promise((r) => setTimeout(r, 20))
    assert.ok(existsSync(lock), '1 本目がロックを取っていない')
    const second = run(ctx)
    assert.equal(second.status, 1, second.stderr)
    assert.match(second.stderr, /ロック/)
    const a = await first
    assert.equal(a.status, 0, a.stderr)
    assert.ok(!existsSync(lock), '1 本目がロックを消していない')
    const d = db(ctx)
    assert.equal(Object.keys(d.issues).length, 4, '二重に作った')
    assert.equal(ghCalls(ctx).filter((x) => x[0] === 'repo').length, 1, '2 本目が gh を呼んだ')
  } finally { cleanup(ctx) }
})

// ---- 対象リポジトリの確定と状態ファイルへの結び付け ----

test('(t) 対象リポジトリは開始時に 1 回だけ決め、全呼び出しへ明示する（GHES のホストでも）', () => {
  for (const bash of BASHES) {
    const ctx = setup(newDb({ repo: { host: 'ghe.example.com', slug: 'acme/app' } }))
    try {
      const r = run(ctx, { spec: SUBS_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      const calls = ghCalls(ctx)
      assert.equal(calls.filter((a) => a[0] === 'repo').length, 1)
      assert.deepEqual(calls[0].slice(0, 2), ['repo', 'view'], '最初の gh 呼び出しが repo view でない')
      assert.ok(calls.filter((a) => a[0] === 'api').every((a) => a.includes('--hostname') && a.includes('ghe.example.com')))
      assert.equal(JSON.parse(readFileSync(ctx.state, 'utf8').split('\n')[0]).repo, 'ghe.example.com/acme/app')
    } finally { cleanup(ctx) }
  }
  // Enterprise Managed Users の owner（login に _ を含む）も受け付ける
  const ctx = setup(newDb({ repo: { host: 'github.com', slug: 'dev_acme/app.x' } }))
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(readFileSync(ctx.state, 'utf8').split('\n')[0]).repo, 'github.com/dev_acme/app.x')
  } finally { cleanup(ctx) }
})

test('(t2) 状態ファイルのリポジトリと今回の対象が違えば書き込まずに exit 1。repo view の失敗・不正な応答は書き込まずに exit 3', () => {
  const ctx = setup(newDb({ fail: { createFrom: 3 } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    const before = readFileSync(ctx.state, 'utf8')
    for (const repo of [{ host: 'github.com', slug: 'o/other' }, { host: 'ghe.example.com', slug: 'o/r' }]) {
      patchDb(ctx, (d) => { d.fail = {}; d.repo = repo })
      writeFileSync(ctx.logPath, '')
      const r = run(ctx)
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /リポジトリ/)
      assert.deepEqual(writes(ctx), [], `${JSON.stringify(repo)}: 書き込んだ`)
      assert.equal(readFileSync(ctx.state, 'utf8'), before, '状態ファイルを変えた')
    }
    // 元のリポジトリへ戻せば再開できる
    patchDb(ctx, (d) => { delete d.repo })
    assert.equal(run(ctx).status, 0)
  } finally { cleanup(ctx) }

  const bad = [
    ['失敗', { fail: { repoView: true } }],
    ['slug に記号', { repoView: JSON.stringify({ nameWithOwner: 'o/r;id', url: 'https://github.com/o/r;id' }) }],
    ['url と slug の食い違い', { repoView: JSON.stringify({ nameWithOwner: 'o/r', url: 'https://github.com/x/y' }) }],
    ['https でない', { repoView: JSON.stringify({ nameWithOwner: 'o/r', url: 'http://github.com/o/r' }) }],
    ['ホストに空白', { repoView: JSON.stringify({ nameWithOwner: 'o/r', url: 'https://git hub.com/o/r' }) }],
    ['JSON でない', { repoView: 'not json' }],
  ]
  for (const [name, extra] of bad) {
    const c = setup(newDb(extra))
    try {
      const r = run(c, { spec: LEAF_SPEC() })
      assert.equal(r.status, 3, `${name}: ${r.stderr}`)
      assert.deepEqual(writes(c), [], `${name}: 書き込んだ`)
      assert.ok(!existsSync(c.state), `${name}: 状態ファイルを作った`)
    } finally { cleanup(c) }
  }
})

// ---- 再開時の Phase 親の再確認 ----

test('(u) 再開時、状態ファイルの Phase 親が閉じられた・ルートから外された場合は書き込まずに exit 1', () => {
  // 再利用した既存の Phase 親（#1002）。作成: 1 A, 2 B（2 で止める）
  const reused = [
    ['閉じられた', (d) => { d.issues[1002].state = 'closed' }],
    ['ルートから外された', (d) => { d.links[ROOT] = d.links[ROOT].filter((n) => n !== 1002) }],
  ]
  for (const [name, change] of reused) {
    for (const bash of BASHES) {
      const ctx = setup({ ...treeWithPhases(5, 2), fail: { createFrom: 2 } })
      try {
        assert.equal(run(ctx, { spec: LEAF_SPEC(), bash }).status, 3)
        patchDb(ctx, (d) => { d.fail = {}; change(d) })
        writeFileSync(ctx.logPath, '')
        const r = run(ctx, { bash })
        assert.equal(r.status, 1, `再利用した親が${name}: ${r.stderr}`)
        assert.match(r.stderr, /Phase 親 #1002/)
        assert.deepEqual(writes(ctx), [], `再利用した親が${name}: 書き込んだ`)
      } finally { cleanup(ctx) }
    }
  }
  // 新設した Phase 親。ルートへ紐付く前（作成: 1 phase, 2 A, 3 B の 3 で止める）と、完了後に閉じられた場合
  for (const [name, fail, code] of [['紐付け前', { createFrom: 3 }, 3], ['完了後', {}, 0]]) {
    const ctx = setup(newDb({ fail }))
    try {
      const first = run(ctx, { spec: LEAF_SPEC() })
      assert.equal(first.status, code, `${name}: 1 回目: ${first.stderr}`)
      const p = byTitle(db(ctx), PHASE.title).number
      patchDb(ctx, (d) => { d.fail = {}; d.issues[p].state = 'closed' })
      writeFileSync(ctx.logPath, '')
      const r = run(ctx)
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, new RegExp(`Phase 親 #${p}`))
      assert.deepEqual(writes(ctx), [], `${name}: 書き込んだ`)
      // 対照: open に戻せば再開できる
      patchDb(ctx, (d) => { d.issues[p].state = 'open' })
      assert.equal(run(ctx).status, 0, name)
    } finally { cleanup(ctx) }
  }
})

// ---- 依存の参照: spec 内の任意の先行要素（要素のパス "c<i>" / "c<i>.s<j>"）と既存 issue ----

// 参照先の土台: c0 は末端の child、c1 は sub（c1.s0・c1.s1）を持つ child
const refTitle = (key) => `feat: 要素 ${key}`
const REF_SPEC = () => ({
  phase: { ...PHASE },
  children: [
    node(refTitle('c0')),
    node(refTitle('c1'), { subs: [node(refTitle('c1.s0')), node(refTitle('c1.s1'))] }),
    node(refTitle('c2')),
    node(refTitle('c3'), { subs: [node(refTitle('c3.s0')), node(refTitle('c3.s1'))] }),
  ],
})
// spec の要素をパスで引く
function at(spec, key) {
  const m = /^c(\d+)(?:\.s(\d+))?$/.exec(key)
  const c = spec.children[Number(m[1])]
  return m[2] === undefined ? c : c.subs[Number(m[2])]
}
// spec の作成順のキー（phase → c0 → c0.s0 → … → c1 → …）
const creationOrder = (spec) => ['phase', ...spec.children.flatMap((c, i) => [`c${i}`, ...(c.subs || []).map((_, j) => `c${i}.s${j}`)])]

// 参照元 × 参照先の表。参照先は depends_on に書くパスか、既存 issue の番号（{ issue: n }）。'same' は参照元と同じ親の先行 sub。
// child の兄弟は child なので「同じ親の先行する sub」は sub の参照元にだけある（child の行は N/A）
const REF_TABLE = [
  ['末端の child', ['先行する末端の child', 'c0'], ['先行する sub を持つ child', 'c1'], ['先行する child の sub', 'c1.s0'], ['同じ親の先行する sub', null], ['既存の issue', { issue: 42 }]],
  ['sub を持つ child', ['先行する末端の child', 'c0'], ['先行する sub を持つ child', 'c1'], ['先行する child の sub', 'c1.s0'], ['同じ親の先行する sub', null], ['既存の issue', { issue: 42 }]],
  ['sub', ['先行する末端の child', 'c0'], ['先行する sub を持つ child', 'c1'], ['先行する child の sub', 'c1.s0'], ['同じ親の先行する sub', 'same'], ['既存の issue', { issue: 42 }]],
]

// 表の 1 マスに 1 つの参照元を割り当てた spec。参照元は土台（c0・c1）の後ろに、行ごとに並べる:
// 末端の child の行は 1 マス 1 child、sub を持つ child の行は 1 マス 1 child（依存の無い sub を 1 つ持つ）、
// sub の行は 1 つの child の sub（先頭の sub は 'same' の参照先で、2 つ目から 1 マス 1 sub）
function refTableSpec() {
  const spec = { phase: { ...PHASE }, children: [REF_SPEC().children[0], REF_SPEC().children[1]] }
  const cells = []
  for (const [fromName, ...cols] of REF_TABLE) {
    let host = null
    for (const [toName, to] of cols) {
      if (to === null) continue
      let key
      if (fromName === 'sub') {
        if (!host) {
          host = spec.children.length
          spec.children.push(node(refTitle(`c${host}`), { subs: [node(refTitle(`c${host}.s0`))] }))
        }
        key = `c${host}.s${spec.children[host].subs.length}`
        spec.children[host].subs.push(node(refTitle(key)))
      } else {
        key = `c${spec.children.length}`
        spec.children.push(node(refTitle(key), fromName === 'sub を持つ child' ? { subs: [node(refTitle(`${key}.s0`))] } : {}))
      }
      const ref = to === 'same' ? `c${host}.s0` : to
      if (typeof ref === 'string') at(spec, key).depends_on = [ref]
      else at(spec, key).depends_on_issues = [ref.issue]
      cells.push({ name: `${fromName}（${key}）→ ${toName}（${JSON.stringify(ref)}）`, from: key, ref })
    }
  }
  return { spec, cells }
}

test('(v) 依存の表: 参照元（末端の child・sub を持つ child・sub）× 参照先（先行 child・先行 child の sub・同じ親の先行 sub・既存 issue）の全マスが、1 回の実行でも再開でも採番済みの番号に解決される', () => {
  const { spec, cells } = refTableSpec()
  assert.equal(cells.length, 13, '表のマスの数（N/A の 2 マスを除く）')
  const order = creationOrder(spec)
  const want = (d, c) => (typeof c.ref === 'string' ? byTitle(d, refTitle(c.ref)).number : c.ref.issue)
  const expectCell = (d, c, how) => {
    assert.equal(bodyOf(byTitle(d, refTitle(c.from))), `${node(refTitle(c.from)).body}\n## 前提\n\n- #${want(d, c)}\n`, `${how}: ${c.name}`)
    // 実物の抽出との突き合わせは 1 回の実行だけで行う（再開でも本文は同じ形なので、本文の一致で足りる）
    if (HAS_DD && how === '1 回の実行') assert.deepEqual(depsOf(byTitle(d, refTitle(c.from)).body), [want(d, c)], `${how}: ${c.name}: 実物の抽出`)
  }
  const noOtherDeps = (d) => {
    const from = new Set(cells.map((c) => c.from))
    for (const k of order.slice(1)) if (!from.has(k)) assert.ok(!byTitle(d, refTitle(k)).body.includes('## 前提'), `${k} に依存が付いた`)
  }
  // 1 回の実行
  const ctx = setup(withIssues(newDb(), [42]))
  try {
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    for (const c of cells) expectCell(d, c, '1 回の実行')
    noOtherDeps(d)
  } finally { cleanup(ctx) }
  // 再開: 参照元の作成で止め、参照先を 1 回目で記録させてから、2 回目は状態ファイルから番号を復元する。
  // 止める位置は、最初の参照元（child の行）と、sub の行の最初の参照元（同じ親の先行 sub が記録された後）の 2 つ
  const covered = new Set()
  const firstSubRow = cells.find((c) => c.from.includes('.s')).from
  for (const stopAt of [cells[0].from, firstSubRow]) {
    const k = order.indexOf(stopAt) + 1
    // 同じバッチの後ろの alias は続けて作られるので、k 件目以降をすべて失敗させて「k 件目の手前までが記録された」状態を作る
    const ctx2 = setup(withIssues(newDb({ fail: { createFrom: k } }), [42]))
    try {
      const first = run(ctx2, { spec })
      assert.equal(first.status, 3, `${stopAt}: ${first.stderr}`)
      const rec = new Set(readFileSync(ctx2.state, 'utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l).key))
      patchDb(ctx2, (d) => { d.fail = {} })
      const second = run(ctx2)
      assert.equal(second.status, 0, `${stopAt}: ${second.stderr}`)
      const d = db(ctx2)
      for (const c of cells) {
        expectCell(d, c, `${stopAt} で止めて再開`)
        // 参照元は 2 回目に作られ、参照先は 1 回目に記録された（既存 issue は記録が要らない）マスを、再開で解決したとみなす
        if (!rec.has(c.from) && (typeof c.ref !== 'string' || rec.has(c.ref))) covered.add(c.name)
      }
      const titles = Object.values(d.issues).map((i) => i.title)
      assert.equal(titles.length, new Set(titles).size, `${stopAt}: 二重に作った`)
    } finally { cleanup(ctx2) }
  }
  assert.deepEqual(cells.filter((c) => !covered.has(c.name)).map((c) => c.name), [], '再開の経路で解決を確かめていないマス')
})

test('(v2) 依存の参照が作成順で先に作られない要素・祖先・範囲外・形式違いなら gh を呼ばずに exit 1', () => {
  const cases = [
    ['child の自己参照', 'c2', 'c2'],
    ['sub の自己参照', 'c3.s1', 'c3.s1'],
    ['後続の child', 'c2', 'c3'],
    ['後続の child の sub', 'c2', 'c3.s0'],
    ['同じ親の後続の sub', 'c3.s0', 'c3.s1'],
    ['child から自分の sub（子孫）', 'c3', 'c3.s0'],
    ['sub から自分の親 child（祖先）', 'c3.s1', 'c3'],
    ['範囲外の child', 'c2', 'c9'],
    ['範囲外の sub', 'c3.s0', 'c1.s5'],
    ['sub を持たない child の sub', 'c2', 'c0.s0'],
    ['Phase 親', 'c2', 'phase'],
    ['先頭 0 の添字', 'c2', 'c01'],
    ['sub の先頭 0', 'c3.s1', 'c1.s01'],
    ['sub の添字が無い', 'c2', 'c0.s'],
    ['大文字', 'c2', 'C0'],
    ['前後の空白', 'c2', ' c0'],
    ['空文字', 'c2', ''],
    ['旧形式の整数の添字', 'c2', 0],
    ['null', 'c2', null],
  ]
  for (const [name, from, to] of cases) {
    const ctx = setup()
    try {
      const spec = REF_SPEC()
      at(spec, from).depends_on = [to]
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /depends_on/, name)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
    } finally { cleanup(ctx) }
  }
  // 参照先そのものが不正でも jq を止めず、参照先と参照元の両方を一覧に出して gh を呼ばない
  for (const [name, bad] of [
    ['参照先の child が文字列', 'x'],
    ['参照先の subs が false', { title: 'feat: A', body: 'a', subs: false }],
    ['参照先の subs が true', { title: 'feat: A', body: 'a', subs: true }],
    ['参照先の subs が数', { title: 'feat: A', body: 'a', subs: 3 }],
  ]) {
    const ctx = setup()
    try {
      const spec = REF_SPEC()
      spec.children[0] = bad
      spec.children[2].depends_on = ['c0.s0']
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /spec が不正です（上の一覧）/, `${name}: 一覧が出ていない（jq の異常終了）`)
      assert.match(r.stderr, /children\[0\]/, `${name}: 参照先の不正が出ていない`)
      assert.match(r.stderr, /children\[2\]\.depends_on: "c0\.s0" は spec に無い要素/, `${name}: 参照元の不正が出ていない`)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    } finally { cleanup(ctx) }
  }
  // 旧形式（整数の添字・depends_on_children）は新しい書き方を示して拒否する
  for (const [name, mutate] of [
    ['整数の添字', (s) => { s.children[2].depends_on = [0] }],
    ['depends_on_children', (s) => { s.children[3].subs[0].depends_on_children = [0] }],
  ]) {
    const ctx = setup()
    try {
      const spec = REF_SPEC()
      mutate(spec)
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /"c<i>"/, `${name}: 新しい書き方を示していない`)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    } finally { cleanup(ctx) }
  }
})

// ---- ルートの確認: open で PR ではない issue ----

test('(w) ルートが closed・PR・読めないなら、書き込みを 1 回もせずに止める（再開時も）', () => {
  for (const [name, change, code] of [
    ['closed', (d) => { d.issues[ROOT].state = 'closed' }, 1],
    ['PR', (d) => { d.issues[ROOT].pr = true }, 1],
    ['読めない', (d) => { delete d.issues[ROOT] }, 3],
  ]) {
    for (const bash of BASHES) {
      const ctx = setup()
      try {
        patchDb(ctx, change)
        const r = run(ctx, { spec: LEAF_SPEC(), bash })
        assert.equal(r.status, code, `${name}: ${r.stderr}`)
        assert.match(r.stderr, new RegExp(`ルート #${ROOT}`), name)
        assert.deepEqual(writes(ctx), [], `${name}: 書き込んだ`)
        assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
      } finally { cleanup(ctx) }
    }
  }
  // 再開時: 1 回目の途中でルートが閉じられたら、2 回目は書き込まない
  const ctx = setup(newDb({ fail: { createFrom: 2 } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {}; d.issues[ROOT].state = 'closed' })
    writeFileSync(ctx.logPath, '')
    const r = run(ctx)
    assert.equal(r.status, 1, r.stderr)
    assert.deepEqual(writes(ctx), [], '再開時に書き込んだ')
    // 対照: 開き直せば再開できる
    patchDb(ctx, (d) => { d.issues[ROOT].state = 'open' })
    assert.equal(run(ctx).status, 0)
  } finally { cleanup(ctx) }
})

// ---- 状態ファイル・ロック・一時ファイルの権限 ----

const mode = (p) => statSync(p).mode & 0o777

// 一時ファイルのモードは確かめない。mktemp は umask に依らず 0600 で作るので、umask 077 を消しても落ちず検査にならない。
// umask が効くのは mkdir（ロック）と > のリダイレクト（owner・状態ファイル）で作るものなので、それを確かめる
test('(x) umask 022 の親から起動しても、ロック 0700・owner 0600・状態ファイル 0600 で作る（umask を消した変異では落ちる）', async () => {
  const ctx = setup(newDb({ delayMs: 1500 }))
  try {
    const p = runAsync(ctx, { spec: LEAF_SPEC(), umask: '022' })
    const lock = `${ctx.state}.lock`
    const until = Date.now() + 10000
    while (!existsSync(join(lock, 'owner')) && Date.now() < until) await new Promise((r) => setTimeout(r, 20))
    assert.equal(mode(lock).toString(8), '700', 'ロックのディレクトリ')
    assert.equal(mode(join(lock, 'owner')).toString(8), '600', 'ロックの owner')
    const r = await p
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mode(ctx.state).toString(8), '600', '状態ファイル')
  } finally { cleanup(ctx) }
  // 変異: umask 077 を消すと、umask 022 の親からの起動で状態ファイルが 0644 になる（上の検査が umask の効きを見ている）
  const src = readFileSync(SCRIPT, 'utf8')
  assert.ok(src.includes('\numask 077\n'), 'umask の行が見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  const ctx2 = setup()
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace('\numask 077\n', '\n'))
    const r = run(ctx2, { spec: LEAF_SPEC(), umask: '022', script: mutant })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mode(ctx2.state).toString(8), '644', 'umask を消した変異でも 0600 になった（検査が umask を見ていない）')
  } finally { cleanup(ctx2); rmSync(mdir, { recursive: true, force: true }) }
})

test('(x2) 既存の状態ファイルがグループ・他者に読めれば 0600 に揃えてから読む（空のファイルも）。symlink の状態ファイルは拒否する', () => {
  // 途中で止まった状態ファイルを 0644 にしてから再開する
  const ctx = setup(newDb({ fail: { createFrom: 2 } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC(), umask: '022' }).status, 3)
    chmodSync(ctx.state, 0o644)
    patchDb(ctx, (d) => { d.fail = {} })
    const r = run(ctx, { umask: '022' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mode(ctx.state).toString(8), '600')
  } finally { cleanup(ctx) }
  // 空の 0644 のファイル（ヘッダを > で書いてもモードは変わらない）
  const ctx2 = setup()
  try {
    writeFileSync(ctx2.state, '', { mode: 0o644 })
    chmodSync(ctx2.state, 0o644)
    const r = run(ctx2, { spec: LEAF_SPEC(), umask: '022' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mode(ctx2.state).toString(8), '600')
  } finally { cleanup(ctx2) }
  // symlink
  const ctx3 = setup()
  try {
    const real = join(ctx3.dir, 'real.jsonl')
    writeFileSync(real, '')
    symlinkSync(real, ctx3.state)
    const r = run(ctx3, { spec: LEAF_SPEC() })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /シンボリックリンク/)
    assert.deepEqual(ghCalls(ctx3), [])
  } finally { cleanup(ctx3) }
})

test('(x3) SKILL.md Step 4 の作業ディレクトリのフェンスは umask 022 でも 0700 を作り、そのパス（_ を含む TMPDIR でも）が Step 5 の検証を通る', () => {
  const md = readSkillDoc(SKILL_MD)
  const fences = [...stepSection(md, 4).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(fences.length, 1, 'Step 4 の bash フェンスは作業ディレクトリ用の 1 つだけ')
  assert.match(fences[0], /mktemp -d/)
  assert.ok(!/\/tmp\/create-issue-tree-/.test(stepSection(md, 4)), '共有 /tmp 直下の例が残っている')
  const dir = mkdtempSync(join(tmpdir(), 'cpi-wd-'))
  try {
    const t = join(dir, 'T_x', 'y')
    mkdirSync(t, { recursive: true })
    const r = spawnSync('bash', ['-c', `umask 022\n${fences[0]}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: dir, TMPDIR: `${t}/` } })
    assert.equal(r.status, 0, r.stderr)
    const wd = /^WORK_DIR=(.+)$/m.exec(r.stdout)?.[1]
    assert.ok(wd && wd.startsWith(t) && wd.includes('_'), `作業ディレクトリが出力されない・TMPDIR の下でない: ${r.stdout}`)
    assert.equal(mode(wd).toString(8), '700')
    // Step 5 の呼び出しフェンスがこのパスの spec・状態ファイルを受け付ける
    const v = runFence({ ...VALUES, SPEC_FILE: `${wd}/phase-2.spec.json`, STATE_FILE: `${wd}/phase-2.state.jsonl` }, 'skills')
    assert.equal(v.status, 0, v.stderr)
    assert.ok(v.stdout.includes(`--spec ${wd}/phase-2.spec.json`))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ---- 状態ファイルへの記録の失敗と復旧 ----

// stderr に出た「状態ファイルへ記録する行」（1 行の JSON）
function recordLine(stderr) {
  const l = stderr.split('\n').filter((x) => x.startsWith('{"key":'))
  assert.equal(l.length, 1, `記録する行が 1 つ出ていない: ${stderr}`)
  return JSON.parse(l[0])
}

// stderr に出た「状態ファイルへ記録する行」を全部（バッチは複数件出る）
const recordLines = (stderr) => stderr.split('\n').filter((x) => x.startsWith('{"key":')).map((l) => JSON.parse(l))

// root は 0400 のファイルにも書けるので、追記の失敗を再現できない
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0

test('(y) 番号が分かる追記の失敗: バッチの全件の行が stderr に出て、書きかけの末尾を直した状態ファイルへ足して再開すると二重に作らない', { skip: IS_ROOT && 'root では読み取り専用のファイルにも書けるため再現できない' }, () => {
  for (const bash of BASHES) {
    const ctx = setup()
    try {
      // 作成の通し番号: 1 phase, 2 A, 3 B（1 つのバッチ）。作成の途中で状態ファイルを読み取り専用にするので、全件の追記が失敗する
      patchDb(ctx, (d) => { d.fail = { readonlyAfterCreate: { k: 1, path: ctx.state } } })
      const first = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(first.status, 3, first.stderr)
      const d0 = db(ctx)
      const a = byTitle(d0, 'feat: A').number
      const lines = recordLines(first.stderr)
      assert.deepEqual(lines.map((l) => l.key), ['phase', 'c0', 'c1'], '全件の行が出ていない')
      assert.deepEqual(lines.map((l) => l.number), [byTitle(d0, PHASE.title).number, a, byTitle(d0, 'feat: B').number], '作成済みの番号が行に入っていない')
      assert.match(first.stderr, /末尾/, '書きかけの行の直し方が無い')
      // 原因（書き込めない）を直し、書きかけの行が残った状態を作ってから手順どおり直す
      chmodSync(ctx.state, 0o600)
      appendFileSync(ctx.state, JSON.stringify(lines[0]).slice(0, 20))
      patchDb(ctx, (d) => { d.fail = {} })
      writeFileSync(ctx.logPath, '')
      const broken = run(ctx, { bash })
      assert.equal(broken.status, 1, '書きかけの行があるまま進んだ')
      assert.deepEqual(ghCalls(ctx), [])
      const text = readFileSync(ctx.state, 'utf8')
      writeFileSync(ctx.state, `${text.slice(0, text.lastIndexOf('\n') + 1)}${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.equal(Object.values(d.issues).filter((i) => i.title === 'feat: A').length, 1, '二重に作った')
      assert.equal(Object.keys(d.issues).length, 4, '二重に作った')
      assert.ok(reachable(d).has(a), '記録した A がツリーに紐付いていない')
    } finally { cleanup(ctx) }
  }
})

test('(y2) 番号が分からない失敗（番号の抽出・作成の失敗）: 実物を確かめて記録すれば二重に作らず、無ければそのまま再実行する', () => {
  // 番号の抽出に失敗（作られている）: "number":0 を実物の番号に置き換えて記録する
  const ctx = setup(newDb({ fail: { createNoUrl: [2] } }))
  try {
    const first = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3, first.stderr)
    const line = recordLine(first.stderr)
    assert.deepEqual([line.key, line.number], ['c0', 0], '番号の位置が 0 でない')
    // 0 のまま足すと解析できない行として止まる（置き換え忘れを通さない）
    appendFileSync(ctx.state, `${JSON.stringify(line)}\n`)
    patchDb(ctx, (d) => { d.fail = {} })
    writeFileSync(ctx.logPath, '')
    const zero = run(ctx)
    assert.equal(zero.status, 1, zero.stderr)
    assert.deepEqual(ghCalls(ctx), [])
    const a = byTitle(db(ctx), 'feat: A').number
    const text = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean)
    text[text.length - 1] = JSON.stringify({ ...line, number: a })
    writeFileSync(ctx.state, `${text.join('\n')}\n`)
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    assert.equal(Object.values(db(ctx).issues).filter((i) => i.title === 'feat: A').length, 1, '二重に作った')
  } finally { cleanup(ctx) }
  // 作成の失敗（作られていない）: 同じ案内が出て、記録せずに再実行すれば 1 件だけ作る
  const ctx2 = setup(newDb({ fail: { create: [2] } }))
  try {
    const first = run(ctx2, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3, first.stderr)
    assert.equal(recordLine(first.stderr).number, 0)
    patchDb(ctx2, (d) => { d.fail = {} })
    assert.equal(run(ctx2).status, 0)
    assert.equal(Object.values(db(ctx2).issues).filter((i) => i.title === 'feat: A').length, 1)
  } finally { cleanup(ctx2) }
})

// ---- SKILL.md の検証のフェンス: 子と sub の番号・ラベルを全ページ読んで spec と比べる ----

function verifyFence() {
  const md = readSkillDoc(SKILL_MD)
  const a = md.indexOf('\n## 検証\n')
  const b = md.indexOf('\n## よくある失敗\n')
  assert.ok(a >= 0 && b > a, '検証の節が見つからない')
  const f = [...md.slice(a, b).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(f.length, 1, '検証の節の bash フェンスは 1 つ')
  return f[0]
}

function runVerify(ctx, values, { expectGh = true, bash = 'bash' } = {}) {
  let src = verifyFence()
  for (const [name, v] of Object.entries(values)) {
    const re = new RegExp(`^${name}='<[^'\n]*>'$`, 'm')
    assert.match(src, re, `${name} のプレースホルダ`)
    src = src.replace(re, `${name}='${v}'`)
  }
  assert.ok(!/='</.test(src), '置き換え忘れのプレースホルダ')
  writeFileSync(ctx.logPath, '')
  const r = spawnSync(bash, ['-c', src], { cwd: ctx.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
  if (expectGh) assert.ok(ghCalls(ctx).length > 0, '偽 gh が呼ばれていない')
  assert.deepEqual(writes(ctx), [], '検証が書き込んだ')
  return r
}

test('(z) 検証のフェンスはルートの Phase 親と、Phase 親の子と各子の sub を全ページ読み、番号とラベル（phase・owner）を spec・状態ファイルと比べる', () => {
  // 実際の起票の後は一致する
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
    const ok = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(ok.status, 0, ok.stderr + ok.stdout)
    // 陰性: sub の owner ラベルが落ちた・sub を持つ子に owner が付いた・sub が子から外れた
    for (const [name, change] of [
      ['sub の owner ラベルが無い', (d) => { const i = byTitle(d, 'chore: 人手 a1'); i.labels = i.labels.filter((l) => l !== 'owner:human') }],
      ['sub を持つ子に owner', (d) => { byTitle(d, 'feat: 親 A').labels.push('owner:human') }],
      ['sub が子から外れた', (d) => { const a = byTitle(d, 'feat: 親 A').number; d.links[a] = d.links[a].slice(0, 1) }],
      ['子の phase ラベルが無い', (d) => { byTitle(d, 'feat: B').labels = ['owner:human'] }],
      ['Phase 親がルートから外れた', (d) => { d.links[ROOT] = [] }],
      ['Phase 親の phase ラベルが無い', (d) => { byTitle(d, PHASE.title).labels = [] }],
    ]) {
      const before = db(ctx)
      patchDb(ctx, change)
      const r = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
      assert.equal(r.status, 1, `${name}: 不一致を通した: ${r.stdout}${r.stderr}`)
      assert.match(r.stdout, /^不一致: /m, `${name}: 比較の不一致として出ていない（読み取りの失敗等）: ${r.stderr}`)
      writeFileSync(ctx.dbPath, JSON.stringify(before))
    }
    // 不一致が複数あれば、すべてを 1 行ずつ「不一致: 」で出す
    patchDb(ctx, (d) => { byTitle(d, 'feat: B').labels = ['owner:human']; const i = byTitle(d, 'chore: 人手 a1'); i.labels = ['phase:1'] })
    const many = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(many.status, 1)
    const lines = many.stdout.split('\n').filter(Boolean)
    assert.ok(lines.length >= 2 && lines.every((l) => l.startsWith('不一致: ')), many.stdout)
    assert.ok(lines.some((l) => l.startsWith('不一致: c0.s0 ')) && lines.some((l) => l.startsWith('不一致: c1 ')), many.stdout)
  } finally { cleanup(ctx) }

  // 101 件の sub を持つ子。2 ページ目（101 件目）の sub のラベルの違いも見つける
  const ctx2 = setup()
  try {
    const subs = Array.from({ length: 101 }, (_, j) => node(`feat: s${j}`, { owner: j === 100 ? 'owner:human' : '' }))
    const spec = { phase: { ...PHASE }, children: [node('feat: 親', { subs })] }
    writeFileSync(ctx2.spec, JSON.stringify(spec))
    const d = newDb({ labels: ['phase:1', 'owner:human'] })
    const lines = [{ v: 3, root: ROOT, phase: '1', milestone: '', repo: 'github.com/o/r' }, { key: 'phase', number: 600, created: false }, { key: 'c0', number: 601, created: false }]
    d.issues[600] = { number: 600, title: PHASE.title, body: '', labels: ['phase:1'], milestone: null, state: 'open' }
    d.issues[601] = { number: 601, title: 'feat: 親', body: '', labels: ['phase:1'], milestone: null, state: 'open' }
    d.links[ROOT] = [600]
    d.links[600] = [601]
    d.links[601] = []
    for (let j = 0; j < 101; j++) {
      const n = 700 + j
      d.issues[n] = { number: n, title: `feat: s${j}`, body: '', labels: j === 100 ? ['phase:1', 'owner:human'] : ['phase:1'], milestone: null, state: 'open' }
      d.links[601].push(n)
      lines.push({ key: `c0.s${j}`, number: n, created: false })
    }
    writeFileSync(ctx2.dbPath, JSON.stringify(d))
    writeFileSync(ctx2.state, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const ok = runVerify(ctx2, { SPEC_FILE: ctx2.spec, STATE_FILE: ctx2.state })
    assert.equal(ok.status, 0, ok.stderr + ok.stdout)
    assert.ok(ghCalls(ctx2).some((a) => a.some((x) => /sub_issues\?per_page=100&page=2$/.test(x))), '2 ページ目を読んでいない')
    patchDb(ctx2, (x) => { x.issues[800].labels = ['phase:1'] })
    const ng = runVerify(ctx2, { SPEC_FILE: ctx2.spec, STATE_FILE: ctx2.state })
    assert.equal(ng.status, 1, '2 ページ目の owner ラベルの欠落を通した')
    assert.match(ng.stdout, /^不一致: c0\.s100 #800: owner ラベル/m)
  } finally { cleanup(ctx2) }
})

// ---- 検証のフェンスの読み取り: GraphQL の一括読み取りが主経路、読めないときだけ REST の全ページ読みへ戻る ----

const restSubsGets = (ctx) => ghCalls(ctx).filter((a) => a.some((x) => /\/sub_issues\?per_page=100&page=\d+$/.test(x)))
const verifyGraphql = (ctx) => ghCalls(ctx).filter((a) => a.includes('graphql'))

test('(z-gql) 検証のフェンスは通常のツリーを GraphQL の 1 回で読み、REST の sub_issues を呼ばない・題名と本文を問い合わせに含めない', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
    const ok = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(ok.status, 0, ok.stderr + ok.stdout)
    assert.match(ok.stdout, /^一致: /m)
    assert.doesNotMatch(ok.stderr, /REST/, '通常の経路で REST へ戻った')
    assert.equal(verifyGraphql(ctx).length, 1, 'GraphQL の読み取りは 1 回')
    assert.deepEqual(restSubsGets(ctx), [], 'REST の sub_issues を呼んだ')
    const q = verifyGraphql(ctx)[0].find((x) => x.startsWith('query='))
    assert.ok(q && !/title|body/.test(q) && !q.includes('"'), '問い合わせに題名・本文・二重引用符がある')
    // 陰性は GraphQL の経路でも不一致として出る
    patchDb(ctx, (d) => { byTitle(d, 'feat: B').labels = ['owner:human'] })
    const ng = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(ng.status, 1)
    assert.match(ng.stdout, /^不一致: c1 /m)
    assert.deepEqual(restSubsGets(ctx), [], '不一致の判定でも REST を呼んだ')
  } finally { cleanup(ctx) }
})

test('(z-fallback) GraphQL の失敗・errors・形の崩れ・1 ページに収まらない場合は stderr に知らせて REST の全ページ読みに戻り、同じ判定を出す', () => {
  for (const [name, change] of [
    ['非ゼロ終了', (d) => { d.fail.verifyQuery = 'exit' }],
    ['errors つきの応答', (d) => { d.fail.verifyQuery = 'errors' }],
    ['形の崩れ（ルートが null）', (d) => { d.fail.verifyQuery = 'shape' }],
    ['ラベルが 20 件を超える', (d) => { byTitle(d, 'feat: B').labels = ['phase:1', 'owner:human', ...Array.from({ length: 20 }, (_, i) => `x${i}`)] }],
  ]) {
    const ctx = setup()
    try {
      assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
      patchDb(ctx, change)
      const ok = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
      assert.equal(ok.status, 0, `${name}: ${ok.stderr}${ok.stdout}`)
      assert.match(ok.stderr, /REST で全ページ読む/, `${name}: 戻ったことを知らせていない`)
      assert.ok(restSubsGets(ctx).length >= 3, `${name}: REST で読んでいない`)
      // 戻った先でも不一致を見つける
      patchDb(ctx, (d) => { const a = byTitle(d, 'feat: 親 A').number; d.links[a] = d.links[a].slice(0, 1) })
      const ng = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
      assert.equal(ng.status, 1, `${name}: 不一致を通した`)
      assert.match(ng.stdout, /^不一致: c0 /m, name)
    } finally { cleanup(ctx) }
  }
})

test('(z-gql-foreign) GraphQL の経路でも別リポジトリの同番号の要素は除き、状態ファイルの子が Phase 親に無いときは REST の経路と同じ不一致を出す', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
    const a = byTitle(db(ctx), 'feat: 親 A').number
    // 別リポジトリの要素（ツリーの子と同じ番号を使う）が混ざっても、対象リポジトリの要素だけを比べて一致のまま
    patchDb(ctx, (d) => { d.foreignSubs = { [a]: [{ number: byTitle(d, 'feat: B').number, slug: 'other/repo', labels: [] }] } })
    const ok = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(ok.status, 0, ok.stderr + ok.stdout)
    assert.deepEqual(restSubsGets(ctx), [])
    // 状態ファイルの子が Phase 親の sub-issue に無い
    const p = byTitle(db(ctx), PHASE.title).number
    const b = byTitle(db(ctx), 'feat: B').number
    patchDb(ctx, (d) => { d.links[p] = d.links[p].filter((n) => n !== b) })
    const ng = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(ng.status, 1, ng.stdout)
    assert.match(ng.stdout, new RegExp(`^不一致: c1 #${b}: Phase 親 #${p} の sub-issue に無い`, 'm'))
  } finally { cleanup(ctx) }
})

test('(z-e2e) SKILL.md の Step 5 の呼び出しフェンスで子 3 件・sub 2 件を起票し、検証のフェンスが「一致」を出す（偽 gh）', () => {
  const ctx = setup()
  try {
    const spec = { phase: { ...PHASE }, children: [node('feat: 親 A', { owner: '', subs: [node('feat: a1'), node('feat: a2', { depends_on: ['c0.s0'] })] }), node('feat: B'), node('feat: C', { depends_on: ['c1'] })] }
    writeFileSync(ctx.spec, JSON.stringify(spec))
    const skillDir = dirname(SKILL_MD)
    let src = fillSkillDir(invokeFence(), skillDir)
    const values = { ROOT_NUMBER: String(ROOT), PHASE: '1', SPEC_FILE: ctx.spec, STATE_FILE: ctx.state, PHASE_NUMBER_ARG: '', REPO: 'github.com/o/r' }
    for (const [name, v] of Object.entries(values)) src = src.replace(new RegExp(`^${name}='<[^'\n]*>'$`, 'm'), `${name}='${v}'`)
    const r = spawnSync('bash', ['-c', src], { cwd: ctx.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^result=created root=\d+ phase=1 phase_number=\d+ children=3$/m)
    const v = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(v.status, 0, v.stderr + v.stdout)
    assert.match(v.stdout, /^一致: /m)
  } finally { cleanup(ctx) }
})

test('(api-count)子 20 件・sub なしの起票と検証の gh 呼び出し回数（SKILL.md の目安と同じ数）', () => {
  const ctx = setup()
  try {
    const spec = { phase: { ...PHASE }, children: Array.from({ length: 20 }, (_, i) => node(`feat: c${i}`)) }
    assert.equal(run(ctx, { spec }).status, 0)
    const calls = ghCalls(ctx)
    const kind = (a) => (a.includes('graphql') ? 'graphql' : a[0] === 'api' && a.some((x) => /^repos\//.test(x)) ? 'rest' : 'other')
    const n = { graphql: 0, rest: 0, other: 0 }
    for (const a of calls) n[kind(a)]++
    // 内訳: repo view 1・ルート 2（GET と sub_issues）・label create 1・ID の query 1・createIssue 3（21 件を 10 件ずつ）・
    // node id の読み取り 1・addSubIssue 21（1 組ずつ。child → Phase 親 20、Phase 親 → ルート 1）
    assert.deepEqual(n, { graphql: 26, rest: 2, other: 2 }, `起票の gh 呼び出しの内訳: ${JSON.stringify(n)}`)
    assert.ok(calls.length <= 30, `起票の gh 呼び出しが多い: ${calls.length}`)
    assert.equal(calls.filter((a) => a[0] === 'issue' && a[1] === 'create').length, 0)
    const v = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(v.status, 0, v.stderr + v.stdout)
    assert.equal(ghCalls(ctx).length, 1, '検証の gh 呼び出しは 1 回')
  } finally { cleanup(ctx) }
})

// ---- 状態ファイルの番号を信用しない: キーをまたぐ重複・ルートとの一致・実物の照合 ----

// LEAF_SPEC を B（c1）の番号の抽出で止め（作成: 1 phase #500, 2 A #501, 3 B #502）、stderr の "number":0 の行を返す
function stopAtB(ctx) {
  patchDb(ctx, (d) => { d.fail = { createNoUrl: [3] } })
  const first = run(ctx, { spec: LEAF_SPEC() })
  assert.equal(first.status, 3, first.stderr)
  patchDb(ctx, (d) => { d.fail = {} })
  return recordLine(first.stderr)
}

test('(aa) 状態ファイルの番号が別のキー・Phase 親・ルートと同じなら gh を呼ばずに exit 1', () => {
  for (const [name, n] of [['別の要素（c0）の番号', 501], ['Phase 親の番号', 500], ['ルートの番号', ROOT]]) {
    const ctx = setup()
    try {
      const line = stopAtB(ctx)
      appendFileSync(ctx.state, `${JSON.stringify({ ...line, number: n })}\n`)
      writeFileSync(ctx.logPath, '')
      const r = run(ctx)
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, new RegExp(`#${n}`), name)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      // 対照: 実物の番号（#502）に直せば再開できる
      const text = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean)
      text[text.length - 1] = JSON.stringify({ ...line, number: 502 })
      writeFileSync(ctx.state, `${text.join('\n')}\n`)
      const ok = run(ctx)
      assert.equal(ok.status, 0, `${name}: 対照: ${ok.stderr}`)
      assert.ok(reachable(db(ctx)).has(502), `${name}: 対照: B が紐付いていない`)
    } finally { cleanup(ctx) }
  }
})

test('(ab) 再開時、状態ファイルの番号の issue が spec の題名と違う・閉じている・PR・別リポジトリなら書き込まずに exit 1', () => {
  const cases = [
    ['無関係な既存の issue（題名が違う）', 42, (d) => { d.issues[42] = { number: 42, title: 'chore: 無関係', body: '', labels: [], milestone: null, state: 'open' } }],
    ['閉じている', 502, (d) => { d.issues[502].state = 'closed' }],
    ['PR', 502, (d) => { d.issues[502].pr = true }],
  ]
  for (const [name, n, change] of cases) {
    const ctx = setup()
    try {
      const line = stopAtB(ctx)
      patchDb(ctx, change)
      appendFileSync(ctx.state, `${JSON.stringify({ ...line, number: n })}\n`)
      writeFileSync(ctx.logPath, '')
      const before = readFileSync(ctx.state, 'utf8')
      const r = run(ctx)
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, new RegExp(`c1.*#${n}|#${n}.*c1`), name)
      assert.deepEqual(writes(ctx), [], `${name}: 書き込んだ`)
      assert.equal(readFileSync(ctx.state, 'utf8'), before, `${name}: 状態ファイルを変えた`)
      assert.ok(!reachable(db(ctx)).has(n), `${name}: #${n} をツリーへ紐付けた`)
    } finally { cleanup(ctx) }
  }
  // Phase 親の記録（新設）を無関係な番号に書き換えた場合も、子を紐付ける前に止める
  const ctx = setup(newDb({ fail: { createFrom: 3 } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {}; d.issues[42] = { number: 42, title: 'chore: 無関係', body: '', labels: [], milestone: null, state: 'open' } })
    writeFileSync(ctx.state, readFileSync(ctx.state, 'utf8').replace('"key":"phase","number":500', '"key":"phase","number":42'))
    writeFileSync(ctx.logPath, '')
    const r = run(ctx)
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /#42/)
    assert.deepEqual(writes(ctx), [])
  } finally { cleanup(ctx) }
})

// ---- 作成の最中のシグナル ----

function spawnScript(ctx, { spec, bash = BASH_IN_PATH, detached = false, env } = {}) {
  if (spec !== undefined) writeFileSync(ctx.spec, JSON.stringify(spec))
  const argv = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
  const child = spawn(bash, [SCRIPT, ...argv], { cwd: ctx.dir, detached, stdio: ['ignore', 'pipe', 'pipe'], env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`, env) })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (b) => { stdout += b })
  child.stderr.on('data', (b) => { stderr += b })
  const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr })))
  return { child, done }
}

async function waitFor(f, what, ms = 10000) {
  const end = Date.now() + ms
  for (;;) {
    let ok = false
    try { ok = f() } catch { ok = false }   // 偽 gh が書いている途中の DB は読めないことがある
    if (ok) return
    assert.ok(Date.now() < end, `待ち切れない: ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

for (const bash of BASHES) {
  test(`(ac) 作成の mutation の最中に TERM を受けると、応答の全件を状態ファイルへ記録して exit 143 [${bash}]`, async () => {
    // 作成の通し番号: 1 phase, 2 A, 3 B（1 つのバッチ）。A を作って保存した後に偽 gh を 300 ms 待たせ、その間に bash だけへ TERM を送る。
    // bash は gh の終了を待ってから trap を動かすので、応答が出た後に全件を記録できる
    const ctx = setup(newDb({ createDelay: { k: 2, ms: 300, when: 'after' } }))
    try {
      const { child, done } = spawnScript(ctx, { spec: LEAF_SPEC(), bash })
      await waitFor(() => db(ctx).ops.filter((o) => o.op === 'create').length === 2, 'A の作成')
      child.kill('SIGTERM')
      const r = await done
      assert.equal(r.status, 143, r.stderr)
      const d1 = db(ctx)
      const a = byTitle(d1, 'feat: A').number
      const rec = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l))
      assert.deepEqual(rec.map((x) => x.key), ['phase', 'c0', 'c1'], `バッチの全件が状態ファイルに記録されていない: ${r.stderr}`)
      assert.deepEqual(rec.filter((x) => x.key === 'c0').map((x) => x.number), [a])
      assert.match(r.stderr, /バッチ（phase c0 c1）は状態ファイルに記録済み/, '記録したことを stderr に書いていない')
      assert.ok(!existsSync(`${ctx.state}.lock`), 'ロックが残った')
      patchDb(ctx, (d) => { delete d.createDelay })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.equal(Object.values(d.issues).filter((i) => i.title === 'feat: A').length, 1, '二重に作った')
      assert.ok(reachable(d).has(a), 'A がツリーに紐付いていない')
    } finally { cleanup(ctx) }
  })

  test(`(ad) 作成の mutation の最中に TERM で gh ごと止まると、全キーの "number":0 の記録用の行を stderr に出して exit 143 [${bash}]`, async () => {
    // A の作成前に偽 gh を待たせ（phase は作って保存済み）、プロセスグループごと TERM を送る（応答は出ない）
    const ctx = setup(newDb({ createDelay: { k: 2, ms: 5000, when: 'before' } }))
    try {
      const { child, done } = spawnScript(ctx, { spec: LEAF_SPEC(), bash, detached: true })
      await waitFor(() => ghCalls(ctx).some((a) => a.includes('--input')) && db(ctx).ops.filter((o) => o.op === 'create').length === 1, '作成の mutation の呼び出し')
      process.kill(-child.pid, 'SIGTERM')
      const r = await done
      assert.equal(r.status, 143, r.stderr)
      const lines = recordLines(r.stderr)
      assert.deepEqual(lines.map((l) => [l.key, l.number]), [['phase', 0], ['c0', 0], ['c1', 0]])
      assert.match(r.stderr, /作られたかを確かめる/)
      assert.ok(!byTitle(db(ctx), 'feat: A'), '前提: A は作られていない')
      // 手順どおり、作られていた phase だけを実物の番号で記録して再実行する
      const phase = byTitle(db(ctx), PHASE.title)
      assert.ok(phase, '前提: phase は作られている')
      appendFileSync(ctx.state, `${JSON.stringify({ ...lines[0], number: phase.number })}\n`)
      patchDb(ctx, (d) => { delete d.createDelay })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.equal(Object.values(d.issues).filter((i) => i.title === 'feat: A').length, 1)
      assert.equal(Object.values(d.issues).filter((i) => i.title === PHASE.title).length, 1, 'phase を二重に作った')
    } finally { cleanup(ctx) }
  })
}

// ---- GraphQL のバッチ（Issue #1057） ----

// 作成の mutation の呼び出し（--input を持つ gh api graphql）
// （紐付けの mutation・node id の読み取りも --input を使うので、作成は偽 gh が記録した db.graphql で数える）
const mutations = (ctx) => db(ctx).graphql ?? []
// 紐付けの mutation（addSubIssue）で送った組の総数（リクエストごとの配列 db.linkGql の要素数の和）
const linkedPairs = (d) => (d.linkGql ?? []).reduce((a, g) => a + g.length, 0)

test('(gq1) 作成の HTTP リクエスト数は要素数より少なく、gh issue create は使わない', () => {
  const many = { phase: { ...PHASE }, children: Array.from({ length: 12 }, (_, i) => node(`feat: 葉 ${i}`)) }
  // [名前, spec, 要素数, 期待するバッチの件数]
  for (const [name, spec, elements, sizes] of [['葉 2 件', LEAF_SPEC(), 3, [3]], ['sub を持つ子', SUBS_SPEC(), 5, [3, 2]], ['葉 12 件（上限 10）', many, 13, [10, 3]]]) {
    const ctx = setup()
    try {
      const r = run(ctx, { spec })
      assert.equal(r.status, 0, `${name}: ${r.stderr}`)
      const d = db(ctx)
      assert.equal(mutations(ctx).length, sizes.length, `${name}: 作成のリクエスト数`)
      assert.ok(mutations(ctx).length < elements, `${name}: リクエスト数が要素数より少ない`)
      assert.deepEqual(d.graphql.map((g) => g.count), sizes, `${name}: バッチの切れ目`)
      assert.ok(!ghCalls(ctx).some((a) => a[0] === 'issue' && a[1] === 'create'), `${name}: gh issue create を呼んだ`)
      assert.equal(d.ops.filter((o) => o.op === 'create').length, elements)
      assert.equal(reachable(d).size, elements, `${name}: Phase 親の下に全要素が紐付いた`)
    } finally { cleanup(ctx) }
  }
})

test('(gq2) 応答の一部の alias が errors: 成功した要素だけを記録して exit 3、失敗した要素の行を出し、再実行はその要素だけを作る', () => {
  for (const bash of BASHES) {
    const ctx = setup(newDb({ fail: { create: [2] } }))
    try {
      const first = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(first.status, 3, first.stderr)
      const rec = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l))
      assert.deepEqual(rec.map((x) => x.key), ['phase', 'c1'], '成功した要素だけを記録する')
      assert.match(first.stderr, /c0 の issue 作成が失敗しました/)
      assert.deepEqual(recordLines(first.stderr).map((l) => [l.key, l.number]), [['c0', 0]])
      assert.match(first.stderr, /injected create failure #2/, 'errors の文言を出す')
      assert.equal(db(ctx).ops.filter((o) => o.op === 'link').length, 0, '紐付けは 1 件も行わない')
      assert.deepEqual(first.leftovers, [], '一時ファイルが残っていない')
      patchDb(ctx, (d) => { d.fail = {} })
      const opsBefore = db(ctx).ops.length
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.equal(d.ops.slice(opsBefore).filter((o) => o.op === 'create').length, 1, '失敗した要素だけを作る')
      const titles = Object.values(d.issues).map((i) => i.title)
      assert.equal(titles.length, new Set(titles).size, '二重に作った')
      assert.equal(reachable(d).size, 3)
    } finally { cleanup(ctx) }
  }
})

test('(gq3) 応答の喪失: 何も記録せず全キーの "number":0 の行を出して exit 3。手順どおり番号を足せば二重に作らない', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    const first = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3, first.stderr)
    assert.equal(readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).length, 1, 'ヘッダだけ')
    const lines = recordLines(first.stderr)
    assert.deepEqual(lines.map((l) => [l.key, l.number]), [['phase', 0], ['c0', 0], ['c1', 0]])
    const d0 = db(ctx)
    for (const l of lines) appendFileSync(ctx.state, `${JSON.stringify({ ...l, number: byTitle(d0, l.spec.title).number })}\n`)
    patchDb(ctx, (d) => { d.fail = {} })
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    const d = db(ctx)
    assert.equal(Object.keys(d.issues).length, 4, '二重に作った')
    assert.equal(mutations(ctx).length, 1, '再実行は作成のリクエストを出さない')
  } finally { cleanup(ctx) }
})

test('(gq4) 題名・本文は GraphQL の variables に逐語で入り、query・シェルを通らない（REST へも切り替えない）', () => {
  const titles = ['feat: $(touch M1) `touch M2` "q" \\ ${HOME}', '@/etc/passwd', 'true', '123']
  const body = '## 概要\n\n$(touch M3)\n`touch M4`\n"二重引用符" と \\n の文字列\n@file\n'
  for (const bash of BASHES) {
    const ctx = setup()
    try {
      const spec = { phase: { ...PHASE }, children: titles.map((t, i) => ({ title: t, body: `${body}行 ${i}\n` })) }
      const r = run(ctx, { spec, bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      for (const [i, t] of titles.entries()) {
        const it = byTitle(d, t)
        assert.ok(it, `題名が逐語で作られていない: ${t}`)
        assert.equal(bodyOf(it), `${body}行 ${i}\n`, '本文が逐語でない')
      }
      for (const m of ['M1', 'M2', 'M3', 'M4']) assert.ok(!existsSync(join(ctx.dir, m)), `${m} が作られた（シェルが評価した）`)
      for (const g of d.graphql) for (const x of [...titles, 'touch', '概要', '@file']) assert.ok(!g.query.includes(x), `query に spec の文字列が混ざった: ${x}`)
      assert.ok(!ghCalls(ctx).some((a) => a[0] === 'issue' && a[1] === 'create'))
    } finally { cleanup(ctx) }
  }
})

test('(gq5) ID の取得の失敗・応答の食い違い・ラベルの null は issue を作らずに exit 3', () => {
  const repo = (extra) => ({ data: { repository: { id: 'R_o_r', nameWithOwner: 'o/r', phase: { id: 'LA_0', name: 'phase:1' }, human: null, ...extra } } })
  const cases = [
    ['ID の query の失敗', (d) => { d.fail.idQuery = true }],
    ['nameWithOwner の食い違い', (d) => { d.idRaw = repo({ nameWithOwner: 'o/other' }) }],
    ['phase ラベルが null', (d) => { d.idRaw = repo({ phase: null }) }],
    ['phase ラベルの名前が違う', (d) => { d.idRaw = repo({ phase: { id: 'LA_0', name: 'phase:2' } }) }],
    ['リポジトリ id が空', (d) => { d.idRaw = repo({ id: '' }) }],
    ['応答が JSON でない', (d) => { d.idRaw = 'not json' }],
  ]
  for (const [name, change] of cases) {
    const ctx = setup()
    try {
      patchDb(ctx, change)
      const r = run(ctx, { spec: LEAF_SPEC() })
      assert.equal(r.status, 3, `${name}: ${r.stderr}`)
      assert.equal(mutations(ctx).length, 0, `${name}: 作成のリクエストを出した`)
      assert.equal(db(ctx).ops.filter((o) => o.op === 'create').length, 0, `${name}: issue を作った`)
    } finally { cleanup(ctx) }
  }
  // owner:human を使う spec は human ラベルも照合する
  const ctx = setup()
  try {
    patchDb(ctx, (d) => { d.idRaw = repo({}) })
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.equal(mutations(ctx).length, 0)
  } finally { cleanup(ctx) }
})

test('(gq6) 全件が ok でも gh が非ゼロで終われば記録したうえで exit 3、再実行は記録済みとして進む', () => {
  const ctx = setup()
  try {
    // 偽 gh の応答を壊さずに非ゼロにするため、gh ラッパーで作成の mutation だけ終了コードを 1 にする
    const real = join(ctx.bin, 'gh')
    const wrapper = join(ctx.bin, 'gh-real')
    writeFileSync(wrapper, readFileSync(real), { mode: 0o755 })
    writeFileSync(real, `#!/bin/sh\n"${wrapper}" "$@"\nrc=$?\ncase " $* " in *" --input "*) [ "$rc" = 0 ] && exit 1;; esac\nexit $rc\n`, { mode: 0o755 })
    const first = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3, first.stderr)
    const rec = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l))
    assert.deepEqual(rec.map((x) => x.key), ['phase', 'c0', 'c1'], '応答の全件を記録する')
    writeFileSync(real, readFileSync(wrapper), { mode: 0o755 })
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    assert.equal(Object.keys(db(ctx).issues).length, 4, '二重に作った')
  } finally { cleanup(ctx) }
})

// ---- GHES の host:port ----

test('(ae) host:port の GHES でも起票し、検証のフェンスが同じリポジトリを読む', () => {
  const ctx = setup(newDb({ repo: { host: 'ghe.example.com:8443', slug: 'acme/app' } }))
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(readFileSync(ctx.state, 'utf8').split('\n')[0]).repo, 'ghe.example.com:8443/acme/app')
    const v = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(v.status, 0, v.stderr + v.stdout)
  } finally { cleanup(ctx) }
})

// ---- sub_issues の別リポジトリの要素は同じリポジトリの issue として扱わない ----

const FOREIGN_PHASE = { number: 7, title: 'feat(phase-1): 別リポジトリの Phase 1', state: 'open', labels: ['phase:1'], slug: 'o/other' }

test('(af) ルート直下の別リポジトリの feat(phase-1): 要素を Phase 親にしない（自動判定・--phase-number）', () => {
  const ctx = setup(newDb({ foreignSubs: { [ROOT]: [FOREIGN_PHASE] } }))
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    const p = byTitle(d, PHASE.title)
    assert.ok(p, '別リポジトリの要素を Phase 親として再利用した')
    assert.ok(reachable(d).has(p.number))
  } finally { cleanup(ctx) }
  const ctx2 = setup(newDb({ foreignSubs: { [ROOT]: [FOREIGN_PHASE] } }))
  try {
    const args = ['--root', String(ROOT), '--phase', '1', '--spec', ctx2.spec, '--state', ctx2.state, '--phase-number', '7']
    const r = run(ctx2, { spec: LEAF_SPEC(), args })
    assert.equal(r.status, 1, r.stderr)
    assert.deepEqual(writes(ctx2), [])
  } finally { cleanup(ctx2) }
})

test('(ag) 紐付けの確認は別リポジトリの同じ番号の要素を紐付け済みとみなさない。検証のフェンスも同じ', () => {
  // 新設する Phase 親は #500。ルートの sub_issues に別リポジトリの #500 を置く
  const foreign = { number: 500, title: 'chore: 別リポジトリ', state: 'open', labels: ['phase:1'], slug: 'o/other' }
  const ctx = setup(newDb({ foreignSubs: { [ROOT]: [foreign] } }))
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(byTitle(d, PHASE.title).number, 500, '前提: Phase 親の番号')
    assert.ok(reachable(d).has(500), '別リポジトリの #500 を見て Phase 親をルートへ紐付けなかった')
    // 検証: 自分の #500 をルートから外すと、別リポジトリの #500（phase:1 付き）があっても不一致にする
    patchDb(ctx, (x) => { x.links[ROOT] = [] })
    const v = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(v.status, 1, v.stdout + v.stderr)
    assert.match(v.stdout, /^不一致: phase #500/m)
  } finally { cleanup(ctx) }
})

// ---- Phase 番号とラベル名の正規化 ----

test('(ah) --phase の先頭 0 と 0 は gh を呼ばずに exit 1', () => {
  for (const phase of ['01', '0', '007']) {
    const ctx = setup()
    try {
      const spec = LEAF_SPEC()
      delete spec.phase
      const r = run(ctx, { spec, args: ['--root', String(ROOT), '--phase', phase, '--spec', ctx.spec, '--state', ctx.state] })
      assert.equal(r.status, 1, `${phase}: ${r.stderr}`)
      assert.match(r.stderr, /--phase/, phase)
      assert.deepEqual(ghCalls(ctx), [], `${phase}: gh を呼んだ`)
    } finally { cleanup(ctx) }
  }
})

test('(ai) 既存ラベルの大小違い（Phase:1・Owner:Human）は同じラベルとして、Phase 親の判定と検証のフェンスで扱う', () => {
  const d0 = newDb({ labels: ['Phase:1', 'Owner:Human', 'Owner:Joint'] })
  d0.issues[1000] = { number: 1000, title: 'feat(phase-1): 既存の Phase 1', body: '', labels: ['Phase:1'], milestone: null, state: 'open' }
  d0.links[ROOT] = [1000]
  const ctx = setup(d0)
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.lastLine, /phase_number=1000 /, '大小違いの phase ラベルの Phase 親を再利用しなかった')
    assert.ok(!byTitle(db(ctx), PHASE.title), 'Phase 親を新設した')
    assert.deepEqual(byTitle(db(ctx), 'chore: 人手 a1').labels, ['Phase:1', 'Owner:Human'], '前提: 既存ラベルの名前で付く')
    const v = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state })
    assert.equal(v.status, 0, v.stdout + v.stderr)
  } finally { cleanup(ctx) }
})

// ---- 書き込みの前に確かめられるもの ----

test('(aj) milestone が open で実在しなければ、最初の書き込みの前に exit 1（取得の失敗は exit 3）。101 件目でも見つける', () => {
  const ms = [['無い', 'nope', [], 1], ['closed', 'old', [{ title: 'old', state: 'closed' }], 1], ['取得の失敗', 'v2.0', null, 3]]
  for (const [name, m, extra, code] of ms) {
    const d0 = newDb()
    if (extra) d0.milestones.push(...extra)
    else d0.fail = { milestones: true }
    const ctx = setup(d0)
    try {
      const spec = LEAF_SPEC()
      spec.milestone = m
      const r = run(ctx, { spec })
      assert.equal(r.status, code, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /milestone/, name)
      assert.deepEqual(writes(ctx), [], `${name}: 書き込んだ`)
      assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
    } finally { cleanup(ctx) }
  }
  const d1 = newDb()
  d1.milestones = [...Array.from({ length: 100 }, (_, i) => ({ title: `m${i}`, state: 'open' })), { title: 'v2.0', state: 'open' }]
  const ctx = setup(d1)
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(ghCalls(ctx).some((a) => a.some((x) => /milestones\?state=open&per_page=100&page=2$/.test(x))), '2 ページ目を読んでいない')
  } finally { cleanup(ctx) }
})

test('(ak) owner ラベルの値の検査は最初の書き込みの前にある（spec の検証を外した変異でも書き込まずに exit 1）', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  const call = 'chk_owner($p) + chk_deps'
  assert.ok(src.includes(call), 'chk_owner の呼び出しが見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  const ctx = setup()
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace(call, 'chk_deps'))
    const spec = LEAF_SPEC()
    spec.children[1].owner = 'owner:evil'
    const r = run(ctx, { spec, script: mutant })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /owner:evil/)
    assert.deepEqual(writes(ctx), [], '書き込んだ')
    assert.ok(!existsSync(ctx.state), '状態ファイルを作った')
  } finally { cleanup(ctx); rmSync(mdir, { recursive: true, force: true }) }
})

// ---- #905: owner:joint を新規に発行しない ----

test('(am) spec の owner:joint は child・sub とも書き込みの前に exit 1 で止まり、3 段の分割と既存ツリーの skipLabels へ誘導する', () => {
  const cases = [
    ['child', (s) => { s.children[1].owner = 'owner:joint' }],
    ['sub', (s) => { s.children[1].subs = [node('feat: s0', { owner: 'owner:joint' })] }],
  ]
  for (const [name, mutate] of cases) {
    const ctx = setup()
    try {
      const spec = LEAF_SPEC()
      mutate(spec)
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
      assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
      assert.match(r.stderr, /owner:joint は新規に発行しない/, name)
      assert.match(r.stderr, /準備 → 人の作業（owner:human）→ 反映/, name)
      assert.match(r.stderr, /skipLabels/, name)
      assert.ok(!db(ctx).labels.includes('owner:joint'), `${name}: owner:joint のラベルを作った`)
    } finally { cleanup(ctx) }
  }
})

// 案内文の経路に固有の出力（JOINT_MSG の文と「gh は呼んでいません」）。`*)` の未知の値の経路も「gh は呼んでいません」を出すので、
// 「gh は呼んでいません」だけ・「owner:joint」の語だけでは、シェルの owner:joint の分岐を消した変異と区別できない
const JOINT_PATH = /owner:joint は新規に発行しない。[^\n]*既存ツリーに残る owner:joint は implement-issue-tree の skipLabels で待たせる。gh は呼んでいません。/
const NO_CHK_OWNER = (src) => {
  const call = 'chk_owner($p) + chk_deps'
  assert.ok(src.includes(call), 'chk_owner の呼び出しが見つからない')
  return src.replace(call, 'chk_deps')
}
const SHELL_JOINT = '    owner:joint) die 1 "${JOINT_MSG}。gh は呼んでいません。" ;;\n'

test('(am2) spec の検証を外した変異でも、owner:joint はロック・gh より前のシェルの分岐で案内文を出して止まる', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  assert.ok(src.includes(SHELL_JOINT), 'シェルの owner:joint の分岐が見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  try {
    const runMutant = (body) => {
      const ctx = setup()
      try {
        const mutant = withLib(mdir)
        writeFileSync(mutant, body)
        const spec = LEAF_SPEC()
        spec.children[1].owner = 'owner:joint'
        const r = run(ctx, { spec, script: mutant })
        return { r, calls: ghCalls(ctx), stateMade: existsSync(ctx.state), labels: db(ctx).labels }
      } finally { cleanup(ctx) }
    }
    const one = runMutant(NO_CHK_OWNER(src))
    assert.equal(one.r.status, 1, one.r.stderr)
    assert.match(one.r.stderr, JOINT_PATH, 'シェルの owner:joint の分岐の案内文が出ていない')
    assert.doesNotMatch(one.r.stderr, /未知の owner ラベル/, '未知の値の経路で止まった')
    assert.deepEqual(one.calls, [], 'gh を呼んだ')
    assert.ok(!one.stateMade, '状態ファイルを作った')
    assert.ok(!one.labels.includes('owner:joint'), 'owner:joint のラベルを作った')
    // 弁別の確認: シェルの分岐も消すと `*)` で止まり、上の照合は通らない（exit 1・gh 0 回だけでは区別できない）
    const two = runMutant(NO_CHK_OWNER(src).replace(SHELL_JOINT, ''))
    assert.equal(two.r.status, 1, two.r.stderr)
    assert.deepEqual(two.calls, [])
    assert.doesNotMatch(two.r.stderr, JOINT_PATH, '分岐を消しても案内文が出た（照合が分岐を区別していない）')
    assert.match(two.r.stderr, /未知の owner ラベル: owner:joint/)
  } finally { rmSync(mdir, { recursive: true, force: true }) }
})

test('(am4) 途中で止まって状態ファイルが残った後、spec を owner:joint に変えて再実行すると exit 1・gh 0 回・状態ファイルはバイト不変', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, NO_CHK_OWNER(src))
    // 実物（spec の検証で止まる）と、spec の検証を外した変異（シェルの分岐で止まる）の両方で確かめる
    for (const [name, script] of [['実物', SCRIPT], ['spec の検証なし', mutant]]) {
      // 作成の通し番号: 1 phase, 2 A, 3 B。B の作成で止め、phase と A を状態ファイルに残す
      const ctx = setup(newDb({ fail: { createFrom: 3 } }))
      try {
        const first = run(ctx, { spec: LEAF_SPEC() })
        assert.equal(first.status, 3, `${name}: ${first.stderr}`)
        assert.ok(existsSync(ctx.state), `${name}: 前提: 状態ファイルが残る`)
        patchDb(ctx, (d) => { d.fail = {} })
        const before = readFileSync(ctx.state)
        const dbBefore = readFileSync(ctx.dbPath)
        writeFileSync(ctx.logPath, '')
        const spec = LEAF_SPEC()
        spec.children[1].owner = 'owner:joint'
        const r = run(ctx, { spec, script })
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.match(r.stderr, /owner:joint は新規に発行しない。/, name)
        assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
        assert.ok(readFileSync(ctx.state).equals(before), `${name}: 状態ファイルが変わった`)
        assert.ok(readFileSync(ctx.dbPath).equals(dbBefore), `${name}: 偽 gh の DB が変わった`)
      } finally { cleanup(ctx) }
    }
  } finally { rmSync(mdir, { recursive: true, force: true }) }
})

test('(am3) SKILL.md Step 4 の人の作業の雛形（4 節）と反映の雛形（<host/owner/repo> のままと実値に置き換えた形）を本文にした 3 段は、スクリプトの検証を通って起票され、依存抽出は ## 前提 の番号だけを拾う', () => {
  const md = readSkillDoc(SKILL_MD)
  const tpl = [...stepSection(md, 4).matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => /^## 人がやること$/m.test(b))
  assert.ok(tpl, 'Step 4 に人の作業の雛形が無い')
  const ctx = setup()
  try {
    // 反映の本文は Step 4 の反映の雛形の節を持つ（本文中の `## 前提`・`gh issue view <前提の番号> --repo <host/owner/repo> …` が依存の表現として
    // 拒否されず、implement-issue-tree の依存抽出にも読まれないこと）
    const reflectTpl = [...stepSection(md, 4).matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => /^## 人の作業の結果$/m.test(b))
    assert.ok(reflectTpl, 'Step 4 に反映の雛形が無い')
    const reflectBody = `## 概要\n\n人の作業の結果を手順書へ反映する。\n\n${reflectTpl}`
    // spec を書く時点で <host/owner/repo> を対象リポジトリの実際の値（ホストを含む。github.com でも省かない）へ置き換えた本文
    // （Step 4 の説明どおりの使い方）
    assert.ok(reflectTpl.includes('--repo <host/owner/repo> '), '前提: 反映の雛形に --repo <host/owner/repo> がある')
    const realBody = `## 概要\n\n人の作業の結果を設定へ反映する。\n\n${reflectTpl.replaceAll('<host/owner/repo>', 'github.com/Acme/API-2')}`
    assert.ok(realBody.includes('--repo github.com/Acme/API-2 ') && !realBody.includes('<host/owner/repo>'), '前提: 実値に置き換わっている')
    const spec = LEAF_SPEC()
    spec.children = [
      node('docs: 手順と記録票を作る'),
      { title: 'chore: 人が作業する', body: tpl, owner: 'owner:human', depends_on: ['c0'] },
      { title: 'docs: 結果を反映する', body: reflectBody, depends_on: ['c1'] },
      { title: 'docs: 結果を設定へ反映する', body: realBody, depends_on: ['c1'] },
    ]
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    const prep = byTitle(d, 'docs: 手順と記録票を作る').number
    const human = byTitle(d, 'chore: 人が作業する')
    assert.deepEqual(human.labels, ['phase:1', 'owner:human'])
    // 雛形のフェンスの中身は改行で終わるので、スクリプトは空行 1 つを挟んで ## 前提 を足す
    assert.ok(tpl.endsWith('\n'), '前提: 雛形が改行で終わる')
    assert.equal(bodyOf(human), `${tpl}\n## 前提\n\n- #${prep}\n`, '雛形の後ろに準備への前提が付く')
    const reflect = byTitle(d, 'docs: 結果を反映する')
    assert.equal(bodyOf(reflect), `${reflectBody}\n## 前提\n\n- #${human.number}\n`, '反映の本文の後ろに人の作業への前提が付く')
    const real = byTitle(d, 'docs: 結果を設定へ反映する')
    assert.equal(bodyOf(real), `${realBody}\n## 前提\n\n- #${human.number}\n`, '実値に置き換えた反映の本文の後ろに人の作業への前提が付く')
    // implement-issue-tree の依存抽出は、雛形の文を依存として読まず、## 前提 の番号だけを拾う
    if (existsSync(DECLARED_DEPS)) {
      assert.deepEqual(depsOf(human.body), [prep])
      assert.deepEqual(depsOf(reflect.body), [human.number])
      assert.deepEqual(depsOf(real.body), [human.number])
    }
    // 起票順は spec の並び（準備 → 人の作業 → 反映）
    const created = d.ops.filter((o) => o.op === 'create').map((o) => o.title)
    assert.deepEqual(created.slice(1), ['docs: 手順と記録票を作る', 'chore: 人が作業する', 'docs: 結果を反映する', 'docs: 結果を設定へ反映する'])
  } finally { cleanup(ctx) }
})

// ---- 検証のフェンス: 状態ファイルの番号の重複 ----

test('(al) 検証のフェンスは状態ファイルの番号の重複（別のキー・ルート）を不一致として exit 1', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    const good = readFileSync(ctx.state, 'utf8')
    for (const [name, to] of [['別のキーと同じ', 501], ['ルートと同じ', ROOT]]) {
      writeFileSync(ctx.state, good.replace('"key":"c1","number":502', `"key":"c1","number":${to}`))
      assert.notEqual(readFileSync(ctx.state, 'utf8'), good, '前提: c1 の行を書き換えた')
      const v = runVerify(ctx, { SPEC_FILE: ctx.spec, STATE_FILE: ctx.state }, { expectGh: false })
      assert.equal(v.status, 1, `${name}: ${v.stdout}${v.stderr}`)
      assert.match(v.stdout, new RegExp(`^不一致: .*#${to}`, 'm'), name)
    }
  } finally { cleanup(ctx) }
})

// ---- depends_on_issues の参照先の確認（最初の書き込みより前）----
// spec の検証は番号の形しか見ないので、PR の番号を書いても起票・紐付けが通り、`## 前提` に PR が載っていた（Step 7 の
// 人の作業の表は前提が PR だと止まる）。スクリプトは最初の書き込みの前に参照先を 1 件ずつ読み、対象リポジトリの issue
// （PR ではない。open・closed は問わない）でなければ、その番号を書いた要素のパスを出して止める

// 参照先の spec: 同じ番号を child と sub の 2 か所に書く（取得が 1 回であることと、パスが両方出ることを見る）
const DEP_SPEC = (n) => ({
  phase: { ...PHASE },
  children: [
    node('feat: A', { depends_on_issues: [n] }),
    node('feat: 親 B', { subs: [node('feat: b0'), node('feat: b1', { depends_on_issues: [n] })] }),
  ],
})
const DEP_PATHS = ['children[0].depends_on_issues', 'children[1].subs[1].depends_on_issues']
const issueGets = (ctx, n) => ghCalls(ctx).filter((a) => a[0] === 'api' && a.includes(`repos/o/r/issues/${n}`)).length
const assertNoWrites = (ctx, r, name) => {
  assert.deepEqual(writes(ctx), [], `${name}: 書き込んだ`)
  assert.deepEqual(db(ctx).ops, [], `${name}: 作成・紐付けした`)
  assert.ok(!existsSync(ctx.state), `${name}: 状態ファイルを作った`)
  assert.ok(!existsSync(`${ctx.state}.lock`), `${name}: ロックが残った`)
  assert.deepEqual(r.leftovers, [], `${name}: 一時ファイルが残った`)
}
const EXT = 77

test('(dep1) depends_on_issues の参照先が PR・別リポジトリなら、書き込み 0 件で exit 1 にし、その番号を書いた要素のパスをすべて出す', () => {
  for (const bash of BASHES) {
    for (const [name, extra, why] of [
      ['PR', { pr: true }, /PR である/],
      ['別リポジトリ', { raw: { repository_url: 'https://api.github.com/repos/o/other' } }, /対象リポジトリの issue ではない/],
      ['repository_url が無い', { rawOmit: ['repository_url'] }, /対象リポジトリの issue ではない/],
    ]) {
      const ctx = setup(withIssues(newDb(), [EXT], extra))
      try {
        const r = run(ctx, { spec: DEP_SPEC(EXT), bash })
        assert.equal(r.status, 1, `${name} [${bash}]: ${r.stderr}`)
        for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `${name}: ${p} が出ていない: ${r.stderr}`)
        assert.match(r.stderr, new RegExp(`#${EXT} は`), name)
        assert.match(r.stderr, why, name)
        assert.match(r.stderr, /書き込みは行っていません/, name)
        assert.equal(issueGets(ctx, EXT), 1, `${name}: 同じ番号を 2 回以上読んだ`)
        assertNoWrites(ctx, r, name)
      } finally { cleanup(ctx) }
    }
  }
})

test('(dep2) depends_on_issues の参照先を読めない（存在しない・取得の失敗）、応答の形が崩れている（番号の食い違い・number が無い）なら、書き込み 0 件で exit 3', () => {
  for (const bash of BASHES) {
    for (const [name, mk, why] of [
      ['存在しない番号', () => newDb(), /読めません/],
      ['取得の失敗', () => withIssues(newDb({ fail: { issueGet: [EXT] } }), [EXT]), /読めません/],
      ['応答の番号の食い違い', () => withIssues(newDb({ fail: { issueWrongNumber: [EXT] } }), [EXT]), /応答の番号が違う/],
      ['応答の number が無い', () => withIssues(newDb(), [EXT], { rawOmit: ['number'] }), /応答の番号が違う/],
    ]) {
      const ctx = setup(mk())
      try {
        const r = run(ctx, { spec: DEP_SPEC(EXT), bash })
        assert.equal(r.status, 3, `${name} [${bash}]: ${r.stderr}`)
        for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `${name}: ${p} が出ていない: ${r.stderr}`)
        assert.match(r.stderr, new RegExp(`#${EXT} `), name)
        assert.match(r.stderr, why, name)
        assert.match(r.stderr, /書き込みは行っていません/, name)
        assert.equal(issueGets(ctx, EXT), 1, `${name}: 同じ番号を 2 回以上読んだ`)
        assertNoWrites(ctx, r, name)
      } finally { cleanup(ctx) }
    }
  }
})

test('(dep3) 参照先の応答が JSON でない・配列なら、書き込み 0 件で exit 3（判定できない値は中止側に倒す）', () => {
  // 偽 gh の応答を差し替えるため、issues/<EXT> の GET だけを横取りして固定の文字列を返す（横取りした呼び出しはログに残らない）
  for (const [name, body] of [['JSON でない', 'not json'], ['配列', '[]'], ['空', '']]) {
    const ctx = setup(withIssues(newDb(), [EXT]))
    try {
      writeFileSync(join(ctx.bin, 'gh'), `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "repos/o/r/issues/${EXT}" ]; then printf '%s' '${body}'; exit 0; fi\ndone\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })
      const r = run(ctx, { spec: DEP_SPEC(EXT) })
      assert.equal(r.status, 3, `${name}: ${r.stderr}`)
      for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `${name}: ${p} が出ていない: ${r.stderr}`)
      assert.match(r.stderr, /書き込みは行っていません/, name)
      assertNoWrites(ctx, r, name)
    } finally { cleanup(ctx) }
  }
})

test('(dep4) 対照: 参照先が open・closed の issue なら従来どおり作成し、## 前提 に出る。同じ番号の取得は 1 回', () => {
  for (const bash of BASHES) {
    for (const state of ['open', 'closed']) {
      const ctx = setup(withIssues(newDb(), [EXT], { state }))
      try {
        const r = run(ctx, { spec: DEP_SPEC(EXT), bash })
        assert.equal(r.status, 0, `${state} [${bash}]: ${r.stderr}`)
        const d = db(ctx)
        assert.ok(byTitle(d, 'feat: A').body.endsWith(`\n## 前提\n\n- #${EXT}\n`), state)
        assert.ok(byTitle(d, 'feat: b1').body.endsWith(`\n## 前提\n\n- #${EXT}\n`), state)
        assert.equal(issueGets(ctx, EXT), 1, `${state}: 同じ番号を 2 回以上読んだ`)
        // 参照先の確認は最初の書き込みより前
        const calls = ghCalls(ctx)
        const firstWrite = calls.findIndex((a) => (a[0] === 'label' && a[1] === 'create') || (a[0] === 'issue' && a[1] === 'create'))
        const get = calls.findIndex((a) => a[0] === 'api' && a.includes(`repos/o/r/issues/${EXT}`))
        assert.ok(get >= 0 && get < firstWrite, `${state}: 参照先の確認が書き込みより後`)
        assert.equal(r.lastLine, `result=created root=${ROOT} phase=1 phase_number=${byTitle(d, PHASE.title).number} children=2`)
      } finally { cleanup(ctx) }
    }
  }
})

test('(dep5) 再開: 途中で止まった後に参照先が PR になっていれば、これから作る要素の分だけで止め（新たな書き込み 0 件で exit 1）、その要素の spec を直せば進む', () => {
  for (const bash of BASHES) {
    // 5 回目の作成（feat: b1）で止める（作成順は Phase 親 → A → 親 B → b0 → b1）。depends_on_issues を持つ A は作成済みで
    // 状態ファイルにあり、b1 は未作成。再開で確かめるのは b1 の分だけ
    const ctx = setup(withIssues(newDb({ fail: { createFrom: 5 } }), [EXT]))
    try {
      const first = run(ctx, { spec: DEP_SPEC(EXT), bash })
      assert.equal(first.status, 3, first.stderr)
      assert.match(readFileSync(ctx.state, 'utf8'), /"key":"c0"/, '前提: A は作成済み')
      const stateBefore = readFileSync(ctx.state, 'utf8')
      const opsBefore = db(ctx).ops.length
      patchDb(ctx, (d) => { d.fail = {}; d.issues[String(EXT)].pr = true })
      writeFileSync(ctx.logPath, '')
      const r = run(ctx, { bash })
      assert.equal(r.status, 1, r.stderr)
      assert.ok(r.stderr.includes(DEP_PATHS[1]), `${DEP_PATHS[1]} が出ていない: ${r.stderr}`)
      assert.ok(!r.stderr.includes(DEP_PATHS[0]), `作成済みの ${DEP_PATHS[0]} まで確かめた: ${r.stderr}`)
      assert.match(r.stderr, /PR である/)
      assert.deepEqual(writes(ctx), [], '再開で書き込んだ')
      assert.equal(db(ctx).ops.length, opsBefore, '再開で作成・紐付けした')
      assert.equal(readFileSync(ctx.state, 'utf8'), stateBefore, '状態ファイルを変えた')
      assert.ok(!existsSync(`${ctx.state}.lock`), 'ロックが残った')
      // 未作成の b1 の spec は直せる。PR の番号を外せば、同じ状態ファイルで最後まで進む
      const fixed = DEP_SPEC(EXT)
      delete fixed.children[1].subs[1].depends_on_issues
      writeFileSync(ctx.logPath, '')
      const again = run(ctx, { spec: fixed, bash })
      assert.equal(again.status, 0, again.stderr)
      assert.equal(issueGets(ctx, EXT), 0, '作成済みの要素の分を読んだ')
      assert.equal(bodyOf(byTitle(db(ctx), 'feat: b1')), node('feat: b1').body)
    } finally { cleanup(ctx) }
  }
})

test('(dep6) 再開: depends_on_issues を持つ要素がすべて作成済みなら、参照先を読まない（後から読めなくなっても再開が進む）', () => {
  for (const bash of BASHES) {
    // 3 回目の作成（親 B）で止める。depends_on_issues を持つのは作成済みの A だけ
    const spec = DEP_SPEC(EXT)
    delete spec.children[1].subs[1].depends_on_issues
    const ctx = setup(withIssues(newDb({ fail: { createFrom: 3 } }), [EXT]))
    try {
      const first = run(ctx, { spec, bash })
      assert.equal(first.status, 3, first.stderr)
      assert.equal(issueGets(ctx, EXT), 1, '前提: 1 回目は A の分を読んだ')
      assert.ok(byTitle(db(ctx), 'feat: A').body.endsWith(`\n## 前提\n\n- #${EXT}\n`), '前提: A は作成済み')
      // 参照先を消す（偽 gh は 404 を返す）。作成済みの A の spec は変えられないので、確かめ直すと再開が進めなくなる
      patchDb(ctx, (d) => { d.fail = {}; delete d.issues[String(EXT)] })
      writeFileSync(ctx.logPath, '')
      const r = run(ctx, { bash })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(issueGets(ctx, EXT), 0, '作成済みの要素の分を読んだ')
    } finally { cleanup(ctx) }
  }
})

// 偽 gh の前に挟む shim: 呼ばれるたびに stdin を読み切ってから偽 gh へ渡す（stdin を読む gh の再現。ループの本体の gh が
// here-string の残りの行を食べると、確認が先頭の 1 件で黙って終わる）
const drainStdinGh = (ctx) => writeFileSync(join(ctx.bin, 'gh'), `#!/bin/sh\ncat >/dev/null\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })

test('(dep7) 番号を 2 種類書くと 2 つとも確かめる: 正常な番号 → PR の番号の順でも PR で止まり、両方を 1 回ずつ読む（stdin を読む gh でも同じ）', () => {
  for (const bash of BASHES) {
    for (const drain of [false, true]) {
      const name = `${drain ? 'stdin を読む gh' : '偽 gh'} [${bash}]`
      // 確かめる順は番号の昇順（5 → 77）。先頭の 5 だけ読んで抜ける退行では 77 の PR を見逃す
      const ctx = setup(withIssues(withIssues(newDb(), [5]), [EXT], { pr: true }))
      try {
        if (drain) drainStdinGh(ctx)
        const r = run(ctx, { spec: { phase: { ...PHASE }, children: [node('feat: A', { depends_on_issues: [5, EXT] })] }, bash })
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.ok(r.stderr.includes(`spec: children[0].depends_on_issues: #${EXT} は`), `${name}: PR の番号のパスが出ていない: ${r.stderr}`)
        assert.match(r.stderr, /PR である/, name)
        assert.ok(!r.stderr.includes('#5 '), `${name}: 正常な番号で止まった: ${r.stderr}`)
        assert.equal(issueGets(ctx, 5), 1, `${name}: #5 を 1 回読んでいない`)
        assert.equal(issueGets(ctx, EXT), 1, `${name}: #${EXT} を 1 回読んでいない`)
        assertNoWrites(ctx, r, name)
      } finally { cleanup(ctx) }
    }
  }
})

test('(dep7b) 再開時の状態ファイルの番号の照合も、stdin を読む gh で途中で抜けずに全件を照合して進む', () => {
  for (const bash of BASHES) {
    // 4 回目の作成（b0）で止める。状態ファイルには Phase 親・A・親 B の 3 件が記録される
    const ctx = setup(withIssues(newDb({ fail: { createFrom: 4 } }), [EXT]))
    try {
      const first = run(ctx, { spec: DEP_SPEC(EXT), bash })
      assert.equal(first.status, 3, first.stderr)
      const keys = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l).key)
      assert.deepEqual(keys, ['phase', 'c0', 'c1'], '前提: 3 件が記録されている')
      patchDb(ctx, (d) => { d.fail = {} })
      drainStdinGh(ctx)
      writeFileSync(ctx.logPath, '')
      const r = run(ctx, { bash })
      assert.equal(r.status, 0, `[${bash}]: ${r.stderr}`)
      const d = db(ctx)
      // 記録した 3 件をすべて読んで照合した（Phase 親・A・親 B）
      for (const t of [PHASE.title, 'feat: A', 'feat: 親 B']) {
        assert.ok(ghCalls(ctx).some((a) => a[0] === 'api' && a.includes(`repos/o/r/issues/${byTitle(d, t).number}`)), `${t} を照合していない`)
      }
    } finally { cleanup(ctx) }
  }
})

test('(dep8) 判定は PR → 別リポジトリ → 番号の食い違いの順: 移管された issue（別リポジトリ・別の番号）は exit 1、番号も repository_url も無い応答も exit 1', () => {
  for (const bash of BASHES) {
    for (const [name, extra, code, why] of [
      ['移管された issue', { raw: { number: 9123, repository_url: 'https://api.github.com/repos/o/other' } }, 1, /対象リポジトリの issue ではない/],
      ['番号の違う PR', { pr: true, raw: { number: 9124 } }, 1, /PR である/],
      ['number も repository_url も無い', { rawOmit: ['number', 'repository_url'] }, 1, /repository_url が無い/],
      // 対照: 対象リポジトリの issue で番号だけが違う応答は、判定できない側（exit 3）のまま
      ['対象リポジトリで番号だけ違う', { raw: { number: 9125 } }, 3, /応答の番号が違う/],
    ]) {
      const ctx = setup(withIssues(newDb(), [EXT], extra))
      try {
        const r = run(ctx, { spec: DEP_SPEC(EXT), bash })
        assert.equal(r.status, code, `${name} [${bash}]: ${r.stderr}`)
        for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `${name}: ${p} が出ていない: ${r.stderr}`)
        assert.match(r.stderr, why, name)
        assertNoWrites(ctx, r, name)
      } finally { cleanup(ctx) }
    }
  }
})

test('(dep9) 1 つの要素に同じ番号を 2 回書いてもパスは 1 回だけ出し、パスは spec の順（children[2] → children[10]）に並ぶ', () => {
  const children = Array.from({ length: 11 }, (_, i) => node(`feat: C${i}`))
  children[2].depends_on_issues = [EXT, EXT]
  children[10].depends_on_issues = [EXT]
  const ctx = setup(withIssues(newDb(), [EXT], { pr: true }))
  try {
    const r = run(ctx, { spec: { phase: { ...PHASE }, children } })
    assert.equal(r.status, 1, r.stderr)
    assert.ok(r.stderr.includes(`spec: children[2].depends_on_issues・children[10].depends_on_issues: #${EXT} は`), r.stderr)
    assert.equal(r.stderr.split('children[2].depends_on_issues').length - 1, 1, `パスが重複した: ${r.stderr}`)
    assert.equal(issueGets(ctx, EXT), 1)
    assertNoWrites(ctx, r, 'dep9')
  } finally { cleanup(ctx) }
})

test('(dep10) depends_on_issues にルート・番号の決まっている Phase 親（探索・--phase-number・状態ファイル）を書くと、書き込み 0 件で exit 1', () => {
  for (const bash of BASHES) {
    // ルート
    {
      const ctx = setup()
      try {
        const r = run(ctx, { spec: DEP_SPEC(ROOT), bash })
        assert.equal(r.status, 1, `ルート [${bash}]: ${r.stderr}`)
        for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `ルート: ${p} が出ていない: ${r.stderr}`)
        assert.match(r.stderr, new RegExp(`#${ROOT} はルートです`))
        assertNoWrites(ctx, r, 'ルート')
      } finally { cleanup(ctx) }
    }
    // 探索で決まった既存の Phase 親（#1002）と、--phase-number で指定した Phase 親（#1005）
    for (const [name, mk, extraArgs, n] of [
      ['探索', () => treeWithPhases(5, 2), [], 1002],
      ['--phase-number', () => treeWithPhases(10, 7), ['--phase-number', '1005'], 1005],
    ]) {
      const ctx = setup(mk())
      try {
        writeFileSync(ctx.spec, JSON.stringify(DEP_SPEC(n)))
        const r = run(ctx, { bash, args: ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state, ...extraArgs] })
        assert.equal(r.status, 1, `${name} [${bash}]: ${r.stderr}`)
        for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `${name}: ${p} が出ていない: ${r.stderr}`)
        assert.match(r.stderr, new RegExp(`#${n} はこの Phase の親です`), name)
        assertNoWrites(ctx, r, name)
      } finally { cleanup(ctx) }
    }
    // 対照: ルート直下の Phase 親以外の issue（#1001）は祖先ではないので通る
    {
      const ctx = setup(treeWithPhases(5, 2))
      try {
        const r = run(ctx, { spec: DEP_SPEC(1001), bash })
        assert.equal(r.status, 0, `対照 [${bash}]: ${r.stderr}`)
        assert.ok(byTitle(db(ctx), 'feat: A').body.endsWith('\n## 前提\n\n- #1001\n'))
      } finally { cleanup(ctx) }
    }
    // 状態ファイル: 新設した Phase 親の番号は初回には無いので比べず、再開ではこれから作る要素の分で止める
    {
      const ctx = setup(newDb({ fail: { createFrom: 2 } }))
      try {
        const spec = { phase: { ...PHASE }, children: [node('feat: A'), node('feat: B')] }
        const first = run(ctx, { spec, bash })
        assert.equal(first.status, 3, first.stderr)
        const phaseNumber = byTitle(db(ctx), PHASE.title).number
        const stateBefore = readFileSync(ctx.state, 'utf8')
        const opsBefore = db(ctx).ops.length
        patchDb(ctx, (d) => { d.fail = {} })
        writeFileSync(ctx.logPath, '')
        spec.children[1].depends_on_issues = [phaseNumber]
        const r = run(ctx, { spec, bash })
        assert.equal(r.status, 1, `状態ファイル [${bash}]: ${r.stderr}`)
        assert.ok(r.stderr.includes('children[1].depends_on_issues'), r.stderr)
        assert.match(r.stderr, new RegExp(`#${phaseNumber} はこの Phase の親です`))
        assert.deepEqual(writes(ctx), [], '再開で書き込んだ')
        assert.equal(db(ctx).ops.length, opsBefore, '再開で作成・紐付けした')
        assert.equal(readFileSync(ctx.state, 'utf8'), stateBefore, '状態ファイルを変えた')
        assert.ok(!existsSync(`${ctx.state}.lock`), 'ロックが残った')
      } finally { cleanup(ctx) }
    }
  }
})

test('(dep11) repository_url は GHES（/api/v3/repos/…）・大小の違いでも対象リポジトリと判定し、gh が stdout にエラー本文を出して非ゼロで終われば exit 3', () => {
  // GHES: 偽 gh の repository_url は https://<host>/api/v3/repos/<slug>
  {
    const ctx = setup(withIssues(newDb({ repo: { host: 'ghe.example.com', slug: 'acme/app' } }), [EXT]))
    try {
      const r = run(ctx, { spec: DEP_SPEC(EXT) })
      assert.equal(r.status, 0, `GHES: ${r.stderr}`)
      assert.equal(ghCalls(ctx).filter((a) => a[0] === 'api' && a.includes(`repos/acme/app/issues/${EXT}`)).length, 1)
      assert.ok(byTitle(db(ctx), 'feat: A').body.endsWith(`\n## 前提\n\n- #${EXT}\n`))
    } finally { cleanup(ctx) }
    // 対照: 同じ GHES の別リポジトリは止める
    const ctx2 = setup(withIssues(newDb({ repo: { host: 'ghe.example.com', slug: 'acme/app' } }), [EXT], { raw: { repository_url: 'https://ghe.example.com/api/v3/repos/acme/other' } }))
    try {
      const r = run(ctx2, { spec: DEP_SPEC(EXT) })
      assert.equal(r.status, 1, `GHES の別リポジトリ: ${r.stderr}`)
      assert.match(r.stderr, /対象リポジトリの issue ではない/)
      assertNoWrites(ctx2, r, 'GHES の別リポジトリ')
    } finally { cleanup(ctx2) }
  }
  // 大小の違い（GitHub はリポジトリ名の大小を区別しない）
  {
    const ctx = setup(withIssues(newDb(), [EXT], { raw: { repository_url: 'https://api.github.com/repos/O/R' } }))
    try {
      const r = run(ctx, { spec: DEP_SPEC(EXT) })
      assert.equal(r.status, 0, `大小の違い: ${r.stderr}`)
    } finally { cleanup(ctx) }
  }
  // gh api は HTTP のエラーで応答本文（JSON）を stdout に出して非ゼロで終わる。本文を issue として判定せず、読めないとして止める
  {
    const ctx = setup(withIssues(newDb(), [EXT]))
    try {
      const errBody = '{"message":"Not Found","documentation_url":"https://docs.github.com/rest/issues/issues","status":"404"}'
      writeFileSync(join(ctx.bin, 'gh'), `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "repos/o/r/issues/${EXT}" ]; then printf '%s' '${errBody}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi\ndone\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })
      const r = run(ctx, { spec: DEP_SPEC(EXT) })
      assert.equal(r.status, 3, `stdout のエラー本文: ${r.stderr}`)
      for (const p of DEP_PATHS) assert.ok(r.stderr.includes(p), `${p} が出ていない: ${r.stderr}`)
      assert.match(r.stderr, new RegExp(`#${EXT} を github\\.com/o/r の issue として読めません`))
      assertNoWrites(ctx, r, 'stdout のエラー本文')
    } finally { cleanup(ctx) }
  }
})

// ---- depends_on_issues の祖先: 要素（child・sub）× 祖先（ルート・Phase 親・親 child）× 経路（新規実行・再開）----
// 新規実行のルート・Phase 親（探索・--phase-number）と再開の child × Phase 親は (dep10)。新規実行の親 child は、まだ作られて
// おらず番号が無いので対象外。再開では、状態ファイルに作成済みの親 child が記録された未作成の sub が、その番号を
// depends_on_issues に書けた（depends_on のパスでは拒否していた祖先が、番号では起票され、implement-issue-tree は待たない）

test('(dep12) 再開: 未作成の sub の depends_on_issues に作成済みの親 child の番号を書くと、書き込み 0 件で exit 1 にし、その sub のパスだけを出す。ルート・Phase 親も再開で止まり、別の child の番号は通る', () => {
  for (const bash of BASHES) {
    // 作成順は Phase 親 → A → 親 B → b0 → b1 → C。4 回目（b0）で止め、Phase 親・A・親 B を作成済みにする
    const ctx = setup(newDb({ fail: { createFrom: 4 } }))
    try {
      const base = () => ({ phase: { ...PHASE }, children: [node('feat: A'), node('feat: 親 B', { subs: [node('feat: b0'), node('feat: b1')] }), node('feat: C')] })
      const first = run(ctx, { spec: base(), bash })
      assert.equal(first.status, 3, first.stderr)
      const d0 = db(ctx)
      const nA = byTitle(d0, 'feat: A').number
      const nB = byTitle(d0, 'feat: 親 B').number
      const nP = byTitle(d0, PHASE.title).number
      const stateBefore = readFileSync(ctx.state, 'utf8')
      assert.match(stateBefore, /"key":"c1"/, '前提: 親 B は作成済み')
      assert.doesNotMatch(stateBefore, /"key":"c1\.s[01]"/, '前提: b0・b1 は未作成')
      patchDb(ctx, (d) => { d.fail = {} })
      const opsBefore = db(ctx).ops.length
      const stop = (name, mutate, want, paths, absent = []) => {
        const spec = base()
        mutate(spec)
        writeFileSync(ctx.logPath, '')
        const r = run(ctx, { spec, bash })
        assert.equal(r.status, 1, `${name} [${bash}]: ${r.stderr}`)
        for (const p of paths) assert.ok(r.stderr.includes(p), `${name}: ${p} が出ていない: ${r.stderr}`)
        for (const p of absent) assert.ok(!r.stderr.includes(p), `${name}: 祖先でない ${p} まで出た: ${r.stderr}`)
        assert.match(r.stderr, want, name)
        assert.match(r.stderr, /書き込みは行っていません/, name)
        assert.match(r.stderr, /implement-issue-tree は祖先〔ルート・Phase 親・親 child〕への依存を無視するので、前提に書いても完了条件として効かない/, name)
        assert.deepEqual(writes(ctx), [], `${name}: 書き込んだ`)
        assert.equal(db(ctx).ops.length, opsBefore, `${name}: 作成・紐付けした`)
        assert.equal(readFileSync(ctx.state, 'utf8'), stateBefore, `${name}: 状態ファイルを変えた`)
        assert.ok(!existsSync(`${ctx.state}.lock`), `${name}: ロックが残った`)
        assert.deepEqual(r.leftovers, [], `${name}: 一時ファイルが残った`)
      }
      const B1 = 'children[1].subs[1].depends_on_issues'
      stop('sub × 親 child', (s) => { s.children[1].subs[1].depends_on_issues = [nB] }, new RegExp(`#${nB} は親 child（c1）です`), [B1])
      // 同じ番号を親でない C にも書いても、止める理由に出すのは親 child を指した sub だけ
      stop('sub × 親 child（親でない C にも同じ番号）', (s) => { s.children[1].subs[1].depends_on_issues = [nB]; s.children[2].depends_on_issues = [nB] },
        new RegExp(`#${nB} は親 child（c1）です`), [B1], ['children[2].depends_on_issues'])
      stop('2 つの sub × 親 child', (s) => { s.children[1].subs[0].depends_on_issues = [nB]; s.children[1].subs[1].depends_on_issues = [7, nB] },
        new RegExp(`#${nB} は親 child（c1）です`), ['children[1].subs[0].depends_on_issues', B1])
      stop('sub × ルート', (s) => { s.children[1].subs[1].depends_on_issues = [ROOT] }, new RegExp(`#${ROOT} はルートです`), [B1])
      stop('child × ルート', (s) => { s.children[2].depends_on_issues = [ROOT] }, new RegExp(`#${ROOT} はルートです`), ['children[2].depends_on_issues'])
      stop('sub × Phase 親', (s) => { s.children[1].subs[1].depends_on_issues = [nP] }, new RegExp(`#${nP} はこの Phase の親です`), [B1])
      // 対照: sub に別の child（A）の番号、親でない C に親 B の番号を書けば祖先ではないので通り、## 前提 に出る
      const ok = base()
      ok.children[1].subs[1].depends_on_issues = [nA]
      ok.children[2].depends_on_issues = [nB]
      writeFileSync(ctx.logPath, '')
      const r = run(ctx, { spec: ok, bash })
      assert.equal(r.status, 0, `対照 [${bash}]: ${r.stderr}`)
      const d = db(ctx)
      assert.ok(byTitle(d, 'feat: b1').body.endsWith(`\n## 前提\n\n- #${nA}\n`), byTitle(d, 'feat: b1').body)
      assert.ok(byTitle(d, 'feat: C').body.endsWith(`\n## 前提\n\n- #${nB}\n`), byTitle(d, 'feat: C').body)
      assert.equal(Object.values(d.issues).filter((i) => i.title === 'feat: 親 B').length, 1, '親 B を作り直した')
    } finally { cleanup(ctx) }
  }
})

// 対照（#938）: 作成済みの sub は親 child の照合の対象外。再開で b0（作成済み）が親 B の番号を持っていても止まらず、
// 未作成の b1 だけを作る。さらに D_PARENT の「作成済みの sub を除く」select を消した変異では同じ再開が exit 1 になる
// （対照が空振りしていない証拠）
test('(dep13) 再開: 作成済みの sub が親 child の番号を依存に持っていても、親 child の照合の対象外で再開が通る（select を消した変異は止まる）', () => {
  const FILTER = '| select(any($created[]; . == $k) | not)\n    | select(.value | (if has("depends_on_issues")'
  const src = readFileSync(SCRIPT, 'utf8')
  assert.ok(src.includes(FILTER), 'D_PARENT の select が見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace(FILTER, '| select(.value | (if has("depends_on_issues")'))
    for (const bash of BASHES) {
      // 作成順は Phase 親 → A → 親 B → b0 → b1 → C。5 回目（b1）で止め、b0 まで作成済みにする
      const ctx = setup(newDb({ fail: { createFrom: 5 } }))
      try {
        const base = () => ({ phase: { ...PHASE }, children: [node('feat: A'), node('feat: 親 B', { subs: [node('feat: b0'), node('feat: b1')] }), node('feat: C')] })
        const first = run(ctx, { spec: base(), bash })
        assert.equal(first.status, 3, first.stderr)
        const nB = byTitle(db(ctx), 'feat: 親 B').number
        const rows = readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
        assert.ok(rows.some((r) => r.key === 'c1.s0'), '前提: b0 は作成済み')
        assert.ok(!rows.some((r) => r.key === 'c1.s1'), '前提: b1 は未作成')
        // b0 の spec（spec の依存を変えると状態ファイルとの食い違いで止まるので、状態ファイルの記録も同じ内容にそろえる）
        const row = rows.find((r) => r.key === 'c1.s0')
        row.spec.depends_on_issues = [nB]
        writeFileSync(ctx.state, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`)
        const resumed = () => { const s = base(); s.children[1].subs[0].depends_on_issues = [nB]; return s }
        // 再開時は実物の本文の ## 前提 も記録と照合する（#930）ので、実物の b0 の本文も記録に合わせる
        patchDb(ctx, (d) => { d.fail = {}; const b0 = d.issues[row.number]; b0.body = `${b0.body}\n\n## 前提\n\n- #${nB}\n` })
        // 変異（対照）: 作成済みの b0 まで親 child の照合に掛かり、exit 1 になる
        const m = run(ctx, { spec: resumed(), bash, script: mutant })
        assert.equal(m.status, 1, `変異が止まらない [${bash}]: ${m.stderr}`)
        assert.match(m.stderr, /children\[1\]\.subs\[0\]\.depends_on_issues/)
        assert.match(m.stderr, new RegExp(`#${nB} は親 child（c1）です`))
        // 実物: b0 は作成済みなので対象外。b1 だけを作って紐付け、b0 は作り直さない
        const opsBefore = db(ctx).ops.length
        const r = run(ctx, { spec: resumed(), bash })
        assert.equal(r.status, 0, `[${bash}]: ${r.stderr}`)
        assert.doesNotMatch(r.stderr, /親 child/)
        const d = db(ctx)
        for (const t of ['feat: 親 B', 'feat: b0', 'feat: b1']) assert.equal(Object.values(d.issues).filter((i) => i.title === t).length, 1, `${t} を二重に作った`)
        assert.deepEqual(d.ops.slice(opsBefore).filter((o) => o.op === 'create').map((o) => o.title).slice(0, 2), ['feat: b1', 'feat: C'])
      } finally { cleanup(ctx) }
    }
  } finally { rmSync(mdir, { recursive: true, force: true }) }
})

// awk の無い PATH（#938）: 件数の照合（状態ファイルの番号の照合と depends_on_issues の参照先の確認）は jq で数える。
// 前提のコマンドは gh・jq だけなので、awk が無くても新規作成も再開も通る
test('(awk1) awk の無い PATH でも、新規作成と、状態ファイルの照合・depends_on_issues の確認を通る再開が exit 0 で通る', () => {
  for (const bash of BASHES) {
    const ctx = setup(withIssues(newDb({ fail: { createFrom: 3 } }), [42]))
    try {
      const noawk = join(ctx.dir, 'noawk')
      mkdirSync(noawk)
      for (const c of ['jq', 'dirname', 'mktemp', 'rm', 'sed', 'grep', 'tail', 'head', 'tr', 'chmod', 'mkdir', 'rmdir', 'cat', 'sort', 'cut', 'wc', 'ls', 'date', 'ln', 'mv', 'cp', 'readlink', 'basename', 'uname', 'env', 'sleep', 'id', 'stat', 'touch', 'printf', 'test', 'true', 'false']) {
        const w = spawnSync('bash', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim()
        if (w.startsWith('/')) symlinkSync(w, join(noawk, c))
      }
      const path = `${ctx.bin}:${noawk}`
      const probe = spawnSync(BASH_IN_PATH, ['-c', 'command -v awk; command -v gh'], { encoding: 'utf8', env: { ...process.env, PATH: path } })
      assert.equal(probe.stdout.trim(), join(ctx.bin, 'gh'), `PATH に awk が残っている、または gh が偽 gh でない: ${probe.stdout}`)
      const spec = { phase: { ...PHASE }, children: [node('feat: A', { depends_on_issues: [42] }), node('feat: B', { depends_on_issues: [42] })] }
      // 作成の途中（3 回目の B）で止め、状態ファイルの照合（R_EXPECT）と参照先の確認（D_EXPECT）を再開で通す
      const first = run(ctx, { spec, bash, path })
      assert.equal(first.status, 3, `[${bash}]: ${first.stderr}`)
      patchDb(ctx, (d) => { d.fail = {} })
      const r = run(ctx, { spec, bash, path })
      assert.equal(r.status, 0, `[${bash}]: ${r.stderr}`)
      const d = db(ctx)
      for (const t of ['feat: A', 'feat: B']) assert.equal(Object.values(d.issues).filter((i) => i.title === t).length, 1, `${t} を二重に作った`)
      // 新規作成（状態ファイルなし）も通る
      const ctx2 = setup(withIssues(newDb(), [42]))
      try {
        const r2 = run(ctx2, { spec, bash, path: `${ctx2.bin}:${noawk}` })
        assert.equal(r2.status, 0, `[${bash}]: ${r2.stderr}`)
      } finally { cleanup(ctx2) }
    } finally { cleanup(ctx) }
  }
})

// ---- 利用者が渡すパスがハイフンで始まる（jq・mkdir・dirname 等にオプションとして解釈させない）----

test('(hy1) --spec・--state がハイフンで始まる相対パスでも起票し、同じパスで再開でき、ロックを消し、権限を外す', () => {
  for (const bash of BASHES) {
    // 作成順は Phase 親 → A → B。3 回目（B）で止めて、同じハイフンのパスで再開する
    const ctx = setup(newDb({ fail: { createFrom: 3 } }))
    try {
      const st = join(ctx.dir, '-state.jsonl')
      writeFileSync(join(ctx.dir, '-spec.json'), JSON.stringify(LEAF_SPEC()))
      const args = ['--root', String(ROOT), '--phase', '1', '--spec', '-spec.json', '--state', '-state.jsonl']
      const first = run(ctx, { args, bash })
      assert.equal(first.status, 3, `[${bash}]: ${first.stderr}`)
      assert.match(readFileSync(st, 'utf8'), /"key":"c0"/, '前提: A は作成済み')
      assert.ok(!existsSync(`${st}.lock`), '初回のロックが残った')
      patchDb(ctx, (d) => { d.fail = {} })
      chmodSync(st, 0o644)
      const r = run(ctx, { args, bash })
      assert.equal(r.status, 0, `[${bash}]: ${r.stderr}`)
      assert.equal(mode(st), 0o600, 'ハイフンで始まる状態ファイルのグループ・他者の権限を外していない')
      assert.ok(!existsSync(`${st}.lock`), '再開のロックが残った')
      assert.deepEqual(r.leftovers, [])
      const d = db(ctx)
      for (const t of ['feat: A', 'feat: B']) assert.equal(Object.values(d.issues).filter((i) => i.title === t).length, 1, `${t} を二重に作った`)
      assert.ok(reachable(d).has(byTitle(d, 'feat: B').number))
    } finally { cleanup(ctx) }
  }
})

for (const bash of BASHES) {
test(`(hy2) 検証のフェンスは、ハイフンで始まる spec・状態ファイルのパスでも jq にオプションとして渡さずに比べる [${bash}]`, () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
    writeFileSync(join(ctx.dir, '-spec.json'), readFileSync(ctx.spec))
    writeFileSync(join(ctx.dir, '-state.jsonl'), readFileSync(ctx.state))
    const ok = runVerify(ctx, { SPEC_FILE: '-spec.json', STATE_FILE: '-state.jsonl' }, { bash })
    assert.equal(ok.status, 0, `[${bash}] ${ok.stderr}${ok.stdout}`)
    assert.match(ok.stdout, /^一致: /m)
    // 陰性: 比較そのものは働く（ラベルを落とせば不一致）
    patchDb(ctx, (d) => { byTitle(d, 'feat: B').labels = ['owner:human'] })
    const ng = runVerify(ctx, { SPEC_FILE: '-spec.json', STATE_FILE: '-state.jsonl' }, { bash })
    assert.equal(ng.status, 1, `[${bash}] ${ng.stderr}${ng.stdout}`)
    assert.match(ng.stdout, /^不一致: c1 /m)
  } finally { cleanup(ctx) }
})
}

// ---- #922: 未回答の決定を決定 issue へ切り替えたときの結び方（範囲内は depends_on、範囲外の既存 issue は depends_on_issues） ----

const DECISION = 'chore(decision): 公開範囲'

test('(#922 範囲内) 決定 issue を今回の spec の先頭に置くと、owner:human は決定 issue だけに付き、使う issue の ## 前提 がその番号を指し、決定 issue が先に作られる', () => {
  const ctx = setup()
  try {
    const spec = {
      phase: { ...PHASE },
      children: [
        node(DECISION, { owner: 'owner:human', body: '## 人がやること\n\n1. 公開する\n2. 公開しない（推奨）\n' }),
        node('feat: 公開範囲に従う機能', { depends_on: ['c0'], body: '## 決定事項\n\n- 公開範囲: 未決定。前提の決定 issue の結果に従う\n' }),
      ],
    }
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    const dec = byTitle(d, DECISION)
    const use = byTitle(d, 'feat: 公開範囲に従う機能')
    assert.deepEqual(dec.labels, ['phase:1', 'owner:human'])
    assert.deepEqual(use.labels, ['phase:1'], '使う issue に owner を付けない')
    assert.ok(dec.number < use.number, '決定 issue が先に作られる')
    assert.ok(use.body.endsWith(`\n## 前提\n\n- #${dec.number}\n`), use.body)
    assert.deepEqual(depsOf(use.body), [dec.number])
  } finally { cleanup(ctx) }
})

test('(#922 範囲外) 別 Phase にある既存の決定 issue を depends_on_issues で結ぶと、使う issue の ## 前提 がその番号を指す', () => {
  const ctx = setup(withIssues(newDb(), [50], { title: DECISION, labels: ['owner:human'] }))
  try {
    const spec = { phase: { ...PHASE }, children: [node('feat: 公開範囲に従う機能', { depends_on_issues: [50] })] }
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const use = byTitle(db(ctx), 'feat: 公開範囲に従う機能')
    assert.ok(use.body.endsWith('\n## 前提\n\n- #50\n'), use.body)
    assert.deepEqual(depsOf(use.body), [50])
  } finally { cleanup(ctx) }
})

test('(#922 陰性) 範囲外の番号が PR・存在しない issue なら、書き込みの前に止まり issue を作らない', () => {
  for (const [name, d] of [
    ['PR', withIssues(newDb(), [50], { pr: true })],
    ['存在しない', newDb()],
  ]) {
    const ctx = setup(d)
    try {
      const spec = { phase: { ...PHASE }, children: [node('feat: X', { depends_on_issues: [50] })] }
      const r = run(ctx, { spec })
      assert.notEqual(r.status, 0, `${name}: 通ってしまった`)
      assert.deepEqual(writes(ctx), [], `${name}: 書き込みがある`)
    } finally { cleanup(ctx) }
  }
})

// ---- #996: sub_issues の取得とルートの照合は list_subs と同じ厳しさ ----

const REPO_ARGS = (ctx) => ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state, '--repo', 'github.com/o/r']

// 書き込み前に exit 3 で止まり、gh への書き込みも状態ファイルへの作成の記録も無いこと
function assertStoppedBeforeWrite(ctx, r, label) {
  assert.equal(r.status, 3, `${label}: ${r.stdout}${r.stderr}`)
  assert.match(r.stderr, /書き込みは行っていません/, label)
  assert.deepEqual(writes(ctx), [], `${label}: 書き込みがあった`)
  assert.ok(!existsSync(ctx.state) || !/"created"/.test(readFileSync(ctx.state, 'utf8')), `${label}: 作成の記録がある`)
}

test('(t1) ルートの sub_issues に repository_url が無い・文字列でない・形式違いの要素があると、書き込み前に exit 3', () => {
  const variants = [
    { noRepositoryUrl: true },
    { repository_url: null },
    { repository_url: 123 },
    { repository_url: 'https://api.github.com/repos/o/r/extra' },
    { repository_url: 'https://api.github.com/repos/o/r\nx' },
  ]
  for (const bash of BASHES) {
    for (const v of variants) {
      const ctx = setup(newDb({ foreignSubs: { [ROOT]: [{ number: 700, title: 'chore: 識別不能', state: 'open', labels: [], slug: 'o/r', ...v }] } }))
      try {
        const r = run(ctx, { spec: LEAF_SPEC(), args: REPO_ARGS(ctx), bash })
        assertStoppedBeforeWrite(ctx, r, `${bash} ${JSON.stringify(v)}`)
      } finally { cleanup(ctx) }
    }
  }
})

test('(t2) sub_issues の 1 ページに複数の JSON 値・壊れた JSON が続いても、ページングを続けず書き込み前に exit 3', () => {
  for (const bash of BASHES) {
    for (const trailing of ['{}', '[]', '{"broken":']) {
      const ctx = setup(newDb({ subsTrailing: { [ROOT]: trailing } }))
      try {
        const r = run(ctx, { spec: LEAF_SPEC(), args: REPO_ARGS(ctx), bash, timeout: 20000 })
        assertStoppedBeforeWrite(ctx, r, `${bash} ${trailing}`)
        const gets = ghCalls(ctx).filter((a) => a.some((x) => String(x).includes(`issues/${ROOT}/sub_issues?`)))
        assert.equal(gets.length, 1, `${trailing}: sub_issues の GET が繰り返された`)
      } finally { cleanup(ctx) }
    }
  }
})

test('(t3) ルートの repository_url が別リポジトリ・欠落・形式違いなら、--repo 付きでも書き込み前に exit 3', () => {
  const variants = [
    { getRaw: { repository_url: 'https://api.github.com/repos/o/other' } },
    { getOmit: ['repository_url'] },
    { getRaw: { repository_url: 'https://api.github.com/repos/o/r/extra' } },
    { getRaw: { repository_url: 7 } },
  ]
  for (const bash of BASHES) {
    for (const v of variants) {
      const d = newDb()
      Object.assign(d.issues[String(ROOT)], v)
      const ctx = setup(d)
      try {
        const r = run(ctx, { spec: LEAF_SPEC(), args: REPO_ARGS(ctx), bash })
        assertStoppedBeforeWrite(ctx, r, `${bash} ${JSON.stringify(v)}`)
      } finally { cleanup(ctx) }
    }
  }
})

test('(t4) 対照: ルートの repository_url が大小違いでも、GHES でも起票できる', () => {
  for (const bash of BASHES) {
    const d = newDb()
    d.issues[String(ROOT)].getRaw = { repository_url: 'https://api.github.com/repos/O/R' }
    const ctx = setup(d)
    try {
      const r = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
    } finally { cleanup(ctx) }
    const ctx2 = setup(newDb({ repo: { host: 'ghe.example.com', slug: 'acme/app' } }))
    try {
      const r = run(ctx2, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
    } finally { cleanup(ctx2) }
  }
})

test('(t5) 紐付けの確認で読む親の sub_issues に repository_url の無い要素があると、exit 3 で止まり紐付けを送らない', () => {
  for (const bash of BASHES) {
    // 再利用する Phase 親（#1002）の下に識別できない要素があるため、紐付け状態を読む段階で止まる（新設した親は空と分かっているので読まない）
    const ctx = setup({ ...treeWithPhases(5, 2), foreignSubs: { 1002: [{ number: 700, title: 'chore: 識別不能', state: 'open', labels: [], slug: 'o/r', noRepositoryUrl: true }] } })
    try {
      const r = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 3, r.stdout + r.stderr)
      assert.equal(linkedPairs(db(ctx)), 0, '紐付けの mutation が出た')
    } finally { cleanup(ctx) }
  }
})

test('(t6) tree-lib.sh を置かない複製は exit 2・gh 0 回（読み込みの失敗が素通りしない）', () => {
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  const ctx = setup()
  try {
    const lone = join(mdir, 'create-phase-issues.sh')
    writeFileSync(lone, readFileSync(SCRIPT, 'utf8'))
    const r = run(ctx, { spec: LEAF_SPEC(), script: lone })
    assert.equal(r.status, 2, r.stderr)
    assert.match(r.stderr, /tree-lib\.sh/)
    assert.equal(ghCalls(ctx).length, 0)
  } finally { cleanup(ctx); rmSync(mdir, { recursive: true, force: true }) }
})

// ---- 紐付けは GraphQL の addSubIssue を 1 リクエスト 1 組で送る ----
// 偽 gh は alias を要求の順に 1 件ずつ処理し、送った組を db.linkGql にリクエストごとに記録する。REST の POST は失敗させる

const num = (d, title) => byTitle(d, title).number
// 作成以外の GraphQL の呼び出し（node id・sub-issues の読み取りと紐付けの mutation）
const linkCalls = (ctx) => ghCalls(ctx).filter((a) => a[0] === 'api' && a.includes('--input')).length - (db(ctx).graphql ?? []).length
const SUBS3_SPEC = () => ({ phase: { ...PHASE }, children: [node('feat: 親', { subs: [node('feat: s0'), node('feat: s1'), node('feat: s2')] })] })

for (const bash of BASHES) {
  test(`(lk1) 子 3 件・sub 2 件で、紐付けのリクエスト数は読み取り 1 回 + 組の数（6）で、REST の POST と作成後の issue GET を使わない [${bash}]`, () => {
    const ctx = setup()
    try {
      const spec = { phase: { ...PHASE }, children: [node('feat: 親 A', { subs: [node('feat: a1'), node('feat: a2')] }), node('feat: B'), node('feat: C')] }
      const r = run(ctx, { spec, bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      assert.equal(linkedPairs(d), 6)
      assert.equal(linkCalls(ctx), 1 + 6, '読み取り 1 回 + 組ごとの mutation')
      assert.ok(d.linkGql.every((g) => g.length === 1), '1 リクエストに 2 組以上を送った')
      assert.ok(!ghCalls(ctx).some((a) => a.some((x) => /issues\/(5\d\d)(\/sub_issues.*)?$/.test(String(x)))), '作成した issue の REST の GET・POST を使った')
    } finally { cleanup(ctx) }
  })
}

test('(lk2) 並び順: 新設した Phase 親・各 child の sub・再利用した Phase 親の既存の子の後ろ・1 組ずつの送信でも spec の順が保たれる', () => {
  let ctx = setup()
  try {
    const spec = { phase: { ...PHASE }, children: [node('feat: 親 A', { subs: [node('feat: a1'), node('feat: a2'), node('feat: a3')] }), node('feat: B'), node('feat: 親 C', { subs: [node('feat: c1'), node('feat: c2')] })] }
    assert.equal(run(ctx, { spec }).status, 0)
    const d = db(ctx)
    assert.deepEqual(d.links[num(d, PHASE.title)], ['feat: 親 A', 'feat: B', 'feat: 親 C'].map((t) => num(d, t)))
    assert.deepEqual(d.links[num(d, 'feat: 親 A')], ['feat: a1', 'feat: a2', 'feat: a3'].map((t) => num(d, t)))
    assert.deepEqual(d.links[num(d, 'feat: 親 C')], ['feat: c1', 'feat: c2'].map((t) => num(d, t)))
  } finally { cleanup(ctx) }
  // 再利用した Phase 親の既存の子の後ろに、新しい子が spec の順に付く
  const base = treeWithPhases(5, 2)
  base.issues[1100] = { number: 1100, title: 'feat: 既存の子', body: '', labels: ['phase:1'], milestone: null, state: 'open' }
  base.links[1002] = [1100]
  ctx = setup(base)
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    const d = db(ctx)
    assert.deepEqual(d.links[1002], [1100, num(d, 'feat: A'), num(d, 'feat: B')])
  } finally { cleanup(ctx) }
  // 1 組ずつ送っても順が保たれる
  ctx = setup()
  try {
    const many = { phase: { ...PHASE }, children: Array.from({ length: 12 }, (_, i) => node(`feat: 葉 ${i}`)) }
    assert.equal(run(ctx, { spec: many }).status, 0)
    const d = db(ctx)
    assert.ok(d.linkGql.every((g) => g.length === 1) && d.linkGql.length === 13, '全リクエストが 1 組')
    assert.deepEqual(d.linkGql.slice(0, 12).map((g) => g[0].child), many.children.map((c) => num(d, c.title)), '送る順が spec の順')
    assert.deepEqual(d.links[num(d, PHASE.title)], many.children.map((c) => num(d, c.title)))
  } finally { cleanup(ctx) }
})

test('(lk3) 段 A・B・C のどこで止めても、再実行は紐付け済みの組を送り直さず、全組が 1 回ずつ紐付く', () => {
  // 通し番号: 1 a1>A, 2 a2>A（段 A）, 3 A>phase, 4 B>phase（段 B）, 5 phase>root（段 C）
  for (const k of [2, 4, 5]) {
    const ctx = setup(newDb({ fail: { link: [k] } }))
    try {
      const first = run(ctx, { spec: SUBS_SPEC() })
      assert.equal(first.status, 3, `${k}: ${first.stderr}`)
      const linkedFirst = new Set(db(ctx).ops.filter((o) => o.op === 'link').map((o) => `${o.parent}>${o.child}`))
      const sentFirst = db(ctx).linkGql.length
      patchDb(ctx, (d) => { d.fail = {} })
      const second = run(ctx)
      assert.equal(second.status, 0, second.stderr)
      const d = db(ctx)
      for (const p of d.linkGql.slice(sentFirst).flat()) assert.ok(!linkedFirst.has(`${p.parent}>${p.child}`), `${k}: 紐付け済みの #${p.child} → #${p.parent} を送り直した`)
      const links = d.ops.filter((o) => o.op === 'link').map((o) => `${o.parent}>${o.child}`)
      assert.equal(links.length, 5)
      assert.equal(new Set(links).size, 5, `${k}: 二重に紐付けた`)
      assert.ok(reachable(d).has(num(d, 'feat: a2')))
    } finally { cleanup(ctx) }
  }
})

test('(lk4) 段をまたぐ組を混ぜず（1 リクエスト 1 組で段 A → B → C の順）、sub の紐付けが失敗したら child → Phase 親は送らない', () => {
  let ctx = setup()
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 0)
    const d = db(ctx)
    const phase = num(d, PHASE.title)
    const a = num(d, 'feat: 親 A')
    assert.ok(d.linkGql.every((g) => g.length === 1))
    assert.deepEqual(d.linkGql.map((g) => g[0].parent), [a, a, phase, phase, ROOT], '段 A の全組 → 段 B → 段 C の順')
    for (const g of d.linkGql) assert.ok(!(g.some((p) => p.parent === a) && g.some((p) => p.child === a)), '親 A の sub と親 A の紐付けが同居した')
  } finally { cleanup(ctx) }
  ctx = setup(newDb({ fail: { link: [2] } }))
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 3)
    const d = db(ctx)
    assert.ok(!d.linkGql.flat().some((p) => p.parent === num(d, PHASE.title)), '段 A が止まったのに段 B を送った')
    assert.equal(reachable(d).size, 0)
  } finally { cleanup(ctx) }
})

test('(lk5) 並びの崩れた親（旧版で止まった・人の手）は、並べ替えず案内つきで exit 3。外してから再実行すると spec の順になる', () => {
  const ctx = setup(newDb({}))
  try {
    // 作成だけ済ませて止める（紐付けの 1 件目を失敗させる）
    patchDb(ctx, (d) => { d.fail = { link: [1] } })
    assert.equal(run(ctx, { spec: SUBS3_SPEC() }).status, 3)
    const d0 = db(ctx)
    const parent = num(d0, 'feat: 親')
    const s = ['feat: s0', 'feat: s1', 'feat: s2'].map((t) => num(d0, t))
    // s0 が抜けて s2 だけ紐付いた並び（途中の組だけ失敗して後ろが先に紐付いた旧版の状態）にする
    patchDb(ctx, (d) => { d.fail = {}; d.links[parent] = [s[1], s[2]] })
    const sent = db(ctx).linkGql.length
    const again = run(ctx)
    assert.equal(again.status, 3, again.stderr)
    assert.match(again.stderr, new RegExp(`#${parent} の sub-issues の並びが spec の順と違う`))
    assert.match(again.stderr, /GitHub の画面で親から外してから/)
    assert.equal(db(ctx).linkGql.length, sent, '紐付けを送った')
    // 利用者が s1・s2 を外してから再実行する
    patchDb(ctx, (d) => { d.links[parent] = [] })
    const fixed = run(ctx)
    assert.equal(fixed.status, 0, fixed.stderr)
    assert.deepEqual(db(ctx).links[parent], s)
  } finally { cleanup(ctx) }
})

test('(lk10) 途中の 1 組だけ一時失敗しても、後ろの組を送らず、手作業なしの再実行で spec の順に紐付く', () => {
  // 通し番号: 1 s0>親, 2 s1>親, 3 s2>親（段 A）, 4 親>phase（段 B）, 5 phase>root（段 C）
  for (const k of [1, 2, 3, 4, 5]) {
    const ctx = setup(newDb({ fail: { link: [k] } }))
    try {
      const first = run(ctx, { spec: SUBS3_SPEC() })
      assert.equal(first.status, 3, `${k}: ${first.stderr}`)
      const d1 = db(ctx)
      assert.equal(d1.linkGql.flat().length, k, `${k}: 失敗した組より後ろを送った`)
      const linkedFirst = new Set(d1.ops.filter((o) => o.op === 'link').map((o) => `${o.parent}>${o.child}`))
      const second = run(ctx)
      assert.equal(second.status, 0, `${k}: ${second.stderr}`)
      const d = db(ctx)
      for (const p of d.linkGql.slice(d1.linkGql.length).flat()) assert.ok(!linkedFirst.has(`${p.parent}>${p.child}`), `${k}: 紐付け済みの組を送り直した`)
      const links = d.ops.filter((o) => o.op === 'link').map((o) => `${o.parent}>${o.child}`)
      assert.equal(links.length, 5)
      assert.equal(new Set(links).size, 5, `${k}: 二重に紐付けた`)
      assert.deepEqual(d.links[num(d, 'feat: 親')], ['feat: s0', 'feat: s1', 'feat: s2'].map((t) => num(d, t)), `${k}: spec の順でない`)
    } finally { cleanup(ctx) }
  }
})

test('(lk6) node id の読み取りの応答の崩れ・取得失敗は、紐付けを 1 件も送らず exit 3', () => {
  const cases = [
    { name: '番号違い', patch: (d) => { d.lookupRaw = { 501: { number: 999 } } } },
    { name: '別リポジトリ', patch: (d) => { d.lookupRaw = { 501: { repository: { nameWithOwner: 'x/y' } } } } },
    { name: 'id の形の崩れ', patch: (d) => { d.lookupRaw = { 501: { id: 'bad id!' } } } },
    { name: 'null', patch: (d) => { d.lookupRaw = { 501: null } } },
    { name: '取得失敗', patch: (d) => { d.fail.lookupFail = true } },
  ]
  for (const c of cases) {
    const ctx = setup()
    try {
      patchDb(ctx, c.patch)
      const r = run(ctx, { spec: LEAF_SPEC() })
      assert.equal(r.status, 3, `${c.name}: ${r.stderr}`)
      assert.equal(linkedPairs(db(ctx)), 0, `${c.name}: 紐付けを送った`)
      assert.deepEqual(r.leftovers, [])
    } finally { cleanup(ctx) }
  }
})

test('(lk7) 紐付けの応答の喪失: 読み直して紐付いていれば続け、紐付いていなければ exit 3', () => {
  let ctx = setup(newDb({ fail: { linkLost: [1] } }))
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /紐付けは失敗を返したが紐付いていることを確認/)
    assert.equal(db(ctx).ops.filter((o) => o.op === 'link').length, 5)
  } finally { cleanup(ctx) }
  ctx = setup(newDb({ fail: { link: [1, 2], linkLost: [1] } }))
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.equal(db(ctx).linkGql.length, 1, '確認できない組があるのに後続を送った')
  } finally { cleanup(ctx) }
})

test('(lk8) 作成だけ済んで紐付けの前に止まった状態ファイルからの再開: 番号から node id を引いて紐付ける', () => {
  const ctx = setup(newDb({ fail: { lookupFail: true } }))
  try {
    assert.equal(run(ctx, { spec: SUBS_SPEC() }).status, 3)
    assert.equal(db(ctx).ops.filter((o) => o.op === 'link').length, 0)
    patchDb(ctx, (d) => { d.fail = {} })
    const creates = db(ctx).ops.filter((o) => o.op === 'create').length
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(d.ops.filter((o) => o.op === 'create').length, creates, '作り直した')
    assert.equal(linkedPairs(d), 5)
    assert.ok(reachable(d).has(num(d, 'feat: a2')))
  } finally { cleanup(ctx) }
})

test('(lk9) 再利用する Phase 親の sub-issues が 100 件を超えるときは REST の全ページで読み、既存の子の後ろに付ける', () => {
  const base = treeWithPhases(5, 2)
  const kids = []
  for (let i = 0; i < 101; i++) {
    base.issues[3000 + i] = { number: 3000 + i, title: `feat: 既存の子 ${i}`, body: '', labels: ['phase:1'], milestone: null, state: 'open' }
    kids.push(3000 + i)
  }
  base.links[1002] = kids
  const ctx = setup(base)
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    assert.ok(ghCalls(ctx).some((a) => a.some((x) => /issues\/1002\/sub_issues\?per_page=100&page=2$/.test(String(x)))), '2 ページ目を読んでいない')
    const d = db(ctx)
    assert.deepEqual(d.links[1002].slice(101), [num(d, 'feat: A'), num(d, 'feat: B')])
  } finally { cleanup(ctx) }
})

// ---- 応答の喪失の照合・secondary rate limit・バッチの上限（Issue #1059） ----
// 偽 gh の graphqlLost・graphqlLostAfter・rateLimit・rateLimitAlias で再現する。実時間は待たない（PATH の先頭の sleep のスタブが
// 引数を sleep.log へ記録して即終了する）。実物の gh の `-i` の出力の形・RATE_LIMITED の errors の形は偽 gh でしか確かめていない

const INFLIGHT_OF = (ctx) => `${ctx.state}.inflight`
const sleeps = (ctx) => (existsSync(join(ctx.dir, 'sleep.log')) ? readFileSync(join(ctx.dir, 'sleep.log'), 'utf8').split('\n').filter(Boolean).map(Number) : [])
const issueTitles = (d) => Object.values(d.issues).map((i) => i.title)
const noDuplicates = (d) => { const t = issueTitles(d); assert.equal(t.length, new Set(t).size, `二重に作った: ${t}`) }
const stateKeys = (ctx) => readFileSync(ctx.state, 'utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l).key)

for (const bash of BASHES) {
  test(`(rc1) 応答を失って止まった後、何も足さずに再実行すると、作成済みの要素を照合して記録し、二重に作らない [${bash}]`, () => {
    const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
    try {
      const first = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(first.status, 3, first.stderr)
      assert.match(first.stderr, /照合する/, '再実行が照合することを案内していない')
      assert.deepEqual(recordLines(first.stderr).map((l) => l.number), [0, 0, 0], '手で記録する経路の "number":0 の行は残す')
      const inflight = JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8'))
      assert.deepEqual(inflight.keys, ['phase', 'c0', 'c1'])
      assert.equal(inflight.v, 1)
      assert.equal(inflight.root, ROOT)
      patchDb(ctx, (d) => { d.fail = {} })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.equal(mutations(ctx).length, 1, '再実行が作成のリクエストを出した（二重起票）')
      assert.equal(Object.keys(d.issues).length, 4)
      noDuplicates(d)
      assert.equal(reachable(d).size, 3)
      assert.equal(d.count.scan, 1, '照合の走査は 1 回')
      const s = sleeps(ctx)
      assert.ok(s.length >= 1 && s[0] >= 1 && s[0] <= 30, `送ってから 30 秒までの猶予を置く: ${s}`)
      assert.ok(!existsSync(INFLIGHT_OF(ctx)), '送信中の記録が残った')
      assert.deepEqual(again.leftovers, [])
      assert.ok(!existsSync(`${ctx.state}.lock`))
    } finally { cleanup(ctx) }
  })

  test(`(rc2) 一部だけ作って応答を失うと、再実行は作成済みの分を記録し、残りだけを 1 回の mutation で作る [${bash}]`, () => {
    const ctx = setup(newDb({ fail: { graphqlLostAfter: { r: 1, k: 2 } } }))
    try {
      assert.equal(run(ctx, { spec: LEAF_SPEC(), bash }).status, 3)
      assert.equal(db(ctx).ops.filter((o) => o.op === 'create').length, 2, '前提: 先頭 2 件だけ作られている')
      patchDb(ctx, (d) => { d.fail = {} })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.deepEqual(mutations(ctx).map((m) => m.count), [3, 1], '2 回目は未作成の 1 件だけを送る')
      noDuplicates(d)
      assert.equal(reachable(d).size, 3)
    } finally { cleanup(ctx) }
  })
}

for (const bash of BASHES) {
  test(`(rc13) alias が null で errors の無い要素（作成済み）は、何も足さずの再実行が照合して記録し、二重に作らない [${bash}]`, () => {
    const ctx = setup(newDb({ fail: { createNoUrl: [3] } }))
    try {
      const first = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(first.status, 3, first.stderr)
      assert.match(first.stderr, /照合する/)
      assert.deepEqual(JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8')).keys, ['c1'])
      assert.equal(recordLines(first.stderr).find((l) => l.key === 'c1').number, 0)
      patchDb(ctx, (d) => { d.fail = {} })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.equal(mutations(ctx).length, 1, '再実行が作成のリクエストを出した（二重起票）')
      assert.equal(d.count.scan, 1)
      noDuplicates(d)
      assert.equal(issueTitles(d).filter((t) => t === 'feat: B').length, 1)
      assert.equal(reachable(d).size, 3)
      assert.ok(!existsSync(INFLIGHT_OF(ctx)))
      assert.deepEqual(again.leftovers, [])
      assert.ok(!existsSync(`${ctx.state}.lock`))
    } finally { cleanup(ctx) }
  })

  test(`(rc14) alias が null で errors の無い要素（未作成）は、再実行が照合して見つからなければ送る [${bash}]`, () => {
    const ctx = setup(newDb({ fail: { createNullNoCreate: [3] } }))
    try {
      const first = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(first.status, 3, first.stderr)
      assert.deepEqual(JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8')).keys, ['c1'])
      patchDb(ctx, (d) => { d.fail = {} })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      const d = db(ctx)
      assert.deepEqual(mutations(ctx).map((m) => m.count), [3, 1])
      assert.equal(d.count.scan, 1)
      noDuplicates(d)
      assert.equal(reachable(d).size, 3)
    } finally { cleanup(ctx) }
  })
}

test('(rc15) 変異の対照: alias が null の要素を送信中の記録に残さないと二重に作る', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  const keep = '      *)\n        bad=1\n        keep="${keep} ${key}"\n'
  assert.equal(src.split(keep).length, 2, '変異の対象が 1 回だけ見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  const ctx = setup(newDb({ fail: { createNoUrl: [3] } }))
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace(keep, '      *)\n        bad=1\n'))
    assert.equal(run(ctx, { spec: LEAF_SPEC(), script: mutant }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    assert.equal(run(ctx, { script: mutant }).status, 0)
    const t = issueTitles(db(ctx))
    assert.notEqual(t.length, new Set(t).size, '変異なのに二重に作られていない')
  } finally { cleanup(ctx); rmSync(mdir, { recursive: true, force: true }) }
})

test('(rc3) 変異の対照: 再実行の照合を外すと二重に作る（照合が二重起票を防いでいる）', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  const call = '    if reconcile_keys ${RECON_KEYS}; then\n'
  assert.ok(src.includes(call), '照合の呼び出しが見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace(call, '    if true; then\n'))
    assert.equal(run(ctx, { spec: LEAF_SPEC(), script: mutant }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    assert.equal(run(ctx, { script: mutant }).status, 0)
    const t = issueTitles(db(ctx))
    assert.notEqual(t.length, new Set(t).size, '変異なのに二重に作られていない（このテストは照合の効果を見ていない）')
  } finally { cleanup(ctx); rmSync(mdir, { recursive: true, force: true }) }
})

test('(rc4) 判断できない・候補にならない場合: 候補が複数・走査の失敗・形の崩れ・上限は送らずに exit 3、別のキー・root・題名・floor 以下は候補にならない', () => {
  const lost = () => {
    const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    return ctx
  }
  // 候補が複数（同じマーカーと題名の issue が 2 件）: 送らず exit 3。候補の番号と "number":0 の行を出し、1 つ記録すると再実行が通る
  let ctx = lost()
  try {
    patchDb(ctx, (d) => { const c = byTitle(d, 'feat: A'); d.issues['900'] = { ...c, number: 900 }; d.next = 901 })
    const r = run(ctx)
    assert.equal(r.status, 3, r.stderr)
    assert.equal(mutations(ctx).length, 1, '作成のリクエストを出した')
    assert.match(r.stderr, /候補が複数/)
    const c0 = recordLines(r.stderr).find((l) => l.key === 'c0')
    assert.equal(c0.number, 0)
    assert.ok(existsSync(INFLIGHT_OF(ctx)), '送信中の記録は残す')
    assert.deepEqual(stateKeys(ctx).sort(), ['c1', 'phase'], '判断できた要素は記録する')
    appendFileSync(ctx.state, `${JSON.stringify({ ...c0, number: 900 })}\n`)
    assert.equal(run(ctx).status, 0)
    assert.equal(mutations(ctx).length, 1)
  } finally { cleanup(ctx) }
  // 取得の失敗・nameWithOwner の食い違い・応答の形の崩れ: 送らず exit 3
  for (const [name, change] of [
    ['走査の失敗', (d) => { d.fail.reconcileFail = true }],
    ['nameWithOwner の食い違い', (d) => { d.reconcileRaw = { data: { repository: { nameWithOwner: 'o/other', issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } }],
    ['応答が JSON でない', (d) => { d.reconcileRaw = 'not json' }],
    ['nodes が配列でない', (d) => { d.reconcileRaw = { data: { repository: { nameWithOwner: 'o/r', issues: { pageInfo: { hasNextPage: false }, nodes: null } } } } }],
  ]) {
    ctx = lost()
    try {
      patchDb(ctx, change)
      const r = run(ctx)
      assert.equal(r.status, 3, `${name}: ${r.stderr}`)
      assert.equal(mutations(ctx).length, 1, `${name}: 作成のリクエストを出した`)
      assert.match(r.stderr, /判断できません/, name)
      assert.ok(existsSync(INFLIGHT_OF(ctx)), `${name}: 送信中の記録を消した`)
      assert.equal(stateKeys(ctx).length, 0, `${name}: 記録した`)
    } finally { cleanup(ctx) }
  }
  // 走査の上限（10 ページ）: floor より新しい issue が 500 件を超えて尽きない
  ctx = lost()
  try {
    patchDb(ctx, (d) => { for (let i = 0; i < 520; i++) d.issues[String(600 + i)] = { number: 600 + i, title: `chore: 無関係 ${i}`, body: '', labels: [], milestone: null, state: 'open' }; d.next = 2000 })
    const r = run(ctx)
    assert.equal(r.status, 3, r.stderr)
    assert.equal(db(ctx).count.scan, 10, '走査は 10 ページまで')
    assert.equal(mutations(ctx).length, 1)
    assert.match(r.stderr, /上限/)
  } finally { cleanup(ctx) }
  // 候補にならないもの: root が違う・別の key のマーカー → 未作成として送る（作り直す）。題名が変わった issue は候補のまま（下で止まる）
  ctx = lost()
  try {
    patchDb(ctx, (d) => {
      const b = byTitle(d, 'feat: B')
      b.body = b.body.replace(`root=${ROOT}`, 'root=999')
      const p = byTitle(d, PHASE.title)
      p.body = p.body.replace('key=phase', 'key=c9')
    })
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mutations(ctx).at(-1).count, 2, '候補にならない B と phase を作る')
  } finally { cleanup(ctx) }
  // 題名が変わった issue も候補として拾い、実物の検証で止める（候補から外して作り直さない）
  ctx = lost()
  try {
    patchDb(ctx, (d) => { byTitle(d, 'feat: A').title = 'feat: A（改題）' })
    const r = run(ctx)
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /題名が spec と違う/)
    assert.equal(mutations(ctx).length, 1, '再送した')
  } finally { cleanup(ctx) }
  // floor を上げると、作られた issue は floor 以下になり候補にならない
  ctx = lost()
  try {
    const f = JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8'))
    writeFileSync(INFLIGHT_OF(ctx), JSON.stringify({ ...f, floor: 100000 }))
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mutations(ctx).at(-1).count, 3)
  } finally { cleanup(ctx) }
})

test('(rc5) 送信中の記録の不正は gh を呼ばずに exit 1（シンボリックリンク・JSON でない・v・root・phase・spec に無いキー・floor・状態ファイルが無い）、repo の違いは書き込まずに exit 1', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    const good = readFileSync(INFLIGHT_OF(ctx), 'utf8')
    const g = JSON.parse(good)
    const put = (o) => writeFileSync(INFLIGHT_OF(ctx), JSON.stringify(o))
    const cases = [
      ['JSON でない', () => writeFileSync(INFLIGHT_OF(ctx), 'not json')],
      ['v が違う', () => put({ ...g, v: 2 })],
      ['root が違う', () => put({ ...g, root: 999 })],
      ['phase が違う', () => put({ ...g, phase: '2' })],
      ['spec に無いキー', () => put({ ...g, keys: ['c9'] })],
      ['不正なキー', () => put({ ...g, keys: ['x; rm -rf /'] })],
      ['floor が文字列', () => put({ ...g, floor: '5' })],
      ['floor が負', () => put({ ...g, floor: -1 })],
      ['sent_at が文字列', () => put({ ...g, sent_at: 'x' })],
      ['余分なキー', () => put({ ...g, extra: 1 })],
      ['シンボリックリンク', () => { rmSync(INFLIGHT_OF(ctx)); writeFileSync(join(ctx.dir, 'other.json'), good); symlinkSync(join(ctx.dir, 'other.json'), INFLIGHT_OF(ctx)) }],
    ]
    for (const [name, mutate] of cases) {
      rmSync(INFLIGHT_OF(ctx), { force: true })
      writeFileSync(INFLIGHT_OF(ctx), good)
      mutate()
      writeFileSync(ctx.logPath, '')
      const r = run(ctx)
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.equal(ghCalls(ctx).length, 0, `${name}: gh を呼んだ`)
    }
    // repo の違い: gh repo view だけを呼び、書き込まない
    rmSync(INFLIGHT_OF(ctx), { force: true })
    put({ ...g, repo: 'github.com/o/other' })
    writeFileSync(ctx.logPath, '')
    const rr = run(ctx)
    assert.equal(rr.status, 1, rr.stderr)
    assert.equal(writes(ctx).length, 0)
    // 状態ファイルが無いのに記録だけある
    rmSync(INFLIGHT_OF(ctx), { force: true })
    writeFileSync(INFLIGHT_OF(ctx), good)
    rmSync(ctx.state)
    writeFileSync(ctx.logPath, '')
    const rs = run(ctx)
    assert.equal(rs.status, 1, rs.stderr)
    assert.equal(ghCalls(ctx).length, 0)
  } finally { cleanup(ctx) }
})

test('(rc6) 既存の契約: 手で全件を記録した再実行は照合の走査を呼ばず、alias の errors の要素は記録に残さず、alias が null の要素は記録に残す', () => {
  let ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    const first = run(ctx, { spec: LEAF_SPEC() })
    const d0 = db(ctx)
    for (const l of recordLines(first.stderr)) appendFileSync(ctx.state, `${JSON.stringify({ ...l, number: byTitle(d0, l.spec.title).number })}\n`)
    patchDb(ctx, (d) => { d.fail = {} })
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    assert.equal(db(ctx).count.scan, undefined, '走査を呼んだ')
    assert.ok(!existsSync(INFLIGHT_OF(ctx)))
  } finally { cleanup(ctx) }
  ctx = setup(newDb({ fail: { create: [2] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    assert.ok(!existsSync(INFLIGHT_OF(ctx)), 'alias の errors は照合しない')
  } finally { cleanup(ctx) }
  ctx = setup(newDb({ fail: { createNoUrl: [2] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    assert.deepEqual(JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8')).keys, ['c0'], 'issue:null の要素は照合に回す')
  } finally { cleanup(ctx) }
})

for (const bash of BASHES) {
  for (const status of [403, 429]) {
    test(`(rl1) 要求全体の rate limit（${status}・retry-after）: 待ってから未作成の要素だけを送り、全件が 1 回ずつ作られる [${bash}]`, () => {
      const ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status, retryAfter: 7 }] } }))
      try {
        const r = run(ctx, { spec: LEAF_SPEC(), bash })
        assert.equal(r.status, 0, r.stderr)
        const d = db(ctx)
        assert.equal(sleeps(ctx)[0], 7, `retry-after の秒数だけ待つ: ${sleeps(ctx)}`)
        assert.deepEqual(mutations(ctx).map((m) => m.count), [3, 3], '待った後に未作成の 3 件を送る')
        assert.equal(d.count.scan, 1, '待った後に照合する')
        assert.equal(Object.keys(d.issues).length, 4)
        noDuplicates(d)
        assert.equal(reachable(d).size, 3)
        assert.ok(!existsSync(INFLIGHT_OF(ctx)))
      } finally { cleanup(ctx) }
    })
  }

  test(`(rl1b) rate limit の前に 1 件作られていたら、待った後の照合で記録し、2 回目の mutation に含めない [${bash}]`, () => {
    const ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, retryAfter: 3, createFirst: 1 }] } }))
    try {
      const r = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(mutations(ctx).map((m) => m.count), [3, 2])
      noDuplicates(db(ctx))
      assert.equal(reachable(db(ctx)).size, 3)
    } finally { cleanup(ctx) }
  })

  test(`(rl2) alias 単位の RATE_LIMITED: 先頭の ok の分はすぐ記録し、retry-after が無ければ 60 秒待って該当の要素だけを再送する [${bash}]`, () => {
    const ctx = setup(newDb({ fail: { rateLimitAlias: { r: 1, from: 1 } } }))
    try {
      const r = run(ctx, { spec: LEAF_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(sleeps(ctx)[0], 60, `60 秒待つ: ${sleeps(ctx)}`)
      assert.deepEqual(mutations(ctx).map((m) => m.count), [3, 2])
      noDuplicates(db(ctx))
      assert.equal(reachable(db(ctx)).size, 3)
    } finally { cleanup(ctx) }
  })
}

test('(rc8) 送ってから再開の前に spec の要素（本文）を変えると、その要素は作成済みと記録せず、送らずに exit 3 で止まる', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    const changed = LEAF_SPEC()
    changed.children[0].body = '再開の前に書き換えた本文'
    const again = run(ctx, { spec: changed })
    assert.equal(again.status, 3, again.stderr)
    assert.match(again.stderr, /送信時の c0 の要素/, '送信時の要素との違いを案内していない')
    assert.ok(!stateKeys(ctx).includes('c0'), '変更後の spec で古い issue を作成済みと記録した')
    assert.ok(existsSync(INFLIGHT_OF(ctx)), '送信中の記録は残す')
    assert.equal(mutations(ctx).length, 1, '送らずに止まる')
    // 送信時と同じ兄弟の要素は照合して記録する（違う要素 1 件で兄弟の記録を止めない）
    assert.ok(stateKeys(ctx).includes('phase') && stateKeys(ctx).includes('c1'), '兄弟の作成済みを記録しなかった')
    // spec を戻した再実行は、残りの c0 だけを照合して完走し、二重に作らない
    const back = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(back.status, 0, back.stderr)
    noDuplicates(db(ctx))
    assert.equal(reachable(db(ctx)).size, 3)
  } finally { cleanup(ctx) }
})

test('(rc10) 照合の一覧に null のノード（削除・アクセス不能な issue）があっても、除いて走査を続け、作成済みを記録して二重に作らない', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {}; d.scanNulls = true })
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(mutations(ctx).length, 1, 'null のノードで照合が止まり再送した')
    noDuplicates(db(ctx))
    // null 以外の不正な要素は引き続き拒否する
    const ctx2 = setup(newDb({ fail: { graphqlLost: [1] } }))
    try {
      assert.equal(run(ctx2, { spec: LEAF_SPEC() }).status, 3)
      patchDb(ctx2, (d) => { d.fail = {}; d.reconcileRaw = { data: { repository: { nameWithOwner: 'o/r', issues: { pageInfo: { hasNextPage: false }, nodes: [null, 'x'] } } } } })
      assert.equal(run(ctx2).status, 3)
      assert.equal(mutations(ctx2).length, 1)
    } finally { cleanup(ctx2) }
  } finally { cleanup(ctx) }
})

test('(rc11) 応答を失った後に spec の題名を変えて再実行すると、走査も再送もせず exit 3 で止まる（題名の変更で候補から消えて二重に作らない）', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    const changed = LEAF_SPEC()
    changed.children[0].title = 'feat: A 改'
    const r = run(ctx, { spec: changed })
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /送信時の c0 の要素/)
    assert.equal(mutations(ctx).length, 1, '再送した')
    assert.ok(!stateKeys(ctx).includes('c0'), '違う要素を記録した')
    assert.ok(existsSync(INFLIGHT_OF(ctx)), '送信中の記録は残す')
    assert.ok(!existsSync(ctx.state) || !stateKeys(ctx).includes('c0'), '記録した')
  } finally { cleanup(ctx) }
})

test('(rc12) 最新の issue 番号（floor）の query は closed も含める', () => {
  assert.ok(readFileSync(SCRIPT, 'utf8').includes('latest:issues(first:5,states:[OPEN,CLOSED],'))
})

test('(rc9) 送信中の記録は、送った要素ごとの spec（elems）を持つ。無い・keys と食い違う記録は gh を呼ばずに exit 1', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    const f = JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8'))
    assert.deepEqual(Object.keys(f.elems), ['phase', 'c0', 'c1'])
    assert.equal(f.elems.c0.spec.title, 'feat: A')
    for (const bad of [(o) => { delete o.elems }, (o) => { o.elems = {} }, (o) => { delete o.elems.c1 }]) {
      const o = JSON.parse(JSON.stringify(f))
      bad(o)
      writeFileSync(INFLIGHT_OF(ctx), JSON.stringify(o))
      const before = ghCalls(ctx).length
      const r = run(ctx, {})
      assert.equal(r.status, 1, r.stderr)
      assert.equal(ghCalls(ctx).length, before, 'gh を呼んだ')
    }
  } finally { cleanup(ctx) }
})

// 待ちの最中に、前に作られた phase 親の実物を変える sleep.hook を置く（edit は db.json の issue i への JS の文）
const hookPhaseIssue = (ctx, edit) => writeFileSync(join(ctx.dir, 'sleep.hook'),
  `"${process.execPath}" -e 'const fs=require("fs");const p=process.argv[1];const d=JSON.parse(fs.readFileSync(p,"utf8"));for(const i of Object.values(d.issues)){if(i.title.startsWith("feat(phase-")){${edit}}}fs.writeFileSync(p,JSON.stringify(d))' "${ctx.dbPath}"\n`)

test('(rl7) rate limit の待ちの最中に、前に作られた issue が閉じられたら、照合で採用せず記録もしないで exit 3 で止まる', () => {
  const ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, retryAfter: 3, createFirst: 1 }] } }))
  try {
    hookPhaseIssue(ctx, 'i.state="closed"')
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /作成済みと記録できません/)
    assert.match(r.stderr, /open ではない（closed/)
    assert.ok(!existsSync(ctx.state) || !stateKeys(ctx).includes('phase'), '閉じられた issue を記録した')
    assert.equal(mutations(ctx).length, 1, '送り直していない')
    assert.ok(existsSync(INFLIGHT_OF(ctx)), '送信中の記録は残す')
  } finally { cleanup(ctx) }
})

test('(rl8) rate limit の待ちの最中に、前に作られた issue の phase ラベルが外されたら、採用せず exit 3 で止まる', () => {
  const ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, retryAfter: 3, createFirst: 1 }] } }))
  try {
    hookPhaseIssue(ctx, 'i.labels=[]')
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /ラベルが無い/)
    assert.equal(mutations(ctx).length, 1, '送り直していない')
  } finally { cleanup(ctx) }
})

test('(rl3) x-ratelimit-remaining: 0 と reset は reset までの秒数（最低 1）だけ待つ。不正な retry-after は sleep に渡らない', () => {
  let ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, remaining: 0, resetIn: 20 }] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    const w = sleeps(ctx)[0]
    assert.ok(w >= 19 && w <= 22, `reset までの秒数: ${w}`)
  } finally { cleanup(ctx) }
  ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, remaining: 0, resetIn: -50 }] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    assert.equal(sleeps(ctx)[0], 1, `過去の reset は最低 1 秒: ${sleeps(ctx)}`)
  } finally { cleanup(ctx) }
  for (const bad of ['abc', '-1', '123456', '1e3']) {
    ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, retryAfter: bad }] } }))
    try {
      assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
      assert.equal(sleeps(ctx)[0], 60, `retry-after: ${JSON.stringify(bad)} は無いものとして 60 秒`)
      assert.ok(!sleeps(ctx).includes(Number(bad)) || bad === '', '不正な値が sleep に渡った')
    } finally { cleanup(ctx) }
  }
})

test('(rl4) 待ちの上限: 5 回を超える・合計 900 秒を超える rate limit は待たずに exit 3。送信中の記録を残し、再実行で重複なく完了する', () => {
  // 6 回続く（retry-after 100 秒）: 5 回待った後の 6 回目の応答で止まる
  let ctx = setup(newDb({ fail: { rateLimit: [1, 2, 3, 4, 5, 6].map((r) => ({ r, status: 403, retryAfter: 100 })) } }))
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.equal(mutations(ctx).length, 6, '余分な mutation を送った')
    assert.deepEqual(sleeps(ctx).filter((w) => w >= 100), [100, 100, 100, 100, 100], '待ちは 100 秒を 5 回（間の猶予は 30 秒以下）')
    assert.ok(existsSync(INFLIGHT_OF(ctx)))
    assert.deepEqual(recordLines(r.stderr).map((l) => l.number), [0, 0, 0])
    patchDb(ctx, (d) => { d.fail = {} })
    assert.equal(run(ctx).status, 0)
    noDuplicates(db(ctx))
    assert.equal(reachable(db(ctx)).size, 3)
  } finally { cleanup(ctx) }
  // 1 回の待ちが合計の上限を超える: 待たずに止まる
  ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 429, retryAfter: 99999 }] } }))
  try {
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 3, r.stderr)
    assert.deepEqual(sleeps(ctx), [], '上限を超える待ちはしない（猶予も置かない）')
    assert.equal(mutations(ctx).length, 1)
    assert.ok(existsSync(INFLIGHT_OF(ctx)))
  } finally { cleanup(ctx) }
  // 合計: 400 秒ずつ（2 回で 800、3 回目で 1200 > 900）
  ctx = setup(newDb({ fail: { rateLimit: [1, 2, 3].map((r) => ({ r, status: 403, retryAfter: 400 })) } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    assert.deepEqual(sleeps(ctx).filter((w) => w >= 100), [400, 400])
  } finally { cleanup(ctx) }
})

for (const bash of BASHES) {
  test(`(rl5) 待ちの最中に TERM を受けると、すぐ exit 143 し、待機中である旨と "number":0 の行を出す。ロックは消え、再実行で重複なく完了する [${bash}]`, async () => {
    const ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, retryAfter: 5 }] } }))
    try {
      writeFileSync(join(ctx.dir, 'sleep.block'), '')
      const { child, done } = spawnScript(ctx, { spec: LEAF_SPEC(), bash })
      await waitFor(() => existsSync(join(ctx.dir, 'sleep.log')), '待ちの開始')
      const t0 = Date.now()
      child.kill('SIGTERM')
      const r = await done
      assert.equal(r.status, 143, r.stderr)
      assert.ok(Date.now() - t0 < 5000, `待ちの途中で止まっていない（${Date.now() - t0} ms）`)
      assert.match(r.stderr, /rate limit の待ちの最中/)
      assert.deepEqual(recordLines(r.stderr).map((l) => l.number), [0, 0, 0])
      assert.ok(!existsSync(`${ctx.state}.lock`), 'ロックが残った')
      assert.ok(existsSync(INFLIGHT_OF(ctx)))
      rmSync(join(ctx.dir, 'sleep.block'))
      patchDb(ctx, (d) => { d.fail = {} })
      const again = run(ctx, { bash })
      assert.equal(again.status, 0, again.stderr)
      noDuplicates(db(ctx))
      assert.equal(reachable(db(ctx)).size, 3)
    } finally { cleanup(ctx) }
  })
}

test('(rl6) 変異の対照: 待った後の照合を外すと、rate limit の前に作られた要素を二重に作る', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  const call = '    reconcile_keys ${SETTLE_RL_KEYS} || exit 3\n'
  assert.ok(src.includes(call), '待った後の照合の呼び出しが見つからない')
  const mdir = mkdtempSync(join(tmpdir(), 'cpi-mut-'))
  const ctx = setup(newDb({ fail: { rateLimit: [{ r: 1, status: 403, retryAfter: 3, createFirst: 1 }] } }))
  try {
    const mutant = withLib(mdir)
    writeFileSync(mutant, src.replace(call, '    RECON_PENDING="${SETTLE_RL_KEYS}"\n'))
    assert.equal(run(ctx, { spec: LEAF_SPEC(), script: mutant }).status, 0)
    const t = issueTitles(db(ctx))
    assert.notEqual(t.length, new Set(t).size, '変異なのに二重に作られていない')
  } finally { cleanup(ctx); rmSync(mdir, { recursive: true, force: true }) }
})

test('(bm1) 上限を超える要素数の spec は上限ごとに分けて送る。依存で区切っても 1 リクエストは上限以下。上限の根拠をコメントに書く', () => {
  const children = Array.from({ length: 25 }, (_, i) => node(`feat: 子 ${i}`))
  let ctx = setup()
  try {
    assert.equal(run(ctx, { spec: { phase: { ...PHASE }, children } }).status, 0)
    assert.deepEqual(mutations(ctx).map((m) => m.count), [10, 10, 6])
    assert.equal(reachable(db(ctx)).size, 26)
  } finally { cleanup(ctx) }
  const chained = Array.from({ length: 25 }, (_, i) => node(`feat: 鎖 ${i}`, i % 3 === 2 ? { depends_on: [`c${i - 1}`] } : {}))
  ctx = setup()
  try {
    assert.equal(run(ctx, { spec: { phase: { ...PHASE }, children: chained } }).status, 0)
    const counts = mutations(ctx).map((m) => m.count)
    assert.ok(counts.every((c) => c <= 10), `1 リクエストが上限を超えた: ${counts}`)
    assert.equal(counts.reduce((a, b) => a + b, 0), 26)
  } finally { cleanup(ctx) }
  const src = readFileSync(SCRIPT, 'utf8')
  const at = src.indexOf('\nBATCH_MAX=10\n')
  assert.ok(at > 0, 'BATCH_MAX=10 が見つからない')
  assert.match(src.slice(Math.max(0, at - 700), at), /secondary rate limit/, '上限の根拠のコメントが無い')
  assert.match(src.slice(Math.max(0, at - 700), at), /既定は 10/)
})

test('(rc7) data の無い失敗の応答（JSON の本文つきの 502）も応答を得られなかった扱いで、何も足さずの再実行が照合して二重に作らない', () => {
  const ctx = setup(newDb({ fail: { badGatewayAfter: { r: 1, k: 2 } } }))
  try {
    const first = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3, first.stderr)
    assert.ok(existsSync(INFLIGHT_OF(ctx)), '送信中の記録を消した（再実行が全件を送り直す）')
    assert.deepEqual(JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8')).keys, ['phase', 'c0', 'c1'])
    patchDb(ctx, (d) => { d.fail = {} })
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    assert.deepEqual(mutations(ctx).map((m) => m.count), [3, 1], '作成済みの 2 件は送り直さない')
    noDuplicates(db(ctx))
    assert.equal(reachable(db(ctx)).size, 3)
  } finally { cleanup(ctx) }
})


// ---- 書き込みの間隔（Issue #1086）----
// gh の wrapper と sleep の stub が <dir>/trace.log へ W <件数>（書き込み）・R（読み取り）・S <秒>（待ち）を実行順に残す。

const traceOf = (ctx) => (existsSync(join(ctx.dir, 'trace.log')) ? readFileSync(join(ctx.dir, 'trace.log'), 'utf8').split('\n').filter(Boolean) : [])
const withTrace = (ctx) => writeFileSync(join(ctx.dir, 'trace'), '')
// どの書き込みの直前にも「間隔 × 件数」の待ちがあり、待ちの直後は必ず書き込みで、読み取りの直前に待ちは無い
function assertGaps(tr, interval) {
  tr.forEach((l, i) => {
    if (l.startsWith('W ')) assert.equal(tr[i - 1], `S ${interval * Number(l.slice(2))}`, `書き込み ${l} の直前に待ちが無い: ${tr.slice(Math.max(0, i - 2), i + 1)}`)
    if (l.startsWith('S ')) assert.ok(tr[i + 1]?.startsWith('W '), `待ちの後が書き込みでない: ${tr.slice(i, i + 2)}`)
  })
}

for (const bash of BASHES) {
  test(`(wi1) 書き込みの直前ごとに「間隔 × 件数」秒待ち、読み取りの前には待たない（ラベル・milestone・作成・紐付け）[${bash}]`, () => {
    for (const interval of [1, 2]) {
      const ctx = setup()
      try {
        withTrace(ctx)
        const spec = SUBS_SPEC()
        spec.children.push(node('feat: C'))
        const r = run(ctx, { spec, bash, env: { WRITE_INTERVAL_SEC: String(interval) } })
        assert.equal(r.status, 0, r.stderr)
        const tr = traceOf(ctx)
        assertGaps(tr, interval)
        const waits = tr.filter((l) => l.startsWith('S ')).map((l) => Number(l.slice(2)))
        assert.ok(waits.length >= 5, `待ちが少ない: ${tr}`)
        assert.ok(waits.includes(interval * 3), `作成のバッチ（3 件）の待ちが無い: ${waits}`)
        assert.deepEqual(waits.filter((w) => w >= 100), [], '待ちが想定より長い')
      } finally { cleanup(ctx) }
    }
  })
}

test('(wi2) 12 件の作成は 10 件と 2 件のバッチに分かれ、待ちも 10 秒と 2 秒になる。紐付けの待ちも組の数に比例する', () => {
  const ctx = setup()
  try {
    withTrace(ctx)
    const children = Array.from({ length: 11 }, (_, i) => node(`feat: 子 ${i}`))
    const r = run(ctx, { spec: { phase: { ...PHASE }, children }, env: { WRITE_INTERVAL_SEC: '1' } })
    assert.equal(r.status, 0, r.stderr)
    const tr = traceOf(ctx)
    assertGaps(tr, 1)
    const batches = tr.filter((l) => l.startsWith('W ')).map((l) => Number(l.slice(2)))
    assert.ok(batches.includes(10) && batches.includes(2), `10 件と 2 件のバッチが無い: ${batches}`)
    assert.ok(tr.includes('S 10') && tr.includes('S 2'), `待ちが件数に比例しない: ${tr}`)
  } finally { cleanup(ctx) }
})

test('(wi3) WRITE_INTERVAL_SEC が不正なら gh を 1 回も呼ばず exit 1。0・60・未設定・空は受け付ける', () => {
  for (const bad of ['abc', '-1', '1.5', '61', '999', '１', '001', ' 1', '1 ', '0x1']) {
    const ctx = setup()
    try {
      const r = run(ctx, { spec: LEAF_SPEC(), env: { WRITE_INTERVAL_SEC: bad } })
      assert.equal(r.status, 1, `${JSON.stringify(bad)}: ${r.stderr}`)
      assert.match(r.stderr, /WRITE_INTERVAL_SEC/)
      assert.deepEqual(ghCalls(ctx), [], `${JSON.stringify(bad)} で gh を呼んだ`)
      assert.deepEqual(writes(ctx), [])
    } finally { cleanup(ctx) }
  }
  for (const ok of ['0', '00', '60']) {
    const ctx = setup()
    try {
      withTrace(ctx)
      const r = run(ctx, { spec: LEAF_SPEC(), env: { WRITE_INTERVAL_SEC: ok } })
      assert.equal(r.status, 0, `${ok}: ${r.stderr}`)
      if (Number(ok) === 0) assert.deepEqual(traceOf(ctx).filter((l) => l.startsWith('S ')), [], '0 は待たない')
      else assertGaps(traceOf(ctx), 60)
    } finally { cleanup(ctx) }
  }
  // 空は既定（1 秒）になる
  const ctx = setup()
  try {
    withTrace(ctx)
    const r = run(ctx, { spec: LEAF_SPEC(), env: { WRITE_INTERVAL_SEC: '' } })
    assert.equal(r.status, 0, r.stderr)
    assertGaps(traceOf(ctx), 1)
  } finally { cleanup(ctx) }
})

test('(wi4) 間隔の待ちは rate limit の待ちの回数・合計に数えない（上限のテストと同じ結果）', () => {
  const ctx = setup(newDb({ fail: { rateLimit: [1, 2, 3, 4, 5, 6].map((r) => ({ r, status: 403, retryAfter: 100 })) } }))
  try {
    const r = run(ctx, { spec: LEAF_SPEC(), env: { WRITE_INTERVAL_SEC: '1' } })
    assert.equal(r.status, 3, r.stderr)
    assert.equal(mutations(ctx).length, 6)
    assert.deepEqual(sleeps(ctx).filter((w) => w >= 100), [100, 100, 100, 100, 100])
  } finally { cleanup(ctx) }
})

test('(wi5) 間隔の待ちの最中に TERM を受けると、未送信として「issue の作成中ではない」と案内し、送信中の記録は書かれない', async () => {
  const ctx = setup()
  try {
    writeFileSync(join(ctx.dir, 'sleep.block'), '')
    const { child, done } = spawnScript(ctx, { spec: LEAF_SPEC(), env: { WRITE_INTERVAL_SEC: '1' } })
    await waitFor(() => existsSync(join(ctx.dir, 'sleep.log')), '待ちの開始')
    child.kill('SIGTERM')
    const r = await done
    assert.equal(r.status, 143, r.stderr)
    assert.match(r.stderr, /issue の作成中ではない/)
    assert.ok(!existsSync(INFLIGHT_OF(ctx)), '送信前なのに送信中の記録がある')
    assert.equal(mutations(ctx).length, 0)
    rmSync(join(ctx.dir, 'sleep.block'))
    const again = run(ctx)
    assert.equal(again.status, 0, again.stderr)
    noDuplicates(db(ctx))
  } finally { cleanup(ctx) }
})

test('(wi6) 全件を作成・紐付け済みの再実行では、ラベルの確保（1 件ずつ）以外に待たない', () => {
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 0)
    withTrace(ctx)
    const r = run(ctx, { env: { WRITE_INTERVAL_SEC: '1' } })
    assert.equal(r.status, 0, r.stderr)
    assertGaps(traceOf(ctx), 1)
    assert.deepEqual(traceOf(ctx).filter((l) => l.startsWith('W ') && l !== 'W 1'), [], '作成・紐付けのバッチを送った')
    assert.ok(traceOf(ctx).filter((l) => l === 'S 1').length <= 2, `ラベル以外で待った: ${traceOf(ctx)}`)
  } finally { cleanup(ctx) }
})

// ---- レビュー指摘の回帰（応答が空の 1 件バッチ・latest の null ノード）----

test('(bb2) 1 件だけのバッチで応答の本文が空でも、応答を得られなかった（lost）扱いで送信中の記録を残し、何も足さない再実行が照合する', () => {
  for (const exitCode of [0, 1]) {
    const ctx = setup(treeWithPhases(10, 7))
    try {
      // 作成の mutation（--input つき）だけ、何も作らず本文なしで終える偽 gh の被せ物
      const real = join(ctx.bin, 'gh')
      const wrapper = join(ctx.bin, 'gh-real')
      writeFileSync(wrapper, readFileSync(real), { mode: 0o755 })
      writeFileSync(real, `#!/bin/sh\ncase " $* " in *" --input "*) exit ${exitCode};; esac\nexec "${wrapper}" "$@"\n`, { mode: 0o755 })
      const args = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state, '--phase-number', '1005']
      const spec = { phase: { ...PHASE }, children: [node('feat: A')] }
      const first = run(ctx, { spec, args })
      assert.equal(first.status, 3, `exit ${exitCode}: ${first.stderr}`)
      assert.deepEqual(mutations(ctx), [], '前提: 偽 gh の被せ物が作成を受け付けていない')
      assert.ok(existsSync(INFLIGHT_OF(ctx)), `exit ${exitCode}: 送信中の記録を消した（再実行が照合せず二重に作る）`)
      assert.deepEqual(JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8')).keys, ['c0'])
      // 被せ物を外して何も足さずに再実行すると、作成済みかを照合してから 1 件だけ作る
      writeFileSync(real, readFileSync(wrapper), { mode: 0o755 })
      const again = run(ctx, { args })
      assert.equal(again.status, 0, again.stderr)
      noDuplicates(db(ctx))
      assert.ok(!existsSync(INFLIGHT_OF(ctx)))
    } finally { cleanup(ctx) }
  }
})

test('(bb3) latest の nodes に null（削除・アクセス不可の issue）が混ざっても止まらず、null を飛ばして最新の実在の番号を floor にし、全部 null なら issue を作らずに止める（空なら floor 0 で進む）', () => {
  const repo = (nodes) => ({ data: { repository: { id: 'R_o_r', nameWithOwner: 'o/r', phase: { id: 'LA_0', name: 'phase:1' }, human: null, latest: { nodes } } } })
  for (const [name, nodes] of [['先頭が null', [null, { number: 7 }]], ['null が途中', [{ number: 7 }, null]], ['4 件 null の後に実在', [null, null, null, null, { number: 7 }]], ['空（issue が無い）', []]]) {
    const ctx = setup()
    try {
      patchDb(ctx, (d) => { d.idRaw = repo(nodes) })
      const r = run(ctx, { spec: LEAF_SPEC() })
      assert.equal(r.status, 0, `${name}: ${r.stderr}`)
      assert.equal(db(ctx).ops.filter((o) => o.op === 'create').length, 3, `${name}: 作成していない`)
    } finally { cleanup(ctx) }
  }
  // 全要素が null なら下限を決められないので、issue を作らずに専用の理由で止まり、読めるようになれば同じ状態で再実行できる
  for (const bash of BASHES) {
    for (const nodes of [[null], [null, null, null, null, null]]) {
      const ctx = setup()
      try {
        patchDb(ctx, (d) => { d.idRaw = repo(nodes) })
        const r = run(ctx, { spec: LEAF_SPEC(), bash })
        assert.equal(r.status, 3, `${nodes.length} 件: ${r.stderr}`)
        assert.equal(db(ctx).ops.filter((o) => o.op === 'create').length, 0)
        assert.deepEqual(mutations(ctx), [])
        assert.ok(!existsSync(INFLIGHT_OF(ctx)))
        assert.match(r.stderr, /照合の下限を決められません/)
        assert.match(r.stderr, /issue は作っていません/)
        assert.ok(!/応答の形の崩れ/.test(r.stderr), r.stderr)
        patchDb(ctx, (d) => { delete d.idRaw })
        const again = run(ctx, { spec: LEAF_SPEC(), bash })
        assert.equal(again.status, 0, again.stderr)
        assert.equal(db(ctx).ops.filter((o) => o.op === 'create').length, 3)
        noDuplicates(db(ctx))
      } finally { cleanup(ctx) }
    }
  }
  // null 以外の不正（番号が文字列・オブジェクトでない・件数の超過）は従来どおり exit 3 で、issue を作らない
  const bad = [['番号が文字列', [{ number: '7' }]], ['数値でもオブジェクトでもない', [7]], ['件数の超過', Array.from({ length: 6 }, (_, i) => ({ number: 10 - i }))]]
  for (const [name, nodes] of bad) {
    const ctx = setup()
    try {
      patchDb(ctx, (d) => { d.idRaw = repo(nodes) })
      const r = run(ctx, { spec: LEAF_SPEC() })
      assert.equal(r.status, 3, `${name}: ${r.stderr}`)
      assert.equal(db(ctx).ops.filter((o) => o.op === 'create').length, 0, `${name}: issue を作った`)
    } finally { cleanup(ctx) }
  }
})

// ---- レビュー指摘（照合・紐付けの再読込）----

test('(bb4) spec が送信時と違うと止める案内は、再実行が照合・再送する前提の文面（lost の案内）を出さない', () => {
  const ctx = setup(newDb({ fail: { graphqlLost: [1] } }))
  try {
    assert.equal(run(ctx, { spec: LEAF_SPEC() }).status, 3)
    patchDb(ctx, (d) => { d.fail = {} })
    const changed = LEAF_SPEC()
    changed.children[0].title = 'feat: A 改'
    const r = run(ctx, { spec: changed })
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /送信時の c0 の要素/)
    assert.match(r.stderr, /spec を送信時のものに戻してから再実行/)
    // この経路は走査も再送もしない。何も足さずに再実行しても同じ失敗になり、送信中の記録を消せば二重に作る
    assert.ok(!/何も足さずに同じ spec と状態ファイルで再実行すると/.test(r.stderr), `照合・再送を約束する案内が出た: ${r.stderr}`)
    assert.ok(!/何も足さずに再実行する/.test(r.stderr), `何も足さずの再実行を勧める案内が出た: ${r.stderr}`)
    assert.equal(mutations(ctx).length, 1, '再送した')
    assert.ok(existsSync(INFLIGHT_OF(ctx)), '送信中の記録は残す')
  } finally { cleanup(ctx) }
})

test('(bb5) 走査の上限（ページ数）を超える件数の作成の途中で応答を失っても、再実行の照合は直前までに記録した番号を floor にして先頭のページで見つけ、二重に作らない', () => {
  // 走査の上限は 10 ページ（500 件）。520 件の作成は時間がかかるので、上限を 1 ページ（50 件）にした複製で、60 件の作成の 6 回目の応答を失う
  const spec = { phase: { ...PHASE }, children: Array.from({ length: 60 }, (_, i) => node(`feat: 葉 ${i}`)) }
  const ctx = setup(newDb({ fail: { graphqlLost: [6] } }))
  try {
    const mdir = join(ctx.dir, 'mut')
    mkdirSync(mdir)
    const src = readFileSync(SCRIPT, 'utf8')
    assert.ok(/^SCAN_PAGES_MAX=10$/m.test(src), '前提: 走査の上限の定義が見つからない')
    const script = withLib(mdir)
    writeFileSync(script, src.replace(/^SCAN_PAGES_MAX=10$/m, 'SCAN_PAGES_MAX=1'), { mode: 0o755 })
    const first = run(ctx, { spec, script })
    assert.equal(first.status, 3, first.stderr)
    const inflight = JSON.parse(readFileSync(INFLIGHT_OF(ctx), 'utf8'))
    assert.equal(inflight.keys.length, 10)
    assert.ok(inflight.floor >= 540, `floor が起動時の最新の番号のまま（走査が今回作った全件に及ぶ）: ${inflight.floor}`)
    // 再実行は照合と残りの作成までを見る。紐付けの時間を省くため、node id の読み取りの失敗で止める
    patchDb(ctx, (d) => { d.fail = { lookupFail: true } })
    const again = run(ctx, { script })
    assert.equal(again.status, 3, again.stderr)
    assert.ok(!/走査が上限|判断できません/.test(again.stderr), `照合が走査の上限で止まった: ${again.stderr}`)
    assert.match(again.stderr, /node id・sub-issues を取得できません/, '作成まで進んでいない')
    assert.equal(db(ctx).count.scan, 1, '照合の走査は 1 ページ')
    noDuplicates(db(ctx))
    assert.equal(Object.keys(db(ctx).issues).length, 62)
  } finally { cleanup(ctx) }
})

test('(bb6) 紐付けの再読込が REST で親を読み直す gh（stdin を読む）でも、後続のバッチを飛ばさず全件を紐付ける', () => {
  for (const bash of BASHES) {
    // 再利用する Phase 親（#1002）に既存の子が 101 件あり、sub-issues は先頭 100 件に収まらず REST の全ページ読みになる
    const base = treeWithPhases(5, 2)
    base.links[1002] = []
    for (let j = 0; j < 101; j++) {
      base.issues[1100 + j] = { number: 1100 + j, title: `feat: 既存の子 ${j}`, body: '', labels: ['phase:1'], milestone: null, state: 'open' }
      base.links[1002].push(1100 + j)
    }
    base.fail = { linkLost: [1] }
    const ctx = setup(base)
    try {
      drainStdinGh(ctx)
      const many = { phase: { ...PHASE }, children: Array.from({ length: 12 }, (_, i) => node(`feat: 葉 ${i}`)) }
      const r = run(ctx, { spec: many, bash })
      assert.equal(r.status, 0, `[${bash}] ${r.stderr}`)
      assert.ok(restSubsGets(ctx).length > 0, '前提: 再読込が REST を呼んでいない')
      const d = db(ctx)
      assert.deepEqual(d.links[1002].slice(101), many.children.map((c) => num(d, c.title)), `[${bash}] 後続のバッチが紐付いていない`)
    } finally { cleanup(ctx) }
  }
})

test('(bb7) 紐付け対象の sub-issues に null のノード（削除・アクセス不能な issue）があっても、飛ばして紐付ける。null 以外の不正は従来どおり exit 3', () => {
  const repoObj = { nameWithOwner: 'o/r' }
  const ctx = setup(treeWithPhases(5, 2))
  try {
    patchDb(ctx, (d) => { d.links[1002] = [1003]; d.lookupRaw = { 1002: { subIssues: { pageInfo: { hasNextPage: false }, nodes: [null, { number: 1003, repository: repoObj }] } } } })
    const r = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.deepEqual(d.links[1002], [1003, num(d, 'feat: A'), num(d, 'feat: B')])
  } finally { cleanup(ctx) }
  for (const [name, bad] of [['要素が文字列', 'x'], ['番号が無い', { repository: repoObj }], ['repository が無い', { number: 1003 }]]) {
    const ctx2 = setup(treeWithPhases(5, 2))
    try {
      patchDb(ctx2, (d) => { d.lookupRaw = { 1002: { subIssues: { pageInfo: { hasNextPage: false }, nodes: [null, bad] } } } })
      const r = run(ctx2, { spec: LEAF_SPEC() })
      assert.equal(r.status, 3, `${name}: ${r.stderr}`)
      assert.equal(linkedPairs(db(ctx2)), 0, `${name}: 紐付けを送った`)
    } finally { cleanup(ctx2) }
  }
})
