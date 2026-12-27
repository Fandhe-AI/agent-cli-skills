// decide-before-ask の lookup-decision.mjs（CLI の契約）と selectDecision の回帰テスト。
// 記録はすべて架空のデータ。置き場と HOME はテストごとの一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SKILL = join(ROOT, 'skills', 'decide-before-ask')
const CLI = join(SKILL, 'scripts', 'lookup-decision.mjs')
const loadLib = () => import(pathToFileURL(join(SKILL, 'scripts', 'lib', 'decision-records.mjs')).href)

const REPO = 'example-org/sample-app'
const ALWAYS_ASK = ['secrets', 'cost', 'legal', 'visibility', 'safety-gate']
const DECIDABLE = ['merge', 'unprotected-merge', 'delete', 'archive', 'bypass', 'ruleset-change', 'review-loop', 'out-of-scope-finding', 'reversible-technical']

let seq = 0
const record = (over = {}) => ({
  id: `rec-${++seq}`,
  category: 'merge',
  decision: 'squash でマージする',
  scope: `repo:${REPO}`,
  source: 'user-message',
  decidedAt: '2000-06-01T00:00:00Z',
  expiresAt: null,
  status: 'active',
  ...over,
})
const jsonl = (records) => records.map((r) => JSON.stringify(r) + '\n').join('')

function sandbox(t, content) {
  const dir = mkdtempSync(join(tmpdir(), 'dba-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'decisions')
  const userHome = join(dir, 'user')
  mkdirSync(userHome)
  if (content !== undefined) {
    mkdirSync(home)
    writeFileSync(join(home, 'records.jsonl'), Array.isArray(content) ? jsonl(content) : content)
  }
  return { dir, home, userHome }
}

/** env の home が null なら DECIDE_BEFORE_ASK_HOME を未設定にする。 */
function run(box, args, { home = box.home, cli = CLI } = {}) {
  const env = { PATH: process.env.PATH, HOME: box.userHome }
  if (home !== null) env.DECIDE_BEFORE_ASK_HOME = home
  return spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', cwd: box.dir })
}
const query = (box, category = 'merge', repo = REPO, opts) => run(box, ['--category', category, '--repo', repo], opts)

function output(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.equal(r.stdout.split('\n').length, 2, `JSON 1 行でない: ${r.stdout}`)
  return withoutReport(r.stdout, 'lookup')
}
function failed(r, status) {
  assert.equal(r.status, status, `stdout: ${r.stdout} / stderr: ${r.stderr}`)
  assert.equal(r.stdout, '')
  assert.notEqual(r.stderr, '')
}
const ask = (t, records, category, repo) => output(query(sandbox(t, records), category, repo))

test('該当ありは記録の内容を JSON で返す', (t) => {
  const r = record({ id: 'only', expiresAt: '9999-01-01T00:00:00Z' })
  const { status, ...rest } = r
  assert.deepEqual(ask(t, [r]), { result: 'found', ...rest })
})

test('範囲は repo, org, global の順で、古くても狭い範囲が勝つ', (t) => {
  const repo = record({ id: 'r', decidedAt: '2000-01-01T00:00:00Z' })
  const org = record({ id: 'o', scope: 'org:example-org', decidedAt: '2001-01-01T00:00:00Z' })
  const global = record({ id: 'g', scope: 'global', decidedAt: '2002-01-01T00:00:00Z' })
  assert.equal(ask(t, [global, org, repo]).id, 'r')
  assert.equal(ask(t, [global, org]).id, 'o')
  assert.equal(ask(t, [global]).id, 'g')
})

test('別の repo と org は対象外で、大文字小文字の違いは一致する', (t) => {
  const others = [record({ scope: 'repo:example-org/other-app' }), record({ scope: 'org:other-org' })]
  assert.deepEqual(ask(t, others), { result: 'none', category: 'merge' })
  assert.equal(ask(t, [record({ id: 'u', scope: 'repo:Example-Org/Sample-App' })]).id, 'u')
  assert.equal(ask(t, [record({ id: 'v', scope: 'org:EXAMPLE-ORG' })]).id, 'v')
})

test('別の類型の記録は返さない', (t) => {
  assert.equal(ask(t, [record({ category: 'delete' })]).result, 'none')
})

test('同じ範囲では decidedAt を時刻で比べて新しい方を返す', (t) => {
  const plain = record({ id: 'plain', decidedAt: '2000-06-01T00:00:00Z', decision: 'a' })
  const millis = record({ id: 'millis', decidedAt: '2000-06-01T00:00:00.500Z', decision: 'b' })
  assert.equal(ask(t, [millis, plain]).id, 'millis')
  assert.equal(ask(t, [plain, millis]).id, 'millis')
})

test('期限切れは返さず下位の範囲へ進み、null は無期限', (t) => {
  const expired = record({ expiresAt: '2000-12-31T00:00:00Z' })
  const global = record({ id: 'g', scope: 'global', expiresAt: null })
  assert.equal(ask(t, [expired, global]).id, 'g')
  assert.equal(ask(t, [expired]).result, 'none')
})

test('selectDecision は期限ちょうどを期限切れにする', async () => {
  const { selectDecision } = await loadLib()
  const records = [record({ expiresAt: '2000-12-31T00:00:00Z' })]
  const at = (now) => selectDecision(records, { category: 'merge', repo: REPO, now: new Date(now) }).result
  assert.equal(at('2000-12-30T23:59:59.999Z'), 'found')
  assert.equal(at('2000-12-31T00:00:00Z'), 'none')
  assert.equal(at('2000-12-31T00:00:00.001Z'), 'none')
})

test('candidate と superseded は返さず、active にすると返る', (t) => {
  for (const status of ['candidate', 'superseded']) {
    const r = record({ id: 's', status })
    assert.equal(ask(t, [r]).result, 'none', status)
    assert.equal(ask(t, [{ ...r, status: 'active' }]).id, 's')
  }
})

test('同じ範囲と日時で決定が食い違えば conflict', (t) => {
  const a = record({ id: 'a', decision: 'マージする' })
  const b = record({ id: 'b', decision: 'マージしない' })
  const global = record({ scope: 'global' })
  assert.deepEqual(ask(t, [a, b, global]), { result: 'conflict', category: 'merge', scope: `repo:${REPO}`, ids: ['a', 'b'] })
  assert.equal(ask(t, [a, { ...b, decidedAt: '2000-06-01T00:00:00.000Z' }]).result, 'conflict')
  assert.equal(ask(t, [a, { ...b, decision: a.decision }]).id, 'a')
})

test('古い記録・別範囲・期限切れ・candidate との食い違いは矛盾にしない', (t) => {
  const a = record({ id: 'a', decision: 'マージする' })
  const b = record({ decision: 'マージしない' })
  for (const other of [
    { ...b, decidedAt: '2000-01-01T00:00:00Z' },
    { ...b, scope: 'global' },
    { ...b, expiresAt: '2000-12-31T00:00:00Z' },
    { ...b, status: 'candidate' },
  ]) {
    assert.equal(ask(t, [a, other]).id, 'a', JSON.stringify(other))
  }
})

test('必ず聞く類型は記録の有無や破損によらず always-ask', (t) => {
  for (const category of ALWAYS_ASK) {
    for (const content of [[record({ category, scope: 'global' })], 'broken\n', undefined]) {
      assert.deepEqual(output(query(sandbox(t, content), category)), { result: 'always-ask', category })
    }
  }
})

test('類型の定数は必ず聞く 5 類型と判断の対象を分けて持つ', async () => {
  const lib = await loadLib()
  assert.deepEqual([...lib.ALWAYS_ASK_CATEGORIES], ALWAYS_ASK)
  assert.deepEqual([...lib.DECIDABLE_CATEGORIES], DECIDABLE)
})

const valid = () => record({ category: 'delete' })
const line = (over) => JSON.stringify({ ...valid(), ...over })
const without = (key) => {
  const r = valid()
  delete r[key]
  return JSON.stringify(r)
}
const BROKEN = {
  'JSON でない行': 'not json',
  '途中で切れた行': line().slice(0, 40),
  '途中の空行': `\n${line()}`,
  '末尾の余分な空行': `${line()}\n`,
  '配列の行': '[]',
  'null の行': 'null',
  '文字列の行': '"text"',
  '未知のキー': line({ note: 'x' }),
  'キーの重複': line().replace('{', '{"status":"candidate",'),
  'BOM': `\uFEFF${line()}`,
  'id の形式': line({ id: '-bad' }),
  'id の型': line({ id: 1 }),
  '未知の類型': line({ category: 'secret' }),
  '空の decision': line({ decision: '  ' }),
  'decision の型': line({ decision: ['x'] }),
  '未知の scope': line({ scope: 'team:example' }),
  'repo のない scope': line({ scope: 'repo:example-org' }),
  '空の org': line({ scope: 'org:' }),
  '未知の source': line({ source: 'guess' }),
  '未知の status': line({ status: 'enabled' }),
  '時刻のない日付': line({ decidedAt: '2000-06-01' }),
  'UTC でない日時': line({ decidedAt: '2000-06-01T00:00:00+09:00' }),
  '実在しない日付': line({ decidedAt: '2000-02-30T00:00:00Z' }),
  '実在しない時刻': line({ decidedAt: '2000-06-01T24:00:00Z' }),
  'decidedAt が null': line({ decidedAt: null }),
  '実在しない期限': line({ expiresAt: '2000-13-01T00:00:00Z' }),
  '期限の型': line({ expiresAt: 0 }),
  ...Object.fromEntries(Object.keys(record()).map((k) => [`${k} の欠落`, without(k)])),
}

test('壊れた行は問い合わせと無関係な類型でも終了コード 3', async (t) => {
  for (const [name, broken] of Object.entries(BROKEN)) {
    await t.test(name, (st) => {
      failed(query(sandbox(st, `${jsonl([record()])}${broken}\n`)), 3)
    })
  }
})

test('id の重複と不正な UTF-8 は終了コード 3', (t) => {
  failed(query(sandbox(t, [record({ id: 'dup' }), record({ id: 'dup', category: 'delete' })])), 3)
  const [head, tail] = jsonl([record({ decision: '@' })]).split('@')
  failed(query(sandbox(t, Buffer.concat([Buffer.from(head), Buffer.from([0xff]), Buffer.from(tail)]))), 3)
})

test('ファイルやディレクトリが無ければ none、空のファイルも none', (t) => {
  for (const content of [undefined, '']) {
    assert.deepEqual(output(query(sandbox(t, content))), { result: 'none', category: 'merge' })
  }
  const box = sandbox(t)
  mkdirSync(box.home)
  assert.equal(output(query(box)).result, 'none')
})

test('records.jsonl がディレクトリやリンク切れなら終了コード 3', (t) => {
  const asDir = sandbox(t)
  mkdirSync(join(asDir.home, 'records.jsonl'), { recursive: true })
  failed(query(asDir), 3)

  const dangling = sandbox(t)
  mkdirSync(dangling.home)
  symlinkSync(join(dangling.dir, 'missing'), join(dangling.home, 'records.jsonl'))
  failed(query(dangling), 3)

  const homeIsFile = sandbox(t)
  writeFileSync(homeIsFile.home, '')
  failed(query(homeIsFile), 3)
})

test('引数の誤りは終了コード 2', (t) => {
  const box = sandbox(t, [record()])
  const ok = ['--category', 'merge', '--repo', REPO]
  for (const args of [
    [],
    ['--category', 'merge'],
    ['--repo', REPO],
    [...ok, '--category', 'merge'],
    [...ok, '--repo', REPO],
    [...ok, '--now', '2000-01-01T00:00:00Z'],
    [...ok, 'extra'],
    ['--category', 'secret', '--repo', REPO],
    ['--category', 'merge', '--repo', 'example-org'],
    ['--category', 'merge', '--repo', 'example-org/..'],
    ['--category', 'merge', '--repo', 'example-org/a/b'],
    ['--category', 'secrets', '--repo', 'bad repo'],
  ]) {
    failed(run(box, args), 2)
  }
})

test('置き場が空や相対なら終了コード 2、未設定なら HOME の _/decisions を読む', (t) => {
  const box = sandbox(t)
  for (const home of ['', 'relative/dir', '~/_/decisions']) failed(query(box, 'merge', REPO, { home }), 2)
  const dir = join(box.userHome, '_', 'decisions')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'records.jsonl'), jsonl([record({ id: 'default-home' })]))
  assert.equal(output(query(box, 'merge', REPO, { home: null })).id, 'default-home')
})

test('改行を含む決定でも出力は JSON 1 行', (t) => {
  assert.equal(ask(t, [record({ decision: '1 行目\n2 行目\u2028' })]).decision, '1 行目\n2 行目\u2028')
})

test('失敗時の標準エラーに記録の値と置き場のパスを出さない', (t) => {
  const marker = 'MARKER-example-value'
  for (const content of [`{"decision":"${marker}`, `${marker}\n`, `${line({ status: marker })}\n`, `${line({ [marker]: 1 })}\n`]) {
    const box = sandbox(t, content)
    const r = query(box)
    failed(r, 3)
    for (const leak of ['MARKER', box.dir, realpathSync(box.dir)]) assert.ok(!r.stderr.includes(leak), r.stderr)
  }
})

test('置き場を読むだけで何も作らず変えない', (t) => {
  const box = sandbox(t, [record()])
  const file = join(box.home, 'records.jsonl')
  const snapshot = () => [readdirSync(box.dir, { recursive: true }).sort(), readFileSync(file, 'utf8')]
  const before = snapshot()
  output(query(box))
  assert.deepEqual(snapshot(), before)

  const empty = sandbox(t)
  output(query(empty))
  assert.deepEqual(readdirSync(empty.dir, { recursive: true }), ['user'])
})

test('.claude/skills の symlink 経由で起動しても結果を出す', (t) => {
  const link = join(ROOT, '.claude', 'skills', 'decide-before-ask')
  assert.equal(realpathSync(link), realpathSync(SKILL))
  const box = sandbox(t, [record({ id: 'linked' })])
  assert.equal(output(query(box, 'merge', REPO, { cli: join(link, 'scripts', 'lookup-decision.mjs') })).id, 'linked')
})
