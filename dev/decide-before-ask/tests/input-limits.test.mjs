// decide-before-ask が読む入力の大きさの上限の回帰テスト。上限は引数で小さくし、巨大なファイルは作らない。
// データはすべて架空。置き場とログはテストごとの一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as zlib from 'node:zlib'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const load = (name) => import(pathToFileURL(join(SCRIPTS, 'lib', `${name}.mjs`)).href)
const { LIMITS, OversizeError } = await load('limits')
const { readEvents, readLines, firstCwd } = await load('log-sources')
const { readCodexEvents } = await load('codex-logs')
const { loadCandidates, loadStore, saveRecords, saveStore, StoreError } = await load('candidate-store')
const { loadRecords, RecordError, selectDecision } = await load('decision-records')
const { loadSqlite, readOpencodeDb } = await load('opencode-db')
const { extract } = await load('extract')
const { mask } = await load('mask')

const AT = '2000-06-01T00:00:00.000Z'
const sqlite = loadSqlite()

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'limits-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'projects')
  const store = join(dir, 'decisions')
  mkdirSync(join(root, 'proj', 'memory'), { recursive: true })
  mkdirSync(store, { mode: 0o700 })
  return { dir, root, store }
}

const collect = async (events) => {
  const all = []
  for await (const event of events) all.push(event)
  return all
}
const jsonl = (rows) => rows.map((row) => `${typeof row === 'string' ? row : JSON.stringify(row)}\n`).join('')

const answered = (id, extra = {}) => {
  const q = { question: '架空の質問', header: 'h', options: [{ label: '進める' }] }
  return {
    type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] },
    toolUseResult: { questions: [q], answers: { [q.question]: '進める' } }, sessionId: 's', timestamp: AT, ...extra,
  }
}
const LONG = JSON.stringify({ type: 'user', message: { content: 'あ'.repeat(2000) } })

test('上限の定数は、実在する数十 MB のログを読める大きさにする', () => {
  const MiB = 1024 * 1024
  assert.ok(LIMITS.lineBytes >= 64 * MiB && LIMITS.zstdBytes >= 512 * MiB)
  assert.ok(LIMITS.storeBytes >= 64 * MiB && LIMITS.memoryBytes >= MiB)
  assert.ok(LIMITS.measureEntries >= 1_000_000)
  assert.ok(LIMITS.pendingCalls >= 1000 && LIMITS.pendingBytes >= 4 * MiB && LIMITS.pendingBytes <= 32 * MiB)
})

test('長すぎる行は本文を持たずに長さだけを返し、続きの行は読める', async () => {
  const chunks = ['ab\n123', '456', '789\ncd\nxxxxxxx'].map((part) => Buffer.from(part))
  assert.deepEqual(await collect(readLines(chunks, { maxLineBytes: 5 })), [
    { text: 'ab', bytes: 3, terminated: true },
    { text: null, bytes: 10, terminated: true, oversize: true },
    { text: 'cd', bytes: 3, terminated: true },
    { text: null, bytes: 7, terminated: false, oversize: true },
  ])
  await assert.rejects(collect(readLines(chunks, { maxTotalBytes: 10 })), OversizeError)
})

test('Claude Code のログの長すぎる行は unknown にし、位置を進めて続きを読む', async (t) => {
  const box = sandbox(t)
  const path = join(box.root, 'proj', 'a.jsonl')
  writeFileSync(path, jsonl([LONG, answered('t1')]))
  const cursor = { offset: 0, line: 0 }
  const events = await collect(readEvents(path, cursor, { maxLineBytes: 1000 }))
  assert.deepEqual(events.map((e) => [e.type, e.reason ?? e.id, e.line]), [['unknown', 'oversize', 1], ['answer', 't1', 2]])
  assert.deepEqual(cursor, { offset: readFileSync(path).length, line: 2 })
  // 改行の無い末尾でも黙って捨てない。位置は進めない。
  writeFileSync(path, LONG)
  const tail = { offset: 0, line: 0 }
  assert.deepEqual((await collect(readEvents(path, tail, { maxLineBytes: 1000 }))).map((e) => e.reason), ['oversize'])
  assert.deepEqual(tail, { offset: 0, line: 0 })
  writeFileSync(path, jsonl([LONG, { cwd: '/架空' }]))
  assert.equal(await firstCwd(path, { maxLineBytes: 1000 }), '/架空')
})

const codexRows = (id) => {
  const questions = [{ id: 'a', question: '架空の質問', header: 'h', options: [{ label: '進める' }] }]
  return [
    { type: 'session_meta', payload: { id: 's' } },
    { type: 'response_item', payload: { type: 'function_call', name: 'request_user_input', call_id: id, arguments: JSON.stringify({ questions }) } },
    { type: 'response_item', timestamp: AT, payload: { type: 'function_call_output', call_id: id, output: JSON.stringify({ answers: { a: { answers: ['進める'] } } }) } },
  ]
}
const longTurn = { type: 'turn_context', payload: { cwd: `/${'a'.repeat(2000)}` } }

test('Codex のログは、長すぎる行が 1 つでもあればファイル全体を失敗にする', async (t) => {
  const box = sandbox(t)
  const path = join(box.dir, 'rollout-a.jsonl')
  // 作業場所の行を飛ばすと、別のリポジトリの範囲が付き得る。
  writeFileSync(path, jsonl([longTurn, ...codexRows('c1')]))
  await assert.rejects(collect(readCodexEvents(path, { maxLineBytes: 1000 })), OversizeError)
  // 素の jsonl は読みながら処理するので、総量の上限を掛けない。
  writeFileSync(path, jsonl(codexRows('c1')))
  assert.equal((await collect(readCodexEvents(path, { maxTotalBytes: 10 }))).length, 2)
})

test('圧縮ログは展開後の総量が上限を超えたら失敗にする', { skip: !zlib.zstdCompressSync && 'zstd が無い' }, async (t) => {
  const box = sandbox(t)
  const path = join(box.dir, 'rollout-a.jsonl.zst')
  writeFileSync(path, zlib.zstdCompressSync(Buffer.from(jsonl(codexRows('c1')))))
  await assert.rejects(collect(readCodexEvents(path, { maxTotalBytes: 100 })), OversizeError)
  assert.equal((await collect(readCodexEvents(path))).length, 2)
})

// 呼び出し id ごとの [session_meta を除く質問の行, 回答の行]。
const codexCall = (id) => codexRows(id).slice(1)
const unanswered = (ids) => [codexRows('s')[0], ...ids.map((id) => codexCall(id)[0])]
const answeredInTurn = (ids) => [codexRows('s')[0], ...ids.flatMap(codexCall)]
// 1 件の呼び出しが持つ量は、引数の長さより少し大きい。
const ARGUMENT_BYTES = Buffer.byteLength(codexCall('c1')[0].payload.arguments)

test('Codex の回答を待つ質問は、件数とバイト数の上限を超えたらファイル全体を失敗にする', async (t) => {
  const box = sandbox(t)
  const path = join(box.dir, 'rollout-a.jsonl')
  const read = (options) => collect(readCodexEvents(path, options))
  writeFileSync(path, jsonl(unanswered(['c1', 'c2', 'c3'])))
  assert.equal((await read({ maxPendingCalls: 3 })).length, 3)
  await assert.rejects(read({ maxPendingCalls: 2 }), OversizeError)
  await assert.rejects(read({ maxPendingBytes: ARGUMENT_BYTES * 3 - 1 }), OversizeError)
  assert.equal((await read({ maxPendingBytes: ARGUMENT_BYTES * 3 + 100 })).length, 3)
  // 回答された分と、同じ呼び出し id の出し直しは、待ちに数え続けない。
  const ids = Array.from({ length: 20 }, (_, i) => `c${i}`)
  const limits = { maxPendingCalls: 1, maxPendingBytes: ARGUMENT_BYTES + 100 }
  writeFileSync(path, jsonl(answeredInTurn(ids)))
  assert.equal((await read(limits)).filter((e) => e.type === 'answer').length, 20)
  writeFileSync(path, jsonl(unanswered(Array(20).fill('c1'))))
  assert.equal((await read(limits)).length, 20)
})

test('Codex の回答を待つ質問が持つ作業場所も、バイト数に数える', async (t) => {
  const box = sandbox(t)
  const path = join(box.dir, 'rollout-a.jsonl')
  const [meta, call] = unanswered(['c1'])
  for (const cwd of [longTurn.payload.cwd, [longTurn.payload.cwd]]) {
    writeFileSync(path, jsonl([meta, { type: 'turn_context', payload: { cwd } }, call]))
    await assert.rejects(collect(readCodexEvents(path, { maxPendingBytes: 1000 })), OversizeError)
  }
})

test('抽出は回答を待つ質問が多すぎる Codex のログを数え、他のファイルの結果を残す', async (t) => {
  const box = sandbox(t)
  const codexRoot = join(box.dir, 'codex')
  mkdirSync(join(codexRoot, 'sessions'), { recursive: true })
  // 上限を超える前に回答された質問も、このファイルからは採らない。
  const over = [...answeredInTurn(['a1']), ...['c1', 'c2', 'c3'].map((id) => codexCall(id)[0])]
  writeFileSync(join(codexRoot, 'sessions', 'rollout-a.jsonl'), jsonl(over))
  writeFileSync(join(codexRoot, 'sessions', 'rollout-b.jsonl'), jsonl(answeredInTurn(['b1', 'b2', 'b3'])))
  for (const limits of [{ pendingCalls: 2 }, { pendingBytes: ARGUMENT_BYTES * 2 + 100 }]) {
    const home = join(box.dir, Object.keys(limits)[0])
    const summary = await extract({ roots: [], codexRoots: [codexRoot], home, mask, limits })
    assert.deepEqual([summary.files.read, summary.files.unreadable, summary.unknown.oversize], [1, 1, 1])
    assert.equal(summary.candidates.added, 3)
  }
})

const candidateRow = (id) => ({ id, status: 'candidate' })
const record = (id) => ({
  id, category: 'merge', decision: '架空の決定', scope: 'global', source: 'memory', decidedAt: AT,
  expiresAt: null, status: 'active',
})

test('置き場のファイルが上限を超えたら、記録なしにせず失敗にする', (t) => {
  const box = sandbox(t)
  writeFileSync(join(box.store, 'records.jsonl'), jsonl([record('r-1')]))
  assert.throws(() => loadRecords(box.store, { maxBytes: 10 }), RecordError)
  rmSync(join(box.store, 'records.jsonl'))
  writeFileSync(join(box.store, 'candidates.jsonl'), jsonl([candidateRow('q-1')]))
  assert.throws(() => loadCandidates(box.store, { maxBytes: 10 }), StoreError)
  assert.throws(() => loadStore(box.store, { maxBytes: 10 }), StoreError)
  rmSync(join(box.store, 'candidates.jsonl'))
  writeFileSync(join(box.store, 'state.json'), '{"version":1,"files":{}}\n')
  assert.throws(() => loadStore(box.store, { maxBytes: 10 }), StoreError)
})

test('書いた後に上限を超える内容は書かない', (t) => {
  const box = sandbox(t)
  assert.throws(() => saveRecords(box.store, [record('r-1')], { maxBytes: 10 }), StoreError)
  assert.equal(existsSync(join(box.store, 'records.jsonl')), false)
  assert.throws(() => saveStore(box.store, [candidateRow('q-1')], new Map(), { maxBytes: 10 }), StoreError)
  assert.equal(existsSync(join(box.store, 'candidates.jsonl')), false)
  assert.equal(existsSync(join(box.store, 'state.json')), false)
  assert.equal(existsSync(join(box.store, '.lock')), false)
})

test('抽出は上限を超えた行とファイルを件数に数え、残りを続ける', async (t) => {
  const box = sandbox(t)
  writeFileSync(join(box.root, 'proj', 'a.jsonl'), jsonl([LONG, answered('t1')]))
  writeFileSync(join(box.root, 'proj', 'memory', 'big.md'), `---\ndescription: 架空の大きい方針\n---\n${'x'.repeat(2000)}\n`)
  writeFileSync(join(box.root, 'proj', 'memory', 'small.md'), '---\ndescription: 架空の方針\n---\n')
  const codexRoot = join(box.dir, 'codex')
  mkdirSync(join(codexRoot, 'sessions'), { recursive: true })
  writeFileSync(join(codexRoot, 'sessions', 'rollout-a.jsonl'), jsonl([longTurn, ...codexRows('c1')]))
  const options = {
    roots: [box.root], codexRoots: [codexRoot], home: box.store, mask, limits: { lineBytes: 1000, memoryBytes: 1000 },
  }
  const first = await extract(options)
  assert.deepEqual([first.files.read, first.files.unreadable, first.unknown.oversize], [2, 2, 3])
  assert.equal(first.candidates.added, 2)
  // 読めなかったファイルは位置を記録せず、次回も数える。
  const second = await extract(options)
  assert.deepEqual([second.files.skipped, second.files.unreadable, second.unknown.oversize], [2, 2, 2])
})

test('抽出は置き場が上限を超えると何も書かずに失敗する', async (t) => {
  const box = sandbox(t)
  writeFileSync(join(box.root, 'proj', 'a.jsonl'), jsonl([answered('t1')]))
  const options = { roots: [box.root], home: box.store, mask, limits: { storeBytes: 10 } }
  await assert.rejects(extract(options), StoreError)
  assert.equal(existsSync(join(box.store, 'candidates.jsonl')), false)
})

test('OpenCode の DB は、大きすぎる値を読まずに数え、件数と総量の超過は失敗にする',
  { skip: !sqlite && 'この Node では node:sqlite を使えない' }, async (t) => {
    const box = sandbox(t)
    const path = join(box.dir, 'opencode.db')
    const db = new sqlite.DatabaseSync(path)
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
    `)
    const part = (id) => ({
      type: 'tool', id, name: 'question', time: { created: 1, completed: 2 },
      state: {
        status: 'completed', input: { questions: [{ question: '架空の質問', options: [{ label: '進める' }] }] },
        metadata: { answers: [['進める']] },
      },
    })
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)').run('ses_1', `/${'d'.repeat(600)}`, 1)
    const insert = db.prepare("INSERT INTO session_message VALUES (?, 'ses_1', 'assistant', ?, ?)")
    insert.run('m1', 1, JSON.stringify({ content: [part('p1')] }))
    insert.run('m2', 2, JSON.stringify({ content: [{ type: 'text', text: 'x'.repeat(2000) }] }))
    db.close()
    const events = readOpencodeDb(path, { sqlite, maxValueBytes: 500 })
    assert.deepEqual(events.map((e) => [e.type, e.reason ?? null]), [['answer', null], ['unknown', 'oversize']])
    // 大きすぎる作業場所は持たない。
    assert.equal(events[0].result.cwd, null)
    assert.throws(() => readOpencodeDb(path, { sqlite, maxValueBytes: 500, maxRows: 1 }), OversizeError)
    assert.throws(() => readOpencodeDb(path, { sqlite, maxBytes: 100 }), OversizeError)

    const summary = await extract({
      roots: [], opencodeDbs: [path], home: box.store, mask, limits: { dbValueBytes: 500, dbRows: 1 },
    })
    assert.deepEqual([summary.files.read, summary.files.unreadable, summary.unknown.oversize], [0, 1, 1])
  })

test('同じ範囲の記録が大量にあっても 1 件を選べる', () => {
  const records = Array.from({ length: 500_000 }, (_, i) => record(`r-${i}`))
  records.push({ ...record('r-latest'), decidedAt: '2000-07-01T00:00:00.000Z' })
  const found = selectDecision(records, { category: 'merge', repo: 'sample/sample', now: new Date(AT) })
  assert.deepEqual([found.result, found.id], ['found', 'r-latest'])
})

test('1 行に大量の質問があるログも、理由を件数に数えて読み切る', async (t) => {
  const box = sandbox(t)
  const line = answered('t1')
  line.toolUseResult = { questions: Array(300_000).fill(0), answers: {} }
  writeFileSync(join(box.root, 'proj', 'a.jsonl'), jsonl([line]))
  const summary = await extract({ roots: [box.root], home: box.store, mask })
  assert.deepEqual([summary.files.read, summary.files.unreadable, summary.unknown.question], [1, 0, 300_000])
})

const counting = () => {
  const counter = { calls: 0 }
  counter.mask = (...args) => {
    counter.calls++
    return mask(...args)
  }
  return counter
}

test('抽出は候補が置き場の上限を超えた時点で止まり、以後を読まず何も書かない', async (t) => {
  const box = sandbox(t)
  const questions = Array.from({ length: 1000 }, (_, i) => ({ question: `架空の質問 ${i}`, options: [{ label: '進める' }] }))
  const line = answered('t1')
  line.toolUseResult = { questions, answers: Object.fromEntries(questions.map((q) => [q.question, '進める'])) }
  writeFileSync(join(box.root, 'proj', 'a.jsonl'), jsonl([line]))
  const codexRoot = join(box.dir, 'codex')
  mkdirSync(join(codexRoot, 'sessions'), { recursive: true })
  writeFileSync(join(codexRoot, 'sessions', 'rollout-a.jsonl.zst'), 'x')
  let opened = false
  const createDecompress = () => {
    opened = true
    return new PassThrough()
  }
  const baseline = counting()
  await extract({ roots: [], home: join(box.dir, 'baseline'), mask: baseline.mask })
  const counter = counting()
  await assert.rejects(
    extract({
      roots: [box.root], codexRoots: [codexRoot], home: box.store, mask: counter.mask, createDecompress,
      limits: { storeBytes: 2000 },
    }),
    { name: 'Error', message: 'candidates.jsonl が大きさの上限を超える' },
  )
  assert.equal(opened, false)
  // 上限は数件分なので、残りの質問は処理しない。
  assert.ok(counter.calls - baseline.calls < 100, `mask の呼び出しが多い: ${counter.calls}`)
  assert.equal(existsSync(join(box.store, 'candidates.jsonl')), false)
  assert.equal(existsSync(join(box.store, 'state.json')), false)
})

test('置き場の上限の判定は、既存の候補と区切りの改行も数える', async (t) => {
  const box = sandbox(t)
  writeFileSync(join(box.root, 'proj', 'a.jsonl'), jsonl([answered('t1')]))
  const codexRoot = join(box.dir, 'codex')
  mkdirSync(join(codexRoot, 'sessions'), { recursive: true })
  writeFileSync(join(codexRoot, 'sessions', 'rollout-a.jsonl.zst'), 'x')
  const candidates = join(box.store, 'candidates.jsonl')
  await extract({ roots: [box.root], home: box.store, mask })
  const rowBytes = statSync(candidates).size
  // 末尾に改行の無い既存の候補。state.json が同じ上限に収まる大きさにする。
  const existing = JSON.stringify({ ...candidateRow('q-old'), pad: 'x'.repeat(5000) })
  let opened = false
  const run = (storeBytes, roots = [box.root]) => {
    writeFileSync(candidates, existing)
    rmSync(join(box.store, 'state.json'), { force: true })
    opened = false
    const createDecompress = () => {
      opened = true
      return new PassThrough()
    }
    return extract({ roots, codexRoots: [codexRoot], home: box.store, mask, createDecompress, limits: { storeBytes } })
  }
  const exact = Buffer.byteLength(existing) + 1 + rowBytes
  await assert.rejects(run(exact - 1), StoreError)
  assert.equal(opened, false)
  assert.equal(readFileSync(candidates, 'utf8'), existing)
  assert.equal(existsSync(join(box.store, 'state.json')), false)
  assert.equal((await run(exact)).candidates.added, 1)
  assert.equal(statSync(candidates).size, exact)
  // 足す行が無ければ区切りも書かないため、既存が上限ちょうどでも失敗しない。
  assert.equal((await run(Buffer.byteLength(existing), [])).candidates.added, 0)
})

test('重複した候補は、置き場の上限の判定に数えない', async (t) => {
  const box = sandbox(t)
  for (const name of ['a', 'b', 'c']) writeFileSync(join(box.root, 'proj', `${name}.jsonl`), jsonl([answered('t1')]))
  await extract({ roots: [box.root], home: box.store, mask })
  const storeBytes = statSync(join(box.store, 'candidates.jsonl')).size
  rmSync(join(box.store, 'candidates.jsonl'))
  rmSync(join(box.store, 'state.json'))
  // state.json も同じ上限を受けるため、候補 1 件と位置の記録が入る大きさにする。
  const summary = await extract({ roots: [box.root], home: box.store, mask, limits: { storeBytes: storeBytes + 500 } })
  assert.deepEqual([summary.candidates.added, summary.candidates.duplicate], [1, 2])
})

test('読み切れなかったファイルの候補は、他のファイルの同じ回答を重複にしない', async (t) => {
  const box = sandbox(t)
  const codexRoot = join(box.dir, 'codex')
  mkdirSync(join(codexRoot, 'sessions'), { recursive: true })
  writeFileSync(join(codexRoot, 'sessions', 'rollout-a.jsonl'), jsonl([...codexRows('c1'), longTurn]))
  writeFileSync(join(codexRoot, 'sessions', 'rollout-b.jsonl'), jsonl(codexRows('c1')))
  const summary = await extract({
    roots: [], codexRoots: [codexRoot], home: box.store, mask, limits: { lineBytes: 1000 },
  })
  assert.deepEqual([summary.files.read, summary.candidates.added, summary.candidates.duplicate], [1, 1, 0])
})
