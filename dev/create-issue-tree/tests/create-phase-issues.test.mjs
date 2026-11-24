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
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPT = join(REPO, 'skills', 'create-issue-tree', 'scripts', 'create-phase-issues.sh')
const SKILL_MD = join(REPO, 'skills', 'create-issue-tree', 'SKILL.md')
const FAKE_GH = join(HERE, 'lib', 'fake-gh.cjs')
const DECLARED_DEPS = join(REPO, 'skills', 'implement-issue-tree', 'scripts', 'declared-deps.sh')

// 回す bash。/bin/bash が無い環境では PATH の bash だけ
const BASH_IN_PATH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
const BASHES = [BASH_IN_PATH, ...(existsSync('/bin/bash') && BASH_IN_PATH !== '/bin/bash' ? ['/bin/bash'] : [])]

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
    ops: [],
    fail: {},
    ...extra,
  }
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
  return { ...env, PATH: path, HOME: join(ctx.dir, 'home'), GH_CONFIG_DIR: join(ctx.dir, 'ghconf'), TMPDIR: ctx.tmp, FAKE_DB: ctx.dbPath, FAKE_LOG: ctx.logPath }
}

function run(ctx, { spec, args, bash = BASH_IN_PATH, path, script = SCRIPT } = {}) {
  if (spec !== undefined) writeFileSync(ctx.spec, typeof spec === 'string' ? spec : JSON.stringify(spec))
  const argv = args ?? ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
  const r = spawnSync(bash, [script, ...argv], {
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

const LEAF_SPEC = () => ({ milestone: 'v2.0', phase: { ...PHASE }, children: [node('feat: A'), node('feat: B')] })
const SUBS_SPEC = () => ({
  phase: { ...PHASE },
  children: [
    node('feat: 親 A', { owner: '', subs: [node('chore: 人手 a1', { owner: 'owner:human' }), node('feat: a2', { depends_on: [0] })] }),
    node('feat: B', { owner: 'owner:joint', depends_on: [0] }),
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
        'create:feat(phase-1): Phase 1 基盤整備', 'create:feat: A', 'link:feat: A>feat(phase-1): Phase 1 基盤整備',
        'create:feat: B', 'link:feat: B>feat(phase-1): Phase 1 基盤整備', 'link:feat(phase-1): Phase 1 基盤整備>chore: トラッキング',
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
      assert.ok(calls.indexOf('label create') < calls.indexOf('issue create'))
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
        'create:feat(phase-1): Phase 1 基盤整備', 'create:feat: 親 A',
        'create:chore: 人手 a1', 'link:chore: 人手 a1>feat: 親 A',
        'create:feat: a2', 'link:feat: a2>feat: 親 A',
        'link:feat: 親 A>feat(phase-1): Phase 1 基盤整備',
        'create:feat: B', 'link:feat: B>feat(phase-1): Phase 1 基盤整備',
        'link:feat(phase-1): Phase 1 基盤整備>chore: トラッキング',
      ])
      assert.deepEqual(byTitle(d, 'feat: 親 A').labels, ['phase:1'], 'sub を持つ子に owner を付けない')
      assert.deepEqual(byTitle(d, 'chore: 人手 a1').labels, ['phase:1', 'owner:human'])
      assert.deepEqual(byTitle(d, 'feat: a2').labels, ['phase:1'], '親や兄弟の owner を複写しない')
      assert.deepEqual(byTitle(d, 'feat: B').labels, ['phase:1', 'owner:joint'])
      assert.equal(byTitle(d, 'feat: B').milestone, null, 'milestone 未指定なら付けない')
      assert.deepEqual(d.labels.sort(), ['owner:human', 'owner:joint', 'phase:1'])
    } finally { cleanup(ctx) }
  })
}

// ---- 題名・本文を評価しない ----

test('(c) 題名・本文の $(...)・バッククォート・EOF 行・引用符は評価されず逐語で渡る（陽性の対照つき）', () => {
  const ctx = setup()
  try {
    const mk = (n) => join(ctx.dir, `mark${n}`)
    const title = `feat: $(touch ${mk(1)}) \`touch ${mk(2)}\` it's "q"`
    const body = `## 概要\n\n$(touch ${mk(3)})\n\`touch ${mk(4)}\`\nit's "q"\nEOF\ntouch ${mk(5)}\n`
    // 陽性の対照: 旧 Step 4・Step 5 の形（二重引用符の --title と引用符付き heredoc の本文）に入れると実行される。
    // heredoc は $(...) に入れない（bash 3.2 は $(...) 内の heredoc でも引用符を数え、対照そのものが構文エラーになる）
    const controlEnv = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: join(ctx.dir, 'home') } }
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
    assert.equal(issue.body, body, '本文が逐語で渡っていない')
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
  const ctx = setup()
  try {
    const fenced = '## 概要\n\n````md\n```\n## 前提\n- #9\n```\n````\n\n~~~\n## 前提\n- #8\n~~~\n\n## 前提条件\n\n- #7 の画面\n'
    const spec = {
      phase: { ...PHASE },
      children: [
        node('feat: c0'),
        node('feat: c1'),
        { title: 'feat: c2', body: fenced, depends_on: [1, 0, 1], depends_on_issues: [9999, 77] },
        node('feat: c3', { subs: [node('feat: s0'), { title: 'feat: s1', body: '末尾に改行なし', depends_on: [0], depends_on_issues: [5] }] }),
      ],
    }
    const r = run(ctx, { spec })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    const n = (t) => byTitle(d, t).number
    const c2 = byTitle(d, 'feat: c2').body
    // spec の並び（c1, c0, c1, 9999, 77）ではなく、重複を除いた番号の昇順で出る（SKILL.md Step 4 の例と同じ）。
    // 期待値は並べ替えずに書く（前提として c0 < c1 の番号は 77 と 9999 の間にある）
    assert.ok(77 < n('feat: c0') && n('feat: c0') < n('feat: c1') && n('feat: c1') < 9999, '前提: 採番')
    const want = [77, n('feat: c0'), n('feat: c1'), 9999]
    assert.equal(c2, `${fenced}\n## 前提\n\n${want.map((x) => `- #${x}`).join('\n')}\n`)
    assert.deepEqual(depsOf(c2), want)
    const s1 = byTitle(d, 'feat: s1').body
    assert.equal(s1, `末尾に改行なし\n\n## 前提\n\n- #5\n- #${n('feat: s0')}\n`)
    assert.deepEqual(depsOf(s1), [5, n('feat: s0')])
    assert.equal(byTitle(d, 'feat: c0').body, node('feat: c0').body, '依存の無い本文は変えない')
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
  ['自己参照の依存', (s) => { s.children[1].depends_on = [1] }],
  ['前方参照の依存', (s) => { s.children[0].depends_on = [1] }],
  ['負の添字', (s) => { s.children[1].depends_on = [-1] }],
  ['小数の添字', (s) => { s.children[1].depends_on = [0.5] }],
  ['文字列の添字', (s) => { s.children[1].depends_on = ['0'] }],
  ['sub の自己参照', (s) => { s.children[0].subs = [node('x', { depends_on: [0] })] }],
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

test('(e1) 小数・指数の表記の添字と issue 番号は child・sub とも gh を呼ばずに exit 1（jq は表記を保つので c0.0・#5.0 になる）', () => {
  // JSON.stringify では 0.0 が 0 になるので spec は文字列で組み立てる。depends_on は自己参照で弾かれない位置（添字 1）に置く
  const P = '"phase":{"title":"feat(phase-1): P","body":"p"}'
  const sub = (extra) => `{"title":"feat: s0","body":"s"},{"title":"feat: s1","body":"s"${extra}}`
  const cases = [
    ['child の depends_on 0.0', `{${P},"children":[{"title":"feat: A","body":"a"},{"title":"feat: B","body":"b","depends_on":[0.0]}]}`],
    // 10e-1 は jq で "1.0" になる（1e0 のように "1" へ正規化される表記は本文・キーに表記が出ないので対象外）
    ['child の depends_on 10e-1', `{${P},"children":[{"title":"feat: A","body":"a"},{"title":"feat: B","body":"b"},{"title":"feat: C","body":"c","depends_on":[10e-1]}]}`],
    ['child の depends_on_issues 5.0', `{${P},"children":[{"title":"feat: A","body":"a","depends_on_issues":[5.0]}]}`],
    ['child の depends_on_issues 1e1', `{${P},"children":[{"title":"feat: A","body":"a","depends_on_issues":[1e1]}]}`],
    ['sub の depends_on 0.0', `{${P},"children":[{"title":"feat: A","body":"a","subs":[${sub(',"depends_on":[0.0]')}]}]}`],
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
        assert.doesNotMatch(readFileSync(ctx.state, 'utf8'), /"key":"[^"]*\.[0-9]/, `${name}: 状態ファイルのキーに小数表記`)
      }
    } finally { cleanup(ctx) }
  }
  // 対照: 同じ位置の整数表記は通り、本文には - #N だけが出る
  const ctx = setup()
  try {
    const r = run(ctx, { spec: `{${P},"children":[{"title":"feat: A","body":"a"},{"title":"feat: B","body":"b","depends_on":[0],"depends_on_issues":[5],"subs":[${sub(',"depends_on":[0],"depends_on_issues":[7]')}]}]}` })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(byTitle(d, 'feat: B').body, `b\n\n## 前提\n\n- #5\n- #${byTitle(d, 'feat: A').number}\n`)
    assert.equal(byTitle(d, 'feat: s1').body, `s\n\n## 前提\n\n- #7\n- #${byTitle(d, 'feat: s0').number}\n`)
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
  for (const fail of [{ create: [4] }, { link: [2] }, { createNoUrl: [3] }, { link: [3] }]) {
    const ctx = setup(newDb({ fail }))
    try {
      const r = run(ctx, { spec: SUBS_SPEC() })
      // 新設 Phase 親がルートへ紐付かないので、ルートから届く issue は 1 件も無い
      assert.deepEqual(assertStoppedUnreachable(ctx, r), { visited: 0, checkedA: 0 }, JSON.stringify(fail))
      assert.deepEqual(r.leftovers, [], '一時ファイルが残っていない')
    } finally { cleanup(ctx) }
  }
  // 既存の Phase 親（ルートから届く）を再利用し、親 A が揃って紐付いた後に止める。ループが親 A を実際に検査する
  // 作成: 1 親 A, 2 a1, 3 a2, 4 B / 紐付け: 1 a1>A, 2 a2>A, 3 A>phase, 4 B>phase
  for (const fail of [{ create: [4] }, { link: [4] }, { createNoUrl: [4] }]) {
    const ctx = setup({ ...treeWithPhases(5, 2), fail })
    try {
      const r = run(ctx, { spec: SUBS_SPEC() })
      const seen = assertStoppedUnreachable(ctx, r, { reusedPhase: 1002 })
      // ルート直下の既存 5 件 + 親 A + a1 + a2（B はどこにも紐付いていない）
      assert.deepEqual(seen, { visited: 8, checkedA: 1 }, JSON.stringify(fail))
    } finally { cleanup(ctx) }
  }
  // a2 の作成で止めると、親 A はまだ Phase 親に紐付いていない（届くのはルート直下の既存 5 件だけ）
  const ctx = setup({ ...treeWithPhases(5, 2), fail: { create: [3] } })
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.deepEqual(assertStoppedUnreachable(ctx, r, { reusedPhase: 1002 }), { visited: 5, checkedA: 0 })
  } finally { cleanup(ctx) }
})

test('(f2) ルートに紐付いた既存の Phase 親を再利用するとき、sub が揃っていない子はルートから辿れない位置に留まる', () => {
  // Phase を作らずルートへの紐付けも無いので、通し番号は 作成: 1 親 A, 2 a1, 3 a2, 4 B / 紐付け: 1 a1>A, 2 a2>A, 3 A>phase, 4 B>phase
  for (const fail of [{ create: [3] }, { link: [2] }, { createNoUrl: [2] }]) {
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

test('(g) 同じ spec と状態ファイルで再実行すると作成済みを再利用し、二重に作らず二重に紐付けない', () => {
  // 失敗の注入は PATH の bash で全種、/bin/bash（3.2）では状態ファイルの再利用と紐付けの読み直しを通る 1 種だけ回す（実行時間を抑える）
  for (const bash of BASHES) {
    const fails = bash === BASH_IN_PATH ? [{ create: [4] }, { link: [2] }, { link: [5] }] : [{ link: [2] }]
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
        assert.equal(ghCalls(ctx).filter((a) => a[0] === 'api' && a.includes('POST')).length, 5 + (fail.link ? 1 : 0))
        assert.equal(third.lastLine, second.lastLine)
      } finally { cleanup(ctx) }
    }
  }
})

test('(h) POST が失敗を返しても、読み直して紐付いていれば成功とみなして続ける', () => {
  const ctx = setup(newDb({ fail: { linkAfterSave: [1, 3] } }))
  try {
    const r = run(ctx, { spec: SUBS_SPEC() })
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.equal(d.ops.filter((o) => o.op === 'link').length, 5)
    assert.match(r.stdout, /POST は失敗したが紐付いていることを確認/)
  } finally { cleanup(ctx) }
})

test('(i) 番号を取り出せなかった issue は孤児としてルートから辿れない位置にだけ残る（再実行で作り直す）', () => {
  const ctx = setup(newDb({ fail: { createNoUrl: [2] } }))
  try {
    const first = run(ctx, { spec: LEAF_SPEC() })
    assert.equal(first.status, 3)
    assert.match(first.stderr, /番号を取り出せません/)
    patchDb(ctx, (d) => { d.fail = {} })
    const second = run(ctx)
    assert.equal(second.status, 0, second.stderr)
    const d = db(ctx)
    const as = Object.values(d.issues).filter((i) => i.title === 'feat: A')
    assert.equal(as.length, 2, '既知の限界: 番号の無い作成は再実行で作り直す')
    const reach = reachable(d)
    assert.equal(as.filter((i) => reach.has(i.number)).length, 1, '孤児はルートから辿れない')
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
    grown.children.push(node('feat: C', { depends_on: [1] }))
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
  const ctx2 = setup(newDb({ fail: { create: [4] } }))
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
    const ctx = setup(newDb({ fail: { create: [3] } }))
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
  const ctx = setup(newDb({ fail: { labelCreate: ['owner:joint'] } }))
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
    const mutant = join(mdir, 'create-phase-issues.sh')
    writeFileSync(mutant, src.replace(trapLine, ''))
    for (const [script, label] of [[SCRIPT, '実物'], [mutant, 'trap を外した変異']]) {
      for (const [name, spec, code] of [['成功', LEAF_SPEC(), 0], ['不正な spec', { children: [] }, 1]]) {
        const ctx = setup()
        try {
          const r = run(ctx, { spec, script })
          assert.equal(r.status, code, `${label} ${name}: ${r.stderr}`)
          if (script === SCRIPT) assert.deepEqual(r.leftovers, [], `${label} ${name}: 一時ファイルが残った`)
          else assert.equal(r.leftovers.length, 2, `${label} ${name}: TMPDIR に一時ファイルが作られていない（${r.leftovers}）`)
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
  const md = readFileSync(SKILL_MD, 'utf8')
  const s45 = stepSection(md, 4) + stepSection(md, 5)
  assert.ok(!s45.includes('gh issue create'), 'gh issue create を直接呼んでいる')
  assert.ok(!/<<-?\s*'?EOF/.test(s45), 'heredoc が残っている')
  assert.ok(!/--title "|--body "/.test(s45), '--title / --body の二重引用符が残っている')
  const bash = [...s45.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(bash.length, 1, 'Step 4・Step 5 の bash フェンスは呼び出し用の 1 つだけ')
  assert.ok(bash[0].includes('create-phase-issues.sh'))
  assert.ok(!/="</.test(bash[0]), 'プレースホルダを二重引用符で書いている')
  // spec の例は実際にスクリプトの検証を通る
  const json = [...stepSection(md, 4).matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(json.length, 1)
  const ctx = setup()
  try {
    writeFileSync(ctx.spec, json[0])
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    const d = db(ctx)
    assert.deepEqual(byTitle(d, 'feat: 認証 API を実装する').labels, ['phase:1'])
    assert.deepEqual(byTitle(d, 'chore: 本番環境の API キーを発行して登録する').labels, ['phase:1', 'owner:human'])
    // 例の depends_on: [1] と depends_on_issues: [123] は、番号の昇順（#123 が先）で本文の末尾に出る
    const api = byTitle(d, 'feat: 認証 API を実装する').number
    assert.ok(api > 123, '前提: 採番')
    assert.ok(byTitle(d, 'docs: 認証の使い方を書く').body.endsWith(`\n## 前提\n\n- #123\n- #${api}\n`))
    // 人手の API キー登録への依存は、実装を行う sub が depends_on_children で持つ（親に付けた依存は子へ継承されない）
    const key = byTitle(d, 'chore: 本番環境の API キーを発行して登録する').number
    assert.ok(!byTitle(d, 'feat: 認証 API を実装する').body.includes('## 前提'), 'sub を持つ親に依存を書いている')
    assert.ok(byTitle(d, 'feat: トークン検証を実装する').body.endsWith(`\n## 前提\n\n- #${key}\n`))
    const token = byTitle(d, 'feat: トークン検証を実装する').number
    assert.ok(byTitle(d, 'feat: ログイン API を実装する').body.endsWith(`\n## 前提\n\n- #${key}\n- #${token}\n`))
  } finally { cleanup(ctx) }
})

function invokeFence() {
  const md = readFileSync(SKILL_MD, 'utf8')
  return [...stepSection(md, 5).matchAll(/```bash\n([\s\S]*?)```/g)][0][1]
}

function runFence(values, layout, stubExit = '0') {
  const dir = mkdtempSync(join(tmpdir(), 'cpi-inv-'))
  try {
    if (layout) {
      const sd = join(dir, layout, 'create-issue-tree', 'scripts')
      mkdirSync(sd, { recursive: true })
      writeFileSync(join(sd, 'create-phase-issues.sh'), '#!/usr/bin/env bash\necho "ARGS $*"\nexit "${STUB_EXIT:-0}"\n')
    }
    let src = invokeFence()
    for (const [name, v] of Object.entries(values)) {
      const re = new RegExp(`^${name}='<[^'\n]*>'$`, 'm')
      assert.match(src, re, `${name} のプレースホルダ`)
      src = src.replace(re, `${name}='${v}'`)
    }
    assert.ok(!/='</.test(src), '置き換え忘れのプレースホルダ')
    return spawnSync('bash', ['-c', src], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: dir, STUB_EXIT: stubExit } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const VALUES = { ROOT_NUMBER: '100', PHASE: '2', SPEC_FILE: '/tmp/cit-100-phase-2.spec.json', STATE_FILE: '/tmp/cit-100-phase-2.state.jsonl', PHASE_NUMBER_ARG: '' }

test('(o) 呼び出しフェンスは 3 レイアウトを解決して引数を渡し、終了コードを伝播し、不正な値では起動しない', () => {
  for (const layout of ['skills', '.agents/skills', '.claude/skills']) {
    const r = runFence(VALUES, layout)
    assert.equal(r.status, 0, `${layout}: ${r.stderr}`)
    assert.match(r.stdout, /^ARGS --root 100 --phase 2 --spec \/tmp\/cit-100-phase-2\.spec\.json --state \/tmp\/cit-100-phase-2\.state\.jsonl$/m)
  }
  const withPhase = runFence({ ...VALUES, PHASE_NUMBER_ARG: '205' }, 'skills')
  assert.match(withPhase.stdout, /--phase-number 205$/m)
  assert.equal(runFence(VALUES, 'skills', '3').status, 3)
  assert.equal(runFence(VALUES, null).status, 1)
  for (const [k, v] of [['ROOT_NUMBER', '1 2'], ['ROOT_NUMBER', ''], ['PHASE', 'x'], ['SPEC_FILE', '/tmp/a b.json'], ['STATE_FILE', '/tmp/$x'], ['PHASE_NUMBER_ARG', '0']]) {
    const r = runFence({ ...VALUES, [k]: v }, 'skills')
    assert.notEqual(r.status, 0, `${k}=${v}`)
    assert.ok(!r.stdout.includes('ARGS'), `${k}=${v} で起動した`)
  }
})

// ---- 型: キーがある場合は配列だけを受け付ける（`// []` で false・null を空配列にしない）----

test('(r) depends_on・depends_on_issues・depends_on_children・subs の null・false・0・""・{} は gh を呼ばずに exit 1', () => {
  const where = [
    ['child', 'subs', (s, v) => { s.children[1].subs = v }],
    ['child', 'depends_on', (s, v) => { s.children[1].depends_on = v }],
    ['child', 'depends_on_issues', (s, v) => { s.children[1].depends_on_issues = v }],
    ['sub', 'depends_on', (s, v) => { s.children[1].subs = [node('feat: s0'), node('feat: s1', { depends_on: v })] }],
    ['sub', 'depends_on_issues', (s, v) => { s.children[1].subs = [node('feat: s0', { depends_on_issues: v })] }],
    ['sub', 'depends_on_children', (s, v) => { s.children[1].subs = [node('feat: s0', { depends_on_children: v })] }],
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
    spec.children[1] = node('feat: B', { depends_on: [], depends_on_issues: [], subs: [node('feat: s0', { depends_on: [], depends_on_issues: [], depends_on_children: [] })] })
    assert.equal(run(ctx, { spec }).status, 0)
  } finally { cleanup(ctx) }
})

// ---- sub から先行する child への依存（depends_on_children）----

const KEY_SPEC = () => ({
  phase: { ...PHASE },
  children: [
    node('chore: 鍵を登録する', { owner: 'owner:human' }),
    node('feat: 認証', { subs: [node('feat: 検証', { depends_on_children: [0] }), node('feat: ログイン', { depends_on: [0], depends_on_children: [0], depends_on_issues: [42] })] }),
  ],
})

test('(q) sub の depends_on_children は先行する child の作成時の番号で ## 前提 に出る。親には依存を書かない', () => {
  for (const bash of BASHES) {
    const ctx = setup()
    try {
      const r = run(ctx, { spec: KEY_SPEC(), bash })
      assert.equal(r.status, 0, r.stderr)
      const d = db(ctx)
      const key = byTitle(d, 'chore: 鍵を登録する').number
      const check = byTitle(d, 'feat: 検証').number
      assert.equal(byTitle(d, 'feat: 検証').body, `${node('feat: 検証').body}\n## 前提\n\n- #${key}\n`)
      assert.equal(byTitle(d, 'feat: ログイン').body, `${node('feat: ログイン').body}\n## 前提\n\n- #42\n- #${key}\n- #${check}\n`)
      assert.equal(byTitle(d, 'feat: 認証').body, node('feat: 認証').body, '親に依存を足した')
      if (existsSync(DECLARED_DEPS)) {
        assert.deepEqual(depsOf(byTitle(d, 'feat: 検証').body), [key])
        assert.deepEqual(depsOf(byTitle(d, 'feat: ログイン').body), [42, key, check])
      }
    } finally { cleanup(ctx) }
  }
})

test('(q2) depends_on_children の不正（child に書く・親 child 以降・負・小数・文字列）は gh を呼ばずに exit 1', () => {
  const cases = [
    ['child に depends_on_children', (s) => { s.children[1].depends_on_children = [0] }],
    ['親 child 自身', (s) => { s.children[1].subs[0].depends_on_children = [1] }],
    ['後ろの child', (s) => { s.children.push(node('feat: C')); s.children[1].subs[0].depends_on_children = [2] }],
    ['先頭 child の sub は参照先が無い', (s) => { s.children[0] = node('feat: X', { subs: [node('feat: x0', { depends_on_children: [0] })] }) }],
    ['負の添字', (s) => { s.children[1].subs[0].depends_on_children = [-1] }],
    ['小数の添字', (s) => { s.children[1].subs[0].depends_on_children = [0.5] }],
    ['文字列の添字', (s) => { s.children[1].subs[0].depends_on_children = ['0'] }],
  ]
  for (const [name, mutate] of cases) {
    const ctx = setup()
    try {
      const spec = KEY_SPEC()
      mutate(spec)
      const r = run(ctx, { spec })
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.match(r.stderr, /depends_on_children/, name)
      assert.deepEqual(ghCalls(ctx), [], `${name}: gh を呼んだ`)
    } finally { cleanup(ctx) }
  }
  // 作成済みの sub の depends_on_children を変えた再実行は食い違いとして止める
  const ctx = setup()
  try {
    assert.equal(run(ctx, { spec: KEY_SPEC() }).status, 0)
    const changed = KEY_SPEC()
    changed.children[1].subs[0].depends_on_children = []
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
      { title: 'feat: T-1 準備', body: '## 概要\n\n`Depends on #5` はコード。\n\n> Depends on #5 は引用。\n\n~~~\nblocked by #6\n~~~\n' },
      { title: 'feat: T-2 本体', body: '## 概要\n\nThis is not blocked by #5.\n\n#5 に触れるだけ。\n\n前置き `x\nDepends on #6` 後ろ。\n', depends_on: [0] },
      {
        title: 'feat: T-3 仕上げ',
        body: '関連: T-1 の完了後に見直す。\n\n## 前提条件\n\n- #7\n',
        subs: [
          { title: 'feat: S-1 a', body: 'S-1 の説明。参考: S-2 の後\n' },
          { title: 'feat: S-2 b', body: 'API を実装する。\n', depends_on: [0], depends_on_children: [1], depends_on_issues: [42] },
        ],
      },
    ],
  }
  const ctx = setup()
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

// ---- 同時実行の排他 ----

function runAsync(ctx, { spec, bash = BASH_IN_PATH } = {}) {
  if (spec !== undefined) writeFileSync(ctx.spec, JSON.stringify(spec))
  const argv = ['--root', String(ROOT), '--phase', '1', '--spec', ctx.spec, '--state', ctx.state]
  return new Promise((resolve) => {
    const c = spawn(bash, [SCRIPT, ...argv], { cwd: ctx.dir, stdio: ['ignore', 'pipe', 'pipe'], env: baseEnv(ctx, `${ctx.bin}:${process.env.PATH}`) })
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
      patchDb(ctx, (d) => { d.fail = { create: [2] } })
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
  const ctx = setup(newDb({ fail: { create: [3] } }))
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
      const ctx = setup({ ...treeWithPhases(5, 2), fail: { create: [2] } })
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
  for (const [name, fail] of [['紐付け前', { create: [3] }], ['完了後', {}]]) {
    const ctx = setup(newDb({ fail }))
    try {
      run(ctx, { spec: LEAF_SPEC() })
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
