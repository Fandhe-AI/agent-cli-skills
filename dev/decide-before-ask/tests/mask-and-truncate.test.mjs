// decide-before-ask の伏せ漏れ（形式と一般則・読み出し側）と、長い決定の扱いの回帰テスト。
// データはすべて架空。偽の値は連結で組み立てる。HOME・置き場はテストごとの一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const load = (name) => import(pathToFileURL(join(SCRIPTS, 'lib', `${name}.mjs`)).href)
const { mask, EMAIL_MARK } = await load('mask')
const { memoryCandidate, questionCandidates } = await load('candidates')

const AT = '2000-06-01T00:00:00.000Z'
const REPO = 'repo:example-org/sample-app'

// 本体は小文字と数字だけにする（一般則に当たらず、形式ごとのパターンだけを確かめる）。
const LOW = 'a1b2'.repeat(12)
const PREFIXED = [
  ['fig', 'd_', LOW], ['np', 'm_', LOW], ['glp', 'at-', LOW], ['py', 'pi-', 'AgE', 'a1b2_'.repeat(4)], ['h', 'f_', LOW],
  ['sk_', 'live_', LOW], ['sk_', 'test_', LOW], ['rk_', 'live_', LOW], ['wh', 'sec_', LOW], ['dop_', 'v1_', LOW],
  ['lin_', 'api_', LOW], ['S', 'G.', LOW.slice(0, 22), '.', LOW], ['ya', '29.', LOW], ['xa', 'pp-1-', 'a1-22-', LOW],
  ['https://hooks.', 'slack.com/services/', 't00/b00/', LOW], ['AS', 'IA', 'ABCD'.repeat(4)],
  ['Authorization: ', 'Bearer ', LOW], ['Authorization: ', 'Basic ', LOW], ['bear', 'er ', LOW],
].map((parts) => parts.join(''))

const MIXED = 'Ab3d'.repeat(6)
const UNKNOWN = ['zzq_', 'svc-', 'acme.', 'k9_', 'my_app_v2_'].map((prefix) => `${prefix}${MIXED}`)

const PLAIN = [
  'CI が全て成功したら squash でマージする',
  'decide-before-ask-criteria を見直す',
  'fix/decide-before-ask-mask を main へマージする',
  'feature/ABC-1234-Update-OAuth2-token-refresh を削除する',
  '1218c086a1b2c3d4e5f60718293a4b5c6d7e8f90 を revert する',
  'https://github.com/example-org/sample-app/issues/1366 を起票する',
  'skills/decide-before-ask/scripts/lib/mask.mjs を直す',
  '/var/tmp/sample-app_v2/Release-Notes.2000-06-01.md を消す',
  'npm_config_registry と pypi-trusted-publishing-setup-guide を確認する',
  'Bearer authentication を使う',
]

test('よく知られた形式の値は伏せる', () => {
  for (const sample of PREFIXED) assert.equal(mask(`例 ${sample} 以上`).secret, true, sample.slice(0, 8))
})

test('未知の接頭辞でも、大文字・小文字・数字の混ざる長い連続は伏せる', () => {
  for (const sample of UNKNOWN) assert.equal(mask(`例 ${sample} 以上`).secret, true, sample.slice(0, 8))
})

test('普通の文・名前・sha・URL・パスは伏せない', () => {
  for (const text of PLAIN) assert.deepEqual(mask(text), { secret: false, text }, text)
})

test('OpenCode の形の sessionId は evidence に残す', () => {
  const sessionId = `ses_${MIXED}ab`
  const q = { question: '架空の質問', header: 'h', options: [{ label: '進める' }] }
  const result = { questions: [q], values: { [q.question]: '進める' }, sessionId, timestamp: AT }
  const { candidates } = questionCandidates({ toolUseId: 't', result, scope: REPO, project: null, line: 1, mask })
  assert.equal(candidates[0].evidence.sessionId, sessionId)
})

const fromMemory = (description) =>
  memoryCandidate({ project: 'p', name: 'n.md', description, modifiedAt: AT, scope: REPO, mask })

test('長い決定は切らずに持ち、上限を超えたら文を持たない', () => {
  const long = `${'あ'.repeat(300)} ただし本番は除く`
  assert.deepEqual([fromMemory(long).decision, fromMemory(long).truncated, fromMemory(long).withheld], [long, false, null])
  const limit = fromMemory('あ'.repeat(2000))
  assert.deepEqual([limit.decision.length, limit.truncated], [2000, false])
  const over = fromMemory('あ'.repeat(2001))
  assert.deepEqual([over.decision, over.truncated, over.withheld], [null, true, 'too-long'])
})

// id の元は切り詰めの扱いに依らない（変えると見送り・有効化の状態が失われる）。
const digest = (prefix, parts) => `${prefix}-${createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 24)}`

test('候補の id は project・名前・全文、呼び出しと質問の番号から作る', () => {
  for (const text of ['短い', 'あ'.repeat(300), 'あ'.repeat(2001)]) {
    assert.equal(fromMemory(text).id, digest('m', ['p', 'n.md', text]))
    const q = { question: 'q', header: 'h', options: [{ label: text }] }
    const result = { questions: [q], values: { q: text }, sessionId: 's', timestamp: AT }
    const made = questionCandidates({ toolUseId: 't', result, scope: REPO, project: null, line: 1, mask })
    assert.equal(made.candidates[0].id, digest('q', ['t', 0]))
  }
})

test('質問への回答も同じ扱いにする', () => {
  const answer = (label) => {
    const q = { question: '架空の質問', header: 'h', options: [{ label }] }
    const result = { questions: [q], values: { [q.question]: label }, sessionId: 's', timestamp: AT }
    return questionCandidates({ toolUseId: 't', result, scope: REPO, project: null, line: 1, mask }).candidates[0]
  }
  const long = `${'い'.repeat(300)} ただし本番は除く`
  assert.deepEqual([answer(long).decision, answer(long).truncated], [`h: ${long}`, false])
  const over = answer('い'.repeat(2000))
  assert.deepEqual([over.decision, over.truncated, over.withheld], [null, true, 'too-long'])
})

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mask-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const store = join(dir, 'decisions')
  mkdirSync(home)
  mkdirSync(store, { mode: 0o700 })
  return { dir, home, store }
}

// 旧版の行は truncated を持たない。
const row = (id, over = {}) => ({
  id, category: 'merge', header: null, decision: `進め方: ${id}`, withheld: null, scope: REPO,
  source: 'memory', decidedAt: AT, expiresAt: null, status: 'candidate', sessionOnly: false,
  evidence: { project: null, sessionId: null, file: null, line: null }, ...over,
})
const record = (id, over = {}) => ({
  id, category: 'merge', decision: `記録: ${id}`, scope: REPO, source: 'memory', decidedAt: AT,
  expiresAt: null, status: 'active', ...over,
})
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('')
const put = (box, name, rows) => writeFileSync(join(box.store, name), jsonl(rows))
const read = (box, name) => readFileSync(join(box.store, name), 'utf8')
const cli = (box, name, args) => spawnSync(process.execPath, [join(SCRIPTS, `${name}.mjs`), ...args], {
  env: { PATH: process.env.PATH, HOME: box.home, DECIDE_BEFORE_ASK_HOME: box.store }, encoding: 'utf8', cwd: box.dir,
})
const list = (box) => {
  const result = cli(box, 'confirm-decisions', ['list'])
  assert.equal(result.status, 0, result.stderr)
  return { text: result.stdout, groups: JSON.parse(result.stdout).groups }
}
const lookup = (box) => cli(box, 'lookup-decision', ['--category', 'merge', '--repo', 'example-org/sample-app'])

const OLD_SECRET = PREFIXED[0]
const MAIL = ['someone', '@', 'example.invalid'].join('')

test('list は保存済みの候補と記録を伏せて出し、有効化を拒み、ファイルを書き換えない', (t) => {
  const box = sandbox(t)
  put(box, 'candidates.jsonl', [
    row('q-secret', { decision: `${OLD_SECRET} を使う` }),
    row('q-mail', { decision: `宛先は ${MAIL}` }),
    row('q-object', { decision: { value: OLD_SECRET } }),
  ])
  put(box, 'records.jsonl', [record('r-secret', { decision: `${OLD_SECRET} を使う` })])
  const before = [read(box, 'candidates.jsonl'), read(box, 'records.jsonl')]
  const { text, groups } = list(box)
  assert.ok(!text.includes(OLD_SECRET) && !text.includes(MAIL))
  const shown = new Map(groups[0].candidates.map((c) => [c.id, c]))
  assert.deepEqual([shown.get('q-secret').decision, shown.get('q-secret').withheld], [null, 'secret'])
  assert.ok(shown.get('q-secret').blockers.includes('secret'))
  assert.equal(shown.get('q-mail').decision, `宛先は ${EMAIL_MARK}`)
  assert.deepEqual([groups[0].records[0].decision, groups[0].records[0].withheld], [null, 'secret'])
  const applied = cli(box, 'confirm-decisions', ['apply', '--ids', 'q-secret'])
  assert.equal(applied.status, 3)
  assert.ok(!applied.stderr.includes(OLD_SECRET))
  assert.deepEqual([read(box, 'candidates.jsonl'), read(box, 'records.jsonl')], before)
})

test('lookup は秘密情報とみなす記録を出さずに失敗し、メールアドレスは置き換える', (t) => {
  const box = sandbox(t)
  put(box, 'records.jsonl', [record('r-secret', { decision: `${OLD_SECRET} を使う` })])
  const hidden = lookup(box)
  assert.deepEqual([hidden.status, hidden.stdout], [3, ''])
  assert.ok(!hidden.stderr.includes(OLD_SECRET))
  put(box, 'records.jsonl', [record('r-mail', { decision: `宛先は ${MAIL}` })])
  assert.equal(JSON.parse(lookup(box).stdout).decision, `宛先は ${EMAIL_MARK}`)
})

test('切り詰めた可能性のある候補は有効にできない', (t) => {
  const box = sandbox(t)
  const cut = 'う'.repeat(200)
  const surrogate = '𠮷'.repeat(200)
  put(box, 'candidates.jsonl', [
    row('q-old', { decision: cut }),
    row('q-old-surrogate', { decision: surrogate }),
    row('q-old-short', { category: 'delete', decision: '𠮷'.repeat(199) }),
    row('q-flag', { decision: '短い', truncated: true }),
    row('q-bad-flag', { decision: cut, truncated: 'false' }),
    row('q-full', { category: 'archive', decision: cut, truncated: false }),
  ])
  const before = read(box, 'candidates.jsonl')
  const blocked = Object.fromEntries(list(box).groups.flatMap((g) => g.candidates).map((c) => [c.id, c.blockers]))
  assert.deepEqual(blocked, {
    'q-old': ['truncated'], 'q-old-surrogate': ['truncated'], 'q-old-short': [], 'q-flag': ['truncated'],
    'q-bad-flag': ['truncated'], 'q-full': [],
  })
  const refused = cli(box, 'confirm-decisions', ['apply', '--ids', 'q-old'])
  assert.equal(refused.status, 3)
  assert.match(refused.stderr, /切り詰め/)
  assert.equal(cli(box, 'confirm-decisions', ['apply', '--ids', 'q-full']).status, 0)
  assert.equal(read(box, 'candidates.jsonl'), before)
})

test('代入形の別の書き方も伏せ、値の無い文は伏せない', () => {
  const value = 'a1B2'.repeat(5)
  const samples = [
    ['Authorization: ', 'Bearer ', value], ['x-api', '-key: ', value], ['SECRET', '_KEY=', value],
    ['STRIPE_SECRET', '_KEY=', value], ['--pass', 'word ', value], ['--tok', 'en ', value], ['--api', '-key=', value],
    ['--client-sec', 'ret ', value], ['パスワード', 'は ', value], ['トークン', 'は', value], ['pass', 'word：', value],
    ['パスワード', '：', value], ['redis:', '//:', value, '@localhost:6379'],
  ].map((parts) => parts.join(''))
  for (const sample of samples) assert.equal(mask(`例 ${sample} 以上`).secret, true, sample.slice(0, 12))
  for (const text of [
    'トークンの更新手順を確認する', 'パスワードは定期的に変える', 'トークンは GITHUB_TOKEN を使う',
    '--token を指定して実行する', '--password-stdin を使う', 'redis://localhost:6379 に接続する',
  ]) assert.deepEqual(mask(text), { secret: false, text }, text)
})
