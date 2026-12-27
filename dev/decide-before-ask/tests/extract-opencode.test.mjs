// extract-decisions.mjs の OpenCode の DB の読み取り（opencode-db.mjs を含む）の回帰テスト。
// DB はすべて架空のデータ。HOME・置き場・DB はテストごとの一時ディレクトリにする。
// node:sqlite の無い Node でもファイル全体が落ちないよう、静的に import しない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const CLI = join(SCRIPTS, 'extract-decisions.mjs')
const load = (name) => import(pathToFileURL(join(SCRIPTS, 'lib', `${name}.mjs`)).href)
const { mask, FAKE_SECRETS } = await load('mask')
const { extract } = await load('extract')
const { loadSqlite, partEvents, readOpencodeDb } = await load('opencode-db')

const sqlite = loadSqlite()
const skipWithoutSqlite = { skip: !sqlite && 'この Node では node:sqlite を使えない' }
const skipAsRoot = { skip: process.getuid?.() === 0 && 'root は権限を無視する' }
const AT_MS = Date.parse('2000-06-01T00:00:00.000Z')
const AT = new Date(AT_MS).toISOString()
const FAKE_MAIL = ['someone', '@', 'example.invalid'].join('')
const NONE = {
  json: 0, shape: 0, question: 0, answer: 0, timestamp: 0, frontmatter: 0, description: 0,
  noQuestion: 0, asyncQuestion: 0, compressed: 0, sqlite: 0, schema: 0, oversize: 0,
}

const gitEnv = (home) => ({ PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' })

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'extract-opencode-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const db = join(home, '.local', 'share', 'opencode', 'opencode.db')
  const store = join(dir, 'decisions')
  mkdirSync(dirname(db), { recursive: true })
  return { dir, home, db, store }
}

function repo(box, name, url) {
  const cwd = join(box.dir, name)
  mkdirSync(cwd, { recursive: true })
  for (const args of [['init', '-q'], ['config', '--local', 'remote.origin.url', url]]) {
    const r = spawnSync('git', ['-C', cwd, ...args], { env: gitEnv(box.home), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  return cwd
}

const SCHEMA = `
  CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER);
  CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
  CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, data TEXT);
`

/** 架空の DB を WAL モードで作り、書き手を返す。 */
function writer(path, schema = SCHEMA) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new sqlite.DatabaseSync(path)
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; ${schema}`)
  let seq = 0
  const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value))
  const api = {
    session(id, directory = '/nonexistent/sample', created = AT_MS) {
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)').run(id, directory, created)
      return api
    },
    message(session, data, type = 'assistant') {
      const id = `msg_${++seq}`
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(id, session, type, seq, text(data))
      return id
    },
    assistant: (session, ...content) => api.message(session, { content }),
    part(session, data) {
      const message = api.message(session, { content: [] })
      db.prepare('INSERT INTO session_part VALUES (?, ?, 0, ?, NULL, ?)').run(message, session, 'tool', text(data))
      return message
    },
    raw: db,
    close: () => db.close(),
  }
  return api
}

/** DB を作って閉じる。 */
function seed(path, fill, schema) {
  const db = writer(path, schema)
  fill(db)
  db.close()
}

const option = (label, description = `${label} の説明`) => ({ label, description })
const question = (text, over = {}) => ({
  question: text, header: '進め方', options: [option('進める'), option('止める')], ...over,
})
const tool = (id, pairs, { status = 'completed', created = AT_MS, completed = AT_MS } = {}) => ({
  type: 'tool', id, name: 'question', time: { created, completed },
  state: {
    status, input: { questions: pairs.map(([q]) => q) }, metadata: { answers: pairs.map(([, a]) => a) },
  },
})
const simple = (id, over) => tool(id, [[question('架空の質問'), ['進める']]], over)

function run(box, args = [], env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    env: { ...gitEnv(box.home), DECIDE_BEFORE_ASK_HOME: box.store, ...env }, encoding: 'utf8', cwd: box.dir,
  })
}

function output(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.equal(r.stderr, '')
  return withoutReport(r.stdout, 'extract')
}

const storeText = (box, name = 'candidates.jsonl') => readFileSync(join(box.store, name), 'utf8')
const rows = (box) => storeText(box).split('\n').filter(Boolean).map((line) => JSON.parse(line))
const mode = (path) => statSync(path).mode & 0o777

function snapshot(paths) {
  return paths.map((path) => {
    const info = statSync(path, { bigint: true })
    return [path, info.size, info.mtimeNs, createHash('sha256').update(readFileSync(path)).digest('hex')]
  })
}

test('session_message と session_part の回答がどちらも候補になる', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const cwd = repo(box, 'app', 'git@github.com:example-org/sample-app.git')
  const q = question('CI が成功したらマージするか', {
    header: 'マージ', options: [option('squash でマージする'), option('待つ')],
  })
  seed(box.db, (db) => {
    db.session('ses_1', cwd)
    db.assistant('ses_1', { type: 'text', text: '架空の本文' }, tool('call_1', [[q, ['squash でマージする']]]))
    db.part('ses_1', simple('call_2'))
  })

  assert.deepEqual(output(run(box)), {
    files: { read: 1, skipped: 0, remaining: 0, unreadable: 0 },
    candidates: { added: 2, duplicate: 0, sessionOnly: 0, withheld: 0, unknownScope: 0, uncategorized: 1 },
    unknown: NONE,
  })
  const first = rows(box).find((r) => r.category === 'merge')
  assert.match(first.id, /^q-[0-9a-f]{24}$/)
  assert.deepEqual({ ...first, id: null }, {
    id: null, category: 'merge', header: 'マージ', decision: 'マージ: squash でマージする', truncated: false, withheld: null,
    scope: 'repo:example-org/sample-app', source: 'question-answer', decidedAt: AT, expiresAt: null,
    status: 'candidate', sessionOnly: false,
    evidence: { project: null, sessionId: 'ses_1', file: null, line: null }, question: 'CI が成功したらマージするか', questionWithheld: null, hasNote: false, note: null, noteWithheld: null, descriptions: ['squash でマージする: squash でマージする の説明'], descriptionsWithheld: null,
  })
})

test('両方の表と fork の複製は 1 件。呼び出し id が同じでも作成日時が違えば別の候補', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const [origin, forked] = ['origin', 'forked'].map((name) => repo(box, name, `git@github.com:example-org/${name}.git`))
  seed(box.db, (db) => {
    db.session('ses_b_fork', forked, AT_MS + 1).session('ses_a', origin, AT_MS)
    // fork の複製は message 側、元は part 側にあっても、元の作業場所を使う。
    db.assistant('ses_b_fork', simple('call_1'))
    db.part('ses_a', simple('call_1'))
    db.assistant('ses_a', simple('call_1'))
    db.assistant('ses_a', simple('call_1', { created: AT_MS + 5 }))
  })
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.candidates.duplicate], [2, 2])
  assert.deepEqual(rows(box).map((r) => r.scope), ['repo:example-org/origin', 'repo:example-org/origin'])
})

test('単一・複数選択・自由記述・未回答', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const multi = (text, header) => question(text, { header, multiple: true, options: [option('A'), option('B')] })
  seed(box.db, (db) => {
    db.session('ses_1').assistant('ses_1', tool('call_1', [
      [question('q1', { header: 'h1' }), ['進める']],
      [multi('q2', 'h2'), ['A', 'B']],
      [multi('q3', 'h3'), ['A, B']],
      [question('q4', { header: 'h4' }), ['架空の自由記述']],
      [question('q5', { header: 'h5' }), []],
    ]))
  })
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.candidates.withheld], [4, 2])
  assert.deepEqual(out.unknown, NONE)
  assert.deepEqual(rows(box).map((r) => [r.header, r.decision, r.withheld]), [
    ['h1', 'h1: 進める', null],
    ['h2', 'h2: A, B', null],
    ['h3', null, 'freeform'],
    ['h4', null, 'freeform'],
  ])
  assert.doesNotMatch(storeText(box), /架空の(?:説明|メモ|自由記述|本文)/)
})

test('error・running・streaming は候補にも unknown にも数えない', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  seed(box.db, (db) => {
    db.session('ses_1')
    for (const status of ['error', 'running', 'streaming']) {
      db.assistant('ses_1', simple(`call_${status}`, { status }))
      // 書きかけの入力は読まない。
      db.part('ses_1', { type: 'tool', id: 'call_x', name: 'question', state: { status, input: '{"quest' } })
    }
  })
  const out = output(run(box))
  assert.equal(out.candidates.added, 0)
  assert.deepEqual(out.unknown, NONE)
})

test('不正な形は候補にせず、理由ごとに数える', skipWithoutSqlite, (t) => {
  const q = question('q1')
  const base = simple('call_1')
  const withState = (state) => ({ ...base, state: { ...base.state, ...state } })
  const assistant = (part) => (db) => db.assistant('ses_1', part)
  const cases = [
    ['json', (db) => db.message('ses_1', '{"content":[{"name":"question"')],
    ['json', (db) => db.part('ses_1', '{"name":"question"')],
    ['shape', (db) => db.message('ses_1', { content: 'question' })],
    ['shape', (db) => db.part('ses_1', ['question'])],
    ['shape', assistant(withState({ status: 'question' }))],
    ['question', assistant({ ...base, id: '' })],
    ['question', assistant(withState({ input: { questions: [] } }))],
    ['question', assistant(withState({ input: { questions: [{ options: [] }] } }))],
    ['question', assistant(tool('call_1', [[q, ['進める']], [q, ['止める']]]))],
    ['question', assistant(tool('call_1', [[{ question: 'options なし' }, ['進める']]]))],
    ['answer', assistant(withState({ metadata: {} }))],
    ['answer', assistant(withState({ metadata: { answers: [['進める'], []] } }))],
    ['answer', assistant(withState({ metadata: { answers: ['進める'] } }))],
    ['answer', assistant(withState({ metadata: { answers: [[1]] } }))],
    ['answer', assistant(withState({ metadata: { answers: [['進める', '止める']] } }))],
    ['timestamp', assistant(simple('call_1', { completed: 'x' }))],
    ['timestamp', assistant(simple('call_1', { completed: 9e15 }))],
    ['timestamp', assistant(simple('call_1', { created: 1.5 }))],
  ]
  for (const [index, [reason, fill]] of cases.entries()) {
    const box = sandbox(t)
    seed(box.db, (db) => fill(db.session('ses_1')))
    const out = output(run(box))
    assert.equal(out.candidates.added, 0, `case ${index}`)
    assert.deepEqual(out.unknown, { ...NONE, [reason]: 1 }, `case ${index}`)
  }
})

test('回答の変換は質問でない部品を無視し、プロトタイプのキーを汚さない', () => {
  assert.deepEqual(partEvents({ type: 'text', text: 'question' }), [])
  assert.deepEqual(partEvents({ type: 'tool', name: 'shell' }), [])
  const [event] = partEvents(tool('call_1', [[question('__proto__'), ['進める']]]))
  assert.equal(Object.getPrototypeOf(event.result.values), Object.prototype)
  assert.equal(Object.getOwnPropertyDescriptor(event.result.values, '__proto__').value, '進める')
})

test('2 要素以上の回答に label でないものがあれば、連結が label と一致しても freeform', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const q = question('q1', { header: 'h1', multiple: true, options: [option('A'), option('A, Z')] })
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', tool('call_1', [[q, ['A', 'Z']]])))
  const out = output(run(box))
  assert.deepEqual(out.unknown, NONE)
  assert.deepEqual(rows(box).map((r) => [r.decision, r.withheld]), [[null, 'freeform']])
})

test('検証済みの回答配列は、連結した文が 2 通りに分かれる選択肢でも分け直さない', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const options = [option('A'), option('B'), option('A, B')]
  const q = (text, header) => question(text, { header, multiple: true, options })
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', tool('call_1', [
    [q('q1', 'h1'), ['A', 'B']],
    [q('q2', 'h2'), ['A, B']],
    [q('q3', 'h3'), ['A', 'A']],
  ])))
  const out = output(run(box))
  assert.deepEqual(out.unknown, NONE)
  assert.deepEqual(rows(box).map((r) => [r.header, r.decision, r.withheld]), [
    ['h1', 'h1: A, B', null],
    ['h2', 'h2: A, B', null],
    ['h3', null, 'freeform'],
  ])
})

test('DB を URL で開けない node:sqlite は使わない', (t) => {
  class PathOnly {
    constructor(path) {
      if (typeof path !== 'string') throw new TypeError('ERR_INVALID_ARG_TYPE')
    }
  }
  t.mock.method(process, 'getBuiltinModule', () => ({ DatabaseSync: PathOnly }))
  assert.equal(loadSqlite(), undefined)
})

test('session_part の無い DB は session_message だけを読む', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  seed(box.db, (db) => {
    db.session('ses_1').assistant('ses_1', simple('call_1'))
  }, SCHEMA.replace(/CREATE TABLE session_part.*;/, ''))
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.unknown.schema], [1, 0])
})

test('形式の合わない DB は schema に数え、state.json に記録せず上限の枠も使わない', skipWithoutSqlite, async (t) => {
  const box = sandbox(t)
  const v1 = join(box.dir, 'v1.db')
  seed(v1, () => {}, 'CREATE TABLE session (id); CREATE TABLE message (id); CREATE TABLE part (id);')
  const noColumn = join(box.dir, 'column.db')
  seed(noColumn, () => {}, SCHEMA.replace('directory TEXT, ', ''))
  const noPartColumn = join(box.dir, 'part.db')
  seed(noPartColumn, () => {}, SCHEMA.replace('ordinal INTEGER, ', ''))
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', simple('call_1')))

  const opencodeDbs = [v1, noColumn, noPartColumn, box.db]
  const out = await extract({ roots: [], opencodeDbs, home: box.store, mask, limit: 1 })
  assert.deepEqual(out.files, { read: 1, skipped: 0, remaining: 0, unreadable: 0 })
  assert.deepEqual(out.unknown, { ...NONE, schema: 3 })
  assert.equal(Object.keys(JSON.parse(storeText(box, 'state.json')).files).length, 1)
})

test('WAL の無い DB を読んでも、ディレクトリとファイルが変わらない', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', simple('call_1')))
  const dir = dirname(box.db)
  assert.deepEqual(readdirSync(dir), ['opencode.db'])
  const before = snapshot([box.db])
  assert.equal(output(run(box)).candidates.added, 1)
  assert.deepEqual(readdirSync(dir), ['opencode.db'])
  assert.deepEqual(snapshot([box.db]), before)
})

test('親ディレクトリが書き込み不可でも、空の -wal があっても、副ファイルを作らずに読む', {
  skip: skipWithoutSqlite.skip || skipAsRoot.skip,
}, (t) => {
  const box = sandbox(t)
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', simple('call_1')))
  const dir = dirname(box.db)
  for (const names of [['opencode.db'], ['opencode.db', 'opencode.db-wal']]) {
    if (names.length > 1) writeFileSync(`${box.db}-wal`, '')
    chmodSync(dir, 0o500)
    try {
      assert.equal(readOpencodeDb(box.db, { sqlite }).length, 1)
      assert.deepEqual(readdirSync(dir).sort(), names)
    } finally {
      chmodSync(dir, 0o700)
    }
    assert.equal(readOpencodeDb(box.db, { sqlite }).length, 1)
    assert.deepEqual(readdirSync(dir).sort(), names)
  }
})

test('URL のクエリが SQLite へ渡らない Node では node:sqlite を使わない', skipWithoutSqlite, (t) => {
  class DropsQuery extends sqlite.DatabaseSync {
    constructor(url, options) {
      super(fileURLToPath(url), options)
    }
  }
  const original = process.getBuiltinModule
  t.after(() => { process.getBuiltinModule = original })
  process.getBuiltinModule = () => ({ DatabaseSync: DropsQuery })
  assert.equal(loadSqlite(), undefined)
})

test('WAL の未反映の行を読み、DB と WAL は変わらない。追記だけでも読み直す', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const db = writer(box.db)
  t.after(() => db.close())
  db.session('ses_1').assistant('ses_1', simple('call_1'))
  const files = [box.db, `${box.db}-wal`]
  assert.ok(statSync(files[1]).size > 0)
  const before = snapshot(files)
  assert.equal(output(run(box)).candidates.added, 1)
  assert.deepEqual(snapshot(files), before)
  assert.equal(output(run(box)).files.skipped, 1)

  const main = snapshot([box.db])
  db.assistant('ses_1', simple('call_2'))
  assert.deepEqual(snapshot([box.db]), main)
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.candidates.duplicate], [1, 1])
})

test('WAL の無い DB が読み取り中に変わったら例外にする', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', simple('call_1')))
  class Changing extends sqlite.DatabaseSync {
    close() {
      super.close()
      appendFileSync(box.db, 'x')
    }
  }
  assert.throws(() => readOpencodeDb(box.db, { sqlite: { DatabaseSync: Changing } }), /changed/)
})

test('node:sqlite が無ければ sqlite に数え、他の読み取り元は続き、state.json に記録しない', async (t) => {
  const box = sandbox(t)
  writeFileSync(box.db, 'dummy')
  const codex = join(box.home, '.codex')
  mkdirSync(join(codex, 'sessions'), { recursive: true })
  writeFileSync(join(codex, 'sessions', 'rollout-a.jsonl'), '')
  const out = await extract({
    roots: [], codexRoots: [codex], opencodeDbs: [box.db], home: box.store, mask, limit: 1, loadSqlite: () => undefined,
  })
  assert.deepEqual(out.files, { read: 1, skipped: 0, remaining: 0, unreadable: 0 })
  assert.deepEqual(out.unknown, { ...NONE, noQuestion: 1, sqlite: 1 })
  assert.equal(Object.keys(JSON.parse(storeText(box, 'state.json')).files).length, 1)
})

test('SQLite でないファイルは unreadable にし、パスを出さない', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  writeFileSync(box.db, 'not a database'.repeat(100))
  const r = run(box)
  const out = output(r)
  assert.deepEqual([out.files.unreadable, out.files.read], [1, 0])
  assert.ok(!r.stdout.includes(box.dir))
  assert.deepEqual(JSON.parse(storeText(box, 'state.json')).files, {})
})

test('範囲は directory から引き、移動したセッションは unknown', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const cwd = repo(box, 'app', 'git@github.com:example-org/sample-app.git')
  seed(box.db, (db) => {
    db.session('ses_1', cwd).session('ses_2', cwd, AT_MS + 1)
    db.assistant('ses_1', simple('call_1'))
    db.assistant('ses_2', simple('call_2'))
    db.message('ses_2', {}, 'location-switched')
  })
  output(run(box))
  assert.deepEqual(rows(box).map((r) => r.scope), ['repo:example-org/sample-app', 'unknown'])
})

test('--opencode-db は複数指定でき、空文字は 2、無いパスとディレクトリは 3', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const [a, b] = ['a ?#%.db', 'b.db'].map((name) => join(box.dir, name))
  seed(a, (db) => db.session('ses_1').assistant('ses_1', simple('call_a')))
  seed(b, (db) => db.session('ses_1').assistant('ses_1', simple('call_b')))
  assert.equal(output(run(box, ['--opencode-db', a, '--opencode-db', b, '--opencode-db', a])).candidates.added, 2)
  rmSync(box.store, { recursive: true, force: true })

  assert.equal(run(box, ['--opencode-db', '']).status, 2)
  for (const path of [join(box.dir, 'none.db'), box.dir, join(a, 'child')]) {
    const r = run(box, ['--opencode-db', path])
    assert.equal(r.status, 3, r.stderr)
    assert.equal(r.stdout, '')
    assert.ok(!r.stderr.includes(box.dir), r.stderr)
  }
  assert.ok(!existsSync(box.store))
})

test('既定の DB が無ければ続け、DB だけの環境でも成功する', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  assert.equal(run(box).status, 3)
  mkdirSync(join(box.home, '.claude', 'projects'), { recursive: true })
  assert.equal(output(run(box)).files.read, 0)

  rmSync(join(box.home, '.claude'), { recursive: true })
  seed(box.db, (db) => db.session('ses_1').assistant('ses_1', simple('call_1')))
  assert.equal(output(run(box)).candidates.added, 1)
  assert.equal(run(box, ['--root', join(box.dir, 'none')]).status, 3)
})

test('既定の DB を確認できなければ、原因を示す固定文で 3', skipAsRoot, (t) => {
  const box = sandbox(t)
  const dir = dirname(box.db)
  chmodSync(dir, 0o000)
  try {
    const r = run(box)
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /OpenCode の DB を確認できない/)
    assert.ok(!r.stderr.includes(box.dir), r.stderr)
    assert.ok(!existsSync(box.store))
  } finally {
    chmodSync(dir, 0o700)
  }
})

test('秘密情報とメールアドレスをマスクし、文を残さず、置き場は 0700 / 0600', skipWithoutSqlite, (t) => {
  const box = sandbox(t)
  const secret = FAKE_SECRETS[1]
  seed(box.db, (db) => {
    db.session('ses_1').assistant('ses_1', tool('call_1', [
      [question('架空の質問文', { header: 'h1', options: [option(secret, '架空の説明')] }), [secret]],
      [question('q2', { header: 'h2', options: [option(`${FAKE_MAIL} に送る`)] }), [`${FAKE_MAIL} に送る`]],
      [question('q3', { header: 'h3' }), ['架空の自由記述']],
    ]))
  })
  const r = run(box)
  output(r)
  assert.deepEqual(rows(box).map((x) => [x.decision, x.withheld]), [
    [null, 'secret'], ['h2: [メールアドレス] に送る', null], [null, 'freeform'],
  ])
  for (const text of [r.stdout, storeText(box), storeText(box, 'state.json')]) {
    for (const hidden of [secret, FAKE_MAIL, '架空の説明', '架空のメモ', '架空の自由記述']) assert.ok(!text.includes(hidden), hidden)
  }
  assert.equal(mode(box.store), 0o700)
  for (const name of ['candidates.jsonl', 'state.json']) assert.equal(mode(join(box.store, name)), 0o600)
})
