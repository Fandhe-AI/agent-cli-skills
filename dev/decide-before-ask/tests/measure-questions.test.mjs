// decide-before-ask の measure-questions.mjs（CLI の契約）と lib/log-sources.mjs の回帰テスト。
// ログはすべて架空のデータ。HOME とログの置き場はテストごとの一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync, cpSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withoutFailureReport, withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const CLI = join(SCRIPTS, 'measure-questions.mjs')
const loadLib = () => import(pathToFileURL(join(SCRIPTS, 'lib', 'log-sources.mjs')).href)

const AT = '2000-06-01T00:00:00.000Z'
let seq = 0
const nextId = (prefix) => `${prefix}-${++seq}`

const assistant = (content, over = {}, message = {}) => ({
  type: 'assistant',
  timestamp: AT,
  message: { id: nextId('msg'), role: 'assistant', content, stop_reason: 'tool_use', ...message },
  ...over,
})
const user = (content, over = {}) => ({ type: 'user', timestamp: AT, message: { role: 'user', content }, ...over })
const ask = (id, texts = ['架空の質問'], over = {}) =>
  assistant([{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: texts.map((question) => ({ question })) } }], over)
const answer = (id, texts = ['架空の質問'], over = {}) =>
  user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }], {
    toolUseResult: { answers: Object.fromEntries(texts.map((t) => [t, '架空の回答'])) },
    ...over,
  })
const reject = (id) =>
  user([{ type: 'tool_result', tool_use_id: id, content: 'no', is_error: true }], { toolUseResult: 'rejected' })
const say = (text, over = {}, message = {}) =>
  assistant([{ type: 'text', text }], over, { stop_reason: 'end_turn', ...message })
const launch = (skill) => assistant([{ type: 'tool_use', id: nextId('call'), name: 'Skill', input: { skill } }])
const command = (name) =>
  user(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>`)

const jsonl = (lines) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l)) + '\n').join('')

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dba-measure-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'user')
  const root = join(home, '.claude', 'projects')
  mkdirSync(root, { recursive: true })
  return { dir, home, root }
}

function log(root, path, lines) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof lines === 'string' ? lines : jsonl(lines))
  return file
}

const run = (box, args = []) =>
  spawnSync(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, HOME: box.home }, encoding: 'utf8', cwd: box.dir })

function output(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.equal(r.stderr, '')
  assert.equal(r.stdout.split('\n').length, 2, `JSON 1 行でない: ${r.stdout}`)
  return withoutReport(r.stdout, 'measure')
}

function measure(t, lines, args) {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', lines)
  return output(run(box, args))
}

test('呼び出し数と質問数を分けて数え、回答と対応づける', (t) => {
  const out = measure(t, [ask('q1', ['一', '二']), answer('q1', ['一', '二']), ask('q2'), answer('q2')])
  assert.deepEqual(out, {
    period: { since: null, until: null },
    files: { read: 1, unreadable: 0 },
    questions: {
      calls: 2, total: 3, answered: 3, unanswered: 0,
      origin: { skill: 0, spontaneous: 3, unknown: 0 },
      bySkill: {},
    },
    textQuestions: { approximate: true, note: '正規表現による概数', count: 0 },
    unknownLines: { json: 0, shape: 0, question: 0, answer: 0, timestamp: 0, oversize: 0 },
  })
})

test('同じ id は同一ファイル内でも別ファイルでも 1 回だけ数える', (t) => {
  const box = sandbox(t)
  const q = ask('q1')
  const text = say('どうするか。', {}, { id: 'msg-same' })
  log(box.root, 'proj/a.jsonl', [q, q, text])
  log(box.root, 'other/b.jsonl', [q, text])
  const out = output(run(box))
  assert.equal(out.files.read, 2)
  assert.equal(out.questions.calls, 1)
  assert.equal(out.questions.total, 1)
  assert.equal(out.textQuestions.count, 1)
})

test('複製の片方にだけ回答があれば回答済みにする', (t) => {
  const box = sandbox(t)
  const q = ask('q1')
  log(box.root, 'proj/a.jsonl', [q])
  log(box.root, 'proj/b.jsonl', [q, answer('q1')])
  assert.equal(output(run(box)).questions.answered, 1)
})

test('symlink・ハードリンク・同じ root の重ね指定で二重に数えず、別の root は合算する', (t) => {
  const box = sandbox(t)
  const file = log(box.root, 'proj/a.jsonl', [ask('q1')])
  symlinkSync(join(box.root, 'proj'), join(box.root, 'proj-link'))
  symlinkSync(file, join(box.root, 'proj', 'link.jsonl'))
  linkSync(file, join(box.root, 'proj', 'hard.jsonl'))
  // 直下のファイルへの symlink（名前順で先）は、実体のログを隠さない。
  symlinkSync(file, join(box.root, 'a-file-link'))
  const alias = join(box.dir, 'alias')
  symlinkSync(box.root, alias)
  const second = join(box.dir, 'second')
  log(second, 'proj/c.jsonl', [ask('q2')])
  const out = output(run(box, ['--root', box.root, '--root', box.root, '--root', alias, '--root', second]))
  assert.deepEqual(out.files, { read: 2, unreadable: 0 })
  assert.equal(out.questions.calls, 2)
})

test('直下の .jsonl だけを読み、サイドチェーンの行は数えない', (t) => {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [ask('side', ['一'], { isSidechain: true })])
  log(box.root, 'proj/sub/deep.jsonl', [ask('deep')])
  log(box.root, 'proj/a.json', [ask('ext')])
  log(box.root, 'top.jsonl', [ask('top')])
  const out = output(run(box))
  assert.deepEqual(out.files, { read: 1, unreadable: 0 })
  assert.equal(out.questions.calls, 0)
})

test('結果の行が無い・拒否・一部だけ回答は未回答にする', (t) => {
  const out = measure(t, [ask('q1'), ask('q2'), reject('q2'), ask('q3', ['一', '二']), answer('q3', ['一'])])
  assert.equal(out.questions.total, 4)
  assert.equal(out.questions.answered, 1)
  assert.equal(out.questions.unanswered, 3)
  assert.equal(out.unknownLines.answer, 0)
})

test('未知の形式は理由ごとに数えて集計を続け、対象外の type は数えない', (t) => {
  const broken = assistant([{ type: 'tool_use', id: 'bad', name: 'AskUserQuestion', input: {} }])
  const noAnswers = user([{ type: 'tool_result', tool_use_id: 'q1', content: 'x' }], { toolUseResult: {} })
  const out = measure(t, [
    '{ 壊れた行',
    { type: 'user' },
    broken,
    ask('q1'),
    noAnswers,
    ask('late', ['一'], { timestamp: '2000-13-01T00:00:00Z' }),
    { type: 'summary', summary: 'x' },
    user([{ type: 'tool_result', tool_use_id: 'other-tool', content: 'x' }]),
    ask('q2'),
  ])
  assert.deepEqual(out.unknownLines, { json: 1, shape: 1, question: 1, answer: 1, timestamp: 1, oversize: 0 })
  assert.equal(out.questions.calls, 2)
  assert.equal(out.questions.unanswered, 2)
})

test('LF だけで行を分け、長い行と末尾に改行の無い行も読む', (t) => {
  const separators = `前\u2028中\u2029後`
  const long = `${'あ'.repeat(60000)}か。`
  const lines = [ask('q1', [separators]), answer('q1', [separators]), say(long), ask('q2')]
  const out = measure(t, jsonl(lines).replace(/\n$/, ''))
  assert.equal(out.questions.total, 2)
  assert.equal(out.questions.answered, 1)
  assert.equal(out.textQuestions.count, 1)
  assert.equal(out.unknownLines.json, 0)
})

const originOf = (t, before, over) => measure(t, [...before, ask('q1', ['一'], over)]).questions

test('帰属: attributionSkill が最優先で、起動が無ければ自発', (t) => {
  const attributed = originOf(t, [launch('other-skill'), user('人の発言')], { attributionSkill: 'sample-skill' })
  assert.deepEqual(attributed.origin, { skill: 1, spontaneous: 0, unknown: 0 })
  assert.deepEqual(attributed.bySkill, { 'sample-skill': { derived: 1, uncertain: 0 } })
  assert.deepEqual(originOf(t, [user('人の発言')]).origin, { skill: 0, spontaneous: 1, unknown: 0 })
  assert.deepEqual(originOf(t, [user('<command-name>/clear</command-name>')]).origin, { skill: 0, spontaneous: 1, unknown: 0 })
})

test('帰属: 起動の後に人の発言が無ければスキル由来、あれば不明', (t) => {
  for (const start of [launch('sample-skill'), command('sample-skill')]) {
    const derived = originOf(t, [start])
    assert.deepEqual(derived.bySkill, { 'sample-skill': { derived: 1, uncertain: 0 } })
    const uncertain = originOf(t, [start, user([{ type: 'text', text: '人の発言' }])])
    assert.deepEqual(uncertain.origin, { skill: 0, spontaneous: 0, unknown: 1 })
    assert.deepEqual(uncertain.bySkill, { 'sample-skill': { derived: 0, uncertain: 1 } })
  }
})

test('帰属: 自動で入る user 行は人の発言に数えない', (t) => {
  const automatic = [
    user('本文', { isMeta: true }),
    user('要約', { isCompactSummary: true }),
    user('通知', { origin: { kind: 'task-notification' } }),
    user('<task-notification>x'),
    user('<local-command-stdout>x'),
    user('<command-name>/model</command-name>'),
    user('<bash-input>x'),
    user('<system-reminder>x'),
    user([{ type: 'tool_result', tool_use_id: 'x', content: 'x' }]),
  ]
  assert.equal(originOf(t, [launch('sample-skill'), ...automatic]).origin.skill, 1)
  const human = user('<bash-input>x', { origin: { kind: 'human' } })
  assert.equal(originOf(t, [launch('sample-skill'), human]).origin.unknown, 1)
})

const queued = (kind, over = {}, attachmentType = 'queued_command') => ({
  type: 'attachment',
  timestamp: AT,
  attachment: { type: attachmentType, prompt: '架空の発言', ...(kind ? { origin: { kind } } : {}) },
  ...over,
})

test('帰属: ターン中に送られた人の発言も人の発言に数える', (t) => {
  const out = originOf(t, [launch('sample-skill'), queued('human')])
  assert.deepEqual(out.origin, { skill: 0, spontaneous: 0, unknown: 1 })
  assert.deepEqual(out.bySkill, { 'sample-skill': { derived: 0, uncertain: 1 } })
})

test('帰属: 人以外の queued_command などの attachment は人の発言に数えない', (t) => {
  const automatic = [
    queued('task-notification'),
    queued('peer'),
    queued(null),
    queued('human', { isSidechain: true }),
    queued('human', {}, 'other'),
    { type: 'attachment' },
  ]
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [launch('sample-skill'), ...automatic, ask('q1')])
  const out = output(run(box))
  assert.deepEqual(out.questions.origin, { skill: 1, spontaneous: 0, unknown: 0 })
  assert.deepEqual(out.unknownLines, { json: 0, shape: 0, question: 0, answer: 0, timestamp: 0, oversize: 0 })
})

// 同じ id の複製を、ファイル名の割り当てを全通りに入れ替えて集計する。
function mergedOrigin(t, copies) {
  const permutations = (items) =>
    items.length < 2 ? [items] : items.flatMap((x, i) => permutations(items.toSpliced(i, 1)).map((p) => [x, ...p]))
  const q = ask('q-copy')
  const outputs = permutations(copies).map((order) => {
    const box = sandbox(t)
    order.forEach(({ before = [], over = {} }, i) =>
      log(box.root, `proj/${'abc'[i]}.jsonl`, [...before, { ...q, ...over }]))
    return output(run(box))
  })
  for (const out of outputs) assert.deepEqual(out, outputs[0])
  const { origin, bySkill } = outputs[0].questions
  return { origin, bySkill }
}

const result = (kind, bySkill = {}) => ({ origin: { skill: 0, spontaneous: 0, unknown: 0, [kind]: 1 }, bySkill })
const derived = (name) => ({ [name]: { derived: 1, uncertain: 0 } })
const uncertain = (name) => ({ [name]: { derived: 0, uncertain: 1 } })

test('帰属: 複製の結果はファイル名の順に依らず、起動と発言を知る側を採る', (t) => {
  const bare = {}
  const launched = { before: [launch('b-skill')] }
  const spoken = { before: [launch('b-skill'), user('人の発言')] }
  const attributed = { over: { attributionSkill: 'z-skill' } }
  assert.deepEqual(mergedOrigin(t, [bare, spoken]), result('unknown', uncertain('b-skill')))
  assert.deepEqual(mergedOrigin(t, [bare, launched]), result('skill', derived('b-skill')))
  assert.deepEqual(mergedOrigin(t, [bare, launched, spoken]), result('unknown', uncertain('b-skill')))
  assert.deepEqual(mergedOrigin(t, [bare, spoken, attributed]), result('skill', derived('z-skill')))
})

test('帰属: 同じ順位の複製は、名前のあるもの、名前が小さいものを採る', (t) => {
  const spoken = (name) => ({ before: [launch(name), user('人の発言')] })
  assert.deepEqual(
    mergedOrigin(t, [spoken('bad name'), spoken('b-skill'), spoken('a-skill')]),
    result('unknown', uncertain('a-skill')),
  )
  assert.deepEqual(
    mergedOrigin(t, [{ before: [launch('b-skill')] }, { before: [launch('a-skill')] }]),
    result('skill', derived('a-skill')),
  )
  assert.deepEqual(
    mergedOrigin(t, [{ over: { attributionSkill: 'b-skill' } }, { over: { attributionSkill: 'a-skill' } }]),
    result('skill', derived('a-skill')),
  )
})

test('帰属: 許可形式に合わない名前は不明にして出力しない', (t) => {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [launch('LEAK bad name'), ask('q1'), command('LEAK/x'), ask('q2', ['一'], { attributionSkill: 'LEAK bad' })])
  const r = run(box)
  const out = output(r)
  assert.deepEqual(out.questions.origin, { skill: 0, spontaneous: 0, unknown: 2 })
  assert.deepEqual(out.questions.bySkill, {})
  assert.ok(!r.stdout.includes('LEAK'))
})

test('期間は since を含み until を含まない。期間外の起動と回答も使う', (t) => {
  const at = (timestamp) => ({ timestamp })
  const lines = [
    launch('sample-skill'),
    ask('before', ['一'], at('2000-01-31T23:59:59Z')),
    ask('since', ['一'], at('2000-02-01T00:00:00Z')),
    say('よいか？', at('2000-02-01T00:00:00.000Z')),
    ask('until', ['一'], at('2000-03-01T00:00:00Z')),
    say('よいか？', at('2000-03-01T00:00:00Z')),
    answer('since', ['一'], at('2000-05-01T00:00:00Z')),
  ]
  const out = measure(t, lines, ['--since', '2000-02-01', '--until', '2000-03-01T00:00:00Z'])
  assert.deepEqual(out.period, { since: '2000-02-01T00:00:00Z', until: '2000-03-01T00:00:00Z' })
  assert.equal(out.questions.calls, 1)
  assert.equal(out.questions.answered, 1)
  assert.equal(out.questions.origin.skill, 1)
  assert.equal(out.textQuestions.count, 1)
})

test('本文末尾の疑問だけを概数に数える', (t) => {
  const counted = ['進めてよいか。', 'OK?', 'どちら？', '**どちらか。**', '（よいか？） \n\n', '前置き\nよいか?']
  const ignored = ['何か？ を調べた。', 'よいか？\n以上。', `よいか？${'）'.repeat(9)}`, '完了した。']
  const lines = [
    ...counted.map((text) => say(text)),
    ...ignored.map((text) => say(text)),
    say('よいか？', {}, { stop_reason: 'tool_use' }),
    say('よいか？', {}, { id: 'msg-two' }),
    say('以上。', {}, { id: 'msg-two' }),
  ]
  assert.equal(measure(t, lines).textQuestions.count, counted.length)
})

const snapshot = (dir) =>
  readdirSync(dir, { recursive: true }).sort().map((name) => {
    const stat = lstatSync(join(dir, name))
    return [name, stat.mtimeMs, stat.isFile() ? readFileSync(join(dir, name), 'utf8') : null]
  })

test('質問・回答・本文・壊れた行・パスは成功時も失敗時も出力しない', (t) => {
  const box = sandbox(t)
  const mark = 'LEAKMARK'
  const q = assistant([{
    type: 'tool_use', id: 'q1', name: 'AskUserQuestion',
    input: { questions: [{ question: `${mark} 質問`, header: mark, options: [{ label: mark }] }] },
  }])
  const answered = answer('q1', [], { toolUseResult: { answers: { [`${mark} 質問`]: `${mark} 回答` } } })
  log(box.root, `${mark}/${mark}.jsonl`, [q, answered, say(`${mark} よいか？`), `{ ${mark}`])
  const ok = run(box)
  assert.equal(output(ok).questions.answered, 1)
  assert.ok(!ok.stdout.includes(mark), `stdout: ${ok.stdout}`)
  for (const args of [[`--${mark}`], ['--since', mark], ['--root', join(box.dir, mark)], [mark]]) {
    const r = run(box, args)
    assert.ok(!r.stdout.includes(mark), `stdout: ${r.stdout}`)
    assert.ok(!r.stderr.includes(mark), `stderr: ${r.stderr}`)
  }
})

test('ログ側のファイル一覧・内容・mtime を変えない', (t) => {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [ask('q1'), '{ 壊れた行'])
  const before = snapshot(box.home)
  output(run(box))
  assert.deepEqual(snapshot(box.home), before)
})

test('壊れた symlink と通常ファイル以外は unreadable に数えて続ける', (t) => {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [ask('q1')])
  log(box.root, 'zz-proj/b.jsonl', [ask('q2')])
  // ディレクトリを指す .jsonl は、指す先の project を隠さない。
  symlinkSync(join(box.root, 'zz-proj'), join(box.root, 'proj', 'dir.jsonl'))
  symlinkSync(join(box.dir, 'none'), join(box.root, 'proj', 'broken.jsonl'))
  symlinkSync(join(box.dir, 'none'), join(box.root, 'broken-project'))
  mkdirSync(join(box.root, 'proj', 'x.jsonl'))
  const out = output(run(box))
  assert.deepEqual(out.files, { read: 2, unreadable: 4 })
  assert.equal(out.questions.calls, 2)
})

test('別名の root を重ねて渡しても unreadable は増えない', (t) => {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [ask('q1')])
  symlinkSync(join(box.dir, 'none'), join(box.root, 'proj', 'broken.jsonl'))
  symlinkSync(join(box.dir, 'none'), join(box.root, 'broken-project'))
  const alias = join(box.dir, 'alias')
  symlinkSync(box.root, alias)
  const out = output(run(box, ['--root', box.root, '--root', alias]))
  assert.deepEqual(out.files, { read: 1, unreadable: 2 })
  assert.equal(out.questions.total, 1)
})

const skipAsRoot = { skip: process.getuid?.() === 0 && 'root は権限に関係なく読める' }

test('開けないファイルと一覧できない project は unreadable に数えて続ける', skipAsRoot, (t) => {
  const box = sandbox(t)
  log(box.root, 'proj/a.jsonl', [ask('q1')])
  const file = log(box.root, 'proj/b.jsonl', [ask('q2')])
  log(box.root, 'locked/c.jsonl', [ask('q3')])
  const locked = join(box.root, 'locked')
  try {
    chmodSync(file, 0o000)
    chmodSync(locked, 0o000)
    const out = output(run(box))
    assert.deepEqual(out.files, { read: 1, unreadable: 2 })
    assert.equal(out.questions.calls, 1)
  } finally {
    chmodSync(file, 0o600)
    chmodSync(locked, 0o700)
  }
})

test('引数の誤りは 2、root を読めなければ 3 で、標準出力は空', (t) => {
  const box = sandbox(t)
  const usage = [
    ['--unknown'], ['extra'], ['--since'], ['--since', '2000-02-30'], ['--until', '2000-01-01T00:00:00+09:00'],
    ['--since', '2000-01-01', '--since', '2000-01-02'], ['--until', '2000-01-01', '--until', '2000-01-02'],
    ['--since', '2000-01-02', '--until', '2000-01-02'],
  ]
  const cases = [...usage.map((args) => [args, 2]), [['--root', join(box.dir, 'missing')], 3]]
  for (const [args, status] of cases) {
    const r = run(box, args)
    assert.equal(r.status, status, `${args.join(' ')}: ${r.stderr}`)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /^エラー: /)
  }
})

test('mapLimit は同時実行数を上限以下に保ち、入力順で返す', async () => {
  const { mapLimit } = await loadLib()
  const pending = []
  let active = 0
  let max = 0
  const done = mapLimit([0, 1, 2, 3, 4], 2, (item) => {
    max = Math.max(max, ++active)
    return new Promise((resolve) => pending.push(() => { active--; resolve(item * 10) }))
  })
  // 後から始まったものを先に終わらせ、完了順と入力順を食い違わせる。
  for (let released = 0; released < 5; released++) {
    await new Promise((resolve) => setImmediate(resolve))
    pending.pop()()
  }
  assert.deepEqual(await done, [0, 10, 20, 30, 40])
  assert.equal(max, 2)
})

// 上限の値だけを小さくした写しの CLI を実行する。
function runLimited(box, limit) {
  const copy = join(box.dir, `scripts-${limit}`)
  cpSync(SCRIPTS, copy, { recursive: true })
  const file = join(copy, 'lib', 'limits.mjs')
  const source = readFileSync(file, 'utf8')
  const replaced = source.replace(/measureEntries: [\d_]+/, `measureEntries: ${limit}`)
  assert.notEqual(replaced, source, 'measureEntries が無い')
  writeFileSync(file, replaced)
  return spawnSync(process.execPath, [join(copy, 'measure-questions.mjs')],
    { env: { PATH: process.env.PATH, HOME: box.home }, encoding: 'utf8', cwd: box.dir })
}

test('集計で持つ件数がファイルをまたいで上限を超えたら、切らずに固定の文で失敗する', (t) => {
  const box = sandbox(t)
  // 持つのは質問文 2 件・回答 1 件と回答のキー 2 件・本文 1 件・通常のツール結果 1 件。
  log(box.root, 'proj/a.jsonl', [ask('q1', ['一', '二']), answer('q1', ['一', '二']), say('どうか。')])
  log(box.root, 'proj/b.jsonl', [user([{ type: 'tool_result', tool_use_id: 'other', content: 'ok' }])])
  const fits = output(runLimited(box, 7))
  assert.deepEqual([fits.questions.total, fits.questions.answered, fits.textQuestions.count], [2, 2, 1])
  const over = runLimited(box, 6)
  assert.deepEqual([over.status, over.stdout], [3, ''])
  assert.equal(withoutFailureReport(over.stderr, 'measure'), 'エラー: 集計で持つ件数が上限を超えた。--root で読むログを減らす\n')
})
