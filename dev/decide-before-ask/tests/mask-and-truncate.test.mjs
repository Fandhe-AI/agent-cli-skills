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
import { withoutReport } from './lib/report.mjs'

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

const ask = (over = {}, extra = {}) => {
  const q = { question: '架空の質問', header: 'h', options: [{ label: '進める' }, { label: '止める' }], ...over }
  const answer = extra.answer ?? '進める'
  const result = { questions: [q], values: { [q.question]: answer }, sessionId: 's', timestamp: AT, ...extra.result }
  return questionCandidates({ toolUseId: 't', result, scope: REPO, project: null, line: 3, mask }).candidates[0]
}

test('特定の対象を指す回答はセッション限りにする', () => {
  const sha = ['1218c', '086'].join('')
  const specific = [
    { question: '#12 をマージするか' }, { header: 'PR 12' }, { question: `${sha} を revert するか` },
    { question: 'https://github.com/example-org/sample-app/pull/12 を閉じるか' }, { question: '当該ブランチを消すか' },
    { question: '上記の方針でよいか' }, { question: '同 PR に含めるか' },
    { options: [{ label: '進める' }, { label: '止める', description: 'issue #7 を待つ' }] },
  ]
  for (const over of specific) {
    const made = ask(over)
    assert.deepEqual([made.sessionOnly, made.expiresAt], [true, AT], JSON.stringify(over))
  }
  for (const question of ['CI が成功したらマージするか', 'リポジトリの README を更新するか', 'deadbeef の表記を使うか']) {
    assert.equal(ask({ question }).sessionOnly, false, question)
  }
})

test('選ばれなかった選択肢の期限の語では、セッション限りにしない', () => {
  const options = [
    { label: '常に許可', description: '以後は確認せずに進める' },
    { label: '今回だけ許可', description: '今回だけ進める' },
  ]
  const always = ask({ options }, { answer: '常に許可' })
  assert.deepEqual([always.sessionOnly, always.expiresAt], [false, null])
  const once = ask({ options }, { answer: '今回だけ許可' })
  assert.deepEqual([once.sessionOnly, once.expiresAt], [true, AT])
})

test('候補は質問文をマスクして持ち、長すぎる分は省き、秘密情報なら持たない', () => {
  const plain = ask({ question: `宛先 ${MAIL} へ送るか` })
  assert.deepEqual([plain.question, plain.questionWithheld], [`宛先 ${EMAIL_MARK} へ送るか`, null])
  const long = ask({ question: 'あ'.repeat(600) })
  assert.deepEqual([Array.from(long.question).length, long.question.endsWith('…')], [501, true])
  const secret = ask({ question: `${OLD_SECRET} を使うか` })
  assert.deepEqual([secret.question, secret.questionWithheld], [null, 'secret'])
})

test('list は OpenCode の形の sessionId も出す', (t) => {
  const box = sandbox(t)
  const sessionId = `ses_${MIXED}`
  put(box, 'candidates.jsonl', [row('q-1', { evidence: { project: null, sessionId, file: null, line: null } })])
  assert.equal(list(box).groups[0].candidates[0].evidence.sessionId, sessionId)
})

test('list は質問文と出どころを出し、古い行と秘密情報はその旨を出す', (t) => {
  const box = sandbox(t)
  const qa = (id, over) => row(id, {
    source: 'question-answer', hasNote: false,
    evidence: { project: 'p', sessionId: 'session-1', file: null, line: 7 }, ...over,
  })
  put(box, 'candidates.jsonl', [
    qa('q-new', { question: `宛先 ${MAIL} へ送るか`, questionWithheld: null }),
    qa('q-old'),
    qa('q-hidden', { question: null, questionWithheld: 'secret' }),
    qa('q-raw', { question: `${OLD_SECRET} を使うか` }),
    row('m-memory'),
  ])
  const { text, groups } = list(box)
  assert.ok(!text.includes(OLD_SECRET) && !text.includes(MAIL))
  const shown = new Map(groups[0].candidates.map((c) => [c.id, c]))
  const view = (id) => [shown.get(id).question, shown.get(id).questionNote]
  assert.deepEqual(view('q-new'), [`宛先 ${EMAIL_MARK} へ送るか`, null])
  assert.deepEqual(view('q-old'), [null, '質問文なし（古い形式）'])
  assert.deepEqual(view('q-hidden'), [null, '秘密情報を含むため出さない'])
  assert.deepEqual(view('q-raw'), [null, '秘密情報を含むため出さない'])
  assert.deepEqual(view('m-memory'), [null, null])
  assert.deepEqual(shown.get('q-new').evidence, { sessionId: 'session-1', line: 7 })
})

const noted = (notes) => ask({}, { result: { annotations: { 架空の質問: { notes } } } })

test('回答のメモは有無とマスク済みの本文を持つ', () => {
  const pick = (c) => [c.hasNote, c.note, c.noteWithheld]
  assert.deepEqual(pick(noted(`${MAIL} の確認後だけ`)), [true, `${EMAIL_MARK} の確認後だけ`, null])
  assert.deepEqual(pick(noted(`${OLD_SECRET} を使う`)), [true, null, 'secret'])
  assert.deepEqual(pick(noted(1)), [true, null, null])
  for (const empty of ['', '  ', null]) assert.deepEqual(pick(noted(empty)), [false, null, null])
  assert.deepEqual(pick(ask()), [false, null, null])
  const freeform = ask({}, { answer: '自由な回答', result: { annotations: { 架空の質問: { notes: '自由な本文' } } } })
  assert.deepEqual(pick(freeform), [true, null, null])
})

test('回答の候補は、判断文を指定したときだけ有効にできる', (t) => {
  const box = sandbox(t)
  const qa = (id, category, over) => row(id, {
    source: 'question-answer', category, hasNote: false, question: '架空の質問', ...over,
  })
  put(box, 'candidates.jsonl', [
    qa('q-note', 'merge', { hasNote: true, note: `緑のときだけ ${MAIL}` }),
    qa('q-cut', 'archive', { truncated: true, decision: null, withheld: 'too-long' }),
    row('q-old', { source: 'question-answer', category: 'delete' }),
    qa('q-plain', 'bypass'),
    qa('q-free', 'review-loop', { decision: null, withheld: 'freeform' }),
    qa('q-free-note', 'delete', { decision: null, withheld: 'freeform', hasNote: true }),
    qa('q-secret-note', 'delete', { decision: null, withheld: 'secret', hasNote: true }),
    // source は未検証の値なので、memory と確かめられない行は判断文を求める。
    qa('q-other', 'ruleset-change', { source: 'user-message' }),
    row('m-plain', { category: 'out-of-scope-finding' }),
  ])
  const before = read(box, 'candidates.jsonl')
  const { text, groups } = list(box)
  assert.ok(!text.includes(MAIL))
  const shown = new Map(groups.flatMap((g) => g.candidates).map((c) => [c.id, c]))
  assert.deepEqual([shown.get('q-note').hasNote, shown.get('q-note').note], [true, `緑のときだけ ${EMAIL_MARK}`])
  assert.deepEqual([shown.get('q-old').hasNote, shown.get('q-old').questionNote], [null, '質問文なし（古い形式）'])
  assert.deepEqual(['q-note', 'q-cut', 'q-old', 'q-plain', 'q-other', 'm-plain'].map((id) => shown.get(id).blockers),
    [['needs-decision'], ['decision', 'needs-decision'], ['needs-decision'], ['needs-decision'], ['needs-decision'], []])

  const apply = (...args) => cli(box, 'confirm-decisions', ['apply', ...args])
  const usable = ['q-note', 'q-cut', 'q-old', 'q-plain', 'q-other']
  for (const id of usable) {
    const refused = apply('--ids', id)
    assert.equal(refused.status, 3, id)
    assert.match(refused.stderr, /--decision/)
  }
  // 指定できるのは 1 件ずつで、秘密情報・空・長すぎる文は拒む。
  assert.equal(apply('--ids', 'q-note,q-old', '--decision', '文').status, 2)
  for (const bad of ['  ', `${OLD_SECRET} を使う`, 'あ'.repeat(2001)]) {
    const result = apply('--ids', 'q-note', '--decision', bad)
    assert.equal(result.status, 2)
    assert.ok(!result.stderr.includes(OLD_SECRET))
  }
  for (const id of ['m-plain', 'q-free', 'q-free-note', 'q-secret-note']) assert.equal(apply('--ids', id, '--decision', '文').status, 3, id)
  for (const id of usable) {
    assert.equal(apply('--ids', id, '--decision', `${id} の完全な文（本番は除く）`).status, 0, id)
  }
  const saved = read(box, 'records.jsonl').trimEnd().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(saved.map((r) => r.decision), usable.map((id) => `${id} の完全な文（本番は除く）`))
  assert.equal(read(box, 'candidates.jsonl'), before)
})

const described = (options, answer = '進める', over = {}) => ask({ options, ...over }, { answer })

test('候補は選んだ選択肢の説明だけを、マスクして上限つきで持つ', () => {
  const options = [
    { label: '進める', description: `${MAIL} の確認後に限る` },
    { label: '止める', description: '選んでいない説明' },
  ]
  const pick = (c) => [c.descriptions, c.descriptionsWithheld]
  const made = described(options)
  assert.deepEqual(pick(made), [[`進める: ${EMAIL_MARK} の確認後に限る`], null])
  // id と決定の文は、説明の有無で変えない。
  const bare = described([{ label: '進める' }, { label: '止める' }])
  assert.deepEqual([made.id, made.decision], [bare.id, bare.decision])
  assert.deepEqual(pick(bare), [[], null])
  // 複数選択は、選んだ分を選択肢の順に持つ。
  const both = described([{ label: 'A', description: '甲' }, { label: 'B', description: '乙' }], 'A, B', { multiSelect: true })
  assert.deepEqual(pick(both), [['A: 甲', 'B: 乙'], null])
  // 1 つでも秘密情報なら、一部だけを出さない。
  const hidden = described(
    [{ label: 'A', description: '甲' }, { label: 'B', description: `${OLD_SECRET} を使う` }], 'A, B', { multiSelect: true })
  assert.deepEqual(pick(hidden), [[], 'secret'])
  assert.ok(!JSON.stringify(hidden).includes(OLD_SECRET))
  const [long] = described([{ label: '進める', description: 'あ'.repeat(600) }]).descriptions
  assert.deepEqual([Array.from(long).length, long.endsWith('…')], [501, true])
  assert.deepEqual(pick(described(options, '自由な回答')), [[], null])
})

test('list は説明と、伏せた旨を出し、欄の無い古い行も読む', (t) => {
  const box = sandbox(t)
  const qa = (id, over) => row(id, { source: 'question-answer', hasNote: false, question: '架空の質問', ...over })
  put(box, 'candidates.jsonl', [
    qa('q-new', { descriptions: [`進める: ${MAIL} の確認後`], descriptionsWithheld: null }),
    qa('q-hidden', { descriptions: [], descriptionsWithheld: 'secret', hasNote: true, note: null, noteWithheld: 'secret' }),
    qa('q-raw', { descriptions: ['甲', `${OLD_SECRET} を使う`], hasNote: true, note: `${OLD_SECRET} も使う` }),
    qa('q-bad', { descriptions: [{ value: OLD_SECRET }] }),
    qa('q-old'),
  ])
  const { text, groups } = list(box)
  assert.ok(!text.includes(OLD_SECRET) && !text.includes(MAIL))
  const shown = new Map(groups[0].candidates.map((c) => [c.id, c]))
  const view = (id) => [shown.get(id).descriptions, shown.get(id).descriptionsWithheld, shown.get(id).noteWithheld]
  assert.deepEqual(view('q-new'), [[`進める: ${EMAIL_MARK} の確認後`], null, null])
  assert.deepEqual(view('q-hidden'), [null, 'secret', 'secret'])
  assert.deepEqual(view('q-raw'), [null, 'secret', 'secret'])
  assert.deepEqual(view('q-bad'), [null, null, null])
  assert.deepEqual(view('q-old'), [null, null, null])
})

test('list は伏せた印のある欄の本文を、残っていても出さない', (t) => {
  const box = sandbox(t)
  const body = '残ってはいけない本文'
  const qa = (id, over) => row(id, { source: 'question-answer', hasNote: false, question: '架空の質問', ...over })
  put(box, 'candidates.jsonl', [
    qa('q-note', { hasNote: true, note: `${body} 甲`, noteWithheld: 'secret' }),
    qa('q-question', { question: `${body} 乙`, questionWithheld: 'secret' }),
    qa('q-described', { descriptions: [`${body} 丙`], descriptionsWithheld: 'secret' }),
    qa('q-decision', { decision: `${body} 丁`, withheld: 'secret' }),
    qa('q-freeform', { decision: `${body} 戊`, withheld: 'freeform' }),
    qa('q-long', { decision: `${body} 己`, withheld: 'too-long' }),
  ])
  const { text, groups } = list(box)
  const shown = new Map(groups[0].candidates.map((c) => [c.id, c]))
  const pick = (id, key, mark) => [shown.get(id)[key], shown.get(id)[mark]]
  assert.deepEqual(pick('q-note', 'note', 'noteWithheld'), [null, 'secret'])
  assert.deepEqual(pick('q-question', 'question', 'questionNote'), [null, '秘密情報を含むため出さない'])
  assert.deepEqual(pick('q-described', 'descriptions', 'descriptionsWithheld'), [null, 'secret'])
  assert.deepEqual(pick('q-decision', 'decision', 'withheld'), [null, 'secret'])
  assert.deepEqual(pick('q-freeform', 'decision', 'withheld'), [null, 'freeform'])
  assert.deepEqual(pick('q-long', 'decision', 'withheld'), [null, 'too-long'])
  assert.ok(!text.includes(body))
})

test('伏せた印のある行の本文は、判断文の指定なしに記録へ入れない', (t) => {
  const box = sandbox(t)
  put(box, 'candidates.jsonl', [row('m-long', { withheld: 'too-long' })])
  const before = read(box, 'candidates.jsonl')
  assert.ok(list(box).groups[0].candidates[0].blockers.includes('decision'))
  assert.equal(cli(box, 'confirm-decisions', ['apply', '--ids', 'm-long']).status, 3)
  assert.equal(read(box, 'candidates.jsonl'), before)
  assert.throws(() => read(box, 'records.jsonl'), { code: 'ENOENT' })
})

test('旧版の行・記録・state.json を読んで抽出と一覧ができる', (t) => {
  const box = sandbox(t)
  put(box, 'candidates.jsonl', [row('q-old', { source: 'question-answer' })])
  put(box, 'records.jsonl', [record('r-old', { category: 'delete' })])
  writeFileSync(join(box.store, 'state.json'), `${JSON.stringify({ version: 1, files: {} })}\n`)
  mkdirSync(join(box.home, '.claude', 'projects'), { recursive: true })
  const extracted = cli(box, 'extract-decisions', [])
  assert.equal(extracted.status, 0, extracted.stderr)
  assert.equal(list(box).groups[0].candidates[0].id, 'q-old')
})

test('revoke は指定した active の記録を参照から外す', (t) => {
  const box = sandbox(t)
  put(box, 'records.jsonl', [record('r-1'), record('r-old', { status: 'superseded' }), record('r-other', { category: 'delete' })])
  const revoke = (ids) => cli(box, 'confirm-decisions', ['revoke', '--ids', ids])
  const before = read(box, 'records.jsonl')
  for (const ids of ['missing', 'r-old', 'r-1,missing', 'r-1,r-old']) {
    const result = revoke(ids)
    assert.deepEqual([result.status, result.stdout], [3, ''], ids)
    assert.equal(read(box, 'records.jsonl'), before)
  }
  assert.equal(cli(box, 'confirm-decisions', ['revoke', '--ids', 'r-1', '--scope', 'global']).status, 2)
  assert.equal(JSON.parse(lookup(box).stdout).result, 'found')
  const done = revoke('r-1')
  assert.deepEqual(withoutReport(done.stdout, 'confirm.revoke'), { result: 'revoked', ids: ['r-1'] })
  assert.equal(JSON.parse(lookup(box).stdout).result, 'none')
  const saved = read(box, 'records.jsonl').trimEnd().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(saved.map((r) => r.status), ['superseded', 'superseded', 'active'])
})

// ses_ の後ろは英数字だけなので、その形に収まる既知形式の偽値を使う。
const SESSION_SECRETS = [['AK', 'IA', 'ABCD'.repeat(4)], ['AS', 'IA', 'ABCD'.repeat(4)], ['AI', 'za', 'a1B2'.repeat(9).slice(0, 35)]]
  .map((parts) => ['ses_', ...parts].join(''))

test('ses_ 形式の sessionId も一般則以外の検査を通す', (t) => {
  const normal = `ses_${MIXED}`
  const made = (sessionId) => ask({}, { result: { sessionId } }).evidence.sessionId
  for (const sample of SESSION_SECRETS) assert.equal(made(sample), null, sample.slice(0, 8))
  assert.equal(made(normal), normal)

  const box = sandbox(t)
  const stored = [...SESSION_SECRETS, normal]
  put(box, 'candidates.jsonl', stored.map((sessionId, i) =>
    row(`q-${i}`, { evidence: { project: null, sessionId, file: null, line: null } })))
  const { text, groups } = list(box)
  for (const sample of SESSION_SECRETS) assert.ok(!text.includes(sample), sample.slice(0, 8))
  const shown = new Map(groups[0].candidates.map((c) => [c.id, c.evidence.sessionId]))
  assert.deepEqual(stored.map((_, i) => shown.get(`q-${i}`)), [null, null, null, normal])
})
