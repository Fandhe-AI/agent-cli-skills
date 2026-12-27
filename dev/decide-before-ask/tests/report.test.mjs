// 4 本の CLI が操作名と所要時間を出力することの回帰テスト。データはすべて架空。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withoutFailureReport, withoutReport } from './lib/report.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCRIPTS = join(ROOT, 'skills', 'decide-before-ask', 'scripts')
const MARK = 'LEAKMARK'

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dba-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'user')
  mkdirSync(join(home, '.claude', 'projects'), { recursive: true })
  return { dir, home, store: join(dir, 'decisions') }
}

const run = (box, name, args = [], env = {}) => spawnSync(process.execPath, [join(SCRIPTS, `${name}.mjs`), ...args], {
  env: { PATH: process.env.PATH, HOME: box.home, DECIDE_BEFORE_ASK_HOME: box.store, ...env },
  encoding: 'utf8', cwd: box.dir,
})

const LOOKUP = ['--category', 'merge', '--repo', 'example-org/sample-app']

test('成功時は標準出力の 1 行に操作名と所要時間を足す', (t) => {
  const box = sandbox(t)
  const cases = [
    ['extract-decisions', [], 'extract', 'files'],
    ['confirm-decisions', ['list'], 'confirm.list', 'groups'],
    ['lookup-decision', LOOKUP, 'lookup', 'result'],
    ['measure-questions', [], 'measure', 'questions'],
  ]
  for (const [name, args, operation, key] of cases) {
    const r = run(box, name, args)
    assert.deepEqual([r.status, r.stderr, r.stdout.split('\n').length], [0, '', 2], name)
    assert.ok(Object.hasOwn(withoutReport(r.stdout, operation), key), name)
  }
})

test('失敗時は標準出力が空で、固定の文の次に操作名と所要時間を出す', (t) => {
  const box = sandbox(t)
  const missing = join(box.dir, MARK)
  const empty = join(box.dir, 'empty-path')
  mkdirSync(empty)
  const cases = [
    ['extract-decisions', [`--${MARK}`], 2, 'extract'],
    ['extract-decisions', ['--root', missing], 3, 'extract'],
    ['extract-decisions', [], 3, 'extract', { PATH: empty }],
    ['confirm-decisions', [], 2, 'confirm'],
    ['confirm-decisions', [MARK], 2, 'confirm'],
    ['confirm-decisions', ['toString'], 2, 'confirm'],
    ['confirm-decisions', ['apply', '--ids', MARK], 3, 'confirm.apply'],
    ['confirm-decisions', ['reject'], 2, 'confirm.reject'],
    ['confirm-decisions', ['revoke', '--ids', MARK], 3, 'confirm.revoke'],
    ['lookup-decision', ['--category', MARK, '--repo', MARK], 2, 'lookup'],
    ['lookup-decision', LOOKUP, 2, 'lookup', { DECIDE_BEFORE_ASK_HOME: MARK }],
    ['measure-questions', [MARK], 2, 'measure'],
    ['measure-questions', ['--root', missing], 3, 'measure'],
  ]
  for (const [name, args, status, operation, env] of cases) {
    const label = `${name} ${args.join(' ')}`
    const r = run(box, name, args, env)
    assert.deepEqual([r.status, r.stdout], [status, ''], label)
    assert.match(withoutFailureReport(r.stderr, operation), /^エラー: [^\n]+\n$/, label)
    assert.ok(!r.stderr.includes(MARK) && !r.stderr.includes(box.dir), label)
  }
})
