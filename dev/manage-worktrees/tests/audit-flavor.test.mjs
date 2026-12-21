// stat・date の GNU / BSD の差を PATH の shim で再現し、どの組み合わせでも同じ結果になることを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, utimesSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { BASHES, makeRepo, git } from './lib/sandbox.mjs'
import { runAudit, makeShims } from './lib/audit.mjs'

const T = 1700000000
const NOW = String(T + 3 * 86400 + 7)

function setup() {
  const repo = makeRepo()
  const w = join(repo.root, '.claude/worktrees/f')
  mkdirSync(join(repo.root, '.claude/worktrees'), { recursive: true })
  git(repo.root, ['worktree', 'add', '-q', '-b', 'f', w], repo.env)
  const idx = git(w, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], repo.env).trim()
  utimesSync(idx, T, T)
  return repo
}
const pick = (r) => { assert.equal(r.status, 0, r.stderr); const x = JSON.parse(r.stdout)[0]; return [x.lastActivity, x.ageDays, x.headCommitted] }
const withShims = (repo, flavors) => {
  const dir = makeShims(join(repo.base, 'shims'), flavors)
  return { PATH: `${dir}${delimiter}${process.env.PATH}`, WT_AUDIT_NOW: NOW }
}

for (const bash of BASHES) {
  test(`stat・date の 4 通りの系統で、実物と同じ値になる (${bash})`, () => {
    const repo = setup()
    try {
      const ref = pick(runAudit(bash, repo, ['--json'], { env: { WT_AUDIT_NOW: NOW } }))
      assert.deepEqual(ref.slice(0, 2), ['2023-11-14T22:13:20Z', 3])
      for (const stat of ['gnu', 'bsd']) for (const date of ['gnu', 'bsd']) {
        assert.deepEqual(pick(runAudit(bash, repo, ['--json'], { env: withShims(repo, { stat, date }) })), ref, `${stat}/${date}`)
      }
    } finally { repo.cleanup() }
  })

  test(`stat が使えないときは HEAD のコミット時刻へ戻り警告する (${bash})`, () => {
    const repo = setup()
    try {
      const r = runAudit(bash, repo, ['--json'], { env: withShims(repo, { stat: 'none', date: 'gnu' }) })
      assert.equal(r.status, 0, r.stderr)
      const x = JSON.parse(r.stdout)[0]
      assert.equal(x.lastActivity, x.headCommitted)
      assert.equal(typeof x.ageDays, 'number')
      assert.match(r.stderr, /警告/)
    } finally { repo.cleanup() }
  })

  test(`date の変換が使えないとき ISO 列は null で ageDays は出る (${bash})`, () => {
    const repo = setup()
    try {
      const r = runAudit(bash, repo, ['--json'], { env: withShims(repo, { stat: 'gnu', date: 'none' }) })
      assert.equal(r.status, 0, r.stderr)
      const x = JSON.parse(r.stdout)[0]
      assert.equal(x.lastActivity, null)
      assert.equal(x.headCommitted, null)
      assert.equal(x.ageDays, 3)
    } finally { repo.cleanup() }
  })
}
