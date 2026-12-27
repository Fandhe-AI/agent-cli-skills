// decide-before-ask の confirm-decisions.mjs（CLI の契約）と置き場のロックの回帰テスト。
// 候補と記録はすべて架空のデータ。HOME・置き場はテストごとの一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const load = (name) => import(pathToFileURL(join(SCRIPTS, 'lib', `${name}.mjs`)).href)
const { mask } = await load('mask')
const { extract } = await load('extract')

const AT = '2000-06-01T00:00:00.000Z'
const LATER = '2001-06-01T00:00:00.000Z'
const FUTURE = '2999-01-01T00:00:00Z'
const REPO = 'repo:example-org/sample-app'
const ALWAYS_ASK = ['secrets', 'cost', 'legal', 'visibility', 'safety-gate']

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'confirm-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const root = join(home, '.claude', 'projects')
  const store = join(dir, 'decisions')
  mkdirSync(root, { recursive: true })
  mkdirSync(store, { mode: 0o700 })
  return { dir, home, root, store }
}

const candidate = (id, over = {}) => ({
  id, category: 'merge', header: '進め方', decision: `進め方: ${id}`, withheld: null, scope: REPO,
  source: 'memory', decidedAt: AT, expiresAt: null, status: 'candidate', sessionOnly: false,
  evidence: { project: 'sample-project', sessionId: 'session-1', file: null, line: 1 }, ...over,
})
const record = (id, over = {}) => ({
  id, category: 'merge', decision: `記録: ${id}`, scope: REPO, source: 'memory', decidedAt: AT,
  expiresAt: null, status: 'active', ...over,
})

const jsonl = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join('')
const file = (box, name) => join(box.store, name)
const put = (box, name, content) => writeFileSync(file(box, name), content)
const read = (box, name) => (existsSync(file(box, name)) ? readFileSync(file(box, name), 'utf8') : null)
const rows = (box, name) => read(box, name).replace(/\n$/, '').split('\n').map((line) => JSON.parse(line))
const snapshot = (box) => readdirSync(box.store).sort().map((name) => [name, read(box, name)])

function seed(box, candidates, records) {
  put(box, 'candidates.jsonl', jsonl(candidates))
  if (records) put(box, 'records.jsonl', jsonl(records))
}

const OPERATIONS = { 'confirm-decisions': 'confirm', 'extract-decisions': 'extract', 'lookup-decision': 'lookup' }
function cli(box, name, args) {
  const result = spawnSync(process.execPath, [join(SCRIPTS, `${name}.mjs`), ...args], {
    env: { PATH: process.env.PATH, HOME: box.home, DECIDE_BEFORE_ASK_HOME: box.store }, encoding: 'utf8', cwd: box.dir,
  })
  const operation = name === 'confirm-decisions' ? `confirm.${args[0]}` : OPERATIONS[name]
  return { ...result, operation }
}
const run = (box, ...args) => cli(box, 'confirm-decisions', args)

function ok(result) {
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trimEnd().split('\n').length, 1)
  return withoutReport(result.stdout, result.operation)
}
function fails(box, status, ...args) {
  const before = snapshot(box)
  const result = run(box, ...args)
  assert.equal(result.status, status, `${args.join(' ')}: ${result.stderr}`)
  assert.equal(result.stdout, '')
  assert.deepEqual(snapshot(box), before)
  return result.stderr
}
const lookup = (box, category) =>
  ok(cli(box, 'lookup-decision', ['--category', category, '--repo', 'example-org/sample-app']))

const memory = (box, description) => {
  const path = join(box.root, 'sample-project', 'memory', 'sample.md')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `---\nname: sample\ndescription: ${description}\n---\n本文\n`)
}

test('ロックがあると抽出は終了コード 3 で、候補と位置を変えない', (t) => {
  const box = sandbox(t)
  memory(box, '架空の方針')
  seed(box, [candidate('q-1')])
  put(box, '.lock', '')
  const before = snapshot(box)
  const result = cli(box, 'extract-decisions', [])
  assert.equal(result.status, 3, result.stderr)
  assert.deepEqual(snapshot(box), before)
})

test('抽出の途中で見送りになった候補は、抽出後も見送りのまま', async (t) => {
  const box = sandbox(t)
  const marker = '割り込みの目印'
  memory(box, marker)
  seed(box, [candidate('q-1')])
  const interleaved = (text, ...rest) => {
    if (String(text).includes(marker)) seed(box, [candidate('q-1', { status: 'rejected' })])
    return mask(text, ...rest)
  }
  await extract({ roots: [box.root], home: box.store, mask: interleaved })
  const after = rows(box, 'candidates.jsonl')
  assert.equal(after.length, 2)
  assert.equal(after[0].status, 'rejected')
  assert.equal(existsSync(file(box, '.lock')), false)
})

test('指定した候補だけが 8 キーの記録になる', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1'), candidate('q-2', { category: 'delete' }), candidate('q-3', { category: 'archive' })])
  const source = read(box, 'candidates.jsonl')
  assert.deepEqual(ok(run(box, 'apply', '--ids', 'q-1')), { result: 'applied', ids: ['q-1'], superseded: [] })
  assert.deepEqual(rows(box, 'records.jsonl'), [record('q-1', { decision: '進め方: q-1' })])
  assert.equal(read(box, 'candidates.jsonl'), source)
  assert.equal(lookup(box, 'merge').decision, '進め方: q-1')
  assert.equal(lookup(box, 'delete').result, 'none')
  assert.equal(statSync(file(box, 'records.jsonl')).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(box.store).sort(), ['candidates.jsonl', 'records.jsonl'])
})

test('全件指定は無く、引数の誤りは 2、候補に無い指定は 3', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1')], [record('r-1', { category: 'delete' })])
  for (const args of [
    ['apply'], ['apply', '--ids', ''], ['apply', '--ids', 'q-1,'], ['apply', '--ids', 'q-1,q-1'],
    ['apply', '--ids', 'q-1', '--ids', 'q-1'], ['apply', '--ids', 'q-1', '--all'], ['apply', '--ids', 'q-1', 'q-2'],
    ['reject'], ['reject', '--ids', 'q-1', '--scope', REPO], ['list', '--ids', 'q-1'], ['list', 'extra'], ['approve'], [],
    ['apply', '--ids', 'q-1', '--scope', 'unknown'], ['apply', '--ids', 'q-1', '--expires', 'never'],
  ]) fails(box, 2, ...args)
  for (const id of ['all', '*', '1', 'q']) {
    fails(box, 3, 'apply', '--ids', id)
    fails(box, 3, 'reject', '--ids', id)
  }
})

test('不適な id が混ざると何も書かず、何番目かを示す', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1'), candidate('q-2', { category: null })])
  assert.match(fails(box, 3, 'apply', '--ids', 'q-1,q-2'), /--ids の 2 番目/)
  assert.match(fails(box, 3, 'reject', '--ids', 'q-1,none'), /--ids の 2 番目/)
})

test('同じ類型と範囲の active は superseded になる', (t) => {
  const box = sandbox(t)
  const others = [record('other-category', { category: 'delete' }), record('other-scope', { scope: 'global' })]
  seed(box, [candidate('q-1')], [
    record('old'), record('upper', { scope: 'repo:Example-Org/Sample-App' }), record('newer', { decidedAt: LATER }),
    ...others,
  ])
  assert.deepEqual(ok(run(box, 'apply', '--ids', 'q-1')).superseded, ['old', 'upper', 'newer'])
  const after = rows(box, 'records.jsonl')
  assert.deepEqual(after.filter((r) => r.status === 'superseded').map((r) => r.id), ['old', 'upper', 'newer'])
  assert.deepEqual(after.slice(3, 5), others)
  assert.equal(lookup(box, 'merge').id, 'q-1')
})

test('同じ呼び出しで類型と範囲が重なる指定は拒否する', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1'), candidate('q-2'), candidate('q-3', { scope: 'unknown' })])
  fails(box, 3, 'apply', '--ids', 'q-1,q-2')
  fails(box, 3, 'apply', '--ids', 'q-1,q-3', '--scope', REPO)
})

test('--scope で範囲の分からない候補を有効にできる', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1', { scope: 'unknown' })])
  fails(box, 3, 'apply', '--ids', 'q-1')
  ok(run(box, 'apply', '--ids', 'q-1', '--scope', 'org:example-org'))
  assert.equal(rows(box, 'records.jsonl')[0].scope, 'org:example-org')
})

test('セッション限りは将来の期限を指定したときだけ有効にできる', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1', { sessionOnly: true, decidedAt: LATER, expiresAt: AT })], [record('old')])
  fails(box, 3, 'apply', '--ids', 'q-1')
  fails(box, 3, 'apply', '--ids', 'q-1', '--expires', AT)
  ok(run(box, 'apply', '--ids', 'q-1', '--expires', FUTURE))
  const [old, added] = rows(box, 'records.jsonl')
  assert.equal(old.status, 'active')
  assert.equal(added.expiresAt, FUTURE)
})

test('期限付きの有効化は常設の記録を残し、期限後はそれが再び効く', async (t) => {
  const { selectDecision } = await load('decision-records')
  const box = sandbox(t)
  seed(box, [candidate('q-1', { sessionOnly: true, decidedAt: LATER })], [
    record('forbid'), record('wide', { scope: 'global' }),
    record('shorter', { expiresAt: '2998-01-01T00:00:00Z' }),
  ])
  assert.deepEqual(ok(run(box, 'apply', '--ids', 'q-1', '--expires', FUTURE)).superseded, ['shorter'])
  assert.equal(lookup(box, 'merge').id, 'q-1')
  const after = selectDecision(rows(box, 'records.jsonl'), {
    category: 'merge', repo: 'example-org/sample-app', now: new Date(FUTURE),
  })
  assert.equal(after.id, 'forbid')
})

test('残る記録より新しくない期限付きの候補は拒否する', (t) => {
  for (const decidedAt of [AT, LATER]) {
    const box = sandbox(t)
    seed(box, [candidate('q-1')], [record('forbid', { decidedAt })])
    assert.match(fails(box, 3, 'apply', '--ids', 'q-1', '--expires', FUTURE), /残る記録より新しくない/)
  }
})

test('過去の期限では既存の active が置き換わらない', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1')], [record('old')])
  fails(box, 3, 'apply', '--ids', 'q-1', '--expires', AT)
})

test('必ず聞く類型は有効にできないが、見送れる', (t) => {
  const box = sandbox(t)
  seed(box, ALWAYS_ASK.map((category) => candidate(`q-${category}`, { category })))
  for (const category of ALWAYS_ASK) {
    fails(box, 3, 'apply', '--ids', `q-${category}`)
    fails(box, 3, 'apply', '--ids', `q-${category}`, '--scope', 'global', '--expires', FUTURE)
  }
  ok(run(box, 'reject', '--ids', ALWAYS_ASK.map((category) => `q-${category}`).join(',')))
  assert.ok(rows(box, 'candidates.jsonl').every((row) => row.status === 'rejected'))
})

test('不完全・見送り済み・有効化済みの候補は有効にできない', (t) => {
  const box = sandbox(t)
  const bad = [
    candidate('q-category', { category: null }), candidate('q-unknown-category', { category: 'other' }),
    candidate('q-decision', { decision: null }), candidate('q-blank', { decision: ' ' }),
    candidate('q-scope', { scope: 'unknown' }), candidate('q-rejected', { status: 'rejected' }),
    candidate('q-applied'), candidate('q-source', { source: 'other' }),
  ]
  seed(box, bad, [record('q-applied', { category: 'delete' })])
  for (const { id } of bad) fails(box, 3, 'apply', '--ids', id)
  fails(box, 3, 'reject', '--ids', 'q-rejected')
  fails(box, 3, 'reject', '--ids', 'q-applied')
})

test('見送りは対象の行だけを書き換え、再抽出でも復活しない', (t) => {
  const box = sandbox(t)
  memory(box, '架空の方針')
  ok(cli(box, 'extract-decisions', []))
  const [extracted] = rows(box, 'candidates.jsonl')
  const other = '{"id":"q-keep",  "status":"candidate"}'
  put(box, 'candidates.jsonl', `${other}\n${JSON.stringify(extracted)}`)
  assert.deepEqual(ok(run(box, 'reject', '--ids', extracted.id)), { result: 'rejected', ids: [extracted.id] })
  const after = `${other}\n${JSON.stringify({ ...extracted, status: 'rejected' })}`
  assert.equal(read(box, 'candidates.jsonl'), after)
  rmSync(file(box, 'state.json'))
  assert.equal(ok(cli(box, 'extract-decisions', [])).candidates.added, 0)
  assert.equal(read(box, 'candidates.jsonl'), after)
  const listed = ok(run(box, 'list'))
  assert.deepEqual(listed.groups.flatMap((group) => group.candidates.map((c) => c.id)), ['q-keep'])
  assert.equal(listed.hidden.rejected, 1)
})

test('一覧は類型と範囲でまとめ、通し番号と理由と食い違いを出す', (t) => {
  const box = sandbox(t)
  seed(box, [
    candidate('q-2', { decidedAt: LATER, decision: '1 行目\n2 行目' }),
    candidate('q-1', { sessionOnly: true, expiresAt: AT }),
    candidate('q-3', { category: 'delete', scope: 'unknown' }),
    candidate('q-done'), candidate('q-no', { status: 'rejected' }),
  ], [
    record('r-1'), record('r-global', { scope: 'global' }), record('r-old', { status: 'superseded' }),
    record('q-done', { category: 'archive' }),
  ])
  const before = snapshot(box)
  const listed = ok(run(box, 'list'))
  assert.deepEqual(snapshot(box), before)
  assert.deepEqual(listed.hidden, { applied: 1, rejected: 1 })
  assert.deepEqual(listed.groups.map((g) => [g.category, g.scope]), [['delete', 'unknown'], ['merge', REPO]])
  assert.deepEqual(listed.groups[1].records.map((r) => r.id), ['r-1', 'r-global'])
  const shown = listed.groups.flatMap((g) => g.candidates)
  assert.deepEqual(shown.map((c) => [c.number, c.id]), [[1, 'q-3'], [2, 'q-1'], [3, 'q-2']])
  assert.deepEqual(shown.map((c) => c.blockers), [['scope'], ['session-only', 'expired'], []])
  assert.equal(shown[1].sessionOnly, true)
  assert.deepEqual(shown[2].conflictsWith, ['r-1'])
  assert.equal(shown[2].decision, '1 行目\n2 行目')
  assert.deepEqual(shown[0].evidence, { sessionId: 'session-1', line: 1 })
})

test('ロックがあると apply と reject は 3 で、list は動く', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1')])
  put(box, '.lock', '')
  fails(box, 3, 'apply', '--ids', 'q-1')
  fails(box, 3, 'reject', '--ids', 'q-1')
  assert.equal(ok(run(box, 'list')).groups.length, 1)
})

test('成功後と失敗後にロックが残らない', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1'), candidate('q-2', { category: 'delete' })])
  assert.equal(run(box, 'apply', '--ids', 'none').status, 3)
  assert.equal(existsSync(file(box, '.lock')), false)
  ok(run(box, 'reject', '--ids', 'q-2'))
  assert.equal(existsSync(file(box, '.lock')), false)
})

test('壊れた置き場は 3 で、何も書かない', (t) => {
  for (const [name, content] of [
    ['records.jsonl', '{}\n'], ['candidates.jsonl', '{\n'], ['candidates.jsonl', jsonl([candidate('q-1'), candidate('q-1')])],
  ]) {
    const box = sandbox(t)
    seed(box, [candidate('q-1')])
    put(box, name, content)
    fails(box, 3, 'list')
    fails(box, 3, 'apply', '--ids', 'q-1')
    fails(box, 3, 'reject', '--ids', 'q-1')
  }
})

test('records.jsonl がシンボリックリンクなら書かない', (t) => {
  const box = sandbox(t)
  seed(box, [candidate('q-1')], [record('old')])
  const target = join(box.dir, 'target.jsonl')
  renameSync(file(box, 'records.jsonl'), target)
  symlinkSync(target, file(box, 'records.jsonl'))
  fails(box, 3, 'apply', '--ids', 'q-1')
  assert.equal(lstatSync(file(box, 'records.jsonl')).isSymbolicLink(), true)
})

test('置き場が無いときは作らずに失敗する', (t) => {
  const box = sandbox(t)
  rmSync(box.store, { recursive: true })
  assert.equal(run(box, 'apply', '--ids', 'q-1').status, 3)
  assert.equal(run(box, 'reject', '--ids', 'q-1').status, 3)
  assert.equal(existsSync(box.store), false)
})

test('失敗時の標準エラーに候補の文と置き場のパスを出さない', (t) => {
  const box = sandbox(t)
  const secretish = '架空の機微な決定文'
  seed(box, [candidate('q-1', { decision: secretish, category: null })])
  for (const id of ['q-1', secretish, box.store]) {
    const error = fails(box, 3, 'apply', '--ids', id)
    assert.equal(error.includes(secretish), false)
    assert.equal(error.includes(box.dir), false)
  }
})
