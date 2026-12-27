// decide-before-ask の extract-decisions.mjs（CLI の契約）と lib の回帰テスト。
// ログと memory はすべて架空のデータ。HOME・置き場・ログの置き場はテストごとの一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const CLI = join(SCRIPTS, 'extract-decisions.mjs')
const load = (name) => import(pathToFileURL(join(SCRIPTS, 'lib', `${name}.mjs`)).href)
const { mask, assertMaskWorks, FAKE_SECRETS } = await load('mask')
const { classify, isSessionOnly, matchLabels, parseMemory, cleanText } = await load('candidates')
const { scopeFromUrl, createScopeResolver } = await load('repo-scope')
const { writeAtomic } = await load('candidate-store')
const { extract } = await load('extract')

const AT = '2000-06-01T00:00:00.000Z'
const FAKE_MAIL = ['someone', '@', 'example.invalid'].join('')
const FAKE_VALUE = FAKE_SECRETS[1]
const skipAsRoot = { skip: process.getuid?.() === 0 && 'root は権限に関係なく読める' }

// git は利用者の設定と呼び出し元の GIT_* を使わせない。
const gitEnv = (home) => ({ PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' })
function git(box, ...args) {
  const r = spawnSync('git', args, { env: gitEnv(box.home), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'extract-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const root = join(home, '.claude', 'projects')
  const store = join(dir, 'decisions')
  mkdirSync(root, { recursive: true })
  return { dir, home, root, store }
}

function repo(box, name, url) {
  const cwd = join(box.dir, name)
  mkdirSync(cwd, { recursive: true })
  git(box, '-C', cwd, 'init', '-q')
  if (url) git(box, '-C', cwd, 'config', '--local', 'remote.origin.url', url)
  return cwd
}

const projectName = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-')
const jsonl = (lines) => lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join('')

function write(box, path, content) {
  const file = join(box.root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}
const log = (box, path, lines) => write(box, path, jsonl(lines))

const option = (label, description = `${label} の説明`) => ({ label, description })
const question = (text, over = {}) => ({
  question: text, header: '進め方', options: [option('進める'), option('止める')], multiSelect: false, ...over,
})

function answered(id, pairs, over = {}) {
  return {
    type: 'user',
    timestamp: AT,
    sessionId: 'session-1',
    cwd: '/nonexistent/sample',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    toolUseResult: {
      questions: pairs.map(([q]) => q),
      answers: Object.fromEntries(pairs.map(([q, a]) => [q.question, a])),
    },
    ...over,
  }
}
const simple = (id, over) => answered(id, [[question(`架空の質問 ${id}`), '進める']], over)

const memory = (description, extra = '') => `---\nname: sample\ndescription: ${description}\n${extra}---\n本文\n`

function run(box, args = [], env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    env: { ...gitEnv(box.home), DECIDE_BEFORE_ASK_HOME: box.store, ...env }, encoding: 'utf8', cwd: box.dir,
  })
}

function output(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.equal(r.stderr, '')
  assert.equal(r.stdout.split('\n').length, 2, `JSON 1 行でない: ${r.stdout}`)
  return withoutReport(r.stdout, 'extract')
}

const storeText = (box, name = 'candidates.jsonl') => readFileSync(join(box.store, name), 'utf8')
const rows = (box) => storeText(box).split('\n').filter(Boolean).map((line) => JSON.parse(line))
const mode = (path) => statSync(path).mode & 0o777
const snapshot = (dir) =>
  readdirSync(dir, { recursive: true }).sort().map((name) => {
    const info = lstatSync(join(dir, name))
    return [name, info.mtimeMs, info.isFile() ? readFileSync(join(dir, name), 'utf8') : null]
  })

test('質問への回答と memory を candidate として書き、件数を返す', (t) => {
  const box = sandbox(t)
  const cwd = repo(box, 'app', 'git@github.com:example-org/sample-app.git')
  const q = question('CI が成功したらマージするか', {
    header: 'マージ', options: [option('squash でマージする'), option('待つ')],
  })
  log(box, `${projectName(cwd)}/a.jsonl`, [answered('toolu_1', [[q, 'squash でマージする']], { cwd })])
  write(box, `${projectName(cwd)}/memory/note.md`, memory('"ログは 7 日で削除する"', 'metadata:\n  modified: 2000-01-02T03:04:05Z\n'))
  write(box, `${projectName(cwd)}/memory/MEMORY.md`, memory('索引は読まない'))

  assert.deepEqual(output(run(box)), {
    files: { read: 2, skipped: 0, remaining: 0, unreadable: 0 },
    candidates: { added: 2, duplicate: 0, sessionOnly: 0, withheld: 0, unknownScope: 0, uncategorized: 0 },
    unknown: {
      json: 0, shape: 0, question: 0, answer: 0, timestamp: 0, frontmatter: 0, description: 0,
      noQuestion: 0, asyncQuestion: 0, compressed: 0, sqlite: 0, schema: 0, oversize: 0,
    },
  })
  const [first, second] = rows(box)
  assert.match(first.id, /^q-[0-9a-f]{24}$/)
  assert.deepEqual({ ...first, id: null }, {
    id: null, category: 'merge', header: 'マージ', decision: 'マージ: squash でマージする', truncated: false, withheld: null,
    scope: 'repo:example-org/sample-app', source: 'question-answer', decidedAt: AT, expiresAt: null,
    status: 'candidate', sessionOnly: false,
    evidence: { project: projectName(cwd), sessionId: 'session-1', file: null, line: 1 },
    question: 'CI が成功したらマージするか', questionWithheld: null, hasNote: false, note: null, noteWithheld: null, descriptions: ['squash でマージする: squash でマージする の説明'], descriptionsWithheld: null,
  })
  assert.match(second.id, /^m-[0-9a-f]{24}$/)
  assert.deepEqual({ ...second, id: null }, {
    id: null, category: 'delete', header: null, decision: 'ログは 7 日で削除する', truncated: false, withheld: null,
    scope: 'repo:example-org/sample-app', source: 'memory', decidedAt: '2000-01-02T03:04:05Z', expiresAt: null,
    status: 'candidate', sessionOnly: false,
    evidence: { project: projectName(cwd), sessionId: null, file: 'note.md', line: null },
    question: null, questionWithheld: null, hasNote: false, note: null, noteWithheld: null, descriptions: [], descriptionsWithheld: null,
  })
})

test('再実行・state.json の削除・別ファイルの複製で増えず、既存行はそのまま残る', (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  write(box, 'proj/memory/note.md', memory('架空の決定'))
  output(run(box))
  const file = join(box.store, 'candidates.jsonl')
  // 人が status を変え、末尾の改行を落とした行も残る。
  const edited = storeText(box).replaceAll('"status":"candidate"', '"status": "rejected"').replace(/\n$/, '')
  writeFileSync(file, edited)

  assert.equal(output(run(box)).files.skipped, 2)
  rmSync(join(box.store, 'state.json'))
  log(box, 'other/b.jsonl', [simple('t1')])
  const again = output(run(box))
  assert.equal(again.candidates.added, 0)
  assert.equal(again.candidates.duplicate, 3)
  assert.equal(storeText(box), edited)

  log(box, 'other/c.jsonl', [simple('t2')])
  output(run(box))
  assert.ok(storeText(box).startsWith(`${edited}\n`))
  assert.equal(rows(box).length, 3)
})

test('records.jsonl にある id は足さず、records.jsonl は変えない', (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  output(run(box))
  const [{ id }] = rows(box)
  const record = {
    id, category: 'merge', decision: '架空の決定', scope: 'global', source: 'question-answer',
    decidedAt: AT, expiresAt: null, status: 'active',
  }
  const records = join(box.store, 'records.jsonl')
  writeFileSync(records, jsonl([record]), { mode: 0o644 })
  rmSync(join(box.store, 'candidates.jsonl'))
  rmSync(join(box.store, 'state.json'))
  const before = [readFileSync(records, 'utf8'), statSync(records).mtimeMs, mode(records)]
  assert.equal(output(run(box)).candidates.duplicate, 1)
  assert.deepEqual(rows(box), [])
  assert.deepEqual([readFileSync(records, 'utf8'), statSync(records).mtimeMs, mode(records)], before)
})

test('抽出中に別の実行が同じ候補を先に書いたら、added と内訳に数えず duplicate にする', async (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  output(run(box))
  const first = storeText(box)
  log(box, 'proj/b.jsonl', [simple('t2')])
  rmSync(box.store, { recursive: true })

  // ロックの前の読み取りより後で割り込ませるため、ログの本文をマスクする時点で書く。
  const interrupting = (text) => {
    if (text.includes('進める') && !existsSync(box.store)) {
      mkdirSync(box.store)
      writeFileSync(join(box.store, 'candidates.jsonl'), first)
    }
    return mask(text)
  }
  const { candidates } = await extract({ roots: [box.root], home: box.store, mask: interrupting })

  assert.deepEqual(candidates, {
    added: 1, duplicate: 1, sessionOnly: 0, withheld: 0, unknownScope: 1, uncategorized: 1,
  })
  assert.equal(rows(box).length, 2)
  assert.ok(storeText(box).startsWith(first))
})

test('追記分だけを読み、行番号は先頭から数える。未完の末尾の行は完成後に読む', (t) => {
  const box = sandbox(t)
  const file = log(box, 'proj/a.jsonl', [simple('t1'), { type: 'summary' }])
  const tail = JSON.stringify(simple('t3'))
  appendFileSync(file, `${JSON.stringify(simple('t2'))}\n${tail.slice(0, 20)}`)
  assert.equal(output(run(box)).candidates.added, 2)

  appendFileSync(file, tail.slice(20))
  const incomplete = output(run(box))
  assert.equal(incomplete.candidates.added, 0)
  assert.equal(incomplete.unknown.json, 0)

  appendFileSync(file, '\n')
  const done = output(run(box))
  assert.equal(done.candidates.added, 1)
  assert.equal(done.candidates.duplicate, 0)
  assert.deepEqual(rows(box).map((row) => row.evidence.line), [1, 3, 4])
})

test('短くなったファイルと置き換わったファイルは先頭から読む', (t) => {
  const box = sandbox(t)
  const file = log(box, 'proj/a.jsonl', [simple('t1'), simple('t2')])
  output(run(box))
  writeFileSync(file, jsonl([simple('t3')]))
  assert.equal(output(run(box)).candidates.added, 1)

  const next = join(box.dir, 'next.jsonl')
  writeFileSync(next, jsonl([simple('t4'), simple('t5'), simple('t6')]))
  renameSync(next, file)
  assert.equal(output(run(box)).candidates.added, 3)
  assert.deepEqual(rows(box).map((row) => row.evidence.line), [1, 2, 1, 1, 2, 3])
})

test('--limit-files を繰り返すと一括と同じ候補になり、読めないファイルがあっても進む', skipAsRoot, (t) => {
  const box = sandbox(t)
  const cwd = repo(box, 'app', 'https://github.com/example-org/sample-app')
  const project = projectName(cwd)
  chmodSync(log(box, `${project}/0.jsonl`, [simple('t0', { cwd })]), 0o000)
  log(box, `${project}/a.jsonl`, [simple('t1', { cwd })])
  log(box, `${project}/b.jsonl`, [simple('t2', { cwd })])
  write(box, `${project}/memory/note.md`, memory('架空の決定'))

  const seen = []
  for (let remaining = 1; remaining > 0; ) {
    const out = output(run(box, ['--limit-files', '1']))
    assert.equal(out.files.read, 1)
    assert.equal(out.files.unreadable, 1)
    ;({ remaining } = out.files)
    seen.push(remaining)
  }
  assert.deepEqual(seen, [2, 1, 0])
  const split = rows(box)

  rmSync(box.store, { recursive: true })
  output(run(box))
  const key = (row) => [row.id, row.scope]
  assert.deepEqual(split.map(key), rows(box).map(key))
  assert.ok(split.every((row) => row.scope === 'repo:example-org/sample-app'))
})

test('--limit-files は、追記され続けるログがあっても未読と後ろのファイルへ進む', (t) => {
  const box = sandbox(t)
  const first = log(box, 'proj/a.jsonl', [simple('a1')])
  const second = log(box, 'proj/b.jsonl', [simple('b1')])
  // mtime を固定し、時刻の分解能に依らないようにする。
  let time = 0
  utimesSync(first, 1, 1)
  utimesSync(second, 2, 2)
  const append = (file, id) => {
    appendFileSync(file, jsonl([simple(id)]))
    time += 1000
    utimesSync(file, time, time)
  }
  const step = () => output(run(box, ['--limit-files', '1'])).candidates.added

  assert.equal(step(), 1)
  append(first, 'a2')
  assert.equal(step(), 1)
  assert.deepEqual(rows(box).map((row) => row.evidence.line), [1, 1])
  // どちらも読んだ後は、前回の処理が古い方から読む。
  for (const n of [3, 4, 5]) {
    append(first, `a${n}`)
    append(second, `b${n}`)
    step()
  }
  // a の 2・3 行目、b の 2・3 行目、a の 4・5 行目の順で読む。
  assert.deepEqual(rows(box).map((row) => row.evidence.line), [1, 1, 2, 3, 2, 3, 4, 5])
})

test('memory の id は上限を掛ける前の文から作る', (t) => {
  const box = sandbox(t)
  const long = 'x'.repeat(2000)
  write(box, 'proj/memory/note.md', memory(long))
  output(run(box))
  write(box, 'proj/memory/note.md', memory(`${long} 今回だけ`))
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.candidates.sessionOnly], [1, 1])
  const [before, after] = rows(box)
  assert.notEqual(before.id, after.id)
  assert.deepEqual([before.decision.length, after.decision, after.withheld], [2000, null, 'too-long'])
})

test('選択肢に添えたメモは判定と確認用の note にだけ使う', (t) => {
  const box = sandbox(t)
  const q = question('架空の質問')
  const noted = (id, annotations) => answered(id, [], {
    toolUseResult: { questions: [q], answers: { [q.question]: '進める' }, annotations },
  })
  log(box, 'proj/a.jsonl', [
    noted('t1', { [q.question]: { notes: 'LEAKMARK 今回だけマージする' } }),
    noted('t2', { [q.question]: { notes: 1 } }),
    noted('t3', { '別の質問': { notes: '今回だけ' } }),
  ])
  const r = run(box)
  assert.equal(output(r).candidates.sessionOnly, 1)
  assert.deepEqual(rows(box).map((row) => [row.sessionOnly, row.expiresAt, row.category, row.decision]), [
    [true, AT, 'merge', '進め方: 進める'],
    [false, null, null, '進め方: 進める'],
    [false, null, null, '進め方: 進める'],
  ])
  for (const text of [r.stdout, r.stderr]) assert.ok(!text.includes('LEAKMARK'))
  assert.deepEqual(rows(box).map((row) => row.note), ['LEAKMARK 今回だけマージする', null, null])
  assert.deepEqual(rows(box).map((row) => row.hasNote), [true, true, false])
  assert.ok(rows(box).every((row) => !row.decision.includes('LEAKMARK')))
})

test('選ばれていない説明・preview・自由記述・memory の本文は残さず、出力は件数だけ', (t) => {
  const box = sandbox(t)
  const mark = 'LEAKMARK'
  const q = question('架空の質問 1', {
    options: [{ ...option('進める', '選んだ説明'), preview: `${mark} preview` }, option('止める', `${mark} 別`)],
  })
  const free = question('架空の質問 2')
  log(box, 'proj/a.jsonl', [
    answered('t1', [[q, '進める']]),
    answered('t2', [[free, `${mark} 自由記述`]]),
    `{ ${mark}`,
  ])
  write(box, 'proj/memory/note.md', `---\ndescription: 架空の決定\n---\n${mark} 本文\n`)
  const r = run(box)
  const out = output(r)
  assert.equal(out.candidates.withheld, 1)
  const free2 = rows(box).find((row) => row.withheld === 'freeform')
  assert.equal(free2.decision, null)
  assert.equal(free2.header, '進め方')
  assert.deepEqual(rows(box).map((row) => row.descriptions), [['進める: 選んだ説明'], [], []])
  assert.ok(!r.stdout.includes('選んだ説明'))
  for (const text of [r.stdout, r.stderr, storeText(box), storeText(box, 'state.json')]) assert.ok(!text.includes(mark))
})

test('秘密情報は文ごと伏せ、メールアドレスは置き換える', (t) => {
  const box = sandbox(t)
  const withToken = question('q1', { header: 'h', options: [option(`${FAKE_VALUE} を使う`)] })
  const withMail = question('q2', { header: `連絡 ${FAKE_MAIL}`, options: [option('送る')] })
  // 上限をまたぐ位置の秘密情報も、長すぎる扱いより先に検出する。
  log(box, 'proj/a.jsonl', [
    answered('t1', [[withToken, `${FAKE_VALUE} を使う`]]),
    answered('t2', [[withMail, '送る']], { sessionId: FAKE_VALUE }),
  ])
  write(box, 'proj/memory/long.md', memory(`${'あ'.repeat(1990)} ${FAKE_VALUE}`))
  write(box, `proj/memory/${FAKE_VALUE}.md`, memory(`宛先は ${FAKE_MAIL}`))
  const r = run(box)
  assert.equal(output(r).candidates.withheld, 2)
  for (const text of [r.stdout, r.stderr, storeText(box), storeText(box, 'state.json')]) {
    assert.ok(!text.includes(FAKE_VALUE) && !text.includes(FAKE_MAIL))
  }
  assert.ok(!storeText(box).includes(FAKE_VALUE.slice(0, 8)))
  const all = rows(box)
  assert.equal(all.filter((row) => row.withheld === 'secret' && row.decision === null && row.header === null).length, 2)
  assert.ok(all.some((row) => row.decision === '連絡 [メールアドレス]: 送る'))
  assert.ok(all.some((row) => row.decision === '宛先は [メールアドレス]' && row.evidence.file === null))
})

test('マスクは偽の値をすべて検出し、普通の文を変えない。壊れたマスクは自己テストで失敗する', () => {
  assert.doesNotThrow(() => assertMaskWorks(mask))
  for (const sample of FAKE_SECRETS) assert.equal(mask(sample).secret, true, sample.slice(0, 6))
  const broken = [
    (text) => ({ secret: false, text }),
    () => ({ secret: true, text: null }),
    (text) => (text.includes(FAKE_SECRETS[0]) ? { secret: false, text } : mask(text)),
    (text) => ({ ...mask(text), text: mask(text).secret ? null : text }),
  ]
  for (const candidate of broken) assert.throws(() => assertMaskWorks(candidate), /自己テスト/)
})

test('自己テストに失敗したら例外にし、置き場を作らない', async (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  const identity = (text) => ({ secret: false, text })
  await assert.rejects(extract({ roots: [box.root], home: box.store, mask: identity }), /自己テスト/)
  assert.ok(!existsSync(box.store))
})

test('置き場は 0700、ファイルは 0600 にする（umask 0 と緩い既存の権限）', (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  const previous = process.umask(0)
  t.after(() => process.umask(previous))
  const check = () => {
    assert.equal(mode(box.store), 0o700)
    for (const name of ['candidates.jsonl', 'state.json']) assert.equal(mode(join(box.store, name)), 0o600)
  }
  output(run(box))
  check()
  chmodSync(box.store, 0o755)
  for (const name of ['candidates.jsonl', 'state.json']) chmodSync(join(box.store, name), 0o644)
  assert.equal(output(run(box)).candidates.added, 0)
  check()
})

test('成功後に一時ファイルが残らず、rename に失敗しても元のファイルが残る', (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  output(run(box))
  assert.deepEqual(readdirSync(box.store).sort(), ['candidates.jsonl', 'state.json'])

  const file = join(box.store, 'candidates.jsonl')
  const before = storeText(box)
  const fail = () => { throw new Error('架空の失敗') }
  assert.throws(() => writeAtomic(file, 'x', { rename: fail }), /架空の失敗/)
  mkdirSync(join(box.store, 'dir'))
  assert.throws(() => writeAtomic(join(box.store, 'dir'), 'x'))
  assert.equal(storeText(box), before)
  assert.deepEqual(readdirSync(box.store).sort(), ['candidates.jsonl', 'dir', 'state.json'])
})

test('ログ側の内容と mtime は変えない', (t) => {
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [simple('t1')])
  write(box, 'proj/memory/note.md', memory('架空の決定'))
  const before = snapshot(box.home)
  output(run(box))
  assert.deepEqual(snapshot(box.home), before)
})

test('壊れた置き場と通常ファイル以外は終了コード 3 で、何も書かない', (t) => {
  const cases = [
    ['candidates.jsonl', '{ 壊れた行\n'],
    ['candidates.jsonl', '{"status":"candidate"}\n'],
    ['state.json', '{"version":2,"files":{}}'],
    ['state.json', 'x'],
    ['records.jsonl', '{}\n'],
  ]
  for (const [name, content] of cases) {
    const box = sandbox(t)
    log(box, 'proj/a.jsonl', [simple('t1')])
    mkdirSync(box.store, { mode: 0o755 })
    writeFileSync(join(box.store, name), content)
    const before = [snapshot(box.store), mode(box.store)]
    const r = run(box)
    assert.equal(r.status, 3, `${name}: ${content}`)
    assert.equal(r.stdout, '')
    assert.ok(!r.stderr.includes(box.dir))
    assert.deepEqual([snapshot(box.store), mode(box.store)], before)
  }
  const box = sandbox(t)
  mkdirSync(box.store)
  symlinkSync(join(box.dir, 'elsewhere'), join(box.store, 'candidates.jsonl'))
  assert.equal(run(box).status, 3)
  assert.ok(!existsSync(join(box.dir, 'elsewhere')))
})

test('引数と置き場の誤りは 2、root を読めなければ 3', (t) => {
  const box = sandbox(t)
  const bad = [['--x'], ['pos'], ['--limit-files', '0'], ['--limit-files', 'a'], ['--limit-files', '1', '--limit-files', '2']]
  for (const args of bad) assert.equal(run(box, args).status, 2, args.join(' '))
  assert.equal(run(box, [], { DECIDE_BEFORE_ASK_HOME: 'relative' }).status, 2)
  const missing = run(box, ['--root', join(box.dir, 'LEAKMARK')])
  assert.equal(missing.status, 3)
  assert.equal(missing.stdout, '')
  assert.ok(!missing.stderr.includes('LEAKMARK'))
  assert.ok(!existsSync(box.store))
})

test('git を実行できなければ案内して終了コード 3 で、何も書かない', (t) => {
  const box = sandbox(t)
  log(box, 'p/a.jsonl', [simple('toolu_1')])
  const empty = join(box.dir, 'empty-path')
  mkdirSync(empty)
  const r = run(box, [], { PATH: empty })
  assert.equal(r.status, 3)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /git を実行できない/)
  assert.equal(existsSync(box.store), false)
})

test('範囲は由来のリポジトリだけにし、特定できなければ unknown。active は作らない', (t) => {
  const box = sandbox(t)
  const app = repo(box, 'app', 'git@github.com:example-org/sample-app.git')
  const other = repo(box, 'other', 'ssh://git@github.com/example-org/other.git')
  const bare = repo(box, 'bare', null)
  log(box, 'mixed/a.jsonl', [simple('t1', { cwd: app }), simple('t2', { cwd: other }), simple('t3', { cwd: bare })])
  // project 名と一致しない cwd と、ログの無い project の memory は不明になる。
  write(box, 'mixed/memory/a.md', memory('決定 A'))
  write(box, 'nolog/memory/b.md', memory('決定 B'))
  assert.equal(output(run(box)).candidates.unknownScope, 3)
  assert.deepEqual(rows(box).map((row) => row.scope), [
    'repo:example-org/sample-app', 'repo:example-org/other', 'unknown', 'unknown', 'unknown',
  ])
  assert.ok(rows(box).every((row) => row.status === 'candidate'))
  assert.ok(!storeText(box).includes('global'))
})

test('remote の URL は github.com の owner/repo だけを返す', (t) => {
  const credential = ['https://user', ':', 'pw@github.com/example-org/sample-app.git'].join('')
  for (const url of [
    'git@github.com:example-org/sample-app', 'ssh://git@github.com:22/example-org/sample-app.git',
    'https://github.com/example-org/sample-app/', credential,
  ]) assert.equal(scopeFromUrl(url), 'repo:example-org/sample-app', url)
  for (const url of [
    'https://example.com/example-org/sample-app', 'https://github.com.example.com/a/b', 'git@gitlab.com:a/b.git',
    'https://github.com/a/b/c', '/tmp/repo', '',
  ]) assert.equal(scopeFromUrl(url), 'unknown', url)

  const box = sandbox(t)
  const resolve = createScopeResolver()
  for (const cwd of [join(box.dir, 'none'), 'relative', undefined, box.dir]) assert.equal(resolve(cwd), 'unknown')
})

test('回答は label と照合し、分け方が一意でなければ自由記述にする', () => {
  assert.deepEqual(matchLabels('甲', ['甲', '乙'], false), ['甲'])
  assert.equal(matchLabels('甲, 乙', ['甲', '乙'], false), null)
  assert.deepEqual(matchLabels('甲, 乙', ['甲', '乙'], true), ['甲', '乙'])
  assert.deepEqual(matchLabels('a, b, 乙', ['a, b', '乙'], true), ['a, b', '乙'])
  for (const [answer, labels] of [['甲と乙', ['甲', '乙']], ['甲, 他', ['甲']], ['甲, 甲', ['甲']], ['a, b', ['a', 'b', 'a, b']]]) {
    assert.equal(matchLabels(answer, labels, true), null, answer)
  }
})

test('類型は必ず聞くものを優先し、引ける類型は 1 つに決まるときだけ採る', () => {
  const cases = [
    ['有料プランでマージする', 'cost'],
    ['squash でマージする', 'merge'],
    ['保護の無いブランチへマージする', 'unprotected-merge'],
    ['マージ後にブランチを削除する', null],
    ['変数名を直す', null],
  ]
  for (const [text, category] of cases) assert.equal(classify(text), category, text)
})

test('セッション限りの許可は印を付け、期限を決定の日時にする', (t) => {
  for (const text of ['今回だけ', 'この PR では', '離席中はまかせる', 'just once']) assert.ok(isSessionOnly(text), text)
  for (const text of [
    '1回だけマージする', '1 回だけ許可', '今だけ許可', '今日だけ', 'just this once', 'Yes, this time only',
    'このタスク限り', 'このラン中はまかせる', '一時的に許可する',
  ]) assert.ok(isSessionOnly(text), text)
  for (const text of ['常に squash でマージする', '11回だけ再試行する']) {
    assert.ok(!isSessionOnly(text), text)
  }
  const box = sandbox(t)
  log(box, 'proj/a.jsonl', [answered('t1', [[question('今回だけ進めるか'), '進める']])])
  assert.equal(output(run(box)).candidates.sessionOnly, 1)
  const [row] = rows(box)
  assert.deepEqual([row.sessionOnly, row.expiresAt], [true, AT])
})

test('回答の無い質問・拒否・壊れた形は候補にせず、理由を数える', (t) => {
  const box = sandbox(t)
  const rejected = simple('t2')
  rejected.message.content[0].is_error = true
  log(box, 'proj/a.jsonl', [
    answered('t1', [], { toolUseResult: { questions: [question('constructor')], answers: {} } }),
    rejected,
    answered('t3', [], { toolUseResult: { questions: [question('q')], answers: 'x' } }),
    simple('t4', { timestamp: 'x' }),
  ])
  const out = output(run(box))
  assert.equal(out.candidates.added, 0)
  assert.deepEqual([out.unknown.answer, out.unknown.timestamp], [1, 1])
})

test('引用符の無い「 #」を含む memory は候補にせず、unknown に数える', (t) => {
  const box = sandbox(t)
  write(box, 'proj/memory/note.md', memory('架空の決定 #1 は今回だけ'))
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.unknown.description], [0, 1])
})

test('memory は引用符の有無を読み、推測が要る値は飛ばす', () => {
  for (const raw of ['値 A', '"値 A"', "'値 A'"]) assert.equal(parseMemory(memory(raw)).description, '値 A')
  for (const raw of ['|\n  長い値', '>-\n  長い値', '前半\n  後半', '']) {
    assert.deepEqual(parseMemory(memory(raw)), { unknown: 'description' }, raw)
  }
  for (const raw of ['架空の決定 #1 は今回だけ', '#1 の決定']) {
    assert.deepEqual(parseMemory(memory(raw)), { unknown: 'description' }, raw)
  }
  for (const raw of ['"架空の決定 #1 は今回だけ"', "'架空の決定 #1 は今回だけ'"]) {
    assert.equal(parseMemory(memory(raw)).description, '架空の決定 #1 は今回だけ')
  }
  assert.deepEqual(parseMemory('本文だけ'), { unknown: 'frontmatter' })
  assert.equal(parseMemory(memory('x', 'modified: 2000-01-01T00:00:00Z\n')).modified, null)
  const nested = memory('x', 'metadata:\n  modified: 2000-01-01T00:00:00Z\n  type: sample\n')
  assert.equal(parseMemory(nested).modified, '2000-01-01T00:00:00Z')
  assert.equal(cleanText(' a\u0007b\u200Bc\n\td\u202E '), 'abc d')
})

test('memory の継続行は空行やコメント行を挟んでも読まない', () => {
  const unknown = [
    'マージは自動で行う\n\n  ただし今回だけ', 'a\n\n\n  b', 'a\n  \n\n  b', '"a"\n\n  b', "'a'\n\n  b",
    'a\n# c\n  b', 'a\n\n# c\n\n  b', 'a\nただし今回だけ', 'a\n\nただし今回だけ',
  ]
  for (const raw of unknown) assert.deepEqual(parseMemory(memory(raw)), { unknown: 'description' }, JSON.stringify(raw))
  for (const extra of ['\nmetadata:\n  type: sample\n', '# c\n\nname: x\n', '\n']) {
    assert.equal(parseMemory(memory('a', extra)).description, 'a', JSON.stringify(extra))
  }
  assert.equal(parseMemory('---\ndescription: a\n\n---\n  字下げの本文\n').description, 'a')
  const nested = memory('x', 'metadata:\n  modified: 2000-01-01T00:00:00Z\n\n    続き\n')
  assert.equal(parseMemory(nested).modified, null)
})

test('空行を挟んで続く description の memory は候補にせず、unknown に数える', (t) => {
  const box = sandbox(t)
  write(box, 'proj/memory/note.md', memory('マージは自動で行う\n\n  ただし今回だけ'))
  const out = output(run(box))
  assert.deepEqual([out.candidates.added, out.unknown.description], [0, 1])
})

test('セッション限りは概念ごとに日本語と英語の形を検出する', () => {
  const cases = {
    pr: ['この PR のみ', '本 PR のみ', '本PRのみ', '当 PR のみ', '以下本 PR のみ', 'Merge this PR only', 'for this PR only', 'just this PR', 'only this pull request'],
    session: ['このセッション', '本セッションのみ', '当セッション限り', 'for this session only', 'current session'],
    conversation: ['この会話', '本会話のみ', '当会話のみ', 'in this conversation', 'this chat only'],
    time: ['今回', 'this time only', 'only this time', 'just this time'],
    now: ['今だけ', '今のみ', 'for now', 'for the time being', 'just for now'],
    today: ['今日だけ', '本日限り', '当日のみ', 'today only', 'only today', 'just for today'],
    task: ['このタスク', '本タスクのみ', '当タスク限り', '今のタスク', 'for this task only', 'the current task'],
    run: ['このラン', '本ランのみ', '当ラン限り', 'this run only', 'current run'],
    work: ['この作業', '本作業のみ', '当作業限り', 'this work only', 'for this operation'],
    temporary: ['一時的に許可', 'temporarily allow', 'a temporary exception'],
    away: ['離席中', "while I'm away", 'while I am away', 'while away', 'in my absence', 'while I’m AFK'],
    once: ['1 回だけ', '一度限り', 'just once', 'only once', 'this once', 'one time only', 'a one-time exception'],
  }
  for (const [concept, texts] of Object.entries(cases)) {
    for (const text of texts) assert.ok(isSessionOnly(text), `${concept}: ${text}`)
  }
})

test('セッション限りは対象の語に限定の語を付けた形も検出する', () => {
  for (const text of [
    'セッション限りで許可する', 'セッション中のみ許可', 'PR限りで許可', '作業中だけ許可', '会話限り', 'タスク中のみ',
    'このラン限り', 'ラン中だけ', '一回きり', '1 度きり', 'session only', 'session-only approval', 'for the session',
  ]) assert.ok(isSessionOnly(text), text)
})

test('セッション限りは語の部分一致では検出しない', () => {
  for (const text of [
    '本ランナーを使う', '当ランタイムを使う', '本番へマージする',
    '本番作業は常に確認する', '担当タスクを決める', '担当 PR を見る', '基本作業とする', '日本 PR 協会',
    'この project の方針', 'this project',
    'use formats consistently', 'for nowhere', 'temporal ordering', '11回だけ再試行する',
    '該当 PR をマージする', '該当タスク', '該当セッション', '割当タスク', '妥当作業', '不当タスク', '充当作業', '台本作業',
    '原本作業', '根本作業', '脚本作業', '抜本作業', '資本タスク', '標本作業', '製本作業', '弁当作業', '本当タスク',
    'プラン限りの機能', 'ベテラン中のみ', 'APR限り', '11回きり', 'for the sessions table',
  ]) assert.ok(!isSessionOnly(text), text)
})

test('指示語が付く名詞句は、列挙に無い名詞でもセッション限りにする', () => {
  for (const text of [
    'このプルリクはマージしてよい', 'このプルリクエストに限り削除してよい', 'このブランチは消してよい', 'この変更はマージしてよい',
    '今のブランチは消してよい', 'その変更は削除してよい', 'この ブランチは消してよい', 'merge this branch', 'delete these files',
    'このランナーは常に使う', 'このランダムな値', 'この prompt を使う', 'this process', 'this runner', 'this workflow',
  ]) assert.ok(isSessionOnly(text), text)
})

test('長く続く対象を指す名詞は、指示語が付いてもセッション限りにしない', () => {
  for (const text of [
    'このリポジトリでは常に squash でマージする', 'このリポでは常に squash', 'このプロジェクトの方針', 'この組織では必須',
    'このスキルは常に使う', 'この規約に従う', 'このルールを適用する', 'この方針で進める', 'この種類は任せる',
    'この類型は任せる', '今のルールのまま', 'その方針でよい',
    'この リポジトリでは常に squash', 'この repo では常に squash', 'in this repo always squash',
    'in this repository', 'this project', 'for these organizations', 'in this org', 'this skill', 'this rule',
    'these policies', 'this kind of change', 'this type of change', 'the current rule',
    // 除外の名詞だけの文は、一度きりの操作でも拾わない（確認の時に人が期限の有無を見る）。
    'このリポジトリは削除してよい',
  ]) assert.ok(!isSessionOnly(text), text)
})

test('除外の名詞があっても、別のセッション限りの表現があれば検出する', () => {
  for (const text of [
    'このリポでは今回だけ', 'このリポジトリではこのブランチを消してよい', 'in this repo, merge this branch',
    'in this project, just for now',
    // 除外の名詞で始まる別の語は除外しない。
    'このリポートは消してよい', 'このルールセットは削除してよい', 'このプロジェクトブランチは消してよい',
    'delete this report', 'delete this ruleset', 'delete this repo-local branch',
  ]) assert.ok(isSessionOnly(text), text)
})

test('場合・ようなと、指示代名詞・those もセッション限りにする', () => {
  for (const text of [
    'この場合はマージする', 'このような変更は任せる', 'これは消してよい', 'それをマージしてよい', 'あれは削除してよい',
    'あのブランチは消してよい', 'これらは消してよい', 'それらを削除してよい', 'これらのブランチは消してよい',
    'delete those branches', 'those can be merged',
    // 一度きりを指し得る形は除かない。
    'これからマージしてよい', 'これまでの変更は削除してよい', 'それ以外は削除してよい',
    'このリポではこれを消してよい',
  ]) assert.ok(isSessionOnly(text), text)
})

test('指示代名詞でも一度きりを指さない語は、セッション限りにしない', () => {
  for (const text of [
    'これからは常に squash でマージする', 'これからも squash でマージする', 'これまで通り squash でマージする',
    'これまでどおり進める', 'それぞれのリポで squash する', '指摘があれば直す',
    'これらのルールに従う', 'それらの方針で進める', 'あのリポジトリでは常に squash', 'those rules', 'those repositories',
    'make sure that tests pass',
  ]) assert.ok(!isSessionOnly(text), text)
})
