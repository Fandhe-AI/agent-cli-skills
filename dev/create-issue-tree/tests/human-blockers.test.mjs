// human-blockers.test.mjs — scripts/human-blockers.sh（Step 7 の「依存する後続 issue 数」）の回帰テスト。
//
// Step 7 は人手 issue ごとに、依存する後続 issue の数を文章の手順でエージェントに数えさせていた。数え方を
// スクリプトへ移したので、ここでは偽 gh（lib/fake-gh.cjs）を PATH の先頭に置いてスクリプトを実プロセスとして動かし、
// 出力（JSON Lines と最終行）と偽 gh のログ（全呼び出し）で判定する。依存の抽出は同梱の scripts/declared-deps-filter.jq
// （implement-issue-tree の declared-deps.sh --print-filter の出力の写し。偽 gh は --jq を PATH の jq に通す）で、期待値の依存は
// 同梱のフィルタで確かめてから使う（下の「前提の確認」）。写しと正本の一致は (z) で確かめる。
// 実物の gh と認証に届かないよう、HOME・GH_CONFIG_DIR を一時ディレクトリにし、トークン系の環境変数とシェルの起動ファイル
// （BASH_ENV・ENV）を渡さない。中核のテストは PATH の bash と /bin/bash（macOS 標準の 3.2）の両方で回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, copyFileSync, readdirSync, realpathSync, symlinkSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeSkillDir, fillSkillDir } from './lib/skill-dir.mjs'
import { readSkillDoc } from './lib/skill-doc.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPTS = join(REPO, 'skills', 'create-issue-tree', 'scripts')
const SCRIPT = join(SCRIPTS, 'human-blockers.sh')
const FAKE_GH = join(HERE, 'lib', 'fake-gh.cjs')
// 同梱の依存の抽出フィルタ（human-blockers.sh と同じディレクトリ）と、その正本（implement-issue-tree の declared-deps.sh）
const FILTER_FILE = join(SCRIPTS, 'declared-deps-filter.jq')
const BUNDLED = ['human-blockers.sh', 'tree-lib.sh', 'declared-deps-filter.jq']
const DECLARED_DEPS = join(REPO, 'skills', 'implement-issue-tree', 'scripts', 'declared-deps.sh')
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0
const SKILL_MD = join(REPO, 'skills', 'create-issue-tree', 'SKILL.md')
// 依存を読む呼び出しの --jq は、同梱のフィルタ（末尾の改行 1 つを除く）を本文の形の検査で包み、出力へ照合用の repository_url と
// pr を足したもの。human-blockers.sh の DEPS_JQ と同じ文字列で、包む部分も固定する（フィルタの中身は (z) で正本と比べる）
const JQ_HEAD = 'if type == "object" and has("body") and ((.body | type) == "string" or .body == null) then (('
const JQ_TAIL = ') + {repository_url, pr: has("pull_request")}) else error("issue の本文の形が想定外（body が無い・文字列でも null でもない）") end'
const wrapJq = (f) => `${JQ_HEAD}${f}${JQ_TAIL}`
const bundledJq = () => wrapJq(readFileSync(FILTER_FILE, 'utf8').replace(/\n$/, ''))
// sub_issues を辿る前にルート自身を読む呼び出しの --jq（ルートが対象リポジトリの issue で PR でないことを照合する）
const ROOT_JQ = '{number, pr: has("pull_request"), repository_url}'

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

// run の既定と状態ファイルのヘッダ（HEADER）の repo。最終行は渡された --repo をそのまま出す
const LAST_REPO = 'repo=github.com/o/r'
const ROOT = 100
const PHASE = 150

const issue = (number, { title = `feat: ${number}`, body = '', labels = [], state = 'open' } = {}) => ({ number, title, body, labels, milestone: null, state })
// 本文の issue 参照（# と番号）を組み立てる（番号を直書きしない）
const ref = (n) => `#${n}`
const needs = (...ns) => `## 概要\n\n本文。\n\n## 前提\n\n${ns.map((n) => `- ${ref(n)}`).join('\n')}\n`

// ルート → Phase 親 → children の 2 段のツリー。extra.links で深い段・closed の下を足す
function treeDb(children, { extra = [], links = {}, repo, foreignSubs } = {}) {
  const issues = { [ROOT]: issue(ROOT, { title: 'chore: トラッキング' }), [PHASE]: issue(PHASE, { title: 'feat(phase-1): 基盤' }) }
  for (const c of [...children, ...extra]) issues[c.number] = c
  return {
    next: 900, issues, labels: [], milestones: [], ops: [], fail: {},
    links: { [ROOT]: [PHASE], [PHASE]: children.map((c) => c.number), ...links },
    ...(repo ? { repo } : {}),
    ...(foreignSubs ? { foreignSubs } : {}),
  }
}

// 既定では GraphQL の先読みと本文のバッチを失敗させ、REST（正本）の経路を検査する（既存の検査の多くは REST の呼び出しの形を見る）。
// GraphQL の経路は db.gql = true の検査（下の「GraphQL の経路」）で、同じ出力になることを確かめる
function setup(db) {
  db.fail = db.fail || {}
  if (!db.gql) { db.fail.prefetch = db.fail.prefetch ?? 'exit'; db.fail.bodyBatch = db.fail.bodyBatch ?? 'exit' }
  const dir = mkdtempSync(join(tmpdir(), 'hb-'))
  const bin = join(dir, 'bin')
  for (const d of [bin, join(dir, 'home'), join(dir, 'ghconf'), join(dir, 'tmp')]) mkdirSync(d)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })
  const ctx = { dir, bin, dbPath: join(dir, 'db.json'), logPath: join(dir, 'gh.log') }
  writeFileSync(ctx.dbPath, JSON.stringify(db))
  writeFileSync(ctx.logPath, '')
  return ctx
}
const cleanup = (ctx) => rmSync(ctx.dir, { recursive: true, force: true })
const allCalls = (ctx) => readFileSync(ctx.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const isGql = (a) => a[0] === 'api' && a.includes('graphql')
// REST の呼び出しだけ（GraphQL の先読み・本文のバッチは gqlCalls）
const ghCalls = (ctx) => allCalls(ctx).filter((a) => !isGql(a))
const gqlCalls = (ctx) => allCalls(ctx).filter(isGql)

function env(ctx) {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GH_|GITHUB_)/.test(k) || /TOKEN/.test(k) || ['BASH_ENV', 'ENV', 'ZDOTDIR', 'CDPATH'].includes(k)) continue
    e[k] = v
  }
  return { ...e, PATH: `${ctx.bin}:${process.env.PATH}`, HOME: join(ctx.dir, 'home'), GH_CONFIG_DIR: join(ctx.dir, 'ghconf'), TMPDIR: join(ctx.dir, 'tmp'), FAKE_DB: ctx.dbPath, FAKE_LOG: ctx.logPath }
}

// extraEnv は env(ctx) に足す環境変数（読み込みのガード・環境から持ち込む関数の再現用）。scriptEnv はスクリプトの起動にだけ
// 足す環境変数（gh や command を差し替える関数は、偽 gh の確かめに使う bash にも取り込まれてしまうので分ける）
function run(ctx, { args = ['--root', String(ROOT), '--repo', 'github.com/o/r'], bash = BASH_IN_PATH, script = SCRIPT, cwd = ctx.dir, extraEnv = {}, scriptEnv = {} } = {}) {
  const e = { ...env(ctx), ...extraEnv }
  // 偽 gh を指していることを確かめてから動かす（実物の gh を呼ばない）
  const which = spawnSync('bash', ['-c', 'command -v gh'], { encoding: 'utf8', env: e }).stdout.trim()
  assert.equal(which, join(ctx.bin, 'gh'), `gh が偽 gh を指していない: ${which}`)
  const r = spawnSync(bash, [script, ...args], { cwd, encoding: 'utf8', env: { ...e, ...scriptEnv }, timeout: 120000 })
  assert.ifError(r.error)
  const lines = r.stdout.split('\n').filter(Boolean)
  const last = lines[lines.length - 1] ?? ''
  const rows = lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
  return { ...r, lines, last, rows }
}

// ---- 前提の確認（期待値の依存は実物のフィルタで決まる） ----

test('前提: 同梱のフィルタは ## 前提 の行頭 #N と本文の Depends on #N を拾い、前提節の「関連」の行は拾わない', () => {
  const f = readFileSync(FILTER_FILE, 'utf8')
  const deps = (body) => {
    const r = spawnSync('jq', ['-c', f], { input: JSON.stringify({ number: 7, body }), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout).deps
  }
  assert.deepEqual(deps(needs(201)), [201])
  assert.deepEqual(deps(`## 概要\n\nDepends on ${ref(203)} を先に片付ける。\n`), [203])
  assert.deepEqual(deps(`## 前提\n\n- ${ref(301)}（関連）\n`), [])
  assert.deepEqual(deps(`## 概要\n\n関連 ${ref(9)} を参照。\n`), [])
})

// ---- 数え方 ----

// 3 段（準備 201 → 人の作業 202 → 反映 203）と、反映に本文の Depends on で続く 204。別の人手 205（前提なし）→ 206
const THREE_STAGE = () => treeDb([
  issue(201, { title: 'chore: 準備' }),
  issue(202, { title: 'chore: 人が鍵を登録する', labels: ['owner:human'], body: needs(201) }),
  issue(203, { title: 'feat: 反映', body: needs(202) }),
  issue(204, { title: 'feat: 後続', body: `## 概要\n\nDepends on ${ref(203)} を先に片付ける。\n` }),
  issue(205, { title: 'chore: 人が承認する', labels: ['Owner:Human'] }),
  issue(206, { title: 'feat: 承認の反映', body: needs(205) }),
])

for (const bash of BASHES) {
  test(`(a) 3 段: 人手ごとに推移の後続の数と未完了の前提を出し、前提の無いもの → 有るもの、その中で後続数の多い順に並べる [${bash}]`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const r = run(ctx, { bash })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(r.rows, [
        { number: 205, title: 'chore: 人が承認する', advances: 1, waiting_on: [], waiting_outside: [] },
        { number: 202, title: 'chore: 人が鍵を登録する', advances: 2, waiting_on: [201], waiting_outside: [] },
      ])
      assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
      // 読み取りだけ（GET の api 以外を呼ばない）
      for (const a of ghCalls(ctx)) {
        assert.equal(a[0], 'api', `api 以外を呼んだ: ${a.join(' ')}`)
        assert.ok(!a.includes('--method') && !a.includes('-X') && !a.includes('-F') && !a.includes('-f'), `書き込みの形: ${a.join(' ')}`)
        assert.deepEqual(a.slice(1, 3), ['--hostname', 'github.com'], `ホストを明示していない: ${a.join(' ')}`)
      }
    } finally { cleanup(ctx) }
  })
}

test('(b) 推移の後続は重複なしで数え、closed は数えず経由もせず、closed の下の open は辿る。ツリー外の issue は辺にも経由にもしない', () => {
  const ctx = setup(treeDb([
    issue(301, { title: 'chore: 人の作業', labels: ['owner:human'] }),
    issue(302, { body: needs(301) }),
    issue(303, { state: 'closed', body: needs(301) }),
    issue(304, { body: needs(303) }), // closed の 303 経由でしか届かない → 数えない
    issue(305, { body: needs(302) }), // 推移 → 数える
    issue(306, { body: needs(399, 301) }), // ツリー外 399 と 301 → 1 回だけ数える
    issue(308, { body: `## 前提\n\n- ${ref(301)}（関連）\n` }), // 前提節でも「関連」の行は依存にならない
    issue(309, { body: needs(301, 302) }), // 2 経路で届く → 1 回
    issue(310, { body: needs(398) }), // ツリー外 398 経由でしか届かない → 数えない
  ], {
    extra: [
      issue(307, { body: needs(302) }), // closed の 303 の子（open）→ 辿って数える
      issue(399, { body: needs(301) }), // ツリー外（ルートの子孫でない）。301 に依存するが数えない
      issue(398, { body: needs(399) }),
    ],
    links: { 303: [307] },
  }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 301, title: 'chore: 人の作業', advances: 5, waiting_on: [], waiting_outside: [] }])
    // open は 301 302 304 305 306 307 308 309 310 と Phase 親
    assert.equal(r.last, `result=ok root=${ROOT} open=10 humans=1 ${LAST_REPO}`)
    // ツリー外の issue は読まない
    assert.ok(!ghCalls(ctx).some((a) => a.some((x) => /issues\/(399|398)(\/|$)/.test(x))), 'ツリー外の issue を読んだ')
  } finally { cleanup(ctx) }
})

// issues/<n> の GET の回数（ツリー外の前提を何度読んだか）
const issueReads = (ctx, n) => ghCalls(ctx).filter((a) => a.includes(`repos/o/r/issues/${n}`)).length
// ルートの照合の読み取り（issues/<root> を ROOT_JQ で読む呼び出し）の位置と、最初の sub_issues の読み取りの位置
const isRootRead = (a, slug = 'o/r') => a.includes(`repos/${slug}/issues/${ROOT}`) && a[a.indexOf('--jq') + 1] === ROOT_JQ
const isSubsRead = (a) => a.some((x) => /\/sub_issues\?/.test(String(x)))
function assertRootReadFirst(ctx, slug = 'o/r') {
  const calls = ghCalls(ctx)
  assert.equal(calls.filter((a) => isRootRead(a, slug)).length, 1, 'ルートの照合の読み取りが 1 回でない')
  assert.ok(isRootRead(calls[0], slug), `最初の呼び出しがルートの照合でない: ${JSON.stringify(calls[0])}`)
  assert.ok(calls.some(isSubsRead), 'sub_issues を読んでいない')
}

test('(c) 未完了の前提は、open でツリー内のものを waiting_on に、open なツリー外のものを waiting_outside に出す（closed は内外とも・自分自身は出さない）。owner:joint も人手として数える', () => {
  const ctx = setup(treeDb([
    issue(401, { title: 'chore: 準備', state: 'closed' }),
    issue(402, { title: 'chore: 準備 2' }),
    issue(403, { title: 'chore: 共同', labels: ['OWNER:JOINT'], body: needs(401, 402, 403, 499, 498) }),
    issue(404, { body: needs(403) }),
  ], { extra: [issue(499), issue(498, { state: 'closed' })] }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 403, title: 'chore: 共同', advances: 1, waiting_on: [402], waiting_outside: [499] }])
    // ツリー外の前提は 1 回ずつ読む。closed のツリー内の前提（401）はツリー外として読みに行かない
    assert.equal(issueReads(ctx, 499), 1)
    assert.equal(issueReads(ctx, 498), 1)
    assert.equal(issueReads(ctx, 401), 0)
  } finally { cleanup(ctx) }
})

test('(c2) ツリー外の前提だけが残る人手も「前提あり」の組に並べ、同じツリー外の前提は 1 回だけ読む。後続 issue 数はツリー内の辺だけで数える', () => {
  const ctx = setup(treeDb([
    issue(451, { title: 'chore: 人 a', labels: ['owner:human'] }),
    issue(452, { title: 'chore: 人 b', labels: ['owner:human'], body: needs(497) }),
    issue(453, { title: 'chore: 人 c', labels: ['owner:human'], body: needs(497) }),
    issue(454, { body: needs(452) }),
  ], { extra: [issue(497, { body: needs(451) })] }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => [x.number, x.advances, x.waiting_on, x.waiting_outside]), [
      [451, 0, [], []],
      [452, 1, [], [497]],
      [453, 0, [], [497]],
    ])
    assert.equal(issueReads(ctx, 497), 1)
  } finally { cleanup(ctx) }
})

for (const bash of BASHES) {
  test(`(c5) 祖先かどうかは見分けない: ツリー内の自分の祖先（Phase 親）は waiting_on に、ルート自身とルートの祖先は waiting_outside に出す [${bash}]`, () => {
    const ctx = setup(treeDb([
      issue(461, { title: 'chore: 人', labels: ['owner:human'], body: needs(PHASE, ROOT, 496) }),
    ], { extra: [issue(496, { title: 'chore: ルートの親' })], links: { 496: [ROOT] } }))
    try {
      const r = run(ctx, { bash })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(r.rows, [{ number: 461, title: 'chore: 人', advances: 0, waiting_on: [PHASE], waiting_outside: [ROOT, 496] }])
      // ルートは最初に照合で 1 回、ツリー外の前提として 2b でもう 1 回読む（2b の中では番号ごとに 1 回）
      assertRootReadFirst(ctx)
      assert.equal(issueReads(ctx, ROOT), 2)
      assert.equal(issueReads(ctx, 496), 1)
    } finally { cleanup(ctx) }
  })
}

test('(c6) ルート自身の人手ラベルは表に載せない（implement-issue-tree の実行キューとは範囲が違う）', () => {
  const db = treeDb([issue(471, { title: 'chore: 人', labels: ['owner:human'] })])
  db.issues[ROOT].labels = ['owner:human']
  const ctx = setup(db)
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => x.number), [471])
    assert.equal(r.last, `result=ok root=${ROOT} open=2 humans=1 ${LAST_REPO}`)
  } finally { cleanup(ctx) }
})

for (const [name, fail, inDb] of [
  ['取得の失敗', { issueGet: [499] }, true],
  ['404（存在しない番号）', {}, false],
  ['応答の番号の食い違い', { issueWrongNumber: [499] }, true],
]) {
  test(`(c3) ツリー外の前提の${name}は、前提なしとして続けずに exit 3 で止まり、行を出さない`, () => {
    const db = treeDb([
      issue(461, { title: 'chore: 人', labels: ['owner:human'], body: needs(499) }),
    ], { extra: inDb ? [issue(499)] : [] })
    db.fail = fail
    const ctx = setup(db)
    try {
      const r = run(ctx)
      assert.equal(r.status, 3, r.stderr)
      assert.equal(r.stdout, '', '失敗したのに出力した')
      assert.match(r.stderr, /エラー: /)
    } finally { cleanup(ctx) }
  })
}

test('(d) 依存の循環でも止まり、自分自身は後続に数えない', () => {
  const ctx = setup(treeDb([
    issue(501, { title: 'chore: 人', labels: ['owner:human'], body: needs(502) }),
    issue(502, { body: needs(501) }),
    issue(503, { body: needs(502) }),
  ]))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 501, title: 'chore: 人', advances: 2, waiting_on: [502], waiting_outside: [] }])
  } finally { cleanup(ctx) }
})

test('(e) 前提の有無が同じなら後続数の多い順、後続数も同じなら番号の小さい順', () => {
  const ctx = setup(treeDb([
    issue(615, { title: 'chore: c', labels: ['owner:human'] }),
    issue(612, { title: 'chore: b', labels: ['owner:human'] }),
    issue(611, { title: 'chore: a', labels: ['owner:human'] }),
    issue(613, { body: needs(611) }),
    issue(614, { body: needs(612) }),
    issue(616, { body: needs(612) }),
    issue(617, { body: needs(615) }),
  ]))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => [x.number, x.advances]), [[612, 2], [611, 1], [615, 1]])
  } finally { cleanup(ctx) }
})

test('(f) 人手 issue が 0 件なら行を出さず、最終行の humans=0 で終える', () => {
  const ctx = setup(treeDb([
    issue(701, { title: 'feat: x' }),
    issue(702, { title: 'chore: 人（closed）', labels: ['owner:human'], state: 'closed' }),
  ]))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [])
    assert.deepEqual(r.lines, [`result=ok root=${ROOT} open=2 humans=0 ${LAST_REPO}`])
  } finally { cleanup(ctx) }
})

test('(g) 別リポジトリの sub-issue は人手でも数えず、同じ番号の対象リポジトリの issue の子も辿らない', () => {
  const ctx = setup(treeDb([
    issue(801, { title: 'chore: 人', labels: ['owner:human'] }),
    issue(802, { body: needs(801) }),
  ], {
    // 810 は別リポジトリの sub-issue。対象リポジトリにも 810（ツリー外）があり、その子 811 は人手
    foreignSubs: { [PHASE]: [{ number: 810, title: 'chore: 他リポの人手', state: 'open', labels: ['owner:human'], slug: 'x/y', body: needs(801) }] },
    extra: [issue(810), issue(811, { title: 'chore: ツリー外の人手', labels: ['owner:human'], body: needs(801) })],
    links: { 810: [811] },
  }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 801, title: 'chore: 人', advances: 1, waiting_on: [], waiting_outside: [] }])
    assert.ok(!ghCalls(ctx).some((a) => a.some((x) => /issues\/(810|811)(\/|$)/.test(x))), '別リポジトリの番号で対象リポジトリを読んだ')
  } finally { cleanup(ctx) }
})

test('(g2) 別リポジトリの子の下にある対象リポジトリの人手の孫は、辿らず数えない。SKILL.md は範囲を明記する', () => {
  const ctx = setup(treeDb([
    issue(801, { title: 'chore: 人', labels: ['owner:human'] }),
  ], {
    foreignSubs: { [PHASE]: [{ number: 820, title: 'chore: 他リポの子', state: 'open', labels: [], slug: 'x/y', body: '' }] },
    extra: [issue(821, { title: 'chore: 孫の人手', labels: ['owner:human'] })],
    links: { 820: [821] },
  }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => x.number), [801])
    assert.ok(!ghCalls(ctx).some((a) => a.some((x) => /issues\/(820|821)(\/|$)/.test(x))), '別リポジトリの子の配下を読んだ')
  } finally { cleanup(ctx) }
  const md = readSkillDoc(SKILL_MD)
  assert.ok(md.includes('別リポジトリの sub-issue とその配下は辿らず、数えない'))
  assert.ok(md.includes('別リポジトリの sub-issue とその配下は数えていない'))
})

// ページングの性質は list_subs を直接呼んで確かめる（子 100 件超のツリーを偽 gh で数えると、偽 gh の起動が数百回になり遅い）。
// gh は page ごとに応答のファイルを返し、要求した page を記録するスタブ。結合の確かめは (h2) が 2 ページ目の人手で行う
const own = (n) => ({ number: n, repository_url: 'https://api.github.com/repos/o/r' })
const foreign = (n) => ({ number: n, repository_url: 'https://api.github.com/repos/x/y' })
const range = (from, count, f) => Array.from({ length: count }, (_, i) => f(from + i))

for (const [name, pages, args, want, asked] of [
  ['100 件 + 4 件: 2 ページ目の子も返す', [range(1, 100, own), range(101, 4, own)], '5 github.com o/r', range(1, 104, (n) => n), [1, 2]],
  ['ちょうど 100 件 + 100 件 + 空: per_page=100 の境界で止まらず、空のページまで読む', [range(1, 100, own), range(101, 100, own), []], '5 github.com o/r', range(1, 200, (n) => n), [1, 2, 3]],
  ['別リポジトリを除いて 100 件未満でも、除く前が 100 件なら次のページを読む', [[...range(1, 99, foreign), own(100)], [own(101), own(102)]], '5 github.com o/r', [100, 101, 102], [1, 2]],
  ['99 件: 次のページを読まない', [range(1, 99, own)], '5 github.com o/r', range(1, 99, (n) => n), [1]],
  ['引数 1 つの従来経路でも 2 ページ目を読む', [range(1, 100, own), range(101, 4, foreign)], '5', range(1, 104, (n) => n), [1, 2]],
]) {
  test(`(h) tree-lib.sh の list_subs は sub_issues を全ページ読む: ${name}`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const pageLog = join(ctx.dir, 'pages.log')
      for (const [i, body] of pages.entries()) writeFileSync(join(ctx.dir, `page-${i + 1}.json`), JSON.stringify(body))
      writeFileSync(join(ctx.bin, 'gh'), [
        '#!/bin/sh',
        'for a in "$@"; do last="$a"; done',
        'p="${last##*&page=}"',
        `printf '%s\\n' "$p" >> '${pageLog}'`,
        `f='${ctx.dir}'/page-"$p".json`,
        '[ -f "$f" ] || exit 95',
        'exec cat "$f"',
        '',
      ].join('\n'), { mode: 0o755 })
      const r = runFence(ctx, `source '${join(SCRIPTS, 'tree-lib.sh')}'; out=$(list_subs ${args}) || exit 7; printf '%s' "$out" | jq -c '[.[].number]'`)
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(JSON.parse(r.stdout), want)
      assert.deepEqual(readFileSync(pageLog, 'utf8').split('\n').filter(Boolean).map(Number), asked)
    } finally { cleanup(ctx) }
  })
}

// 1 ページの応答が単一の JSON 配列でなければ、件数を取れない（jq 'length' が複数行・0 行になり、整数の比較が失敗して
// ページングが終わらない）。不完全な集計のまま成功させず、取得を繰り返さず、最初のページで失敗にする。
// スタブは 5 ページを超える要求を exit 94 で断る（回帰で取得を繰り返しても必ず終わり、打ち切りで子シェルを残さない）。
// timeout は gh を呼ばずに止まらなくなった場合の控え
const ONE = JSON.stringify([own(1)])
const FULL = JSON.stringify(range(1, 100, own))
for (const [name, body] of [
  ['配列の後ろにオブジェクトが続く', `${ONE}\n{}`],
  ['配列の後ろに配列が続く', `${ONE}${JSON.stringify([own(2)])}`],
  ['100 件の配列の後ろに別の値が続く', `${FULL}\n{"message":"x"}`],
  ['配列の後ろが JSON として壊れている', `${ONE}\n{"message":`],
  ['空', ''],
  ['null', 'null'],
  ['空のオブジェクト', '{}'],
]) {
  for (const [route, args] of [['リポジトリを明示する経路', '5 github.com o/r'], ['従来の経路', '5']]) {
    // later: 2 ページ目から先の応答。同じ異常が続く場合（取得を繰り返す）と、正常な空のページに戻る場合（欠けたまま成功する）
    for (const [kind, later] of [['どのページも同じ', body], ['2 ページ目は空の配列', '[]']]) {
      test(`(h3) tree-lib.sh の list_subs は 1 ページの応答が単一の JSON 配列でなければ失敗し、次のページを読まない: 応答が${name}・${kind} [${route}]`, () => {
        const ctx = setup(THREE_STAGE())
        try {
          const pageLog = join(ctx.dir, 'pages.log')
          writeFileSync(join(ctx.dir, 'page-1.json'), body)
          writeFileSync(join(ctx.dir, 'page-later.json'), later)
          writeFileSync(join(ctx.bin, 'gh'), [
            '#!/bin/sh',
            'for a in "$@"; do last="$a"; done',
            'p="${last##*&page=}"',
            `printf '%s\\n' "$p" >> '${pageLog}'`,
            '[ "$p" -le 5 ] || exit 94',
            `[ "$p" = 1 ] && exec cat '${ctx.dir}'/page-1.json`,
            `exec cat '${ctx.dir}'/page-later.json`,
            '',
          ].join('\n'), { mode: 0o755 })
          const r = runFence(ctx, `source '${join(SCRIPTS, 'tree-lib.sh')}'; out=$(list_subs ${args}) || exit 7; printf '%s' "$out" | jq -c '[.[].number]'`, { timeout: 8000 })
          const asked = readFileSync(pageLog, 'utf8').split('\n').filter(Boolean).map(Number)
          assert.equal(r.signal, null, `8 秒で終わらない（${asked.length} ページ読んだ）`)
          assert.deepEqual(asked, [1], '次のページを読んだ')
          assert.equal(r.status, 7, `失敗にならない（stdout: ${r.stdout.trim().slice(0, 80)}）`)
          assert.equal(r.stdout, '')
        } finally { cleanup(ctx) }
      })
    }
  }
}

test('(h4) sub_issues の応答が配列の後ろに別の値を持つと、human-blockers.sh は不完全な集計で終えず exit 3 で止まり、行を出さない', () => {
  const ctx = setup(THREE_STAGE())
  try {
    // 1 ページ目だけ配列の後ろに別の値が続く（2 ページ目から先は空の配列なので、件数の判定が止めなければ成功してしまう）
    writeFileSync(join(ctx.bin, 'gh'), [
      '#!/bin/sh',
      'for a in "$@"; do last="$a"; done',
      'p="${last##*&page=}"',
      `if [ "$p" = 1 ]; then printf '[]\\n{}\\n'; else printf '[]'; fi`,
      '',
    ].join('\n'), { mode: 0o755 })
    const r = runFence(ctx, `bash '${SCRIPT}' --root ${ROOT} --repo github.com/o/r`, { timeout: 8000 })
    assert.equal(r.signal, null, '8 秒で終わらない')
    assert.equal(r.status, 3, `exit ${r.status}: ${r.stdout}${r.stderr}`)
    assert.equal(r.stdout, '', '失敗したのに出力した')
    assert.match(r.stderr, /エラー: /)
  } finally { cleanup(ctx) }
})

for (const bash of BASHES) {
  test(`(h2) 2 ページ目の人手と後続を数える（1 ページ目は別リポジトリの sub-issue 100 件で埋める） [${bash}]`, () => {
    const ctx = setup(treeDb([
      issue(1101, { title: 'chore: 2 ページ目の人', labels: ['owner:human'] }),
      issue(1103, { body: needs(1101) }),
    ], {
      // 1 ページ目を別リポジトリの要素で埋める（対象リポジトリの子は 2 ページ目に出る。辿る issue を増やさない）
      foreignSubs: { [PHASE]: range(5000, 100, (n) => ({ number: n, title: 'chore: 他リポの人手', state: 'open', labels: ['owner:human'], slug: 'x/y' })) },
    }))
    try {
      const r = run(ctx, { bash })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(r.rows, [{ number: 1101, title: 'chore: 2 ページ目の人', advances: 1, waiting_on: [], waiting_outside: [] }])
      assert.equal(r.last, `result=ok root=${ROOT} open=3 humans=1 ${LAST_REPO}`)
      const pagesOf = (n) => ghCalls(ctx).filter((a) => a.some((x) => x.startsWith(`repos/o/r/issues/${n}/sub_issues?`))).length
      assert.ok(ghCalls(ctx).some((a) => a.includes(`repos/o/r/issues/${PHASE}/sub_issues?per_page=100&page=2`)), '2 ページ目を読んでいない')
      assert.equal(pagesOf(PHASE), 2)
    } finally { cleanup(ctx) }
  })
}

test('(i) 題名は CELL の変換（| と & と < > とバッククォート・バックスラッシュを文字参照、改行を空白）を通して出し、本文は出さない', () => {
  const ctx = setup(treeDb([
    issue(901, { title: 'chore: a | b & <c> `d` \\e\nf', labels: ['owner:human'], body: '秘密の本文 SECRET-BODY\n' }),
  ]))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    // 数値文字参照は & と ref() で組み立てる（番号を直書きしない）
    assert.equal(r.rows[0].title, `chore: a &${ref(124)}; b &amp; &lt;c&gt; &${ref(96)};d&${ref(96)}; &${ref(92)};e f`)
    assert.ok(!r.stdout.includes('SECRET-BODY') && !r.stderr.includes('SECRET-BODY'), '本文を出した')
  } finally { cleanup(ctx) }
})

for (const [name, title, want] of [
  ['リンク', 'chore: [text](https://example.com/x)', (o, c) => `chore: ${o}text${c}(https&#58;//example.com/x)`],
  ['画像', 'chore: ![alt](https://example.com/x.png)', (o, c) => `chore: !${o}alt${c}(https&#58;//example.com/x.png)`],
  ['参照リンク', 'chore: [ref][id]', (o, c) => `chore: ${o}ref${c}${o}id${c}`],
]) {
  test(`(i2) 題名の Markdown の${name}の記法は、[ と ] を文字参照にして出す`, () => {
    const ctx = setup(treeDb([issue(902, { title, labels: ['owner:human'] })]))
    try {
      const r = run(ctx)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.rows[0].title, want(`&${ref(91)};`, `&${ref(93)};`))
    } finally { cleanup(ctx) }
  })
}

for (const [name, title, want] of [
  ['https', 'chore: https://x.example/y', 'chore: https&#58;//x.example/y'],
  ['大文字の HTTP', 'chore: HTTP://a.b', 'chore: HTTP&#58;//a.b'],
  ['www', 'chore: www.example.com', 'chore: www&#46;example.com'],
  ['大文字の WWW', 'chore: WWW.Example.com', 'chore: WWW&#46;Example.com'],
  ['scheme の無い : と通常の .（変換しない）', 'feat(x): 題名 v1.2 a:b', 'feat(x): 題名 v1.2 a:b'],
]) {
  test(`(i3) 題名の裸の URL（${name}）は自動リンクにならない形へ文字参照で変換する`, () => {
    const ctx = setup(treeDb([issue(903, { title, labels: ['owner:human'] })]))
    try {
      const r = run(ctx)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.rows[0].title, want)
    } finally { cleanup(ctx) }
  })
}

test('(j) GHES（host:port）でもホストとリポジトリを明示して読む', () => {
  const ctx = setup({ ...THREE_STAGE(), repo: { host: 'ghe.example.com:8443', slug: 'org/app' } })
  try {
    const r = run(ctx, { args: ['--root', String(ROOT), '--repo', 'ghe.example.com:8443/org/app'] })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => x.number), [205, 202])
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 repo=ghe.example.com:8443/org/app`)
    assertRootReadFirst(ctx, 'org/app')
  } finally { cleanup(ctx) }
})

// ---- fail-closed ----

for (const [name, fail] of [
  ['sub_issues の取得', { subsGet: [PHASE] }],
  ['closed の下の sub_issues の取得', { subsGet: [203] }],
  ['issue の取得', { issueGet: [203] }],
  ['人手 issue の取得', { issueGet: [202] }],
]) {
  test(`(k) ${name}が失敗したら、依存なしとして続けずに exit 3 で止まり、行を出さない`, () => {
    const db = THREE_STAGE()
    db.issues[203].state = name.startsWith('closed') ? 'closed' : 'open'
    db.fail = fail
    const ctx = setup(db)
    try {
      const r = run(ctx)
      assert.equal(r.status, 3, r.stderr)
      assert.equal(r.stdout, '', '失敗したのに出力した')
      assert.match(r.stderr, /エラー: /)
    } finally { cleanup(ctx) }
  })
}

test('(l) フィルタの出力が想定の形でなければ（番号の食い違い）exit 3 で止まる', () => {
  // issues/<n> の応答の number が依頼した番号と違えば、フィルタの .number が合わない
  const db = THREE_STAGE()
  db.fail = { issueWrongNumber: [203] }
  const ctx = setup(db)
  try {
    const r = run(ctx)
    assert.equal(r.status, 3, r.stderr)
    assert.equal(r.stdout, '')
  } finally { cleanup(ctx) }
})

// repository_url が文字列でない・形式が不正な要素は、別リポジトリと確かめられないので落とさない（落とすとその下を辿らず、
// 少なく数えてしまう）
for (const [name, sub, page2] of [
  ['repository_url が無い', { noRepositoryUrl: true }, false],
  ['repository_url が null の', { repository_url: null }, false],
  ['repository_url が文字列でない（数値）', { repository_url: 123 }, false],
  ['repository_url が空文字列の', { repository_url: '' }, false],
  ['repository_url の owner/repo が欠けた', { repository_url: 'https://api.github.com/repos/o' }, false],
  ['repository_url が API の URL でない', { repository_url: 'https://github.com/x/y' }, false],
  ['repository_url が無い要素が 2 ページ目にある', { noRepositoryUrl: true, tail: true }, true],
]) {
  test(`(w) sub-issue に${name}要素があれば、別リポジトリとして落とさずに exit 3 で止まり、行を出さない`, () => {
    const kids = [issue(851, { title: 'chore: 人', labels: ['owner:human'] }), issue(852, { body: needs(851) })]
    if (page2) for (let i = 0; i < 100; i++) kids.push(issue(1200 + i))
    const ctx = setup(treeDb(kids, {
      foreignSubs: { [PHASE]: [{ number: 860, title: 'chore: 識別できない人手', state: 'open', labels: ['owner:human'], slug: 'o/r', ...sub }] },
    }))
    try {
      const r = run(ctx)
      assert.equal(r.status, 3, r.stderr)
      assert.equal(r.stdout, '', '失敗したのに出力した')
      assert.match(r.stderr, /エラー: /)
      if (page2) assert.ok(ghCalls(ctx).some((a) => a.includes(`repos/o/r/issues/${PHASE}/sub_issues?per_page=100&page=2`)), '2 ページ目を読んでいない')
    } finally { cleanup(ctx) }
  })
}

test('(w2) tree-lib.sh の list_subs: host と repo を渡すと repository_url が文字列でない・形式が不正な要素で失敗し、形式が正しく owner/repo が違う要素だけを除く。引数 1 つの従来経路は全要素を返す', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const resp = join(ctx.dir, 'resp.json')
    // gh は応答のファイルをそのまま返すスタブ（どの引数でも同じ応答）
    writeFileSync(join(ctx.bin, 'gh'), `#!/bin/sh\nexec cat '${resp}'\n`, { mode: 0o755 })
    const call = (args) => runFence(ctx, `source '${join(SCRIPTS, 'tree-lib.sh')}'; out=$(list_subs ${args}) || exit 7; printf '%s' "$out" | jq -c '[.[].number]'`)
    const own = { number: 1, repository_url: 'https://api.github.com/repos/O/R' }
    const other = { number: 2, repository_url: 'https://api.github.com/repos/x/y' }
    const bads = [
      undefined, null, 5,
      '', 'not a url',
      'https://api.github.com/repos/o', 'https://api.github.com/repos/o/r/x', 'https://api.github.com/o/r', 'https://github.com/o/r',
      'ftp://api.github.com/repos/o/r', ' https://api.github.com/repos/o/r',
      // 改行を挟んでも行単位で一致させない（文字列全体で形式を確かめる）
      'https://api.github.com/repos/o/r\n', 'https://evil.example/x\nhttps://api.github.com/repos/o/r',
    ]
    for (const url of bads) {
      const bad = url === undefined ? { number: 3 } : { number: 3, repository_url: url }
      writeFileSync(resp, JSON.stringify([own, other, bad]))
      const withRepo = call('5 github.com o/r')
      assert.equal(withRepo.status, 7, `識別できない要素で失敗しない: ${JSON.stringify(bad)}`)
      const legacy = call('5')
      assert.equal(legacy.status, 0, legacy.stderr)
      assert.equal(legacy.stdout.trim(), '[1,2,3]')
    }
    writeFileSync(resp, JSON.stringify([own, other]))
    const ok = call('5 github.com o/r')
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(ok.stdout.trim(), '[1]')
    // GHES（host:port と /api/v3/）と http も形式として受け、大小を区別せずに owner/repo で比べる
    writeFileSync(resp, JSON.stringify([
      { number: 11, repository_url: 'https://ghe.example.com:8443/api/v3/repos/Org/App' },
      { number: 12, repository_url: 'https://ghe.example.com:8443/api/v3/repos/x/y' },
      { number: 13, repository_url: 'HTTP://ghe.example.com/API/V3/REPOS/org/app' },
    ]))
    const ghes = call('5 ghe.example.com:8443 org/app')
    assert.equal(ghes.status, 0, ghes.stderr)
    assert.equal(ghes.stdout.trim(), '[11,13]')
  } finally { cleanup(ctx) }
})

test('(w3) GHES で別リポジトリの sub-issue（形式は正しく owner/repo が違う）は数えずに除き、残りを数える', () => {
  const ctx = setup({
    ...THREE_STAGE(),
    repo: { host: 'ghe.example.com:8443', slug: 'org/app' },
    foreignSubs: { [PHASE]: [{ number: 870, title: 'chore: 他リポの人手', state: 'open', labels: ['owner:human'], slug: 'x/y' }] },
  })
  try {
    const r = run(ctx, { args: ['--root', String(ROOT), '--repo', 'ghe.example.com:8443/org/app'] })
    assert.equal(r.status, 0, r.stderr)
    // (a) と同じ値（番号・依存する後続 issue 数・ツリー内の前提）
    assert.deepEqual(r.rows.map((x) => [x.number, x.advances, x.waiting_on]), [[205, 1, []], [202, 2, [201]]])
    assert.ok(!ghCalls(ctx).some((a) => a.some((x) => /issues\/870(\/|$)/.test(x))), '別リポジトリの番号で対象リポジトリを読んだ')
  } finally { cleanup(ctx) }
})

test('(x) human-blockers.sh は件数で伸びるデータをコマンドライン引数に載せない（--argjson は番号 1 つだけ）', () => {
  const sh = readFileSync(SCRIPT, 'utf8')
  const uses = [...sh.matchAll(/--argjson\s+(\S+)\s+(\S+)/g)].map((m) => [m[1], m[2]])
  assert.ok(uses.length > 0)
  for (const [name, value] of uses) assert.ok(name === 'n' && ['"${N}"', '"${n}"'].includes(value), `件数で伸び得る値を --argjson に載せている: ${name} ${value}`)
  assert.doesNotMatch(sh, /--(arg|slurpfile|rawfile|jsonargs|args)\s+outs\b/)
})

test('(x2) ツリー外の前提が 300 件でも数え、すべてを waiting_outside に出す', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const H = 201
    // 9 桁の番号で 300 件。引数で渡さないことは (x) の静的検査が見るので、ここは多数件でも数えられることだけを確かめる（件数は実行時間との兼ね合い）
    const outs = Array.from({ length: 300 }, (_, i) => 100000001 + i)
    const subs = join(ctx.dir, 'subs.json')
    const body = join(ctx.dir, 'issue.json')
    writeFileSync(subs, JSON.stringify([{ number: H, title: 'chore: 人', state: 'open', labels: [{ name: 'owner:human' }], body: '', repository_url: 'https://api.github.com/repos/o/r' }]))
    writeFileSync(body, JSON.stringify({ number: H, body: needs(...outs), repository_url: 'https://api.github.com/repos/o/r' }))
    // 偽 gh（node）は 1 回数十 ms かかり 数百回では遅いので、この件だけ /bin/sh のスタブにする。GET の api だけに答え、
    // それ以外の形は失敗させる。人手 issue は --jq のフィルタを jq に通し、ツリー外の前提は open で返す
    writeFileSync(join(ctx.bin, 'gh'), [
      '#!/bin/sh',
      '[ "$1" = api ] && [ "$2" = --hostname ] && [ "$3" = github.com ] || exit 90',
      'case "$4" in',
      `  "repos/o/r/issues/${ROOT}/sub_issues?per_page=100&page=1") exec cat '${subs}' ;;`,
      `  "repos/o/r/issues/${H}") [ "$5" = --jq ] || exit 91; exec jq -c "$6" '${body}' ;;`,
      "  repos/o/r/issues/*/sub_issues\\?per_page=100\\&page=1) printf '[]' ;;",
      '  repos/o/r/issues/*/*) exit 92 ;;',
      '  repos/o/r/issues/*) [ "$5" = --jq ] || exit 93; printf \'{"number":%s,"state":"open","pr":false,"repository_url":"https://api.github.com/repos/o/r"}\\n\' "${4##*/}" ;;',
      '  *) exit 94 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 })
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: H, title: 'chore: 人', advances: 0, waiting_on: [], waiting_outside: outs }])
    assert.equal(r.last, `result=ok root=${ROOT} open=1 humans=1 ${LAST_REPO}`)
  } finally { cleanup(ctx) }
})

// ---- 引数と前提不備 ----

for (const args of [
  [],
  ['--root', '0', '--repo', 'github.com/o/r'],
  ['--root', '01', '--repo', 'github.com/o/r'],
  ['--root', '1;id', '--repo', 'github.com/o/r'],
  ['--root', '100', '--repo', 'o/r'],
  ['--root', '100', '--repo', 'github.com/o/r/x'],
  ['--root', '100', '--repo', 'github.com/o/$(id)'],
  ['--root', '100'],
  ['--root', '100', '--repo', 'github.com/o/r', '--extra'],
]) {
  test(`(m) 引数の誤りは gh を呼ばずに exit 1: ${JSON.stringify(args)}`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const r = run(ctx, { args })
      assert.equal(r.status, 1, r.stderr)
      assert.deepEqual(ghCalls(ctx), [])
    } finally { cleanup(ctx) }
  })
}

// 同梱のフィルタを消す・空にする・読めなくすると、前提不備の exit 2 で gh を呼ばずに止まる（作業ディレクトリの
// implement-issue-tree に正常な declared-deps.sh があっても、そちらへは落ちない）
for (const [name, spoil, rootOk] of [
  ['同梱のフィルタを消す', (p) => rmSync(p), true],
  ['同梱のフィルタを空にする', (p) => writeFileSync(p, ''), true],
  ['同梱のフィルタを改行だけにする', (p) => writeFileSync(p, '\n'), true],
  ['同梱のフィルタを読めなくする', (p) => chmodSync(p, 0o000), false],
  // 壊れたフィルタは gh を呼ぶ前の試し通しで見つける（gh の --jq で初めて失敗させない）
  ['同梱のフィルタの構文を壊す', (p) => writeFileSync(p, '{number: .number,\n'), true],
  ['同梱のフィルタの出力の形を変える（deps が無い）', (p) => writeFileSync(p, '{number: .number}\n'), true],
  ['同梱のフィルタを常に失敗するものにする', (p) => writeFileSync(p, 'error("x")\n'), true],
]) {
  test(`(n) ${name}と、gh を呼ばずに exit 2 になる`, { skip: !rootOk && IS_ROOT && 'root では読み取り権限の無いファイルも読めるため再現できない' }, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const sd = join(ctx.dir, 'skills', 'create-issue-tree', 'scripts')
      mkdirSync(sd, { recursive: true })
      for (const f of BUNDLED) copyFileSync(join(SCRIPTS, f), join(sd, f))
      const is = join(ctx.dir, 'skills', 'implement-issue-tree', 'scripts')
      mkdirSync(is, { recursive: true })
      writeFileSync(join(is, 'declared-deps.sh'), `exec bash '${DECLARED_DEPS}' "$@"\n`)
      spoil(join(sd, 'declared-deps-filter.jq'))
      const r = run(ctx, { script: join(sd, 'human-blockers.sh') })
      assert.equal(r.status, 2, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /declared-deps-filter\.jq/)
      assert.deepEqual(ghCalls(ctx), [])
    } finally { cleanup(ctx) }
  })
}

// 読み込んだ tree-lib.sh が list_subs と CELL を定義しなければ、gh を呼ばずに exit 2。環境から持ち込んだ同名の関数・変数
// （export -f の BASH_FUNC_list_subs%% と CELL）があっても、それを tree-lib.sh の中身と取り違えない
const FROM_ENV = { 'BASH_FUNC_list_subs%%': "() { printf '[]'; }", CELL: '.' }
for (const [name, lib] of [
  ['list_subs が無い', "CELL='.'\n"],
  ['CELL が無い', 'list_subs() { return 1; }\n'],
  ['どちらも無い（コメントだけ）', '# 中身なし\n'],
]) {
  test(`(n2) tree-lib.sh に${name}と、環境に同名の関数・変数があっても gh を呼ばずに exit 2 になる`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const sd = join(ctx.dir, 'skills', 'create-issue-tree', 'scripts')
      mkdirSync(sd, { recursive: true })
      for (const f of BUNDLED) copyFileSync(join(SCRIPTS, f), join(sd, f))
      writeFileSync(join(sd, 'tree-lib.sh'), lib)
      // 環境の関数が実際に bash へ取り込まれること（取り込まれなければ、この件は環境の持ち込みを確かめていない）
      const probe = spawnSync(BASH_IN_PATH, ['-c', 'declare -F list_subs >/dev/null && [ -n "${CELL:-}" ]'], { env: { ...env(ctx), ...FROM_ENV } })
      assert.equal(probe.status, 0, '環境の list_subs・CELL が bash に取り込まれていない')
      const r = run(ctx, { script: join(sd, 'human-blockers.sh'), extraEnv: FROM_ENV })
      assert.equal(r.status, 2, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /tree-lib\.sh/)
      assert.deepEqual(ghCalls(ctx), [])
    } finally { cleanup(ctx) }
  })
}

test('(n3) 環境に TREE_LIB_LOADED=1 があっても tree-lib.sh を読み込んで数える（読み込みのガードで空のまま進まない）', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const r = run(ctx, { extraEnv: { TREE_LIB_LOADED: '1' } })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => [x.number, x.advances, x.waiting_on]), [[205, 1, []], [202, 2, [201]]])
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
  } finally { cleanup(ctx) }
})

test('(o) 一時ファイルを残さない', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readdirSync(join(ctx.dir, 'tmp')), [])
  } finally { cleanup(ctx) }
})

// ---- SKILL.md Step 7 の呼び出しフェンス（状態ファイルのヘッダ・3 レイアウトの探索・終了コードの伝播） ----

function step7Fence() {
  const md = readSkillDoc(SKILL_MD)
  const at = md.indexOf('### Step 7:')
  const end = md.indexOf('\n## ', at)
  const fs = [...md.slice(at, end).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(fs.length, 1, 'Step 7 の bash フェンスが 1 つでない')
  return fs[0]
}
// SKILL_DIR（既定は実物のスキルディレクトリ）と状態ファイルのパスのプレースホルダを置き換える（他の行は変えない）。
// path が null なら状態ファイルのプレースホルダは置き換えない（置き忘れの再現）
const REAL_SKILL_DIR = join(REPO, 'skills', 'create-issue-tree')
const fill = (fence, path, skillDir = REAL_SKILL_DIR, pageOffset = '0') => {
  const re = /^STATE_FILE='<[^'\n]*>'$/m
  assert.match(fence, re)
  const f = fillSkillDir(fence, skillDir, { pageOffset })
  return path === null ? f : f.replace(re, `STATE_FILE='${path}'`)
}
const HEADER = JSON.stringify({ repo: 'github.com/o/r', root: ROOT, phase: 1 })
const STUB = (code) => `printf 'ARGS'; printf ' %s' "$@"; printf '\\n'; exit ${code}\n`

// path を渡すと PATH をそれだけにする（jq が無い PATH の再現用。bash は絶対パスで起動する）
// timeout（ミリ秒）を渡すと、止まらないときに SIGKILL で打ち切る（signal で分かる）。node:test の timeout は同期の spawnSync を中断できない
function runFence(ctx, script, { path, extraEnv = {}, timeout, bash = BASH_IN_PATH } = {}) {
  const e = { ...env(ctx), ...(path ? { PATH: path } : {}), ...extraEnv }
  const which = spawnSync(BASH_IN_PATH, ['-c', 'command -v gh'], { encoding: 'utf8', env: e }).stdout.trim()
  assert.equal(which, join(ctx.bin, 'gh'), `gh が偽 gh を指していない: ${which}`)
  return spawnSync(bash, ['-c', script], { cwd: ctx.dir, encoding: 'utf8', env: e, ...(timeout ? { timeout, killSignal: 'SIGKILL' } : {}) })
}
// Step 7 の終了コード表の exit <code> の行（表と実挙動の一致を確かめる）
function exitRow(code) {
  const md = readSkillDoc(SKILL_MD)
  const at = md.indexOf('### Step 7:')
  const rows = md.slice(at, md.indexOf('\n## ', at)).split('\n').filter((l) => l.startsWith(`| ${code} | `))
  assert.equal(rows.length, 1, `Step 7 の終了コード表に exit ${code} の行が 1 つでない`)
  return rows[0]
}

// 配置のフィクスチャ。create-issue-tree（cit）の実体を ctx.dir の下に置き（同梱の 3 ファイル）、decoys の各パスに
// implement-issue-tree/scripts/declared-deps.sh の囮を置き、links の [リンク, 実体] を相対の symlink にする。
// 囮は印のファイルを書いてから実物へ渡す（実行されれば有効なフィルタを返すので、印の有無だけで実行を判定できる）。印のパスを返す
function layout(ctx, { cit, decoys = [], links = [] }) {
  const cs = join(ctx.dir, cit, 'scripts')
  mkdirSync(cs, { recursive: true })
  writeFileSync(join(ctx.dir, cit, 'SKILL.md'), '---\nname: create-issue-tree\n---\n')
  for (const f of BUNDLED) copyFileSync(join(SCRIPTS, f), join(cs, f))
  const marks = []
  for (const [i, path] of decoys.entries()) {
    const is = join(ctx.dir, path, 'scripts')
    mkdirSync(is, { recursive: true })
    const mark = join(ctx.dir, `mark-${i}`)
    marks.push(mark)
    writeFileSync(join(is, 'declared-deps.sh'), `printf x > '${mark}'\nexec bash '${DECLARED_DEPS}' "$@"\n`)
  }
  for (const [link, target] of links) {
    mkdirSync(dirname(join(ctx.dir, link)), { recursive: true })
    symlinkSync(target, join(ctx.dir, link))
  }
  return marks
}
// 偽 gh のログのうち、open な issue の依存を読む呼び出し（issues/<n> に同梱のフィルタを付けたもの）の --jq の値。
// sub_issues・ルートの照合（isRootRead。どのリポジトリでもルートの番号を ROOT_JQ で読むもの）・ツリー外の前提の state
// （--jq '{number, state, …}'）は除く。ルートの照合が 1 回だけ最初にあることは assertRootReadFirst で別に確かめる
const filterArgs = (ctx) => ghCalls(ctx)
  .filter((a) => /^repos\/[^/]+\/[^/]+\/issues\/[0-9]+$/.test(a.find((x) => x.startsWith('repos/')) ?? '') && a.includes('--jq'))
  .filter((a) => !(a.some((x) => new RegExp(`^repos/[^/]+/[^/]+/issues/${ROOT}$`).test(x)) && a[a.indexOf('--jq') + 1] === ROOT_JQ))
  .map((a) => a[a.indexOf('--jq') + 1])
  .filter((j) => !j.startsWith('{number, state'))
const parse = (stdout) => {
  const lines = stdout.split('\n').filter(Boolean)
  // フェンスはページ分割モードで起動するので、最後の 2 行は result=… と sig=…。last は result=… の行
  return { last: (lines.filter((l) => l.startsWith('result=')).pop() ?? '').replace(/ offset=[0-9]+ shown=[0-9]+ next=\S+$/, ''), rows: lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)) }
}

for (const layout of ['skills', '.agents/skills', '.claude/skills']) {
  test(`(p) Step 7 のフェンスは SKILL_DIR が ${layout} の配置でも human-blockers.sh を状態ファイルの repo・root で呼び、終了コードを伝える`, () => {
    for (const code of [0, 2, 3]) {
      const ctx = setup(THREE_STAGE())
      try {
        const skillDir = makeSkillDir(join(ctx.dir, 'trusted', layout), { 'human-blockers.sh': STUB(code) })
        writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n{"key":"x","number":201}\n`)
        const r = runFence(ctx, fill(step7Fence(), 'state.jsonl', skillDir))
        assert.equal(r.status, code, r.stderr)
        assert.equal(r.stdout, `ARGS --root ${ROOT} --repo github.com/o/r --offset 0 --max-bytes 16000\n`)
        if (code !== 0) assert.match(r.stderr, new RegExp(`exit=${code}`))
      } finally { cleanup(ctx) }
    }
  })
}

for (const bash of BASHES) {
test(`(p2) Step 7 のフェンスは、ハイフンで始まる状態ファイルのパスでも jq にオプションとして渡さずに repo・root を読む [${bash}]`, () => {
  const ctx = setup(THREE_STAGE())
  try {
    const skillDir = makeSkillDir(join(ctx.dir, 'trusted'), { 'human-blockers.sh': STUB(0) })
    writeFileSync(join(ctx.dir, '-state.jsonl'), `${HEADER}\n`)
    const r = runFence(ctx, fill(step7Fence(), '-state.jsonl', skillDir), { bash })
    assert.equal(r.status, 0, `[${bash}] ${r.stderr}`)
    assert.equal(r.stdout, `ARGS --root ${ROOT} --repo github.com/o/r --offset 0 --max-bytes 16000\n`)
  } finally { cleanup(ctx) }
})
}

test('(q) Step 7 のフェンスはプレースホルダの置き忘れ・不正な状態ファイル・スクリプトの欠落で exit 1 にし、スクリプトを呼ばない', () => {
  const cases = [
    ['placeholder', null, true],
    ['repo なし', JSON.stringify({ root: ROOT }), true],
    ['root なし', JSON.stringify({ repo: 'github.com/o/r' }), true],
    ['repo の形が不正', JSON.stringify({ repo: 'o/r', root: ROOT }), true],
    ['root が正整数でない', JSON.stringify({ repo: 'github.com/o/r', root: '1;id' }), true],
    ['スクリプトが無い', HEADER, false],
  ]
  for (const [name, header, withScript] of cases) {
    const ctx = setup(THREE_STAGE())
    try {
      // 正しい SKILL_DIR を埋めたうえで対象の値だけを崩す（SKILL_DIR の検証で先に落ちて空振りに通らないように）。
      // withScript が偽なら、スクリプトの無いスキルディレクトリを渡す
      const skillDir = makeSkillDir(join(ctx.dir, 'trusted'), withScript ? { 'human-blockers.sh': STUB(0) } : {})
      if (header !== null) writeFileSync(join(ctx.dir, 'state.jsonl'), `${header}\n`)
      const fence = fill(step7Fence(), header === null ? null : 'state.jsonl', skillDir)
      const r = runFence(ctx, fence)
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.doesNotMatch(r.stdout, /ARGS/, name)
    } finally { cleanup(ctx) }
  }
})

test('(r) Step 7 のフェンスは実物の human-blockers.sh（SKILL_DIR は実物のスキル・同梱のフィルタ）で数える', () => {
  const ctx = setup(THREE_STAGE())
  try {
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    const r = runFence(ctx, fill(step7Fence(), 'state.jsonl'))
    assert.equal(r.status, 0, r.stderr)
    const lines = r.stdout.split('\n').filter(Boolean)
    assert.deepEqual(lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l).number), [205, 202])
    assert.equal(lines[lines.length - 2], `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO} offset=0 shown=2 next=end`)
    assert.match(lines[lines.length - 1], /^sig=[0-9]+$/)
    const calls = ghCalls(ctx)
    assert.ok(calls.length > 0, '偽 gh が呼ばれていない')
    for (const a of calls) {
      assert.equal(a[0], 'api', `api 以外を呼んだ: ${a.join(' ')}`)
      assert.ok(!a.includes('--method') && !a.includes('-X') && !a.includes('-F') && !a.includes('-f'), `書き込みの形: ${a.join(' ')}`)
    }
  } finally { cleanup(ctx) }
})

// ---- 同梱のフィルタだけを使う（ほかのスキルの declared-deps.sh を探さず、実行しない） ----

// THREE_STAGE の期待（番号・依存する後続 issue 数・ツリー内の前提）。(a) と同じ値
const THREE_BRIEF = [[205, 1, []], [202, 2, [201]]]
const brief = (rows) => rows.map((x) => [x.number, x.advances, x.waiting_on])

// via: fence はリポジトリ根を cwd にした Step 7 のフェンス経由、link は別の cwd から .claude/skills の（symlink を含む）パスで直接起動。
// どの配置でも、同梱のフィルタで数え、囮の declared-deps.sh（物理パスの兄弟・論理パスの兄弟・作業ディレクトリ側）は実行しない
for (const [name, spec] of [
  // スキルの個別導入（implement-issue-tree が無い）
  ['create-issue-tree だけを .agents/skills に導入し、.claude/skills にその symlink がある', {
    cit: '.agents/skills/create-issue-tree',
    links: [['.claude/skills/create-issue-tree', '../../.agents/skills/create-issue-tree']],
  }],
  // 混在配置。論理パスの兄弟（.claude/skills の実ディレクトリ）に囮がある
  ['create-issue-tree の実体が .agents/skills、implement-issue-tree は .claude/skills の実ディレクトリだけ', {
    cit: '.agents/skills/create-issue-tree',
    decoys: ['.claude/skills/implement-issue-tree'],
    links: [['.claude/skills/create-issue-tree', '../../.agents/skills/create-issue-tree']],
  }],
  // 物理パスの兄弟（同じ配置の .agents/skills）と論理パスの兄弟の両方に囮がある
  ['両方の実体が .agents/skills にあり、.claude/skills にも implement-issue-tree の実ディレクトリがある', {
    cit: '.agents/skills/create-issue-tree',
    decoys: ['.agents/skills/implement-issue-tree', '.claude/skills/implement-issue-tree'],
    links: [['.claude/skills/create-issue-tree', '../../.agents/skills/create-issue-tree']],
  }],
]) {
  for (const via of ['fence', 'link']) {
    test(`(s) ${name}: 同梱のフィルタで数え、囮の declared-deps.sh は実行しない [${via}]`, () => {
      const ctx = setup(THREE_STAGE())
      try {
        const marks = layout(ctx, spec)
        let r
        if (via === 'fence') {
          writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
          // symlink の配置は .claude/skills/create-issue-tree（実体は .agents/skills）を SKILL_DIR に渡す
          const sd = join(ctx.dir, spec.links ? '.claude/skills/create-issue-tree' : spec.cit)
          r = runFence(ctx, fill(step7Fence(), 'state.jsonl', sd))
        } else {
          const other = join(ctx.dir, 'elsewhere')
          mkdirSync(other)
          r = run(ctx, { script: join(ctx.dir, '.claude', 'skills', 'create-issue-tree', 'scripts', 'human-blockers.sh'), cwd: other })
        }
        assert.equal(r.status, 0, r.stderr)
        const { rows, last } = parse(r.stdout)
        assert.deepEqual(brief(rows), THREE_BRIEF)
        assert.equal(last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
        for (const m of marks) assert.ok(!existsSync(m), `囮の declared-deps.sh を実行した: ${m}`)
        const used = filterArgs(ctx)
        assert.equal(used.length, 7, 'open な issue ごとに依存を 1 回ずつ読んでいない')
        for (const j of used) assert.equal(j, bundledJq(), '同梱のフィルタ以外を --jq に渡した')
      } finally { cleanup(ctx) }
    })
  }
}

test('(v) 作業ディレクトリ（skills/・.agents/skills/・.claude/skills/）と物理パスの兄弟に印を書く declared-deps.sh があっても実行せず、gh の呼び出しは同梱のフィルタだけを使う', () => {
  const ctx = setup(THREE_STAGE())
  try {
    // human-blockers.sh は trusted/skills に置き、その兄弟にも囮を置く。作業ディレクトリ（work）の 3 レイアウトにも囮を置く
    const marks = layout(ctx, {
      cit: 'trusted/skills/create-issue-tree',
      decoys: [
        'trusted/skills/implement-issue-tree',
        ...['skills', '.agents/skills', '.claude/skills'].map((l) => `work/${l}/implement-issue-tree`),
      ],
    })
    const r = run(ctx, { script: join(ctx.dir, 'trusted', 'skills', 'create-issue-tree', 'scripts', 'human-blockers.sh'), cwd: join(ctx.dir, 'work') })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
    for (const m of marks) assert.ok(!existsSync(m), `囮の declared-deps.sh を実行した: ${m}`)
    // 呼び出しの形: すべて GET の api で、依存を読む呼び出しの --jq は同梱のフィルタ（末尾の改行 1 つを除く）を本文の形の検査で包んだもの
    const calls = ghCalls(ctx)
    for (const a of calls) {
      assert.equal(a[0], 'api', `api 以外を呼んだ: ${a.join(' ')}`)
      assert.ok(!a.includes('--method') && !a.includes('-X') && !a.includes('-F') && !a.includes('-f'), `書き込みの形: ${a.join(' ')}`)
    }
    const used = filterArgs(ctx)
    assert.equal(used.length, 7)
    for (const j of used) assert.equal(j, bundledJq())
    assertRootReadFirst(ctx)
  } finally { cleanup(ctx) }
})

// ファイル単位の symlink で起動しても、symlink の置き場所ではなく実体のディレクトリの tree-lib.sh と同梱のフィルタを使う。
// リンクの置き場所ごとに、印を書いてから実体の tree-lib.sh を読む囮の tree-lib.sh と、有効だが別物の囮のフィルタを置く
// （修正前は exit 0 のまま、印と --jq の値で落ちる）。links は [リンクのパス（ctx.dir からの相対）, リンクの中身] の連なりで、
// 先頭が起動に使うリンク。'@REAL' は実体の human-blockers.sh の絶対パスに置き換える
const REAL_REL = join('real', 'create-issue-tree', 'scripts')
for (const [name, links] of [
  ['絶対パスのリンク 1 段', [['l1/scripts/human-blockers.sh', '@REAL']]],
  ['相対パスのリンク 1 段', [['l1/scripts/human-blockers.sh', `../../${REAL_REL}/human-blockers.sh`]]],
  ['別のディレクトリをまたぐ相対パスのリンク 2 段（2 段目はリンクの置き場所を基準に解決する）', [
    ['l1/scripts/human-blockers.sh', '../../l2/deep/scripts/human-blockers.sh'],
    ['l2/deep/scripts/human-blockers.sh', `../../../${REAL_REL}/human-blockers.sh`],
  ]],
  ['絶対・相対・同じディレクトリの別名を混ぜた 3 段', [
    ['l1/scripts/human-blockers.sh', '@L2'],
    ['l2/scripts/alias.sh', 'human-blockers.sh'],
    ['l2/scripts/human-blockers.sh', `../../${REAL_REL}/human-blockers.sh`],
  ]],
]) {
  for (const bash of BASHES) {
    test(`(y) ファイルの symlink（${name}）で起動しても実体側の tree-lib.sh と同梱のフィルタを使う [${bash}]`, () => {
      const ctx = setup(THREE_STAGE())
      try {
        const real = join(ctx.dir, REAL_REL)
        mkdirSync(real, { recursive: true })
        for (const f of BUNDLED) copyFileSync(join(SCRIPTS, f), join(real, f))
        const marks = []
        for (const [i, [link, target]] of links.entries()) {
          const at = join(ctx.dir, link)
          const dir = dirname(at)
          mkdirSync(dir, { recursive: true })
          const t = target === '@REAL' ? join(real, 'human-blockers.sh') : target === '@L2' ? join(ctx.dir, 'l2', 'scripts', 'alias.sh') : target
          symlinkSync(t, at)
          if (!existsSync(join(dir, 'tree-lib.sh'))) {
            const mark = join(ctx.dir, `mark-${i}`)
            marks.push(mark)
            writeFileSync(join(dir, 'tree-lib.sh'), `printf x > '${mark}'\nsource '${join(real, 'tree-lib.sh')}'\n`)
            writeFileSync(join(dir, 'declared-deps-filter.jq'), '{number: .number, deps: [], sig: 0}\n')
          }
        }
        const other = join(ctx.dir, 'elsewhere')
        mkdirSync(other)
        const r = run(ctx, { script: join(ctx.dir, links[0][0]), cwd: other, bash })
        assert.equal(r.status, 0, r.stderr)
        for (const m of marks) assert.ok(!existsSync(m), `symlink 側の tree-lib.sh を読んだ: ${m}`)
        assert.deepEqual(brief(r.rows), THREE_BRIEF)
        const used = filterArgs(ctx)
        assert.equal(used.length, 7)
        for (const j of used) assert.equal(j, bundledJq(), 'symlink 側のフィルタを --jq に渡した')
      } finally { cleanup(ctx) }
    })
  }
}

// readlink が失敗する・連なりが 40 段を超える場合は前提不備の exit 2 で、gh を呼ばない。実際の 40 段超の連なりは bash が
// スクリプトを開く時点で失敗するので、PATH の先頭に偽の readlink を置いて分岐を通す
for (const [name, fakeReadlink] of [
  ['readlink が失敗する', '#!/bin/sh\nexit 1\n'],
  ['リンクの連なりが 40 段を超える（偽の readlink が自分自身を返し続ける）', '#!/bin/sh\nprintf "human-blockers.sh\\n"\n'],
]) {
  test(`(y2) ${name}と、gh を呼ばずに exit 2 になる`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const real = join(ctx.dir, REAL_REL)
      mkdirSync(real, { recursive: true })
      for (const f of BUNDLED) copyFileSync(join(SCRIPTS, f), join(real, f))
      mkdirSync(join(ctx.dir, 'l1'))
      symlinkSync(join(real, 'human-blockers.sh'), join(ctx.dir, 'l1', 'human-blockers.sh'))
      // リンクの置き場所にも正常な tree-lib.sh とフィルタを置く（解決せずに置き場所を基準にすると exit 0 で数えてしまう形にし、
      // exit 2 が「tree-lib.sh が無い」ではなく解決の失敗から来ることを確かめる）
      for (const f of ['tree-lib.sh', 'declared-deps-filter.jq']) copyFileSync(join(SCRIPTS, f), join(ctx.dir, 'l1', f))
      writeFileSync(join(ctx.bin, 'readlink'), fakeReadlink, { mode: 0o755 })
      const r = run(ctx, { script: join(ctx.dir, 'l1', 'human-blockers.sh') })
      assert.equal(r.status, 2, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /エラー: /)
      assert.deepEqual(ghCalls(ctx), [])
    } finally { cleanup(ctx) }
  })
}

test('(v2) human-blockers.sh は declared-deps.sh を探さず、実行もしない（コメント行を除いた本体）', () => {
  const body = readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  assert.doesNotMatch(body, /declared-deps\.sh|--print-filter|implement-issue-tree/)
  assert.match(body, /^FILTER_FILE="\$\{SCRIPT_DIR\}\/declared-deps-filter\.jq"$/m)
  assert.doesNotMatch(body, /\bdie 4\b/)
})

// ---- 同梱のフィルタと正本（implement-issue-tree の declared-deps.sh --print-filter）の一致 ----

// 正本の出力と、同梱のファイル・実際に --jq へ渡す文字列を比べる。ファイルは出力とバイト単位で同じ（末尾の改行 1 つを含む）、
// --jq の値は出力から末尾の改行 1 つを除いたもの（human-blockers.sh はコマンド置換で読むので末尾の改行が落ちる）を、本文の形の
// 検査（JQ_HEAD・JQ_TAIL）で包んだもの
function assertSameFilter(canon, fileBytes, jqArgs) {
  assert.ok(canon.endsWith('\n') && !canon.endsWith('\n\n'), '正本の出力の末尾が改行 1 つでない')
  assert.ok(Buffer.from(fileBytes).equals(Buffer.from(canon)), '同梱の declared-deps-filter.jq が正本の --print-filter の出力とバイト単位で一致しない。冒頭コメントの手順で作り直す')
  assert.ok(jqArgs.length > 0, '--jq の値が無い')
  for (const j of jqArgs) assert.equal(j, wrapJq(canon.slice(0, -1)), 'gh api --jq へ渡した文字列が、正本の出力（末尾の改行 1 つを除く）を本文の形の検査で包んだものと一致しない')
}

test('(z) 同梱のフィルタは implement-issue-tree の declared-deps.sh --print-filter の出力とバイト単位で一致し、human-blockers.sh はそれを変えずに本文の形の検査で包んで --jq に渡す', () => {
  // dev/ は配布しないので、このテストは上流でだけ動く。正本が無ければ skip せずに落とす
  assert.ok(existsSync(DECLARED_DEPS), '正本の declared-deps.sh が見つからない')
  // --print-filter は gh を呼ばない（declared-deps.sh はこのモードで gh の確認より前に終わる）。PATH から gh を外して確かめる
  const noGh = mkdtempSync(join(tmpdir(), 'hb-nogh-'))
  let canon
  try {
    writeFileSync(join(noGh, 'gh'), '#!/bin/sh\necho "gh を呼んだ" >&2\nexit 99\n', { mode: 0o755 })
    const f = spawnSync('bash', [DECLARED_DEPS, '--print-filter'], { encoding: 'utf8', env: { PATH: `${noGh}:${process.env.PATH}`, HOME: noGh } })
    assert.equal(f.status, 0, f.stderr)
    assert.equal(f.stderr, '')
    canon = f.stdout
  } finally { rmSync(noGh, { recursive: true, force: true }) }
  const ctx = setup(THREE_STAGE())
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assertSameFilter(canon, readFileSync(FILTER_FILE), filterArgs(ctx))
  } finally { cleanup(ctx) }
  // 比べ方が 1 バイトの違い・末尾の改行の増減を見逃さない
  const args = [wrapJq(canon.slice(0, -1))]
  for (const [name, file, jq] of [
    ['1 バイト変えた写し', canon.replace('number', 'numbex'), args],
    ['末尾の改行の無い写し', canon.slice(0, -1), args],
    ['末尾の改行が 2 つの写し', `${canon}\n`, args],
    ['1 バイト変えた --jq', canon, [wrapJq(canon.slice(0, -1).replace('deps', 'depz'))]],
    ['末尾に改行の残った --jq', canon, [wrapJq(canon)]],
    ['本文の形の検査で包まない --jq', canon, [canon.slice(0, -1)]],
  ]) assert.throws(() => assertSameFilter(canon, Buffer.from(file), jq), undefined, `崩しても通った: ${name}`)
})

// ---- Step 7 の終了コード表と実挙動の一致 ----

test('(t) Step 7 のフェンスは jq が無い PATH ではフェンス自身が exit 2 で止め、スクリプトを呼ばない（表の exit 2 の行と一致する）', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const sd = join(ctx.dir, 'skills', 'create-issue-tree', 'scripts')
    mkdirSync(sd, { recursive: true })
    writeFileSync(join(sd, 'human-blockers.sh'), STUB(0))
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    // PATH は偽 gh の bin だけ（jq が無い）
    assert.equal(spawnSync(BASH_IN_PATH, ['-c', 'command -v jq'], { env: { PATH: ctx.bin } }).status, 1, 'PATH に jq がある')
    const r = runFence(ctx, fill(step7Fence(), 'state.jsonl'), { path: ctx.bin })
    assert.equal(r.status, 2, r.stderr)
    assert.doesNotMatch(r.stdout, /ARGS/)
    assert.match(r.stderr, /jq/)
    assert.match(exitRow(2), /このフェンス[^|]*`jq`|`jq`[^|]*このフェンス/)
  } finally { cleanup(ctx) }
})

test('(u) 同梱のフィルタが無いと、フェンス経由でも gh を呼ばずに exit 2 になる（表の exit 2 の行と一致し、exit 4 の行は無い）', () => {
  const ctx = setup(THREE_STAGE())
  try {
    layout(ctx, { cit: 'skills/create-issue-tree' })
    rmSync(join(ctx.dir, 'skills', 'create-issue-tree', 'scripts', 'declared-deps-filter.jq'))
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    const r = runFence(ctx, fill(step7Fence(), 'state.jsonl', join(ctx.dir, 'skills/create-issue-tree')))
    assert.equal(r.status, 2, r.stderr)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /declared-deps-filter\.jq/)
    assert.match(r.stderr, /exit=2/)
    assert.deepEqual(ghCalls(ctx), [])
    assert.match(exitRow(2), /同梱の `scripts\/declared-deps-filter\.jq` が無い・読めない・空/)
    const md = readSkillDoc(SKILL_MD)
    const at = md.indexOf('### Step 7:')
    assert.equal(md.slice(at, md.indexOf('\n## ', at)).split('\n').filter((l) => l.startsWith('| 4 | ')).length, 0, 'Step 7 の終了コード表に exit 4 の行が残っている')
  } finally { cleanup(ctx) }
})

// ---- 応答の欄の型（欠落・null・false を既定値で埋めて数えない） ----

// 数え方に効く欄（ラベル・state・番号・題名・本文・ツリー外の前提の state）の形が崩れた応答は、既定値で埋めて数えずに
// exit 3 で止める。崩すのは偽 gh の応答だけ（raw・rawOmit。sub_issues の要素と issues/<n> の両方に効く）で、
// 本文は issues/<n> の --jq の経路（同梱のフィルタの前の検査）を、ラベル・state 等は sub_issues の要素を通る。
// 期待する stderr は形の検査の文言で、取得の失敗（「取得できません」）と区別する
const SUB_SHAPE = /sub-issue の要素の形が想定外/
const BODY_SHAPE = /issue の本文の形が想定外/
for (const [name, n, raw, rawOmit, want] of [
  ['labels が無い', 202, {}, ['labels'], SUB_SHAPE],
  ['labels が null', 202, { labels: null }, [], SUB_SHAPE],
  ['labels が false', 202, { labels: false }, [], SUB_SHAPE],
  ['labels が配列でない（オブジェクト）', 202, { labels: { name: 'owner:human' } }, [], SUB_SHAPE],
  ['labels の要素がオブジェクトでない（文字列）', 202, { labels: ['owner:human'] }, [], SUB_SHAPE],
  ['labels の要素の name が数値', 202, { labels: [{ name: 5 }] }, [], SUB_SHAPE],
  ['labels の要素の name が無い', 202, { labels: [{ id: 1 }] }, [], SUB_SHAPE],
  ['state が無い', 202, {}, ['state'], SUB_SHAPE],
  ['state が想定外の値', 202, { state: 'OPEN' }, [], SUB_SHAPE],
  ['number が無い', 203, {}, ['number'], SUB_SHAPE],
  ['title が null', 202, { title: null }, [], SUB_SHAPE],
  ['本文（body）が無い', 203, {}, ['body'], BODY_SHAPE],
  ['本文が false', 203, { body: false }, [], BODY_SHAPE],
  ['本文が数値', 203, { body: 5 }, [], BODY_SHAPE],
  ['本文が配列', 203, { body: [] }, [], BODY_SHAPE],
]) {
  test(`(A) 応答の${name}と、既定値で埋めて数えずに exit 3 で止まり、行を出さない`, () => {
    const db = THREE_STAGE()
    db.issues[n] = { ...db.issues[n], raw, rawOmit }
    const ctx = setup(db)
    try {
      const r = run(ctx)
      assert.equal(r.status, 3, r.stderr)
      assert.equal(r.stdout, '', '止まったのに出力した')
      assert.match(r.stderr, want)
      assert.doesNotMatch(r.stderr, /取得できません/, '形の検査ではなく取得の失敗で止まった')
    } finally { cleanup(ctx) }
  })
}

for (const [name, raw, rawOmit] of [
  ['state が無い', {}, ['state']],
  ['state が null', { state: null }, []],
]) {
  test(`(A2) ツリー外の前提の応答の${name}と、前提なしとして続けずに exit 3 で止まる`, () => {
    const db = treeDb([issue(461, { title: 'chore: 人', labels: ['owner:human'], body: needs(499) })], { extra: [issue(499)] })
    db.issues[499] = { ...db.issues[499], raw, rawOmit }
    const ctx = setup(db)
    try {
      const r = run(ctx)
      assert.equal(r.status, 3, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, new RegExp(`ツリー外の前提 ${ref(499)} の応答が想定の形ではありません`))
    } finally { cleanup(ctx) }
  })
}

// 既定値と違う値へ上書きし、上書きが効いたこと（期待の行が THREE_BRIEF から変わること）まで確かめる。205 の labels を空に
// すると人手から外れ、203・206 の本文を null・空にすると前提が消えて、その前の人手の後続 issue 数が減る
for (const [name, n, raw, rows, humans] of [
  ['空の labels（人手のラベルを外す）', 205, { labels: [] }, [[202, 2, [201]]], 1],
  ['null の本文（前提を書いた本文を消す）', 203, { body: null }, [[205, 1, []], [202, 0, [201]]], 2],
  ['空文字列の本文（前提を書いた本文を消す）', 206, { body: '' }, [[205, 0, []], [202, 2, [201]]], 2],
]) {
  test(`(A3) ${name}は正当な値として受け入れて数える（GitHub は空の本文を null で返す）`, () => {
    const db = THREE_STAGE()
    db.issues[n] = { ...db.issues[n], raw }
    const ctx = setup(db)
    try {
      const r = run(ctx)
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(brief(r.rows), rows)
      assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=${humans} ${LAST_REPO}`)
    } finally { cleanup(ctx) }
  })
}

// ---- 環境やシェルの状態に左右されない ----

// Step 7 のフェンスは相対パスでスクリプトを起動する。CDPATH があると cd が CDPATH の候補を選び、移り先を stdout へ書くので、
// SCRIPT_DIR に余計な行が入って tree-lib.sh を読めなくなる（修正前は exit 2）。別の場所に同じ相対パスの囮を置き、
// そちらの tree-lib.sh・フィルタも使わないことを確かめる
for (const bash of BASHES) {
  for (const variant of ['dot', 'elsewhere']) {
    test(`(B) CDPATH（${variant === 'dot' ? 'CDPATH=.' : '同じ相対パスを持つ別の場所'}）があっても、相対パスで起動したスクリプトの実体側で数える [${bash}]`, () => {
      const ctx = setup(THREE_STAGE())
      try {
        layout(ctx, { cit: 'skills/create-issue-tree' })
        let cdpath = '.'
        const marks = []
        if (variant === 'elsewhere') {
          const other = join(ctx.dir, 'other')
          const od = join(other, 'skills', 'create-issue-tree', 'scripts')
          mkdirSync(od, { recursive: true })
          const mark = join(ctx.dir, 'mark-cdpath')
          marks.push(mark)
          writeFileSync(join(od, 'tree-lib.sh'), `printf x > '${mark}'\nsource '${join(SCRIPTS, 'tree-lib.sh')}'\n`)
          writeFileSync(join(od, 'declared-deps-filter.jq'), '{number: .number, deps: [], sig: 0}\n')
          cdpath = other
        }
        const r = run(ctx, { script: 'skills/create-issue-tree/scripts/human-blockers.sh', cwd: ctx.dir, bash, extraEnv: { CDPATH: cdpath } })
        assert.equal(r.status, 0, r.stderr)
        assert.deepEqual(brief(r.rows), THREE_BRIEF)
        assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
        for (const m of marks) assert.ok(!existsSync(m), 'CDPATH の先の tree-lib.sh を読んだ')
        const used = filterArgs(ctx)
        assert.equal(used.length, 7)
        for (const j of used) assert.equal(j, bundledJq(), 'CDPATH の先のフィルタを --jq に渡した')
      } finally { cleanup(ctx) }
    })
  }
}

// フェンスは絶対パスの SKILL_DIR から起動するので、CDPATH の回帰（スクリプト側の unset CDPATH）は
// 同梱スクリプトを相対パスで直接起動して確かめる。フェンスと同じ引数（--root・--repo）で動かす
test('(B2) CDPATH=. の環境でも、同梱スクリプトを相対パスで直接起動して数える', () => {
  const ctx = setup(THREE_STAGE())
  try {
    layout(ctx, { cit: 'skills/create-issue-tree' })
    const r = run(ctx, {
      script: 'skills/create-issue-tree/scripts/human-blockers.sh',
      cwd: ctx.dir,
      args: ['--root', String(ROOT), '--repo', 'github.com/o/r'],
      extraEnv: { CDPATH: '.' },
    })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(brief(r.rows), THREE_BRIEF)
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
  } finally { cleanup(ctx) }
})

// 人手 issue の行は grep ではなく jq で数える。GREP_OPTIONS を読む grep（macOS の BSD grep）では -v で数が変わっていた
// （修正前は exit 3。GREP_OPTIONS を読まない grep の環境では修正前も通る）
test('(B3) GREP_OPTIONS があっても人手 issue の数は変わらない', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const r = run(ctx, { extraEnv: { GREP_OPTIONS: '-v' } })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(brief(r.rows), THREE_BRIEF)
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
  } finally { cleanup(ctx) }
})

// 人手 issue の行・応答の検査は grep に頼らない（Linux の GNU grep は GREP_OPTIONS を読まないので、上の (B3) は修正前も通る。
// 静的に確かめる）。tree-lib.sh は list_subs の本体だけを見る（コメント行は除く）
test('(B4) human-blockers.sh と tree-lib.sh の list_subs は grep を使わない（コメント行を除いた本体）', () => {
  const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  assert.doesNotMatch(code(readFileSync(SCRIPT, 'utf8')), /\bgrep\b/)
  const lib = readFileSync(join(SCRIPTS, 'tree-lib.sh'), 'utf8')
  const m = /^list_subs\(\) \{\n[\s\S]*?^\}$/m.exec(lib)
  assert.ok(m, 'tree-lib.sh に list_subs の定義が見つからない')
  assert.doesNotMatch(code(m[0]), /\bgrep\b/)
})

// PATH の jq は HOME の ~/.jq を自動で読み込み、組み込みの関数を差し替える。ラベルの判定と list_subs の repository_url の比較は
// ascii_downcase を使うので、差し替えられると人手の数が変わる。別リポジトリの人手 sub-issue を足し、list_subs の比較が
// 差し替えられたら（両辺が同じ文字列になって）その要素が残ることで分かるようにする（偽 gh の --jq の jq も同じ HOME を読むが、
// 同梱のフィルタは ascii_downcase を使わないので、差し替えるのはこの関数だけにする）
test('(D) HOME に ascii_downcase を差し替える ~/.jq があっても、人手の数と別リポジトリの除外は変わらない', () => {
  const db = THREE_STAGE()
  db.foreignSubs = { [PHASE]: [{ number: 207, title: 'chore: 別リポジトリの人', state: 'open', labels: ['owner:human'], slug: 'x/y' }] }
  const ctx = setup(db)
  try {
    writeFileSync(join(ctx.dir, 'home', '.jq'), 'def ascii_downcase: "HIJACK";\n')
    // 差し替えが PATH の jq に効くこと（効かなければ、この件は ~/.jq を確かめていない）
    const probe = spawnSync('jq', ['-n', '-r', '"A" | ascii_downcase'], { encoding: 'utf8', env: env(ctx) })
    assert.equal(probe.stdout.trim(), 'HIJACK', '~/.jq が PATH の jq に読み込まれていない')
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(brief(r.rows), THREE_BRIEF)
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
  } finally { cleanup(ctx) }
})

// gh の出力の形を変える環境変数（色・TTY の強制、デバッグ出力）は gh へ渡さず、NO_COLOR=1 で呼ぶ。偽 gh が FAKE_ENV_LOG に
// 受け取った値を記録する。あわせて SHELLOPTS の xtrace（呼び出し元から持ち込んだトレース）を止め、本文を stderr へ出さない
const GH_ENV_KEYS = ['GH_FORCE_TTY', 'CLICOLOR_FORCE', 'GH_DEBUG', 'DEBUG', 'NO_COLOR']
for (const bash of BASHES) {
  test(`(E) GH_FORCE_TTY・CLICOLOR_FORCE・GH_DEBUG・DEBUG を gh へ渡さず NO_COLOR=1 で呼び、xtrace で本文を出さない [${bash}]`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const envLog = join(ctx.dir, 'gh-env.log')
      const r = run(ctx, { bash, extraEnv: { GH_FORCE_TTY: '1', CLICOLOR_FORCE: '1', GH_DEBUG: 'api', DEBUG: '1', NO_COLOR: '', SHELLOPTS: 'xtrace', FAKE_ENV_LOG: envLog } })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(brief(r.rows), THREE_BRIEF)
      assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
      const seen = readFileSync(envLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      assert.ok(seen.length > 0 && seen.length === allCalls(ctx).length, '偽 gh の呼び出しごとに環境が記録されていない')
      const want = Object.fromEntries(GH_ENV_KEYS.map((k) => [k, k === 'NO_COLOR' ? '1' : null]))
      for (const s of seen) assert.deepEqual(s, want)
      assert.doesNotMatch(r.stderr, /本文。|Depends on/, 'xtrace で本文を stderr へ出した')
    } finally { cleanup(ctx) }
  })
}

// 呼び出し元から export された関数（BASH_FUNC_<名前>%%）は、同名のコマンドより先に呼ばれる。スクリプトが使う名前の関数を
// 冒頭で消すので、印を書く関数を持ち込んでも呼ばれず、数も変わらない。関数が bash に取り込まれることは probe で確かめる。
// readlink はスクリプトが symlink のときだけ使うので、どの件もファイルの symlink から起動する
const HIJACKED = ['gh', 'jq', 'cat', 'dirname', 'readlink', 'pwd', 'cd', 'command']
for (const bash of BASHES) {
  for (const name of HIJACKED) {
    test(`(F) export された ${name} の関数は呼ばれず、数は変わらない [${bash}]`, () => {
      const ctx = setup(THREE_STAGE())
      try {
        const mark = join(ctx.dir, `mark-fn-${name}`)
        const fn = { [`BASH_FUNC_${name}%%`]: `() { printf x > '${mark}'; builtin command ${name} "$@"; }` }
        const probe = spawnSync(bash, ['-c', `declare -F ${name} >/dev/null`], { env: { ...env(ctx), ...fn } })
        assert.equal(probe.status, 0, `export した ${name} の関数が bash に取り込まれていない`)
        const link = join(ctx.dir, 'hb-link.sh')
        symlinkSync(SCRIPT, link)
        const r = run(ctx, { bash, script: link, scriptEnv: fn })
        assert.equal(r.status, 0, r.stderr)
        assert.deepEqual(brief(r.rows), THREE_BRIEF)
        assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
        assert.ok(!existsSync(mark), `export された ${name} の関数を呼んだ`)
      } finally { cleanup(ctx) }
    })
  }
}

// Step 7 のフェンスは human-blockers.sh を BASH_ENV なしの bash で起動する（BASH_ENV は非対話の bash が起動時に読み込む）。
// 外側のシェル（ここでは bash -c）も BASH_ENV を読むので、読み込んだ側の $0 を記録し、スクリプトの起動で読まれないことを見る
test('(G) Step 7 のフェンスは BASH_ENV を外して human-blockers.sh を起動する', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const skillDir = makeSkillDir(join(ctx.dir, 'trusted'), { 'human-blockers.sh': STUB(0) })
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    const seen = join(ctx.dir, 'bash-env.log')
    const rc = join(ctx.dir, 'bash-env.sh')
    writeFileSync(rc, `printf '%s\\n' "$0" >> '${seen}'\n`)
    const r = runFence(ctx, fill(step7Fence(), 'state.jsonl', skillDir), { extraEnv: { BASH_ENV: rc } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, `ARGS --root ${ROOT} --repo github.com/o/r --offset 0 --max-bytes 16000\n`)
    const loaded = readFileSync(seen, 'utf8').split('\n').filter(Boolean)
    assert.ok(loaded.length > 0, '外側のシェルが BASH_ENV を読んでいない（この件は BASH_ENV を確かめていない）')
    assert.ok(!loaded.some((l) => l.endsWith('human-blockers.sh')), `human-blockers.sh の起動で BASH_ENV を読んだ: ${loaded.join(', ')}`)
  } finally { cleanup(ctx) }
})

// エージェントのシェルは zsh のことがある。zsh の status・pipestatus は読み取り専用で、代入するとシェルごと終わる
// （修正前は「read-only variable: status」で exit 1）。Step 7 のフェンスを zsh -f で評価し、実物のスクリプトまで届くことを見る
const ZSH = spawnSync('bash', ['-c', 'command -v zsh'], { encoding: 'utf8' }).stdout.trim()
test('(H) Step 7 のフェンスは zsh で評価しても実物の human-blockers.sh まで届いて数える', { skip: !ZSH && 'zsh が無い' }, () => {
  const ctx = setup(THREE_STAGE())
  try {
    symlinkSync(join(REPO, 'skills'), join(ctx.dir, 'skills'))
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    const e = env(ctx)
    const which = spawnSync(ZSH, ['-f', '-c', 'command -v gh'], { encoding: 'utf8', env: e }).stdout.trim()
    assert.equal(which, join(ctx.bin, 'gh'), `gh が偽 gh を指していない: ${which}`)
    const r = spawnSync(ZSH, ['-f', '-c', fill(step7Fence(), 'state.jsonl')], { cwd: ctx.dir, encoding: 'utf8', env: e })
    assert.doesNotMatch(r.stderr, /read-only variable/)
    assert.equal(r.status, 0, r.stderr)
    const { rows, last } = parse(r.stdout)
    assert.deepEqual(brief(rows), THREE_BRIEF)
    assert.equal(last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
    assert.ok(ghCalls(ctx).length > 0, '偽 gh が呼ばれていない')
  } finally { cleanup(ctx) }
})

// 偽の値を返す jq という名前のシェル関数があっても、Step 7 の抽出は外部 jq の結果を使う（bash と zsh の両方）。
// 裸の jq を呼ぶと関数が先に当たり、repo が不正になって exit 1 で止まるか、偽の値で数える
for (const [label, sh] of [['bash', BASH_IN_PATH], ['zsh', ZSH]]) {
  test(`(H3) ${label}: jq という名前のシェル関数があっても、Step 7 の抽出は外部 jq の結果を使う`, { skip: !sh && 'zsh が無い' }, () => {
    const ctx = setup(THREE_STAGE())
    try {
      symlinkSync(join(REPO, 'skills'), join(ctx.dir, 'skills'))
      writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
      const e = env(ctx)
      const pre = `jq() { echo FAKE_JQ_CALLED >&2; echo 'github.com/fake/fake'; }\n`
      const args = label === 'zsh' ? ['-f', '-c'] : ['-c']
      const r = spawnSync(sh, [...args, pre + fill(step7Fence(), 'state.jsonl')], { cwd: ctx.dir, encoding: 'utf8', env: e })
      assert.doesNotMatch(r.stderr, /FAKE_JQ_CALLED/, '関数の jq が呼ばれた')
      assert.equal(r.status, 0, r.stderr)
      assert.equal(parse(r.stdout).last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
    } finally { cleanup(ctx) }
  })
}

// SKILL.md のどのフェンスも、zsh で読み取り専用・特殊な意味を持つ変数へ代入しない（Step 5・6 のフェンスも zsh で評価され得る）
test('(H2) SKILL.md の bash フェンスは zsh の特殊な変数（status・pipestatus・path・argv 等）へ代入しない', () => {
  const md = readSkillDoc(SKILL_MD)
  const fences = [...md.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.ok(fences.length >= 4, 'bash フェンスが見つからない')
  const SPECIAL = /(^|[\s;(&|])(?:local\s+)?(status|pipestatus|path|argv|options|fpath|cdpath|manpath|mailpath|module_path|psvar|signals|parameters|commands|functions|aliases|history|histchars|prompt|watch|zsh_eval_context)(\[[^\]]*\])?\+?=/m
  for (const f of fences) {
    for (const l of f.split('\n').filter((x) => !/^\s*#/.test(x))) assert.doesNotMatch(l, SPECIAL, `zsh の特殊な変数へ代入している: ${l}`)
  }
})

// exit 3 の行は、ツリー外の前提の state の形も止める理由に挙げ、読めない前提の直す先（人手 issue の本文の ## 前提）と
// implement-issue-tree との違い（向こうは待つ側に倒す）を案内する
test('(I) Step 7 の exit 3 の行は、ツリー外の前提の扱いを書く', () => {
  const row = exitRow(3)
  assert.match(row, /ツリー外の前提の応答で state が open でも closed でもない/)
  assert.match(row, /ツリー外の前提が読めない（削除・番号違いなど）ときは、直す先はその前提を書いた人手 issue の本文の `## 前提`/)
  assert.match(row, /implement-issue-tree は読めない前提を open として待つが、このスクリプトは止める/)
  const sh = readFileSync(SCRIPT, 'utf8')
  assert.match(sh, /^# +implement-issue-tree は state を読めないツリー外の前提を open として待つ側に倒して実行を続けるが、$/m)
})

// ツリー外の前提が PR のとき、issues/<n> は PR も返す（pull_request が付く）。state だけを読むと「ツリー外の open な issue の
// 完了待ち」として表に出てしまうので、PR なら exit 3 で止め、どの人手 issue のどの番号かだけを stderr に示す
for (const state of ['open', 'closed']) {
  test(`(J) ツリー外の前提が ${state} の PR なら、人手 issue と PR の番号だけを示して exit 3 で止まり、行を出さない`, () => {
    const ctx = setup(treeDb([
      issue(901, { title: 'chore: 秘密の題名 A', labels: ['owner:human'], body: needs(990) }),
      issue(902, { title: 'chore: 人 b', labels: ['owner:human'], body: needs(990, 991) }),
      issue(903, { title: 'chore: 人 c', labels: ['owner:human'] }),
    ], { extra: [issue(990, { title: 'feat: 秘密の PR の題名', state, body: '秘密の PR の本文' }), issue(991, { state: 'open' })] }))
    const db = JSON.parse(readFileSync(ctx.dbPath, 'utf8'))
    db.issues[990].pr = true
    writeFileSync(ctx.dbPath, JSON.stringify(db))
    try {
      const r = run(ctx)
      assert.equal(r.status, 3, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /エラー: /)
      assert.match(r.stderr, /#901/)
      assert.match(r.stderr, /#902/)
      assert.match(r.stderr, /#990/)
      assert.doesNotMatch(r.stderr, /#903/, '前提に書いていない人手 issue を挙げた')
      assert.match(r.stderr, /## 前提/)
      assert.doesNotMatch(r.stderr, /秘密/, '題名・本文を出した')
    } finally { cleanup(ctx) }
  })
}

test('(J2) ツリー外の前提が PR でない issue なら従来どおり数える（pull_request の無い応答は PR 扱いにしない）', () => {
  const ctx = setup(treeDb([issue(911, { title: 'chore: 人', labels: ['owner:human'], body: needs(995) })], { extra: [issue(995)] }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 911, title: 'chore: 人', advances: 0, waiting_on: [], waiting_outside: [995] }])
  } finally { cleanup(ctx) }
})

// issues/<n> は要求した番号の応答とは限らない。別リポジトリへ移管された issue は、GitHub が移管先へリダイレクトして移管先の
// 応答を返す（移管先の番号が偶然同じこともある）。ルート自身・ツリー外の前提（state を読む）・ツリー内の本文（依存を読む）の
// どれでも、応答の repository_url と番号を照合し、対象リポジトリの issue と確かめられなければ exit 3 で止める。偽 gh の getRaw・
// getOmit・getRepeat は issues/<n> の GET にだけ効く（sub_issues の要素は変えないので、list_subs の除外で先に落ちずに、この照合まで
// 届く）。getRepeat は --jq の出力を繰り返す・空にする（--jq の前の応答を変えると --jq 自身が先に失敗するため）
const BAD_GET = [
  ['別リポジトリの応答（番号は同じ）', { getRaw: { repository_url: 'https://api.github.com/repos/x/y' } }, /別リポジトリ x\/y の issue/],
  ['別リポジトリの応答（移管で番号も違う）', { getRaw: { repository_url: 'https://api.github.com/repos/x/y', number: 7 } }, /別リポジトリ x\/y の issue/],
  ['番号の違う応答', { getRaw: { number: 7 } }, /応答の番号が違う/],
  ['repository_url の無い応答', { getOmit: ['repository_url'] }, /repository_url が無い・文字列でない/],
  ['repository_url が null の応答', { getRaw: { repository_url: null } }, /repository_url が無い・文字列でない/],
  ['repository_url が API の URL でない応答', { getRaw: { repository_url: 'https://github.com/o/r' } }, /repository_url が API の URL の形式でない/],
  ['repository_url の後ろに余分なパスがある応答', { getRaw: { repository_url: 'https://api.github.com/repos/o/r/x' } }, /repository_url が API の URL の形式でない/],
  ['2 件の値が続く応答', { getRepeat: 2 }, /応答が 1 件のオブジェクトでない/],
  ['空の応答', { getRepeat: 0 }, /応答が 1 件のオブジェクトでない/],
]
for (const bash of BASHES) {
  for (const [name, tweak, want] of BAD_GET) {
    test(`(K) ツリー外の前提の${name}は、対象リポジトリの前提として数えずに exit 3 で止まり、番号を示して行を出さない [${bash}]`, () => {
      const db = treeDb([issue(461, { title: 'chore: 人', labels: ['owner:human'], body: needs(499) })], { extra: [issue(499, { state: 'closed' })] })
      Object.assign(db.issues[499], tweak)
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '', '止まったのに出力した')
        assert.match(r.stderr, new RegExp(`ツリー外の前提 ${ref(499)} の応答を github\\.com/o/r の issue ${ref(499)} と確かめられません`))
        assert.match(r.stderr, want)
        assert.equal(issueReads(ctx, 499), 1)
      } finally { cleanup(ctx) }
    })
    test(`(K2) ツリー内の issue の本文の取得で${name}は、依存なしとして続けずに exit 3 で止まり、番号を示して行を出さない [${bash}]`, () => {
      const db = THREE_STAGE()
      Object.assign(db.issues[203], tweak)
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '', '止まったのに出力した')
        assert.match(r.stderr, new RegExp(`${ref(203)} の応答を github\\.com/o/r の issue ${ref(203)} と確かめられません`))
        assert.match(r.stderr, want)
      } finally { cleanup(ctx) }
    })
    test(`(L) ルート自身の${name}は、sub-issues を辿らずに exit 3 で止まり、ルートの番号を示して行を出さない [${bash}]`, () => {
      const db = THREE_STAGE()
      Object.assign(db.issues[ROOT], tweak)
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '', '止まったのに出力した')
        assert.match(r.stderr, new RegExp(`ルート ${ref(ROOT)} の応答を github\\.com/o/r の issue ${ref(ROOT)} と確かめられません`))
        assert.match(r.stderr, want)
        assert.deepEqual(ghCalls(ctx).map((a) => isRootRead(a)), [true], 'ルートの照合のほかに読んだ')
      } finally { cleanup(ctx) }
    })
  }

  // PR の判定はどの経路も has("pull_request")（欄があれば値が null でも PR として止める側に倒す）
  for (const [name, pr] of [['pull_request の値がある', { url: 'https://api.github.com/repos/o/r/pulls/1' }], ['pull_request が null の', null]]) {
    test(`(K2b) ツリー内の issue の本文の取得で ${name} PR の応答が返れば exit 3 で止まり、行を出さない [${bash}]`, () => {
      const db = THREE_STAGE()
      db.issues[203].getRaw = { pull_request: pr }
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '')
        assert.match(r.stderr, new RegExp(`${ref(203)} の応答を github\\.com/o/r の issue ${ref(203)} と確かめられません（PR である`))
      } finally { cleanup(ctx) }
    })
    test(`(K2c) ツリー外の前提に ${name} PR の応答が返れば exit 3 で止まり、行を出さない [${bash}]`, () => {
      const db = treeDb([issue(461, { title: 'chore: 人', labels: ['owner:human'], body: needs(499) })], { extra: [issue(499)] })
      db.issues[499].getRaw = { pull_request: pr }
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '')
        assert.match(r.stderr, new RegExp(`人手 issue ${ref(461)} の前提 ${ref(499)} は PR です`))
      } finally { cleanup(ctx) }
    })
    test(`(L2) ルート自身に ${name} PR の応答が返れば、sub-issues を辿らずに exit 3 で止まる [${bash}]`, () => {
      const db = THREE_STAGE()
      db.issues[ROOT].getRaw = { pull_request: pr }
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '')
        assert.match(r.stderr, new RegExp(`ルート ${ref(ROOT)} の応答を github\\.com/o/r の issue ${ref(ROOT)} と確かめられません（PR である`))
        assert.deepEqual(ghCalls(ctx).map((a) => isRootRead(a)), [true], 'ルートの照合のほかに読んだ')
      } finally { cleanup(ctx) }
    })
  }

  // ルートの取得の失敗（502・404）も、空のツリーとして続けずに exit 3
  for (const [name, edit] of [['取得の失敗', (db) => { db.fail = { issueGet: [ROOT] } }], ['404（存在しない番号）', (db) => { delete db.issues[ROOT] }]]) {
    test(`(L3) ルート自身の${name}は、sub-issues を辿らずに exit 3 で止まり、ルートの番号を示す [${bash}]`, () => {
      const db = THREE_STAGE()
      edit(db)
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '')
        assert.match(r.stderr, new RegExp(`ルート ${ref(ROOT)} を取得できません`))
        assert.deepEqual(ghCalls(ctx).map((a) => isRootRead(a)), [true], 'ルートの照合のほかに読んだ')
      } finally { cleanup(ctx) }
    })
  }

  // リポジトリの改名・ルートの移管で、sub_issues の読み取りがリダイレクトされて全要素が別リポジトリになる。ルートの照合が無いと
  // list_subs が全部落として open=0 humans=0 の成功になる（「人手 issue は 0 件」の誤った報告）。ルートの応答も同じリダイレクトで
  // 別リポジトリになるので、ルートの照合で止める。対照として、ルートが対象リポジトリの issue なら同じ sub_issues で 0 件と数える
  for (const redirected of [true, false]) {
    test(`(L4) ルートの sub-issues がすべて別リポジトリの要素のとき、ルートの応答が${redirected ? '別リポジトリなら exit 3 で止まる' : '対象リポジトリなら 0 件と数える'} [${bash}]`, () => {
      const db = treeDb([], {
        foreignSubs: { [ROOT]: [{ number: 150, title: 'feat(phase-1): 基盤', state: 'open', labels: [], slug: 'x/new' }, { number: 151, title: 'chore: 人', state: 'open', labels: ['owner:human'], slug: 'x/new' }] },
      })
      db.links = {}
      if (redirected) db.issues[ROOT].getRaw = { repository_url: 'https://api.github.com/repos/x/new' }
      const ctx = setup(db)
      try {
        const r = run(ctx, { bash })
        if (redirected) {
          assert.equal(r.status, 3, r.stderr)
          assert.equal(r.stdout, '', '止まったのに出力した')
          assert.match(r.stderr, new RegExp(`ルート ${ref(ROOT)} の応答を github\\.com/o/r の issue ${ref(ROOT)} と確かめられません（別リポジトリ x/new の issue`))
          assert.ok(!ghCalls(ctx).some(isSubsRead), 'ルートを確かめる前に sub_issues を読んだ')
        } else {
          assert.equal(r.status, 0, r.stderr)
          assert.deepEqual(r.lines, [`result=ok root=${ROOT} open=0 humans=0 ${LAST_REPO}`])
          assertRootReadFirst(ctx)
        }
      } finally { cleanup(ctx) }
    })
  }

  // 照合は大小を区別せず、GHES の /api/v3 の URL も通す（host は比べない）。ルート・ツリー内の本文・ツリー外の前提の応答を、
  // 大小の違う repository_url に差し替えても従来どおり数える（2b の正常経路を PATH の bash と /bin/bash 3.2 で通す）
  for (const [name, repo, args, url] of [
    ['github.com で owner/repo の大小が違う', undefined, ['--root', String(ROOT), '--repo', 'github.com/o/r'], 'https://api.github.com/repos/O/R'],
    ['GHES（host:port・/api/v3）で全体の大小が違う', { host: 'ghe.example.com:8443', slug: 'org/app' }, ['--root', String(ROOT), '--repo', 'ghe.example.com:8443/org/app'], 'HTTPS://GHE.EXAMPLE.COM:8443/API/V3/REPOS/Org/App'],
  ]) {
    test(`(K3) ${name} repository_url の応答は対象リポジトリの issue として数える [${bash}]`, () => {
      const db = treeDb([
        issue(461, { title: 'chore: 人', labels: ['owner:human'], body: needs(499) }),
        issue(462, { body: needs(461) }),
      ], { extra: [issue(499)], repo })
      for (const n of [ROOT, 461, 462, 499]) db.issues[n].getRaw = { repository_url: url }
      const ctx = setup(db)
      try {
        const r = run(ctx, { args, bash })
        assert.equal(r.status, 0, r.stderr)
        assert.deepEqual(r.rows, [{ number: 461, title: 'chore: 人', advances: 1, waiting_on: [], waiting_outside: [499] }])
        assert.equal(r.last, `result=ok root=${ROOT} open=3 humans=1 repo=${args[3]}`)
        assertRootReadFirst(ctx, repo ? repo.slug : 'o/r')
      } finally { cleanup(ctx) }
    })
  }
}

// 照合の正規表現は tree-lib.sh の list_subs（sub_issues の要素）の写し。両者の形式の検査と owner/repo の比べ方が一致することを
// 字面で確かめる（tree-lib.sh は create-root-body.sh・merge-root-body.sh と共有するので、共通化せずに写しの一致を見る）
test('(K4) human-blockers.sh の照合と tree-lib.sh の list_subs は、repository_url の形式の正規表現と owner/repo の比べ方が同じ', () => {
  const RE = /test\("(\\\\Ahttps\?:[^"]*\\\\z)"; "([a-z]*)"\)/g
  const CMP = /ascii_downcase \| split\("\/"\) \| \.\[-2:\] \| join\("\/"\)\)? (==|!=) \(\$slug \| ascii_downcase\)/g
  const pick = (file) => {
    const t = readFileSync(join(SCRIPTS, file), 'utf8')
    const res = [...t.matchAll(RE)].map((m) => [m[1], m[2]])
    const cmps = [...t.matchAll(CMP)]
    assert.equal(res.length, 1, `${file} の repository_url の正規表現が 1 つでない`)
    assert.equal(cmps.length, 1, `${file} の owner/repo の比べ方が 1 つでない`)
    return res[0]
  }
  const lib = pick('tree-lib.sh')
  const hb = pick('human-blockers.sh')
  assert.deepEqual(hb, lib, 'human-blockers.sh の照合の正規表現が tree-lib.sh の list_subs と違う')
  assert.equal(lib[1], 'i')
  // 字面の一致に加えて、判定も同じであることを PATH の jq で確かめる（同じ URL の組で、同じ真偽になる）
  const urls = ['https://api.github.com/repos/o/r', 'HTTPS://GHE.EXAMPLE.COM:8443/API/V3/REPOS/Org/App', 'https://github.com/o/r',
    'https://api.github.com/repos/o/r/x', 'https://api.github.com/repos/o', 'https://api.github.com/repos/o/r\n', 'x\nhttps://api.github.com/repos/o/r', '']
  const judge = (re) => {
    const r = spawnSync('jq', ['-c', '--arg', 're', re[0].replace(/\\\\/g, '\\'), '--arg', 'f', re[1], 'map(test($re; $f))'], { input: JSON.stringify(urls), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  assert.deepEqual(judge(hb), judge(lib))
  assert.deepEqual(judge(lib), [true, true, false, false, false, false, false, false])
})

// 呼び出し元の関数で、スクリプトが使う組み込みを差し替えられない。印を書く関数を export して起動し、呼ばれないことと数が
// 変わらないことを見る。関数が bash に取り込まれることは probe で確かめる。通る経路を作れる名前だけを対象にする
// （true は以前 list_subs のループ条件だった〔今は while [[ more -eq 1 ]] で使わない。human-blockers.sh の unset -f と合わせた回帰として残す〕・export は冒頭・continue は同じ子が 2 か所にあるツリー・return は sub_issues の取得の失敗）
const HIJACKED_BUILTINS = [
  ['true', () => THREE_STAGE(), 0],
  ['export', () => THREE_STAGE(), 0],
  ['continue', () => { const d = THREE_STAGE(); d.links[202] = [201]; return d }, 0],
  ['return', () => { const d = THREE_STAGE(); d.fail = { subsGet: [PHASE] }; return d }, 3],
]
for (const bash of BASHES) {
  for (const [name, db, want] of HIJACKED_BUILTINS) {
    test(`(F2) export された組み込み ${name} の関数は呼ばれない [${bash}]`, () => {
      const ctx = setup(db())
      try {
        const mark = join(ctx.dir, `mark-bi-${name}`)
        const fn = { [`BASH_FUNC_${name}%%`]: `() { printf x > '${mark}'; builtin ${name} "$@"; }` }
        const probe = spawnSync(bash, ['-c', `declare -F ${name} >/dev/null`], { env: { ...env(ctx), ...fn } })
        assert.equal(probe.status, 0, `export した ${name} の関数が bash に取り込まれていない`)
        const r = run(ctx, { bash, scriptEnv: fn })
        assert.equal(r.status, want, r.stderr)
        assert.ok(!existsSync(mark), `export された ${name} の関数を呼んだ`)
        if (want === 0) assert.match(r.last, /^result=ok root=100 open=\d+ humans=2 /)
      } finally { cleanup(ctx) }
    })
  }
}

// true を非ゼロにする関数があると、tree-lib.sh のループ条件の修正と human-blockers.sh の unset -f の両方を戻した場合に限り、
// list_subs のループが 1 回も回らず、API を呼ばずに空の結果で成功した。どちらか一方が残っていれば起きない
for (const bash of BASHES) {
  test(`(F2b) true を非ゼロにする関数が export されていても、API を読んで正しく数える [${bash}]`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const fn = { 'BASH_FUNC_true%%': '() { return 1; }' }
      const probe = spawnSync(bash, ['-c', 'declare -F true >/dev/null'], { env: { ...env(ctx), ...fn } })
      assert.equal(probe.status, 0, 'export した true の関数が bash に取り込まれていない')
      const r = run(ctx, { bash, scriptEnv: fn })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(brief(r.rows), THREE_BRIEF)
      assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
    } finally { cleanup(ctx) }
  })
}

// tree-lib.sh は create-root-body.sh・merge-root-body.sh などからも読まれる。読み込み側のシェルに true・[・break の関数が
// あっても、list_subs は止まらず全ページを読んで同じ結果を返す（[ は bash 3.2 では関数にできないので skip）
for (const bash of BASHES) {
  for (const [name, body] of [['true', 'return 1'], ['[', 'return 0'], ['break', 'return 0']]) {
    const skip = spawnSync(bash, ['-c', `${name}() { ${body}; }; declare -F '${name}' >/dev/null`]).status !== 0 && `${bash} は ${name} を関数にできない`
    test(`(F3) tree-lib.sh の list_subs は ${name} の関数が定義された環境でも全ページを読む [${bash}]`, { skip }, () => {
      const ctx = setup(treeDb(Array.from({ length: 150 }, (_, i) => issue(1300 + i))))
      try {
        const e = env(ctx)
        const r = spawnSync(bash, ['-c', `${name}() { ${body}; }; source '${join(SCRIPTS, 'tree-lib.sh')}'; out=$(list_subs ${PHASE} github.com o/r) || exit 7; printf '%s' "$out" | jq length`],
          { env: e, encoding: 'utf8', timeout: 20000 })
        assert.equal(r.status, 0, r.stderr)
        assert.equal(r.stdout.trim(), '150')
        assert.equal(ghCalls(ctx).filter((a) => a.some((x) => String(x).startsWith(`repos/o/r/issues/${PHASE}/sub_issues`))).length, 2)
      } finally { cleanup(ctx) }
    })
  }
}

// ---- ページ分割（--max-bytes・--offset）。出力の切り詰めを避けるため、人手 issue の行をバイト数でページに分けて読む（#938） ----

// 人手 issue を n 件（互いに独立）。題名は CELL で文字参照に膨らむ文字（| と [ ]）を含めて長くし、行ごとにバイト数が違うようにする
const manyHumans = (n, widen = 1) => treeDb(Array.from({ length: n }, (_, i) => issue(300 + i, {
  title: `chore: 人が ${'a|b[c]'.repeat(widen * (1 + (i % 5)))} を登録する ${i}`,
  labels: ['owner:human'],
  body: i % 3 === 0 ? needs(300 + ((i + 1) % n)) : '',
})))
const pageArgs = (max, offset) => ['--root', String(ROOT), '--repo', 'github.com/o/r', '--max-bytes', String(max), ...(offset === undefined ? [] : ['--offset', String(offset)])]
const metaOf = (line) => Object.fromEntries(line.split(' ').slice(1).map((kv) => kv.split('=')))
const pageOf = (r) => ({
  rows: r.lines.filter((l) => l.startsWith('{')),
  meta: metaOf(r.lines.find((l) => l.startsWith('result='))),
  sig: (r.lines.find((l) => l.startsWith('sig=')) ?? '').slice(4),
})
const byteSum = (rows) => rows.reduce((a, l) => a + Buffer.byteLength(l, 'utf8') + 1, 0)

// pg1・pg6 はスクリプトを何度も丸ごと動かす（1 回で gh・jq を件数に比例して呼ぶ）。件数は、題名の長さ 5 通り・
// 依存の有無を含み、ページが複数に分かれる最小限に抑える（多いと run() の 1 回の上限 30 秒に近づき、CI の負荷で落ちる。#984）
for (const bash of BASHES) {
  test(`(pg1) --max-bytes のページを next でたどると、各ページは上限以下で、連結すると分割なしの行と順序・件数が一致し、全ページで humans・open・sig が同じ [${bash}]`, () => {
    const ctx = setup(manyHumans(16))
    try {
      const whole = run(ctx, { bash })
      assert.equal(whole.status, 0, whole.stderr)
      assert.equal(whole.rows.length, 16)
      const wholeLines = whole.lines.filter((l) => l.startsWith('{'))
      const MAX = 1024
      const got = []
      const sigs = new Set()
      let offset = 0
      let pages = 0
      for (;;) {
        const r = run(ctx, { bash, args: pageArgs(MAX, offset) })
        assert.equal(r.status, 0, `[${bash}] ${r.stderr}`)
        const { rows, meta, sig } = pageOf(r)
        assert.ok(rows.length >= 1, '行の無いページ')
        assert.ok(byteSum(rows) <= MAX || rows.length === 1, `ページが上限を超えた: ${byteSum(rows)}`)
        assert.equal(meta.humans, '16')
        assert.equal(meta.open, whole.last.match(/open=(\d+)/)[1])
        assert.equal(meta.repo, 'github.com/o/r')
        assert.equal(meta.offset, String(offset))
        assert.equal(meta.shown, String(rows.length))
        assert.match(sig, /^[0-9]+$/)
        sigs.add(sig)
        got.push(...rows)
        pages++
        if (meta.next === 'end') break
        assert.equal(meta.next, String(offset + rows.length))
        offset = Number(meta.next)
        assert.ok(pages < 100, 'ページが終わらない')
      }
      assert.ok(pages >= 3, `ページが分かれていない: ${pages}`)
      assert.deepEqual(got, wholeLines)
      assert.equal(sigs.size, 1, '全ページで sig が同じでない')
      // 1 回で全部入る上限なら 1 ページ（shown=16 next=end）。--offset を省略すると 0
      const one = pageOf(run(ctx, { bash, args: pageArgs(1000000) }))
      assert.equal(one.meta.shown, '16')
      assert.equal(one.meta.next, 'end')
      assert.deepEqual(one.rows, wholeLines)
      assert.equal(one.sig, [...sigs][0])
    } finally { cleanup(ctx) }
  })

  test(`(pg2) 上限が小さくても最低 1 行は出す [${bash}]`, () => {
    const ctx = setup(manyHumans(3))
    try {
      const r = run(ctx, { bash, args: pageArgs(1024) })
      assert.equal(r.status, 0, r.stderr)
      const { rows, meta } = pageOf(r)
      assert.ok(rows.length >= 1)
      assert.equal(meta.shown, String(rows.length))
    } finally { cleanup(ctx) }
  })

  test(`(pg3) --offset が人手 issue 数以上（offset > 0）なら exit 3 で stdout は空。humans=0 の offset 0 は shown=0 next=end で成功する [${bash}]`, () => {
    const ctx = setup(manyHumans(5))
    try {
      for (const off of [5, 6, 999]) {
        const r = run(ctx, { bash, args: pageArgs(2048, off) })
        assert.equal(r.status, 3, r.stderr)
        assert.equal(r.stdout, '')
        assert.match(r.stderr, /offset 0 からやり直/)
      }
      const last = run(ctx, { bash, args: pageArgs(2048, 4) })
      assert.equal(last.status, 0, last.stderr)
      assert.equal(pageOf(last).meta.next, 'end')
    } finally { cleanup(ctx) }
    const ctx0 = setup(treeDb([issue(201, { title: 'feat: 通常' })]))
    try {
      const r = run(ctx0, { bash, args: pageArgs(2048) })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.lines.length, 2)
      assert.equal(r.lines[0], `result=ok root=${ROOT} open=2 humans=0 ${LAST_REPO} offset=0 shown=0 next=end`)
      assert.match(r.lines[1], /^sig=[0-9]+$/)
      assert.equal(run(ctx0, { bash, args: pageArgs(2048, 1) }).status, 3)
    } finally { cleanup(ctx0) }
  })

  test(`(pg4) ページ分割の引数の誤りは exit 1 で、gh を呼ばない [${bash}]`, () => {
    const base = ['--root', String(ROOT), '--repo', 'github.com/o/r']
    const bad = [
      ['--offset だけ', [...base, '--offset', '0']],
      ['--offset が負', [...base, '--max-bytes', '2048', '--offset', '-1']],
      ['--offset が小数', [...base, '--max-bytes', '2048', '--offset', '1.5']],
      ['--offset が先頭 0', [...base, '--max-bytes', '2048', '--offset', '01']],
      ['--offset が文字', [...base, '--max-bytes', '2048', '--offset', 'x']],
      ['--max-bytes が小さすぎる', [...base, '--max-bytes', '1023']],
      ['--max-bytes が大きすぎる', [...base, '--max-bytes', '1000001']],
      ['--max-bytes が文字', [...base, '--max-bytes', '2k']],
      ['--max-bytes が 2 回', [...base, '--max-bytes', '2048', '--max-bytes', '2048']],
      ['--offset が 2 回', [...base, '--max-bytes', '2048', '--offset', '0', '--offset', '0']],
      ['値なし', [...base, '--max-bytes']],
    ]
    for (const [name, args] of bad) {
      const ctx = setup(manyHumans(2))
      try {
        const r = run(ctx, { bash, args })
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        assert.equal(r.stdout, '', name)
        assert.equal(ghCalls(ctx).length, 0, `${name}: gh を呼んだ`)
      } finally { cleanup(ctx) }
    }
  })

  test(`(pg5) ページの取得の間にツリーが変わると、sig か humans が変わる [${bash}]`, () => {
    const db = manyHumans(12)
    const ctx = setup(db)
    try {
      const a = pageOf(run(ctx, { bash, args: pageArgs(2048) }))
      db.issues[300] = { ...db.issues[300], title: 'chore: 別の題名' }
      writeFileSync(ctx.dbPath, JSON.stringify(db))
      const b = pageOf(run(ctx, { bash, args: pageArgs(2048) }))
      assert.notEqual(a.sig, b.sig)
      db.issues[301] = { ...db.issues[301], state: 'closed' }
      writeFileSync(ctx.dbPath, JSON.stringify(db))
      const c = pageOf(run(ctx, { bash, args: pageArgs(2048) }))
      assert.notEqual(b.meta.humans, c.meta.humans)
    } finally { cleanup(ctx) }
  })

  test(`(pg6) Step 7 のフェンスは PAGE_OFFSET を渡して 16000 でページを取り、各回の出力は 24,000 バイト未満。置き忘れ・形式違いは exit 1 でスクリプトを呼ばない [${bash}]`, () => {
    const ctx = setup(manyHumans(40, 8))
    try {
      writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
      const got = []
      let offset = '0'
      let pages = 0
      for (let i = 0; i < 100; i++) {
        pages++
        const r = runFence(ctx, fill(step7Fence(), 'state.jsonl', REAL_SKILL_DIR, offset), { bash })
        assert.equal(r.status, 0, `[${bash}] ${r.stderr}`)
        assert.ok(Buffer.byteLength(r.stdout, 'utf8') < 24000, `出力が 24,000 バイト以上: ${Buffer.byteLength(r.stdout, 'utf8')}`)
        const lines = r.stdout.split('\n').filter(Boolean)
        const meta = metaOf(lines.find((l) => l.startsWith('result=')))
        got.push(...lines.filter((l) => l.startsWith('{')))
        if (meta.next === 'end') break
        offset = meta.next
      }
      assert.equal(got.length, 40)
      assert.ok(pages >= 2, `ページが分かれていない: ${pages}`)
      const skillDir = makeSkillDir(join(ctx.dir, 'trusted'), { 'human-blockers.sh': STUB(0) })
      for (const bad of [null, '', '-1', '01', '1.5', 'x', '1 2', '$(id)']) {
        const r = runFence(ctx, fill(step7Fence(), 'state.jsonl', skillDir, bad), { bash })
        assert.equal(r.status, 1, `PAGE_OFFSET=${bad}: ${r.stderr}`)
        assert.equal(r.stdout, '')
      }
    } finally { cleanup(ctx) }
  })
}

test('(pg-sed) 常に失敗する sed が PATH の先頭にあっても、ページの行は欠けずに全件出る。本体は sed を使わない', () => {
  const ctx = setup(manyHumans(12))
  try {
    writeFileSync(join(ctx.bin, 'sed'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const whole = run(ctx)
    assert.equal(whole.status, 0, whole.stderr)
    const r = run(ctx, { args: pageArgs(1000000) })
    assert.equal(r.status, 0, r.stderr)
    const { rows, meta } = pageOf(r)
    assert.equal(rows.length, 12)
    assert.equal(meta.shown, '12')
    assert.deepEqual(rows, whole.lines.filter((l) => l.startsWith('{')))
  } finally { cleanup(ctx) }
  const body = readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  assert.ok(!/\bsed\b/.test(body), 'sed を使っている')
})

// ---- --rejected（Issue #923: 却下・取りやめで閉じた前提に依存する open な issue） ----

const closedWith = (number, stateReason, extra = {}) => ({ ...issue(number, { state: 'closed', ...extra }), stateReason })
const REJECTED_ARGS = ['--root', String(ROOT), '--repo', 'github.com/o/r', '--rejected']
function rejectedDb() {
  const db = treeDb([
    closedWith(201, 'not_planned', { title: 'chore: 承認' }),
    closedWith(202, 'completed'),
    issue(203, { title: 'feat: 公開', body: needs(201) }),
    issue(204, { title: 'feat: 後続', body: needs(201, 202) }),
    issue(205, { title: 'feat: ツリー外の前提', body: needs(900) }),
    issue(206, { title: 'feat: 解消済みのツリー外', body: needs(901) }),
    closedWith(207, 'duplicate'),
    issue(208, { title: 'feat: 重複で閉じた前提', body: needs(207) }),
  ])
  db.issues['900'] = closedWith(900, 'duplicate')
  db.issues['901'] = closedWith(901, 'completed')
  return db
}

for (const bash of BASHES) {
  test(`(r1) --rejected: not planned・duplicate で閉じた前提（ツリー内外）に依存する open な issue を前提ごとに出し、completed は出さない [${bash}]`, () => {
    const ctx = setup(rejectedDb())
    try {
      const r = run(ctx, { args: REJECTED_ARGS, bash })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(r.rows, [
        { prereq: 201, reason: 'not_planned', dependents: [203, 204] },
        { prereq: 207, reason: 'duplicate', dependents: [208] },
        { prereq: 900, reason: 'duplicate', dependents: [205] },
      ])
      assert.equal(r.last, `result=ok root=${ROOT} rejected=3 ${LAST_REPO}`)
      for (const a of ghCalls(ctx)) assert.equal(a[0], 'api', `api 以外を呼んだ: ${a.join(' ')}`)
    } finally {
      cleanup(ctx)
    }
  })
}

test('(r2) --rejected: 理由が空・completed の closed だけなら 0 件', () => {
  const db = treeDb([closedWith(201, 'completed'), closedWith(202, null), issue(203, { body: needs(201, 202) })])
  const ctx = setup(db)
  try {
    const r = run(ctx, { args: REJECTED_ARGS })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [])
    assert.equal(r.last, `result=ok root=${ROOT} rejected=0 ${LAST_REPO}`)
  } finally {
    cleanup(ctx)
  }
})

test('(r3) --rejected: 自分の祖先（Phase 親）への依存は数えない', () => {
  const db = treeDb([issue(203, { body: needs(PHASE) })])
  db.issues[String(PHASE)] = { ...closedWith(PHASE, 'not_planned', { title: 'feat(phase-1): 基盤' }) }
  const ctx = setup(db)
  try {
    const r = run(ctx, { args: REJECTED_ARGS })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [])
  } finally {
    cleanup(ctx)
  }
})

test('(r3b) --rejected: ルートの祖先への依存は数える（限界。implement-issue-tree は待たないので過剰に出る）', () => {
  const db = treeDb([issue(203, { body: needs(496) })], {
    extra: [closedWith(496, 'not_planned', { title: 'chore: ルートの親' })],
    links: { 496: [ROOT] },
  })
  const ctx = setup(db)
  try {
    const r = run(ctx, { args: REJECTED_ARGS })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ prereq: 496, reason: 'not_planned', dependents: [203] }])
    assert.equal(r.last, `result=ok root=${ROOT} rejected=1 ${LAST_REPO}`)
  } finally {
    cleanup(ctx)
  }
})

test('(r4) --rejected: state_reason の欄が無い応答は解消済みとして数えず exit 3 で止まる', () => {
  const db = rejectedDb()
  db.issues['201'].rawOmit = ['state_reason']
  const ctx = setup(db)
  try {
    const r = run(ctx, { args: REJECTED_ARGS })
    assert.equal(r.status, 3)
    assert.equal(r.stdout, '')
  } finally {
    cleanup(ctx)
  }
})

test('(r6) --rejected: dependents が 101 件ある前提は 2 行に分かれ、rejected（前提の数）と shown・next（行数）は別の数えである', () => {
  const kids = [closedWith(201, 'not_planned')]
  for (let i = 0; i < 101; i++) kids.push(issue(3000 + i, { body: needs(201) }))
  const ctx = setup(treeDb(kids))
  try {
    const r = run(ctx, { args: [...REJECTED_ARGS, '--max-bytes', '1024'] })
    assert.equal(r.status, 0, r.stderr)
    // 前提は 1 件だが行は 2 本: 「前提の数 - shown」は負になる
    assert.match(r.stdout, /result=ok root=\d+ rejected=1 repo=\S+ offset=0 shown=2 next=end\n$/)
    const rows = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    assert.deepEqual(rows.map((x) => x.dependents.length), [100, 1])
    assert.ok(rows.every((x) => x.prereq === 201))
  } finally {
    cleanup(ctx)
  }
})

test('(r5) --rejected --max-bytes はページ分割し（offset・shown・next）、--offset だけは exit 1', () => {
  const ctx = setup(rejectedDb())
  try {
    const r = run(ctx, { args: [...REJECTED_ARGS, '--max-bytes', '1024'] })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /result=ok root=\d+ rejected=3 repo=\S+ offset=0 shown=3 next=end\n$/)
    assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('{')).length, 3, '行が重複・欠落している')
    assert.equal(run(ctx, { args: [...REJECTED_ARGS, '--offset', '0'] }).status, 1)
    assert.equal(run(ctx, { args: [...REJECTED_ARGS, '--max-bytes', '1024', '--offset', '3'] }).status, 3)
  } finally {
    cleanup(ctx)
  }
})

// ---- GraphQL の経路（Issue #1079: 走査は tree_prefetch、本文は issueOrPullRequest の alias のバッチ） ----
// 上の検査は REST の経路（setup が GraphQL を失敗させる）。ここでは db.gql = true で GraphQL を使わせ、REST と同じ出力になること・
// REST の呼び出しが無いこと・失敗は REST へ戻って同じ結果になることを確かめる

const gql = (db) => ({ ...db, gql: true })
const dbOf = (ctx) => JSON.parse(readFileSync(ctx.dbPath, 'utf8'))
// 同じ db で GraphQL の経路と REST の経路を 1 回ずつ流し、stdout がバイト単位で一致することを確かめる。GraphQL 側の ctx と結果を返す
function sameOutput(mkDb, opts = {}) {
  const a = setup(gql(mkDb()))
  const b = setup(mkDb())
  try {
    const ra = run(a, opts)
    const rb = run(b, opts)
    assert.equal(rb.status, 0, rb.stderr)
    assert.equal(ra.status, 0, ra.stderr)
    assert.equal(ra.stdout, rb.stdout, 'GraphQL と REST で stdout が違う')
    assert.ok(ra.stdout.length > 0)
    return { ctx: a, r: ra }
  } catch (e) {
    cleanup(a)
    throw e
  } finally { cleanup(b) }
}

test('(G1) GraphQL の経路: ツリーと依存の読み取りに REST の sub_issues・issues/<n> を使わず、出力は REST と同じ', () => {
  const { ctx, r } = sameOutput(THREE_STAGE)
  try {
    assert.equal(r.stderr, '')
    assert.deepEqual(brief(r.rows), THREE_BRIEF)
    assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2 ${LAST_REPO}`)
    const rest = ghCalls(ctx)
    assert.equal(rest.filter(isSubsRead).length, 0, 'REST の sub_issues を読んだ')
    // REST はルートの照合の 1 回だけ（ツリー内の issue の本文は GraphQL のバッチで読む）
    assert.deepEqual(rest.map((a) => a.find((x) => /^repos\//.test(x))), [`repos/o/r/issues/${ROOT}`])
    const db = dbOf(ctx)
    assert.equal(db.count.prefetchGql, 1)
    assert.equal(db.count.bodyGql, 1)
    assert.deepEqual(db.bodyBatches, [[PHASE, 201, 202, 203, 204, 205, 206]])
    // 本文は stdout・stderr に出ない
    assert.doesNotMatch(r.stdout + r.stderr, /本文。|Depends on/)
  } finally { cleanup(ctx) }
})

test('(G2) GraphQL の経路: ページ分割（--max-bytes。sig を含む全ページ）が REST と同じ', () => {
  const mk = () => treeDb([
    ...Array.from({ length: 6 }, (_, i) => issue(220 + i, { title: `chore: 人の作業 ${i}`, labels: ['owner:human'], body: i % 2 ? needs(201) : '' })),
    issue(201, { title: 'chore: 準備' }),
  ])
  for (const offset of [0, 2, 4]) {
    const { ctx } = sameOutput(mk, { args: ['--root', String(ROOT), '--repo', 'github.com/o/r', '--max-bytes', '1024', '--offset', String(offset)] })
    cleanup(ctx)
  }
})

test('(G3) GraphQL の経路: --rejected（not planned・duplicate・completed・ツリー外の前提）が REST と同じ', () => {
  const { ctx, r } = sameOutput(rejectedDb, { args: REJECTED_ARGS })
  try {
    assert.deepEqual(r.rows.map((x) => [x.prereq, x.reason]), [[201, 'not_planned'], [207, 'duplicate'], [900, 'duplicate']])
    assert.equal(r.stderr, '')
    assert.equal(ghCalls(ctx).filter(isSubsRead).length, 0)
  } finally { cleanup(ctx) }
})

test('(G4) GraphQL の経路: open が 51 件以上なら本文のバッチは 50 件ずつに分かれ、結果は変わらない', () => {
  const mk = () => treeDb([
    issue(201, { title: 'chore: 人', labels: ['owner:human'] }),
    ...Array.from({ length: 120 }, (_, i) => issue(300 + i, { body: i === 0 ? needs(201) : '' })),
  ])
  const { ctx, r } = sameOutput(mk)
  try {
    assert.equal(r.rows[0].advances, 1)
    const db = dbOf(ctx)
    assert.deepEqual(db.bodyBatches.map((b) => b.length), [50, 50, 22])
    assert.equal(db.bodyBatches.flat().length, 122)
  } finally { cleanup(ctx) }
})

test('(G5) GraphQL の経路: 別リポジトリの sub-issue は数えず、その子も辿らない', () => {
  const mk = () => treeDb([
    issue(801, { title: 'chore: 人', labels: ['owner:human'] }),
    issue(802, { body: needs(801) }),
  ], {
    foreignSubs: { [PHASE]: [{ number: 810, title: 'chore: 他リポの人手', state: 'open', labels: ['owner:human'], slug: 'x/y', body: needs(801) }] },
    extra: [issue(810), issue(811, { title: 'chore: ツリー外の人手', labels: ['owner:human'], body: needs(801) })],
    links: { 810: [811] },
  })
  const { ctx, r } = sameOutput(mk)
  try {
    assert.deepEqual(r.rows, [{ number: 801, title: 'chore: 人', advances: 1, waiting_on: [], waiting_outside: [] }])
    assert.equal(dbOf(ctx).count.prefetchGql, 1, 'GraphQL を使っていない')
    assert.ok(!allCalls(ctx).some((a) => a.some((x) => /issues\/(810|811)(\/|$)/.test(x))), '別リポジトリの番号で対象リポジトリを読んだ')
    assert.ok(!dbOf(ctx).bodyBatches.flat().some((n) => n === 810 || n === 811))
  } finally { cleanup(ctx) }
})

for (const mode of ['exit', 'errors', 'shape', 'missingAlias', 'extraAlias', 'wrongNumber', 'foreign']) {
  test(`(G6) 本文のバッチの失敗（${mode}）は警告を 1 行出して REST へ戻り、出力は変わらない`, () => {
    const a = setup(gql({ ...THREE_STAGE(), fail: { bodyBatch: mode } }))
    const b = setup(THREE_STAGE())
    try {
      const ra = run(a)
      const rb = run(b)
      assert.equal(ra.status, 0, ra.stderr)
      assert.equal(ra.stdout, rb.stdout)
      assert.match(ra.stderr, /human-blockers: GraphQL での本文の一括取得に失敗したため REST で読みます（7 件）/)
      assert.equal(ra.stderr.trim().split('\n').length, 1)
      assert.equal(ghCalls(a).filter((c) => /issues\/(150|20[1-6])$/.test(c.find((x) => /^repos\//.test(x)) || '')).length, 7)
      assert.doesNotMatch(ra.stderr, /本文。|Depends on/)
    } finally { cleanup(a); cleanup(b) }
  })
}

for (const mode of ['exit', 'errors', 'shape']) {
  test(`(G7) 先読みの失敗（${mode}）は REST へ戻り、出力は変わらない。本文のバッチは使われる`, () => {
    const a = setup(gql({ ...THREE_STAGE(), fail: { prefetch: mode } }))
    const b = setup(THREE_STAGE())
    try {
      const ra = run(a)
      const rb = run(b)
      assert.equal(ra.status, 0, ra.stderr)
      assert.equal(ra.stdout, rb.stdout)
      assert.match(ra.stderr, /tree_prefetch: GraphQL での先読みに失敗したため REST で読みます/)
      assert.equal(dbOf(a).count.bodyGql, 1)
      assert.ok(ghCalls(a).filter(isSubsRead).length > 0)
    } finally { cleanup(a); cleanup(b) }
  })
}

test('(G8) 本文のバッチは、REST の個別の注入（issues/<n> の取得失敗）が掛かった番号を REST へ戻し、REST と同じく exit 3 で止まる', () => {
  const ctx = setup(gql({ ...THREE_STAGE(), fail: { issueGet: [203] } }))
  try {
    const r = run(ctx)
    assert.equal(r.status, 3)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /#203 の依存を取り出せません/)
  } finally { cleanup(ctx) }
})

test('(G9) GraphQL の経路でも、依存を読む issue が PR なら REST と同じ理由で exit 3 で止まる', () => {
  const mkPr = () => { const d = THREE_STAGE(); d.issues['203'].pr = true; return d }
  const a = setup(gql(mkPr()))
  const b = setup(mkPr())
  try {
    const ra = run(a)
    const rb = run(b)
    assert.equal(rb.status, 3)
    assert.equal(ra.status, 3)
    assert.equal(ra.stdout, '')
    const reason = (s) => s.split('\n').filter((l) => l.startsWith('エラー:'))
    assert.deepEqual(reason(ra.stderr), reason(rb.stderr))
  } finally { cleanup(a); cleanup(b) }
})

test('(G10) 本文のバッチの GraphQL → repository_url の変換は tree-lib.sh の nrm と同じ規則（github.com と GHES の host:port）', () => {
  const hb = readFileSync(SCRIPT, 'utf8')
  const lib = readFileSync(join(SCRIPTS, 'tree-lib.sh'), 'utf8')
  const nodeJq = hb.match(/GQL_NODE_JQ='([^']+)'/)[1]
  const nrmUrl = lib.match(/repository_url: \((if \$h == "github\.com" then .+ end)\),/)[1]
  for (const host of ['github.com', 'ghe.example.com:8443']) {
    const repository = { nameWithOwner: 'o/r', url: `https://${host}/o/r` }
    const fromNode = JSON.parse(spawnSync('jq', ['-c', `${nodeJq} | .repository_url`], { input: JSON.stringify({ number: 7, body: 'x', __typename: 'Issue', repository }), encoding: 'utf8' }).stdout)
    const fromNrm = JSON.parse(spawnSync('jq', ['-c', `.repository.nameWithOwner as $x | (.repository.url | capture("^https?://(?<h>[^/]+)").h) as $h | ${nrmUrl}`], { input: JSON.stringify({ repository }), encoding: 'utf8' }).stdout)
    assert.equal(fromNode, fromNrm)
    assert.equal(fromNode, host === 'github.com' ? 'https://api.github.com/repos/o/r' : `https://${host}/api/v3/repos/o/r`)
  }
})

test('(G11) GraphQL の経路でも GH_FORCE_TTY 等を gh へ渡さず、SHELLOPTS=xtrace でも本文を出さない', () => {
  const ctx = setup(gql(THREE_STAGE()))
  try {
    const envLog = join(ctx.dir, 'gh-env.log')
    const r = run(ctx, { extraEnv: { GH_FORCE_TTY: '1', CLICOLOR_FORCE: '1', GH_DEBUG: 'api', DEBUG: '1', NO_COLOR: '', SHELLOPTS: 'xtrace', FAKE_ENV_LOG: envLog } })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(brief(r.rows), THREE_BRIEF)
    const seen = readFileSync(envLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.equal(seen.length, allCalls(ctx).length)
    const want = Object.fromEntries(GH_ENV_KEYS.map((k) => [k, k === 'NO_COLOR' ? '1' : null]))
    for (const s of seen) assert.deepEqual(s, want)
    assert.ok(gqlCalls(ctx).length >= 2)
    assert.doesNotMatch(r.stderr, /本文。|Depends on/)
  } finally { cleanup(ctx) }
})

test('(G12) GraphQL の呼び出しは読み取りだけ（query のみ・問い合わせに題名・本文・二重引用符が無い）', () => {
  const ctx = setup(gql(THREE_STAGE()))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    for (const a of gqlCalls(ctx)) {
      const q = a[a.indexOf('-f') + 1].replace(/^query=/, '')
      assert.match(q, /^query\(/)
      assert.doesNotMatch(q, /mutation|"|chore:|feat:|本文/)
      assert.ok(!a.includes('--method') && !a.includes('--input'))
    }
  } finally { cleanup(ctx) }
})
