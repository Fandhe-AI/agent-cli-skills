// list-decision-issues.test.mjs — scripts/list-decision-issues.sh（Step 1 の範囲外 Phase の決定 issue の探索）の回帰テスト。
//
// 偽 gh（lib/fake-gh.cjs）を PATH の先頭に置いて実プロセスとして動かし、出力と偽 gh のログで判定する。
// 実物の gh に届かないよう HOME・GH_CONFIG_DIR を一時ディレクトリにし、トークン系の環境変数を渡さない。
// 各「出る」ケースには、条件を 1 つ崩した「出ない」対照（陰性）を置く。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSkillDoc } from './lib/skill-doc.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPT = join(REPO, 'skills', 'create-issue-tree', 'scripts', 'list-decision-issues.sh')
const FAKE_GH = join(HERE, 'lib', 'fake-gh.cjs')
const BASH_IN_PATH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// 回す bash。実体（realpathSync）で重複を除き、先に並べたパスを残す。ubuntu の /bin は /usr/bin へのリンクで PATH の bash と同じ実体なので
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
const DEC = 'chore(decision): 公開範囲'
const issue = (number, { title = `feat: ${number}`, labels = [], state = 'open', body = '', extra = {} } = {}) => ({ number, title, body, labels, milestone: null, state, ...extra })

// ルート 100 → Phase 親 150（今回の範囲）と Phase 親 160（範囲外）。160 の直下 161、その sub-issue 162
function db({ extra = {}, links = {}, fail, foreignSubs } = {}) {
  const issues = {
    [ROOT]: issue(ROOT, { title: 'chore: トラッキング' }),
    150: issue(150, { title: 'feat(phase-1): 基盤' }),
    160: issue(160, { title: 'feat(phase-2): 機能' }),
    161: issue(161, { title: 'feat: 親の子' }),
    ...extra,
  }
  return { next: 900, issues, labels: [], milestones: [], ops: [], fail: fail || {}, links: { [ROOT]: [150, 160], 150: [], 160: [161], ...links }, ...(foreignSubs ? { foreignSubs } : {}) }
}

function setup(d) {
  const dir = mkdtempSync(join(tmpdir(), 'ldi-'))
  const bin = join(dir, 'bin')
  for (const x of [bin, join(dir, 'home'), join(dir, 'ghconf'), join(dir, 'tmp')]) mkdirSync(x)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })
  const ctx = { dir, bin, dbPath: join(dir, 'db.json'), logPath: join(dir, 'gh.log') }
  writeFileSync(ctx.dbPath, JSON.stringify(d))
  writeFileSync(ctx.logPath, '')
  return ctx
}
const ghCalls = (ctx) => readFileSync(ctx.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

function run(d, { args = ['--root', String(ROOT), '--repo', 'github.com/o/r'], bash = BASH_IN_PATH, path = true } = {}) {
  const ctx = setup(d)
  try {
    const e = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (/^(GH_|GITHUB_)/.test(k) || /TOKEN/.test(k) || ['BASH_ENV', 'ENV', 'ZDOTDIR', 'CDPATH'].includes(k)) continue
      e[k] = v
    }
    const env = { ...e, PATH: path ? `${ctx.bin}:${process.env.PATH}` : ctx.bin, HOME: join(ctx.dir, 'home'), GH_CONFIG_DIR: join(ctx.dir, 'ghconf'), TMPDIR: join(ctx.dir, 'tmp'), FAKE_DB: ctx.dbPath, FAKE_LOG: ctx.logPath }
    if (path) {
      const which = spawnSync('bash', ['-c', 'command -v gh'], { encoding: 'utf8', env }).stdout.trim()
      assert.equal(which, join(ctx.bin, 'gh'), '偽 gh を指していない')
    }
    const r = spawnSync(bash, [SCRIPT, ...args], { cwd: ctx.dir, encoding: 'utf8', env, timeout: 120000 })
    const lines = r.stdout.split('\n').filter(Boolean)
    return { ...r, last: lines[lines.length - 1] ?? '', rows: lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)), calls: ghCalls(ctx) }
  } finally {
    rmSync(ctx.dir, { recursive: true, force: true })
  }
}
const decision = (number, extra = {}) => issue(number, { title: DEC, labels: ['owner:human'], ...extra })
const writes = (calls) => calls.filter((c) => (c[0] === 'api' && c.includes('--method')) || c[0] === 'issue' || c[0] === 'label')

for (const bash of BASHES) {
  test(`範囲外の Phase 親の直下の決定 issue が出る（${bash}）`, () => {
    const r = run(db({ extra: { 170: decision(170) }, links: { 160: [161, 170] } }), { bash })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 170, state: 'open', phase_parent: 160, title: DEC }])
    assert.equal(r.last, 'result=ok decisions=1')
    assert.deepEqual(writes(r.calls), [], '書き込みの呼び出しが無い')
  })

  test(`Phase 親の子の sub-issue（2 階層下）の決定 issue と closed の決定 issue も出る（${bash}）`, () => {
    const r = run(db({ extra: { 162: decision(162), 163: decision(163, { state: 'closed' }) }, links: { 161: [162, 163] } }), { bash })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => [x.number, x.state, x.phase_parent]), [[162, 'open', 160], [163, 'closed', 160]])
  })

  test(`陰性: ラベルが違う・題名の接頭辞が違う要素は出ない。ルート直下の要素そのものは候補にしない（${bash}）`, () => {
    const r = run(db({
      extra: {
        170: issue(170, { title: DEC, labels: ['owner:agent'] }),
        171: issue(171, { title: 'chore(decision-x): 公開範囲', labels: ['owner:human'] }),
        190: decision(190),
      },
      links: { [ROOT]: [150, 160, 190], 160: [161, 170, 171] },
    }), { bash })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [])
    assert.equal(r.last, 'result=ok decisions=0')
  })

  test(`題名が非標準の Phase 親の下の決定 issue も出る（${bash}）`, () => {
    const d = db({ extra: { 170: decision(170) }, links: { 160: [161, 170] } })
    d.issues[160].title = 'Phase 2: 機能'
    const r = run(d, { bash })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 170, state: 'open', phase_parent: 160, title: DEC }])
    assert.equal(r.last, 'result=ok decisions=1')
    assert.deepEqual(writes(r.calls), [])
  })

  test(`受け入れる限界: ルート直下の Phase 親でない issue の配下も走査に入る（${bash}）`, () => {
    const r = run(db({
      extra: { 180: issue(180, { title: 'chore: Phase でない' }), 181: decision(181) },
      links: { [ROOT]: [150, 160, 180], 180: [181] },
    }), { bash })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => [x.number, x.phase_parent]), [[181, 180]])
  })

  for (const [name, mutate, code] of [
    ['repository_url の欠落', (d) => { d.issues[ROOT].getOmit = ['repository_url'] }, 3],
    ['repository_url の形式違い', (d) => { d.issues[ROOT].getRaw = { repository_url: 'not-a-url' } }, 3],
    ['応答の番号の食い違い', (d) => { d.fail = { issueWrongNumber: [ROOT] } }, 3],
  ]) {
    test(`ルート照合: ${name}は exit ${code}（stdout が空・書き込み 0 回）（${bash}）`, () => {
      const d = db()
      mutate(d)
      const r = run(d, { bash })
      assert.equal(r.status, code, r.stderr)
      assert.equal(r.stdout, '')
      assert.deepEqual(writes(r.calls), [])
    })
  }

  test(`陰性: 別リポジトリの同じ題名の要素は出ない（${bash}）`, () => {
    const r = run(db({ foreignSubs: { 160: [{ number: 170, title: DEC, state: 'open', labels: ['owner:human'], slug: 'x/y' }] } }), { bash })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [])
  })
}

test('題名の先頭・末尾に空白がある決定 issue も出る（接頭辞判定は空白を除いた題名）。接頭辞が違えば出ない', () => {
  const r = run(db({ extra: { 170: decision(170, { title: ` \t${DEC}  ` }), 171: decision(171, { title: ' chore(other): 公開範囲' }) }, links: { 160: [161, 170, 171] } }))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.rows, [{ number: 170, state: 'open', phase_parent: 160, title: ` \t${DEC}  ` }])
  assert.equal(r.last, 'result=ok decisions=1')
})

test('100 件を超える sub-issues をページングして読む', () => {
  const extra = {}
  const kids = []
  for (let n = 300; n < 420; n++) { extra[n] = issue(n); kids.push(n) }
  extra[500] = decision(500)
  const r = run(db({ extra, links: { 160: [161, ...kids, 500] } }))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.rows.map((x) => x.number), [500])
})

test('出力に本文を含めない', () => {
  const r = run(db({ extra: { 170: decision(170, { body: 'SECRET-BODY-TEXT' }) }, links: { 160: [161, 170] } }))
  assert.equal(r.status, 0, r.stderr)
  assert.ok(!r.stdout.includes('SECRET-BODY-TEXT') && !r.stderr.includes('SECRET-BODY-TEXT'))
})

test('停止: ルートが PR なら exit 1（書き込み 0 回）', () => {
  const d = db()
  d.issues[ROOT].pr = true
  const r = run(d)
  assert.equal(r.status, 1)
  assert.equal(r.stdout, '')
  assert.deepEqual(writes(r.calls), [])
})

test('停止: ルートの repository_url が別リポジトリなら exit 1', () => {
  const d = db()
  d.issues[ROOT].raw = { repository_url: 'https://api.github.com/repos/x/y' }
  const r = run(d)
  assert.equal(r.status, 1)
  assert.equal(r.stdout, '')
})

test('停止: sub_issues の取得失敗・ラベルの型の崩れ・要素の repository_url 欠落は exit 3 で stdout が空', () => {
  for (const d of [
    db({ fail: { subsGet: [160] } }),
    db({ extra: { 170: { ...decision(170), raw: { labels: null } } }, links: { 160: [161, 170] } }),
    db({ foreignSubs: { 160: [{ number: 171, title: 'x', state: 'open', labels: [], slug: 'o/r', noRepositoryUrl: true }] } }),
  ]) {
    const r = run(d)
    assert.equal(r.status, 3, r.stderr)
    assert.equal(r.stdout, '')
  }
})

test('停止: 引数が不正なら gh を 1 回も呼ばずに exit 1', () => {
  for (const args of [[], ['--root', '0'], ['--root', 'abc'], ['--root', '1; echo x'], ['--root', '1', '--root', '2'], ['--x', '1'], ['--root'], ['--root', '100'], ['--root', '100', '--repo'], ['--root', '100', '--repo', 'o/r'], ['--root', '100', '--repo', 'github.com/o/r', '--repo', 'github.com/o/r'], ['--root', '100', '--repo', 'github.com/o/..'], ['--root', '100', '--repo', 'github.com/o/r; echo x']]) {
    const r = run(db(), { args })
    assert.equal(r.status, 1, JSON.stringify(args))
    assert.deepEqual(r.calls, [])
  }
})

test('停止: gh が無ければ exit 2', () => {
  const r = run(db(), { path: false })
  assert.notEqual(r.status, 0)
  assert.ok([2, 127].includes(r.status) || r.stderr.length > 0)
})

test('--repo を渡した対象リポジトリだけを読む: gh repo view を呼ばず、別リポジトリを指す --repo はそのリポジトリの API を読む', () => {
  const ok = run(db())
  assert.equal(ok.status, 0, ok.stderr)
  assert.ok(!ok.calls.some((c) => c[0] === 'repo'), 'gh repo view を呼ばない')
  const other = run(db(), { args: ['--root', String(ROOT), '--repo', 'github.com/x/y'] })
  assert.notEqual(other.status, 0)
  assert.equal(other.stdout, '')
  assert.ok(other.calls.some((c) => c.join(' ').includes('repos/x/y/issues/100')), '--repo の値のリポジトリを読む')
})

test('契約: スクリプトのヘッダと SKILL.md の終了コードの内訳が一致する', () => {
  const head = readFileSync(SCRIPT, 'utf8').split('\n').slice(0, 40).join('\n')
  const md = readSkillDoc(join(REPO, 'skills', 'create-issue-tree', 'SKILL.md'))
  const i = md.indexOf('終了コードは 0 が成功（0 件を含む）')
  assert.ok(i >= 0, 'SKILL.md に終了コードの文が無い')
  const sentence = md.slice(i, md.indexOf('\n', i))
  assert.ok(sentence.includes('ルートが PR か別リポジトリの issue'))
  assert.ok(sentence.includes('`repository_url` の欠落') && sentence.includes('番号の食い違い'))
  assert.ok(head.includes('ルートが PR か別リポジトリの issue'))
  assert.ok(head.includes('repository_url の欠落') && head.includes('番号の食い違い'))
})

// ---- GraphQL の先読み（Issue #1079） ----
const isGqlCall = (c) => c[0] === 'api' && c.includes('graphql')
const isSubsCall = (c) => c.some((x) => /\/sub_issues\?/.test(String(x)))

test('先読み: ツリーの走査に REST の sub_issues を使わず（GraphQL 1 回）、REST の経路と同じ出力になる', () => {
  const mk = (fail) => db({ extra: { 162: decision(162), 163: decision(163, { state: 'closed' }) }, links: { 161: [162, 163] }, fail })
  const viaGql = run(mk())
  const viaRest = run(mk({ prefetch: 'exit' }))
  assert.equal(viaGql.status, 0, viaGql.stderr)
  assert.equal(viaRest.status, 0, viaRest.stderr)
  assert.equal(viaGql.stdout, viaRest.stdout)
  assert.equal(viaGql.stderr, '')
  assert.equal(viaGql.calls.filter(isSubsCall).length, 0)
  assert.equal(viaGql.calls.filter(isGqlCall).length, 1)
  assert.ok(viaRest.calls.filter(isSubsCall).length > 0)
  assert.match(viaRest.stderr, /tree_prefetch: GraphQL での先読みに失敗したため REST で読みます/)
  assert.deepEqual(writes(viaGql.calls), [])
})

for (const mode of ['exit', 'errors', 'shape']) {
  test(`先読みの失敗（${mode}）は REST へ戻り、同じ結果になる`, () => {
    const r = run(db({ extra: { 170: decision(170) }, links: { 160: [161, 170] }, fail: { prefetch: mode } }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 170, state: 'open', phase_parent: 160, title: DEC }])
    assert.equal(r.last, 'result=ok decisions=1')
  })
}

test('先読み: 別リポジトリの sub-issue は決定 issue にせず、その子も辿らない（GraphQL の経路）', () => {
  const r = run(db({
    extra: { 170: decision(170), 171: decision(171) },
    links: { 160: [161], 170: [171] },
    foreignSubs: { 160: [{ number: 170, title: DEC, state: 'open', labels: ['owner:human'], slug: 'x/y' }] },
  }))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.rows, [])
  assert.equal(r.calls.filter(isSubsCall).length, 0, 'GraphQL を使っていない')
  assert.ok(!r.calls.some((c) => c.some((x) => /issues\/(170|171)/.test(String(x)))))
})
