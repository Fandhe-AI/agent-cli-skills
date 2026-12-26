// SKILL.md と references/ の起動フェンスが正規形に従い、囮や不備な入力で起動しないことを確かめる。
// 置き場と HOME はテストごとの一時ディレクトリ、記録は架空のデータにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASHES, canonicalBlock, fill, makeSkillDir, plantDecoys } from './lib/skill-dir.mjs'

const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), '../../../skills/decide-before-ask')
const NODE_PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH}`

const fencesIn = (file) => [...readFileSync(join(SKILL, file), 'utf8').matchAll(/^```bash\n([\s\S]*?)^```$/gm)]
  .map((m) => m[1]).filter((f) => f.includes("SKILL_NAME='decide-before-ask'"))

const TARGETS = {
  lookup: { file: 'SKILL.md', count: 1, index: 0, script: 'lookup-decision.mjs', last: 'node "${SCRIPT}" --category "${CATEGORY}" --repo "${REPO}"', values: { CATEGORY: 'merge', REPO: 'example-org/sample-app' }, argv: '--category merge --repo example-org/sample-app' },
  extract: { file: 'references/extract-decisions.md', count: 1, index: 0, script: 'extract-decisions.mjs', last: 'node "${SCRIPT}"', values: {}, argv: '' },
  measure: { file: 'references/measure-questions.md', count: 1, index: 0, script: 'measure-questions.mjs', last: 'node "${SCRIPT}"', values: {}, argv: '' },
  list: { file: 'references/record-format.md', count: 2, index: 0, script: 'confirm-decisions.mjs', last: 'node "${SCRIPT}" list', values: {}, argv: 'list' },
  apply: { file: 'references/record-format.md', count: 2, index: 1, script: 'confirm-decisions.mjs', last: 'node "${SCRIPT}" apply --ids "${IDS}"', values: { IDS: 'q-aaaa,m-bbbb' }, argv: 'apply --ids q-aaaa,m-bbbb' },
}
const fenceOf = (t) => fencesIn(t.file)[t.index]
const filled = (t, dir, over = {}) => Object.entries({ SKILL_DIR: dir, ...t.values, ...over })
  .reduce((src, [k, v]) => fill(src, k, v), fenceOf(t))

function sandbox(t) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'dba-fence-')))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  for (const d of ['cwd', 'home', 'decisions']) mkdirSync(join(work, d))
  return work
}

function run(bash, work, src, path = NODE_PATH) {
  const file = join(work, 'fence.sh')
  writeFileSync(file, src)
  const env = { PATH: path, HOME: join(work, 'home'), DECIDE_BEFORE_ASK_HOME: join(work, 'decisions') }
  return spawnSync(bash, [file], { cwd: join(work, 'cwd'), env, encoding: 'utf8' })
}

const STUB = "console.log(['REAL', ...process.argv.slice(2)].join(' '))\n"

test('起動フェンスは正規形の前半と逐語で一致し、期待する起動行で終わる', () => {
  for (const [name, t] of Object.entries(TARGETS)) {
    assert.equal(fencesIn(t.file).length, t.count, `${t.file} のフェンス数`)
    const f = fenceOf(t)
    assert.ok(f.startsWith(canonicalBlock(t.script)), `${name}: 正規形の前半と一致しない`)
    assert.equal(f.trimEnd().split('\n').pop(), t.last, name)
  }
})

test('SKILL.md の手順は Step 1 から Step 4 がこの順に 1 回ずつある', () => {
  const steps = [...readFileSync(join(SKILL, 'SKILL.md'), 'utf8').matchAll(/^### Step (\d+)/gm)].map((m) => m[1])
  assert.deepEqual(steps, ['1', '2', '3', '4'])
})

for (const bash of BASHES) {
  for (const [name, target] of Object.entries(TARGETS)) {
    test(`${name} フェンスは SKILL_DIR のスクリプトを実行し、cwd の囮は実行しない (${bash})`, (t) => {
      const work = sandbox(t)
      const marks = plantDecoys(join(work, 'cwd'), target.script)
      const dir = makeSkillDir(join(work, 'user'), { [target.script]: STUB })
      const r = run(bash, work, filled(target, dir))
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout.trim(), `REAL ${target.argv}`.trim())
      for (const m of marks) assert.ok(!existsSync(m), `囮が実行された: ${m}`)
    })

    test(`${name} フェンスは不備な SKILL_DIR と node の不在で起動せず exit 1 (${bash})`, (t) => {
      const work = sandbox(t)
      const dir = makeSkillDir(join(work, 'user'), { [target.script]: STUB })
      const otherName = join(work, 'other-name')
      mkdirSync(join(otherName, 'scripts'), { recursive: true })
      writeFileSync(join(otherName, 'SKILL.md'), '')
      writeFileSync(join(otherName, 'scripts', target.script), STUB)
      const unfilled = Object.entries(target.values).reduce((src, [k, v]) => fill(src, k, v), fenceOf(target))
      const cases = [unfilled, ...['relative/decide-before-ask', `${dir}/../decide-before-ask`, otherName]
        .map((bad) => filled(target, bad))]
      for (const [i, src] of cases.entries()) {
        const r = run(bash, work, src)
        assert.equal(r.status, 1, `case ${i}: ${r.stderr}`)
        assert.equal(r.stdout, '')
      }
      const noNode = run(bash, work, filled(target, dir), join(work, 'no-bin'))
      assert.equal(noNode.status, 1, noNode.stderr)
      assert.equal(noNode.stdout, '')
    })
  }

  test(`未置換・許可形式外の CATEGORY / REPO / IDS では起動せず exit 1 (${bash})`, (t) => {
    const work = sandbox(t)
    const cases = [
      ['lookup', 'CATEGORY', [null, '', 'Merge', '-merge', 'merge x', '$(id)']],
      ['lookup', 'REPO', [null, '', 'sample-app', 'a/b/c', '-org/app', 'example-org/a b']],
      ['apply', 'IDS', [null, '', '--scope', 'a b', ',a', '$(id)']],
    ]
    for (const [name, variable, values] of cases) {
      const target = TARGETS[name]
      const dir = makeSkillDir(join(work, name), { [target.script]: STUB })
      for (const bad of values) {
        let src = fill(fenceOf(target), 'SKILL_DIR', dir)
        for (const [k, v] of Object.entries(target.values)) {
          if (k !== variable) src = fill(src, k, v)
          else if (bad !== null) src = fill(src, k, bad)
        }
        const r = run(bash, work, src)
        assert.equal(r.status, 1, `${variable}=${bad}: ${r.stderr}`)
        assert.equal(r.stdout, '')
      }
    }
  })

  test(`extract フェンスは git の不在で起動せず exit 1 (${bash})`, (t) => {
    const work = sandbox(t)
    const dir = makeSkillDir(join(work, 'user'), { [TARGETS.extract.script]: STUB })
    const nodeOnly = join(work, 'node-only')
    mkdirSync(nodeOnly)
    symlinkSync(process.execPath, join(nodeOnly, 'node'))
    const r = run(bash, work, filled(TARGETS.extract, dir), nodeOnly)
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /git が無い/)
    assert.equal(r.stdout, '')
  })

  test(`apply フェンスの起動行を reject に替えると reject で起動する (${bash})`, (t) => {
    const work = sandbox(t)
    const dir = makeSkillDir(join(work, 'user'), { [TARGETS.apply.script]: STUB })
    const src = filled(TARGETS.apply, dir)
    const line = 'node "${SCRIPT}" apply --ids "${IDS}"'
    assert.ok(src.includes(line))
    const r = run(bash, work, src.replace(line, () => line.replace(' apply ', ' reject ')))
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'REAL reject --ids q-aaaa,m-bbbb')
  })

  test(`参照フェンスは実物のスクリプトの結果と終了コードをそのまま返す (${bash})`, (t) => {
    const work = sandbox(t)
    const record = { id: 'example-1', category: 'merge', decision: 'squash でマージする', scope: 'repo:example-org/sample-app', source: 'question-answer', decidedAt: '2000-06-01T00:00:00Z', expiresAt: null, status: 'active' }
    const records = join(work, 'decisions', 'records.jsonl')
    writeFileSync(records, `${JSON.stringify(record)}\n`)
    for (const [category, result] of [['merge', 'found'], ['delete', 'none'], ['secrets', 'always-ask']]) {
      const r = run(bash, work, filled(TARGETS.lookup, SKILL, { CATEGORY: category }))
      assert.equal(r.status, 0, r.stderr)
      assert.equal(JSON.parse(r.stdout).result, result)
    }
    writeFileSync(records, 'broken\n')
    const r = run(bash, work, filled(TARGETS.lookup, SKILL))
    assert.equal(r.status, 3, r.stderr)
    assert.equal(r.stdout, '')
  })
}
