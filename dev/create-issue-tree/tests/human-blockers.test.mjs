// human-blockers.test.mjs — scripts/human-blockers.sh（Step 7 の「依存する後続 issue 数」）の回帰テスト。
//
// Step 7 は人手 issue ごとに、依存する後続 issue の数を文章の手順でエージェントに数えさせていた。数え方を
// スクリプトへ移したので、ここでは偽 gh（lib/fake-gh.cjs）を PATH の先頭に置いてスクリプトを実プロセスとして動かし、
// 出力（JSON Lines と最終行）と偽 gh のログ（全呼び出し）で判定する。依存の抽出は implement-issue-tree の
// declared-deps.sh --print-filter のフィルタそのもの（偽 gh は --jq を PATH の jq に通す）で、期待値の依存は
// 実物のフィルタで確かめてから使う（下の「前提の確認」）。
// 実物の gh と認証に届かないよう、HOME・GH_CONFIG_DIR を一時ディレクトリにし、トークン系の環境変数とシェルの起動ファイル
// （BASH_ENV・ENV）を渡さない。中核のテストは PATH の bash と /bin/bash（macOS 標準の 3.2）の両方で回す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, copyFileSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPTS = join(REPO, 'skills', 'create-issue-tree', 'scripts')
const SCRIPT = join(SCRIPTS, 'human-blockers.sh')
const FAKE_GH = join(HERE, 'lib', 'fake-gh.cjs')
const DECLARED_DEPS = join(REPO, 'skills', 'implement-issue-tree', 'scripts', 'declared-deps.sh')
const SKILL_MD = join(REPO, 'skills', 'create-issue-tree', 'SKILL.md')

const BASH_IN_PATH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
const BASHES = [BASH_IN_PATH, ...(existsSync('/bin/bash') && BASH_IN_PATH !== '/bin/bash' ? ['/bin/bash'] : [])]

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

function setup(db) {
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
const ghCalls = (ctx) => readFileSync(ctx.logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

function env(ctx) {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GH_|GITHUB_)/.test(k) || /TOKEN/.test(k) || ['BASH_ENV', 'ENV', 'ZDOTDIR', 'CDPATH'].includes(k)) continue
    e[k] = v
  }
  return { ...e, PATH: `${ctx.bin}:${process.env.PATH}`, HOME: join(ctx.dir, 'home'), GH_CONFIG_DIR: join(ctx.dir, 'ghconf'), TMPDIR: join(ctx.dir, 'tmp'), FAKE_DB: ctx.dbPath, FAKE_LOG: ctx.logPath }
}

function run(ctx, { args = ['--root', String(ROOT), '--repo', 'github.com/o/r'], bash = BASH_IN_PATH, script = SCRIPT, cwd = ctx.dir } = {}) {
  // 偽 gh を指していることを確かめてから動かす（実物の gh を呼ばない）
  const which = spawnSync('bash', ['-c', 'command -v gh'], { encoding: 'utf8', env: env(ctx) }).stdout.trim()
  assert.equal(which, join(ctx.bin, 'gh'), `gh が偽 gh を指していない: ${which}`)
  const r = spawnSync(bash, [script, ...args], { cwd, encoding: 'utf8', env: env(ctx) })
  const lines = r.stdout.split('\n').filter(Boolean)
  const last = lines[lines.length - 1] ?? ''
  const rows = lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
  return { ...r, lines, last, rows }
}

// ---- 前提の確認（期待値の依存は実物のフィルタで決まる） ----

test('前提: implement-issue-tree のフィルタは ## 前提 の行頭 #N と本文の Depends on #N を拾い、前提節の「関連」の行は拾わない', () => {
  const f = spawnSync('bash', [DECLARED_DEPS, '--print-filter'], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(f.status, 0, f.stderr)
  const deps = (body) => {
    const r = spawnSync('jq', ['-c', f.stdout], { input: JSON.stringify({ number: 7, body }), encoding: 'utf8' })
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
      assert.equal(r.last, `result=ok root=${ROOT} open=7 humans=2`)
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
    assert.equal(r.last, `result=ok root=${ROOT} open=10 humans=1`)
    // ツリー外の issue は読まない
    assert.ok(!ghCalls(ctx).some((a) => a.some((x) => /issues\/(399|398)(\/|$)/.test(x))), 'ツリー外の issue を読んだ')
  } finally { cleanup(ctx) }
})

// issues/<n> の GET の回数（ツリー外の前提を何度読んだか）
const issueReads = (ctx, n) => ghCalls(ctx).filter((a) => a.includes(`repos/o/r/issues/${n}`)).length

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
    assert.deepEqual(r.lines, [`result=ok root=${ROOT} open=2 humans=0`])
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

test('(h) sub_issues は全ページ読む（100 件を超える子の 2 ページ目の人手と後続を数える）', () => {
  const kids = []
  for (let i = 0; i < 104; i++) kids.push(issue(1000 + i))
  kids[101] = issue(1101, { title: 'chore: 2 ページ目の人', labels: ['owner:human'] })
  kids[103] = issue(1103, { body: needs(1101) })
  const ctx = setup(treeDb(kids))
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: 1101, title: 'chore: 2 ページ目の人', advances: 1, waiting_on: [], waiting_outside: [] }])
    assert.ok(ghCalls(ctx).some((a) => a.some((x) => x === `repos/o/r/issues/${PHASE}/sub_issues?per_page=100&page=2`)), '2 ページ目を読んでいない')
  } finally { cleanup(ctx) }
})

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

test('(j) GHES（host:port）でもホストとリポジトリを明示して読む', () => {
  const ctx = setup({ ...THREE_STAGE(), repo: { host: 'ghe.example.com:8443', slug: 'org/app' } })
  try {
    const r = run(ctx, { args: ['--root', String(ROOT), '--repo', 'ghe.example.com:8443/org/app'] })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows.map((x) => x.number), [205, 202])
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
  for (const [name, value] of uses) assert.deepEqual([name, value], ['n', '"${N}"'], `件数で伸び得る値を --argjson に載せている: ${name} ${value}`)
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
    writeFileSync(body, JSON.stringify({ number: H, body: needs(...outs) }))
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
      '  repos/o/r/issues/*) [ "$5" = --jq ] || exit 93; printf \'{"number":%s,"state":"open"}\\n\' "${4##*/}" ;;',
      '  *) exit 94 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 })
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.rows, [{ number: H, title: 'chore: 人', advances: 0, waiting_on: [], waiting_outside: outs }])
    assert.equal(r.last, `result=ok root=${ROOT} open=1 humans=1`)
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

test('(n) 隣に implement-issue-tree の declared-deps.sh が無ければ gh を呼ばずに exit 4', () => {
  const ctx = setup(THREE_STAGE())
  try {
    const sd = join(ctx.dir, 'skills', 'create-issue-tree', 'scripts')
    mkdirSync(sd, { recursive: true })
    for (const f of ['human-blockers.sh', 'tree-lib.sh']) copyFileSync(join(SCRIPTS, f), join(sd, f))
    const r = run(ctx, { script: join(sd, 'human-blockers.sh') })
    assert.equal(r.status, 4, r.stderr)
    assert.match(r.stderr, /declared-deps\.sh/)
    assert.deepEqual(ghCalls(ctx), [])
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
  const md = readFileSync(SKILL_MD, 'utf8')
  const at = md.indexOf('### Step 7:')
  const end = md.indexOf('\n## ', at)
  const fs = [...md.slice(at, end).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.equal(fs.length, 1, 'Step 7 の bash フェンスが 1 つでない')
  return fs[0]
}
// 状態ファイルのパスのプレースホルダを置き換える（他の行は変えない）
const fill = (fence, path) => {
  const re = /^STATE_FILE='<[^'\n]*>'$/m
  assert.match(fence, re)
  return fence.replace(re, `STATE_FILE='${path}'`)
}
const HEADER = JSON.stringify({ repo: 'github.com/o/r', root: ROOT, phase: 1 })
const STUB = (code) => `printf 'ARGS'; printf ' %s' "$@"; printf '\\n'; exit ${code}\n`

// path を渡すと PATH をそれだけにする（jq が無い PATH の再現用。bash は絶対パスで起動する）
function runFence(ctx, script, { path } = {}) {
  const e = { ...env(ctx), ...(path ? { PATH: path } : {}) }
  const which = spawnSync(BASH_IN_PATH, ['-c', 'command -v gh'], { encoding: 'utf8', env: e }).stdout.trim()
  assert.equal(which, join(ctx.bin, 'gh'), `gh が偽 gh を指していない: ${which}`)
  return spawnSync(BASH_IN_PATH, ['-c', script], { cwd: ctx.dir, encoding: 'utf8', env: e })
}
// Step 7 の終了コード表の exit <code> の行（表と実挙動の一致を確かめる）
function exitRow(code) {
  const md = readFileSync(SKILL_MD, 'utf8')
  const at = md.indexOf('### Step 7:')
  const rows = md.slice(at, md.indexOf('\n## ', at)).split('\n').filter((l) => l.startsWith(`| ${code} | `))
  assert.equal(rows.length, 1, `Step 7 の終了コード表に exit ${code} の行が 1 つでない`)
  return rows[0]
}

// 配置のフィクスチャ。create-issue-tree（cit）と implement-issue-tree（iits）の実体を ctx.dir の下に置き、links の
// [リンク, 実体] を相対の symlink にする。iit は lib: false で lib/ を置かない・stub で declared-deps.sh を差し替える
function layout(ctx, { cit, iits = [], links = [] }) {
  const cs = join(ctx.dir, cit, 'scripts')
  mkdirSync(cs, { recursive: true })
  for (const f of ['human-blockers.sh', 'tree-lib.sh']) copyFileSync(join(SCRIPTS, f), join(cs, f))
  for (const { path, lib = true, stub } of iits) {
    const is = join(ctx.dir, path, 'scripts')
    mkdirSync(is, { recursive: true })
    if (stub !== undefined) writeFileSync(join(is, 'declared-deps.sh'), stub)
    else copyFileSync(DECLARED_DEPS, join(is, 'declared-deps.sh'))
    if (!lib) continue
    mkdirSync(join(is, 'lib'))
    for (const f of ['signed-output.sh', 'declared-deps-lib.sh']) copyFileSync(join(dirname(DECLARED_DEPS), 'lib', f), join(is, 'lib', f))
  }
  for (const [link, target] of links) {
    mkdirSync(dirname(join(ctx.dir, link)), { recursive: true })
    symlinkSync(target, join(ctx.dir, link))
  }
}
const parse = (stdout) => {
  const lines = stdout.split('\n').filter(Boolean)
  return { last: lines[lines.length - 1] ?? '', rows: lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)) }
}

for (const layout of ['skills', '.agents/skills', '.claude/skills']) {
  test(`(p) Step 7 のフェンスは ${layout} の human-blockers.sh を状態ファイルの repo・root で呼び、終了コードを伝える`, () => {
    for (const code of [0, 3, 4]) {
      const ctx = setup(THREE_STAGE())
      try {
        const sd = join(ctx.dir, layout, 'create-issue-tree', 'scripts')
        mkdirSync(sd, { recursive: true })
        writeFileSync(join(sd, 'human-blockers.sh'), STUB(code))
        writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n{"key":"x","number":201}\n`)
        const r = runFence(ctx, fill(step7Fence(), 'state.jsonl'))
        assert.equal(r.status, code, r.stderr)
        assert.equal(r.stdout, `ARGS --root ${ROOT} --repo github.com/o/r\n`)
        if (code !== 0) assert.match(r.stderr, new RegExp(`exit=${code}`))
      } finally { cleanup(ctx) }
    }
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
      if (withScript) {
        const sd = join(ctx.dir, 'skills', 'create-issue-tree', 'scripts')
        mkdirSync(sd, { recursive: true })
        writeFileSync(join(sd, 'human-blockers.sh'), STUB(0))
      }
      let fence = step7Fence()
      if (header !== null) {
        writeFileSync(join(ctx.dir, 'state.jsonl'), `${header}\n`)
        fence = fill(fence, 'state.jsonl')
      }
      const r = runFence(ctx, fence)
      assert.equal(r.status, 1, `${name}: ${r.stderr}`)
      assert.doesNotMatch(r.stdout, /ARGS/, name)
    } finally { cleanup(ctx) }
  }
})

test('(r) Step 7 のフェンスは実物の human-blockers.sh（skills/ に implement-issue-tree と並ぶ配置）で数える', () => {
  const ctx = setup(THREE_STAGE())
  try {
    symlinkSync(join(REPO, 'skills'), join(ctx.dir, 'skills'))
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    const r = runFence(ctx, fill(step7Fence(), 'state.jsonl'))
    assert.equal(r.status, 0, r.stderr)
    const lines = r.stdout.split('\n').filter(Boolean)
    assert.deepEqual(lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l).number), [205, 202])
    assert.equal(lines[lines.length - 1], `result=ok root=${ROOT} open=7 humans=2`)
    const calls = ghCalls(ctx)
    assert.ok(calls.length > 0, '偽 gh が呼ばれていない')
    for (const a of calls) {
      assert.equal(a[0], 'api', `api 以外を呼んだ: ${a.join(' ')}`)
      assert.ok(!a.includes('--method') && !a.includes('-X') && !a.includes('-F') && !a.includes('-f'), `書き込みの形: ${a.join(' ')}`)
    }
  } finally { cleanup(ctx) }
})

// ---- 混在配置での declared-deps.sh の探索（このスクリプトの物理パスの兄弟の実体だけ。論理パスの兄弟と作業ディレクトリ側は探さない） ----

// THREE_STAGE の期待（番号・依存する後続 issue 数・ツリー内の前提）。(a) と同じ値
const THREE_BRIEF = [[205, 1, []], [202, 2, [201]]]
const brief = (rows) => rows.map((x) => [x.number, x.advances, x.waiting_on])

// via: fence はリポジトリ根を cwd にした Step 7 のフェンス経由、link は別の cwd から .claude/skills の（symlink を含む）パスで直接起動。
// expect は経路ごとの終了コード。declared-deps.sh は human-blockers.sh の実体のディレクトリ（pwd -P）の兄弟で、その実体も
// 同じ親の下にあるものだけを使う。create-issue-tree と implement-issue-tree の実体が別の配置にある混在配置は、どの経路でも exit 4
for (const [name, spec, expect] of [
  // 物理パスの兄弟（.agents/skills/implement-issue-tree）が無い。論理パスの兄弟（.claude/skills の実ディレクトリ）は探さない
  ['create-issue-tree の実体が .agents/skills にあり .claude/skills がそこへの symlink、implement-issue-tree は .claude/skills の実ディレクトリだけ', {
    cit: '.agents/skills/create-issue-tree',
    iits: [{ path: '.claude/skills/implement-issue-tree' }],
    links: [['.claude/skills/create-issue-tree', '../../.agents/skills/create-issue-tree']],
  }, { fence: 4, link: 4 }],
  // 物理パスの兄弟の場所はあるが symlink で、実体は別の配置（.agents/skills）にある
  ['create-issue-tree が .claude/skills の実ディレクトリで、implement-issue-tree は .agents/skills の実体への symlink', {
    cit: '.claude/skills/create-issue-tree',
    iits: [{ path: '.agents/skills/implement-issue-tree' }],
    links: [['.claude/skills/implement-issue-tree', '../../.agents/skills/implement-issue-tree']],
  }, { fence: 4, link: 4 }],
  // 両方の実体が同じ配置にある（.claude/skills には create-issue-tree の symlink だけ）ので、物理パスの兄弟で見つける
  ['両方の実体が .agents/skills にあり、.claude/skills には create-issue-tree の symlink だけ', {
    cit: '.agents/skills/create-issue-tree',
    iits: [{ path: '.agents/skills/implement-issue-tree' }],
    links: [['.claude/skills/create-issue-tree', '../../.agents/skills/create-issue-tree']],
  }, { fence: 0, link: 0 }],
]) {
  for (const via of ['fence', 'link']) {
    const want = expect[via]
    test(`(s) 混在配置（${name}）では、物理パスの兄弟に実体があれば数え、無ければ未計測の exit 4 [${via}: exit ${want}]`, () => {
      const ctx = setup(THREE_STAGE())
      try {
        layout(ctx, spec)
        let r
        if (via === 'fence') {
          writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
          r = runFence(ctx, fill(step7Fence(), 'state.jsonl'))
        } else {
          const other = join(ctx.dir, 'elsewhere')
          mkdirSync(other)
          r = run(ctx, { script: join(ctx.dir, '.claude', 'skills', 'create-issue-tree', 'scripts', 'human-blockers.sh'), cwd: other })
        }
        assert.equal(r.status, want, r.stderr)
        if (want === 0) {
          const { rows, last } = parse(r.stdout)
          assert.deepEqual(brief(rows), THREE_BRIEF)
          assert.equal(last, `result=ok root=${ROOT} open=7 humans=2`)
        } else {
          assert.equal(r.stdout, '')
          assert.match(r.stderr, /同じ配布元/)
          assert.deepEqual(ghCalls(ctx), [])
        }
      } finally { cleanup(ctx) }
    })
  }
}

test('(v) 作業ディレクトリ（skills/・.agents/skills/・.claude/skills/）にだけある declared-deps.sh は実行せず、gh を呼ばずに exit 4', () => {
  const ctx = setup(THREE_STAGE())
  try {
    // human-blockers.sh は 3 レイアウトの外に置く（兄弟に implement-issue-tree が無い）
    const sd = join(ctx.dir, 'vendor', 'create-issue-tree', 'scripts')
    mkdirSync(sd, { recursive: true })
    for (const f of ['human-blockers.sh', 'tree-lib.sh']) copyFileSync(join(SCRIPTS, f), join(sd, f))
    // 作業ディレクトリ側の declared-deps.sh は、印を書いてから実物へ渡す（実行されれば有効なフィルタを返し、数え終えてしまう）
    const work = join(ctx.dir, 'work')
    const marks = []
    for (const [i, l] of ['skills', '.agents/skills', '.claude/skills'].entries()) {
      const is = join(work, l, 'implement-issue-tree', 'scripts')
      mkdirSync(is, { recursive: true })
      const mark = join(ctx.dir, `mark-${i}`)
      marks.push(mark)
      writeFileSync(join(is, 'declared-deps.sh'), `printf x > '${mark}'\nexec bash '${DECLARED_DEPS}' "$@"\n`)
    }
    const r = run(ctx, { script: join(sd, 'human-blockers.sh'), cwd: work })
    assert.equal(r.status, 4, r.stderr)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /同じ配布元/)
    for (const m of marks) assert.ok(!existsSync(m), `作業ディレクトリの declared-deps.sh を実行した: ${m}`)
    assert.deepEqual(ghCalls(ctx), [])
  } finally { cleanup(ctx) }
})

// 信頼済みの配布元（trusted/skills）の human-blockers.sh を、checkout（ctx.dir）の .claude/skills にあるディレクトリ symlink
// 経由で起動する。論理パスの兄弟（checkout 側の .claude/skills/implement-issue-tree）と物理パスの兄弟（trusted 側）の両方に、
// 印を書いてから実物へ渡す declared-deps.sh を置く（どちらが実行されても有効なフィルタを返し、数え終える）
function trustedViaLink(ctx) {
  const marks = { logical: join(ctx.dir, 'mark-logical'), physical: join(ctx.dir, 'mark-physical') }
  const stub = (mark) => `printf x > '${mark}'\nexec bash '${DECLARED_DEPS}' "$@"\n`
  layout(ctx, {
    cit: 'trusted/skills/create-issue-tree',
    iits: [
      { path: 'trusted/skills/implement-issue-tree', stub: stub(marks.physical) },
      { path: '.claude/skills/implement-issue-tree', stub: stub(marks.logical) },
    ],
    links: [['.claude/skills/create-issue-tree', '../../trusted/skills/create-issue-tree']],
  })
  return marks
}
function runTrusted(ctx, via) {
  if (via === 'fence') {
    writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
    return runFence(ctx, fill(step7Fence(), 'state.jsonl'))
  }
  return run(ctx, { script: join(ctx.dir, '.claude', 'skills', 'create-issue-tree', 'scripts', 'human-blockers.sh'), cwd: ctx.dir })
}

for (const via of ['fence', 'link']) {
  test(`(y) checkout 内のディレクトリ symlink 経由で起動しても、論理パスの兄弟（checkout 側）の declared-deps.sh は実行しない [${via}]`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const marks = trustedViaLink(ctx)
      const r = runTrusted(ctx, via)
      assert.ok(!existsSync(marks.logical), 'checkout 側（論理パスの兄弟）の declared-deps.sh を実行した')
      assert.equal(r.status, 0, r.stderr)
    } finally { cleanup(ctx) }
  })

  test(`(y2) checkout 内のディレクトリ symlink 経由で起動したとき、物理パスの兄弟（信頼済みの配布元）の declared-deps.sh で数える [${via}]`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      const marks = trustedViaLink(ctx)
      const r = runTrusted(ctx, via)
      assert.equal(r.status, 0, r.stderr)
      assert.ok(existsSync(marks.physical), '物理パスの兄弟の declared-deps.sh を実行していない')
      const { rows, last } = parse(r.stdout)
      assert.deepEqual(brief(rows), THREE_BRIEF)
      assert.equal(last, `result=ok root=${ROOT} open=7 humans=2`)
    } finally { cleanup(ctx) }
  })
}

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

for (const [name, spec] of [
  ['implement-issue-tree の lib が欠けている', { cit: 'skills/create-issue-tree', iits: [{ path: 'skills/implement-issue-tree', lib: false }] }],
  ['--print-filter が空を返す', { cit: 'skills/create-issue-tree', iits: [{ path: 'skills/implement-issue-tree', stub: 'exit 0\n' }] }],
  // スクリプトの兄弟が壊れていれば、作業ディレクトリの .claude/skills にある正常なものへ落ちない
  ['兄弟の declared-deps.sh が lib を欠く（作業ディレクトリの別の場所には正常なものがある）', {
    cit: '.agents/skills/create-issue-tree',
    iits: [{ path: '.agents/skills/implement-issue-tree', lib: false }, { path: '.claude/skills/implement-issue-tree' }],
  }],
]) {
  test(`(u) ${name}と、フェンス経由で gh を呼ばずに exit 4 になる（表の exit 4 の行と一致する）`, () => {
    const ctx = setup(THREE_STAGE())
    try {
      layout(ctx, spec)
      writeFileSync(join(ctx.dir, 'state.jsonl'), `${HEADER}\n`)
      const r = runFence(ctx, fill(step7Fence(), 'state.jsonl'))
      assert.equal(r.status, 4, r.stderr)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /--print-filter/)
      assert.deepEqual(ghCalls(ctx), [])
      assert.match(exitRow(4), /`--print-filter` が失敗した・空を返した/)
    } finally { cleanup(ctx) }
  })
}
