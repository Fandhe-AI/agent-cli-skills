// extract-decisions.mjs の Codex のログの読み取り（codex-logs.mjs を含む）の回帰テスト。
// ログはすべて架空のデータ。HOME・置き場・ログの置き場はテストごとの一時ディレクトリにする。
// 子プロセスの環境は明示した値だけにし、利用者の CODEX_HOME は渡らない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as zlib from 'node:zlib'
import { withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const CLI = join(SCRIPTS, 'extract-decisions.mjs')
const load = (name) => import(pathToFileURL(join(SCRIPTS, 'lib', `${name}.mjs`)).href)
const { mask, FAKE_SECRETS } = await load('mask')
const { extract } = await load('extract')
const { codexHome, readCodexEvents, toAnswer } = await load('codex-logs')

const AT = '2000-06-01T00:00:00.000Z'
const FAKE_MAIL = ['someone', '@', 'example.invalid'].join('')
const skipWithoutZstd = { skip: !zlib.zstdCompressSync && 'この Node には zstd が無い' }
const NONE = {
  json: 0, shape: 0, question: 0, answer: 0, timestamp: 0, frontmatter: 0, description: 0,
  noQuestion: 0, asyncQuestion: 0, compressed: 0, sqlite: 0, schema: 0, oversize: 0,
}

const gitEnv = (home) => ({ PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' })

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'extract-codex-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const codex = join(home, '.codex')
  const store = join(dir, 'decisions')
  mkdirSync(home, { recursive: true })
  return { dir, home, codex, store }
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

const jsonl = (lines) => lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join('')

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}
const ROLLOUT = 'sessions/2000/06/01/rollout-a.jsonl'
const log = (box, lines, path = ROLLOUT, base = box.codex) => write(join(base, path), jsonl(lines))

const row = (type, payload) => ({ timestamp: AT, type, payload, ordinal: 0 })
const meta = (id = 'session-1', cwd = '/nonexistent/start') => row('session_meta', { id, cwd })
const turn = (cwd) => row('turn_context', { cwd })
const item = (payload) => row('response_item', payload)
const call = (callId, args, name = 'request_user_input') =>
  item({ type: 'function_call', name, call_id: callId, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
const result = (callId, output) =>
  item({ type: 'function_call_output', call_id: callId, output: typeof output === 'string' ? output : JSON.stringify(output) })

const option = (label, description = `${label} の説明`) => ({ label, description })
const question = (id, over = {}) => ({
  id, header: '進め方', question: `架空の質問 ${id}`, options: [option('進める'), option('止める')], ...over,
})
const answers = (byId) => ({ answers: Object.fromEntries(Object.entries(byId).map(([id, a]) => [id, { answers: a }])) })
const ask = (callId, qs, byId) => [call(callId, { questions: qs }), result(callId, answers(byId))]
const simple = (callId) => ask(callId, [question('q1')], { q1: ['進める'] })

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

test('sessions と archived_sessions の回答が候補になる', (t) => {
  const box = sandbox(t)
  const cwd = repo(box, 'app', 'git@github.com:example-org/sample-app.git')
  const q = question('q1', {
    header: 'マージ', question: 'CI が成功したらマージするか', options: [option('squash でマージする'), option('待つ')],
  })
  log(box, [meta(), turn(cwd), ...ask('call_1', [q], { q1: ['squash でマージする'] })])
  log(box, [meta('session-2'), ...simple('call_2')], 'archived_sessions/rollout-b.jsonl')
  log(box, [meta(), ...simple('call_x')], 'sessions/other.jsonl')

  assert.deepEqual(output(run(box)), {
    files: { read: 2, skipped: 0, remaining: 0, unreadable: 0 },
    candidates: { added: 2, duplicate: 0, sessionOnly: 0, withheld: 0, unknownScope: 1, uncategorized: 1 },
    unknown: NONE,
  })
  const first = rows(box).find((r) => r.category === 'merge')
  assert.match(first.id, /^q-[0-9a-f]{24}$/)
  assert.deepEqual({ ...first, id: null }, {
    id: null, category: 'merge', header: 'マージ', decision: 'マージ: squash でマージする', truncated: false, withheld: null,
    scope: 'repo:example-org/sample-app', source: 'question-answer', decidedAt: AT, expiresAt: null,
    status: 'candidate', sessionOnly: false,
    evidence: { project: null, sessionId: 'session-1', file: null, line: 4 }, question: 'CI が成功したらマージするか', questionWithheld: null, hasNote: false, note: null, noteWithheld: null, descriptions: ['squash でマージする: squash でマージする の説明'], descriptionsWithheld: null,
  })
})

test('メモ付き・自由記述・未回答・複数の質問。メモは確認用にだけ持つ', (t) => {
  const box = sandbox(t)
  const qs = ['q1', 'q2', 'q3', 'q4', 'q5'].map((id) => question(id, { header: id }))
  log(box, [meta(), ...ask('call_1', qs, {
    q1: ['進める', 'user_note: 架空のメモ。今回だけ'],
    q2: ['None of the above', 'user_note: 架空の自由記述'],
    q3: ['user_note: 架空のメモのみ'],
    q4: [],
  })])
  const out = output(run(box))
  assert.equal(out.candidates.added, 3)
  assert.equal(out.candidates.withheld, 2)
  assert.deepEqual(out.unknown, NONE)
  assert.deepEqual(rows(box).map((r) => [r.header, r.decision, r.withheld, r.sessionOnly]), [
    ['q1', 'q1: 進める', null, true],
    ['q2', null, 'freeform', false],
    ['q3', null, 'freeform', false],
  ])
  assert.doesNotMatch(storeText(box), /架空の(?:説明|メモのみ|自由記述|本文)/)
  assert.deepEqual(rows(box).map((r) => [r.hasNote, r.note]), [[true, '架空のメモ。今回だけ'], [true, null], [false, null]])
})

test('cwd は turn_context で決め、親の session_meta が続いても自分の sessionId を使う', (t) => {
  const box = sandbox(t)
  const first = repo(box, 'one', 'git@github.com:example-org/one.git')
  const second = repo(box, 'two', 'git@github.com:example-org/two.git')
  log(box, [
    meta('child', first), meta('parent', second), ...simple('call_1'), turn(second), ...simple('call_2'),
  ])
  output(run(box))
  assert.deepEqual(rows(box).map((r) => [r.scope, r.evidence.sessionId]), [
    ['repo:example-org/one', 'child'], ['repo:example-org/two', 'child'],
  ])
})

test('回答が後から追記されたら 1 件だけ増え、変化が無ければ読まない', (t) => {
  const box = sandbox(t)
  const [asked, replied] = ask('call_2', [question('q1')], { q1: ['進める'] })
  const file = log(box, [meta(), ...simple('call_1'), asked])
  appendFileSync(file, JSON.stringify(replied))
  assert.equal(output(run(box)).candidates.added, 1)
  assert.equal(output(run(box)).files.skipped, 1)

  appendFileSync(file, '\n')
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.candidates.duplicate], [1, 1])
})

test('未知の形式は候補にせず、理由ごとに数える', (t) => {
  const q = question('q1')
  const call1 = call('call_1', { questions: [q] })
  const cases = [
    ['json', ['{broken']],
    ['shape', ['[]', { type: 'x' }, { timestamp: AT, payload: {} }]],
    ['question', [call('call_1', '{broken'), result('call_1', answers({ q1: ['進める'] }))]],
    ['question', [call('call_1', { questions: [] })]],
    ['question', [call('call_1', { questions: [{ question: 'id なし' }] })]],
    ['question', [call('call_1', { questions: [q, question('q1', { question: '別の文' })] })]],
    ['question', [call('call_1', { questions: [q, question('q2', { question: q.question })] })]],
    ['question', [item({ type: 'function_call', name: 'request_user_input', arguments: '{}' })]],
    ['answer', [call1, result('call_1', 'request_user_input was cancelled')]],
    ['answer', [call1, item({ type: 'function_call_output', call_id: 'call_1', output: [] })]],
    ['answer', [call1, result('call_1', { answers: [] })]],
    ['answer', [call1, result('call_1', answers({ q9: ['進める'] }))]],
    ['answer', [call1, result('call_1', { answers: { q1: '進める' } })]],
    ['answer', [call1, result('call_1', answers({ q1: [1] }))]],
    ['answer', [call1, result('call_1', answers({ q1: ['進める', '止める'] }))]],
    ['timestamp', [call1, { ...result('call_1', answers({ q1: ['進める'] })), timestamp: 'x' }]],
  ]
  for (const [reason, lines] of cases) {
    const box = sandbox(t)
    log(box, [meta(), ...lines])
    const out = output(run(box))
    assert.equal(out.candidates.added, 0, JSON.stringify(lines))
    assert.ok(out.unknown[reason] >= 1, `${reason}: ${JSON.stringify(out.unknown)} ${JSON.stringify(lines)}`)
  }
})

test('質問ツールの無いログと非同期質問は候補にせず、件数で報告する', (t) => {
  const box = sandbox(t)
  log(box, [meta(), call('call_1', {}, 'shell')])
  log(box, [
    meta(), call('call_2', { questions: [{ title: '架空', options: ['a'] }] }, 'request_user_input_async'),
    result('call_2', { accepted: true }),
  ], 'sessions/rollout-b.jsonl')
  const out = output(run(box))
  assert.equal(out.candidates.added, 0)
  assert.deepEqual(out.unknown, { ...NONE, noQuestion: 1, asyncQuestion: 1 })
})

test('.jsonl.zst を読み、壊れた .zst は unreadable に数える', skipWithoutZstd, (t) => {
  const box = sandbox(t)
  write(join(box.codex, `${ROLLOUT}.zst`), zlib.zstdCompressSync(jsonl([meta(), ...simple('call_1')])))
  write(join(box.codex, 'sessions/rollout-broken.jsonl.zst'), 'not zstd')
  const out = output(run(box))
  assert.deepEqual([out.files.read, out.files.unreadable, out.candidates.added], [1, 1, 1])

  // 圧縮が解かれて表現が変わっても、候補は増えない。
  log(box, [meta(), ...simple('call_1')])
  assert.equal(output(run(box)).candidates.added, 0)
})

test('途中で切れた .zst と空の .zst は unreadable に数え、読了にしない', skipWithoutZstd, (t) => {
  const box = sandbox(t)
  const whole = zlib.zstdCompressSync(jsonl([meta(), ...simple('call_1')]))
  write(join(box.codex, `${ROLLOUT}.zst`), whole.subarray(0, Math.floor(whole.length / 2)))
  write(join(box.codex, 'sessions/rollout-empty.jsonl.zst'), '')
  const out = output(run(box))
  assert.deepEqual([out.files.read, out.files.unreadable, out.candidates.added], [0, 2, 0])
  assert.deepEqual(out.unknown, NONE)
  assert.deepEqual(JSON.parse(storeText(box, 'state.json')).files, {})
})

test('最初のフレームより後ろにデータがある .zst は unreadable に数え、読了にしない', skipWithoutZstd, (t) => {
  const box = sandbox(t)
  const whole = zlib.zstdCompressSync(jsonl([meta(), ...simple('call_1')]))
  const second = zlib.zstdCompressSync(jsonl(['{broken']))
  const tails = { two: second, garbage: Buffer.from('garbage'), cut: second.subarray(0, 8), large: Buffer.alloc(1 << 20, 1) }
  for (const [name, tail] of Object.entries(tails)) {
    write(join(box.codex, `sessions/rollout-${name}.jsonl.zst`), Buffer.concat([whole, tail]))
  }
  const out = output(run(box))
  assert.deepEqual([out.files.read, out.files.unreadable, out.candidates.added], [0, 4, 0])
  assert.deepEqual(JSON.parse(storeText(box, 'state.json')).files, {})
})

test('.zst の展開結果が改行で終わらないか空なら例外、素の .jsonl は読み飛ばす', async (t) => {
  const box = sandbox(t)
  const read = (path) => Array.fromAsync(readCodexEvents(path, { createDecompress: () => new PassThrough() }))
  const whole = jsonl([meta(), ...simple('call_1')])
  for (const [name, content] of [['cut', `${whole}{"type":`], ['empty', '']]) {
    await assert.rejects(read(write(join(box.dir, `${name}.jsonl.zst`), content)), name)
    await read(write(join(box.dir, `${name}.jsonl`), content))
  }
})

test('展開できない環境では compressed に数え、state.json に記録せず上限の枠も使わない', async (t) => {
  const box = sandbox(t)
  write(join(box.codex, `${ROLLOUT}.zst`), 'compressed')
  log(box, [meta(), ...simple('call_1')], 'sessions/rollout-plain.jsonl')
  const options = { roots: [], codexRoots: [box.codex], home: box.store, mask, createDecompress: null, limit: 1 }
  const out = await extract(options)
  assert.deepEqual(out.files, { read: 1, skipped: 0, remaining: 0, unreadable: 0 })
  assert.deepEqual(out.unknown, { ...NONE, compressed: 1 })
  assert.equal(Object.keys(JSON.parse(storeText(box, 'state.json')).files).length, 1)
})

test('読む場所は CODEX_HOME・空文字なら ~/.codex・--codex-root の複数指定', (t) => {
  const box = sandbox(t)
  const [a, b] = ['a', 'b'].map((name) => join(box.dir, name))
  log(box, [meta(), ...simple('call_a')], ROLLOUT, a)
  log(box, [meta(), ...simple('call_b')], 'archived_sessions/rollout-b.jsonl', b)
  log(box, [meta(), ...simple('call_home')])
  const added = (args, env) => {
    rmSync(box.store, { recursive: true, force: true })
    return output(run(box, args, env)).candidates.added
  }
  assert.equal(added([], { CODEX_HOME: a }), 1)
  assert.equal(added([], { CODEX_HOME: '' }), 1)
  assert.equal(added(['--codex-root', a, '--codex-root', b], { CODEX_HOME: join(box.dir, 'none') }), 2)
  assert.equal(codexHome({ CODEX_HOME: a }), a)
})

test('同じ実体は 1 回だけ読み、循環する symlink で止まる', (t) => {
  const box = sandbox(t)
  log(box, [meta(), ...simple('call_1')])
  symlinkSync(join(box.codex, 'sessions'), join(box.codex, 'sessions', 'loop'))
  symlinkSync(join(box.codex, 'sessions'), join(box.codex, 'archived_sessions'))
  assert.equal(output(run(box)).files.read, 1)
})

test('明示した場所にログのディレクトリが無ければ 3。どちらの既定も無ければ 3', (t) => {
  const box = sandbox(t)
  log(box, [meta(), ...simple('call_1')])
  for (const dir of [join(box.codex, 'sessions'), join(box.dir, 'none')]) {
    const r = run(box, ['--codex-root', dir])
    assert.equal(r.status, 3, r.stderr)
    assert.equal(r.stdout, '')
    assert.ok(!r.stderr.includes(box.dir), r.stderr)
  }
  // Codex だけの環境は続ける。--root で明示した場所が無ければ失敗のまま。
  assert.equal(output(run(box)).candidates.added, 1)
  assert.equal(run(box, ['--root', join(box.dir, 'none')]).status, 3)

  const empty = sandbox(t)
  assert.equal(run(empty).status, 3)
  assert.equal(run(empty, [], { CODEX_HOME: join(empty.dir, 'none') }).status, 3)
  assert.ok(!existsSync(empty.store))
})

test('CODEX_HOME が通常ファイルなら Codex のログ 0 件として続ける', (t) => {
  const box = sandbox(t)
  mkdirSync(join(box.home, '.claude', 'projects'), { recursive: true })
  const file = write(join(box.dir, 'file'), '')
  assert.equal(output(run(box, [], { CODEX_HOME: file })).files.read, 0)
  assert.equal(run(box, ['--codex-root', file]).status, 3)
})

test('明示した場所の sessions がディレクトリでなければ 3。片方がディレクトリなら続ける', (t) => {
  const box = sandbox(t)
  const file = write(join(box.dir, 'file'), '')
  const [plain, linked] = ['plain', 'linked'].map((name) => join(box.dir, name))
  write(join(plain, 'sessions'), '')
  mkdirSync(linked)
  symlinkSync(file, join(linked, 'sessions'))
  for (const root of [plain, linked]) {
    const r = run(box, ['--codex-root', root])
    assert.equal(r.status, 3, r.stderr)
    assert.equal(r.stdout, '')
  }
  log(box, [meta(), ...simple('call_1')], 'archived_sessions/rollout-a.jsonl', plain)
  const out = output(run(box, ['--codex-root', plain]))
  assert.equal(out.files.read, 1)
  assert.equal(out.files.unreadable, 1)
})

const skipAsRoot = { skip: process.getuid?.() === 0 && 'root は権限を無視する' }

test('Codex のホームを確認できなければ、原因を示す固定文で 3', skipAsRoot, (t) => {
  const box = sandbox(t)
  log(box, [meta(), ...simple('call_1')])
  chmodSync(box.codex, 0o000)
  try {
    for (const args of [[], ['--codex-root', box.codex]]) {
      const r = run(box, args)
      assert.equal(r.status, 3, r.stderr)
      assert.match(r.stderr, /Codex のホームを確認できない/)
      assert.ok(!r.stderr.includes(box.dir), r.stderr)
    }
    assert.ok(!existsSync(box.store))
  } finally {
    chmodSync(box.codex, 0o700)
  }
})

test('--codex-root の空文字は 2 で、カレントディレクトリを読まない', (t) => {
  const box = sandbox(t)
  log(box, [meta(), ...simple('call_1')], 'sessions/rollout-cwd.jsonl', box.dir)
  const r = run(box, ['--codex-root', ''])
  assert.equal(r.status, 2, r.stderr)
  assert.equal(r.stdout, '')
  assert.ok(!existsSync(box.store))
})

test('秘密情報とメールアドレスをマスクし、文を残さず、置き場は 0700 / 0600', (t) => {
  const box = sandbox(t)
  const secret = FAKE_SECRETS[1]
  log(box, [meta(), ...ask('call_1', [
    question('q1', { header: 'h1', question: '架空の質問文', options: [option(secret, '架空の説明')] }),
    question('q2', { header: 'h2', options: [option(`${FAKE_MAIL} に送る`)] }),
  ], { q1: [secret, 'user_note: 架空のメモ'], q2: [`${FAKE_MAIL} に送る`] })])
  const r = run(box)
  output(r)
  assert.deepEqual(rows(box).map((x) => [x.decision, x.withheld]), [
    [null, 'secret'], ['h2: [メールアドレス] に送る', null],
  ])
  for (const text of [r.stdout, storeText(box), storeText(box, 'state.json')]) {
    for (const hidden of [secret, FAKE_MAIL, '架空の説明', '架空の自由記述']) assert.ok(!text.includes(hidden), hidden)
  }
  assert.equal(mode(box.store), 0o700)
  for (const name of ['candidates.jsonl', 'state.json']) assert.equal(mode(join(box.store, name)), 0o600)
})

test('回答の変換は id を質問文に置き換え、プロトタイプのキーを汚さない', () => {
  const made = toAnswer(
    [{ id: '__proto__', question: '__proto__' }],
    JSON.stringify({ answers: JSON.parse('{"__proto__":{"answers":["a","user_note: m"]}}') }),
  )
  assert.equal(Object.getPrototypeOf(made.values), Object.prototype)
  assert.equal(Object.getOwnPropertyDescriptor(made.values, '__proto__').value, 'a')
  assert.equal(Object.getOwnPropertyDescriptor(made.annotations, '__proto__').value.notes, 'm')
  assert.equal(toAnswer([{ id: 'q1', question: 'x' }], 'null'), null)
})
