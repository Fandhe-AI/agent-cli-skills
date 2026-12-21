// worktree.sh create の正常系とメタ情報。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, makeRepo, run, git } from './lib/sandbox.mjs'

for (const bash of BASHES) {
  test(`create: 既定値で作る (${bash})`, () => {
    const repo = makeRepo()
    try {
      const r = run(bash, repo, ['create', '--slug', 'foo-1', '--purpose', '試験'])
      assert.equal(r.status, 0, r.stderr)
      const p = join(repo.root, '_/worktrees/foo-1')
      assert.ok(existsSync(join(p, '.git')))
      assert.ok(r.stdout.includes(`path=${p}`))
      const meta = JSON.parse(readFileSync(join(repo.root, '_/worktrees/.meta/foo-1.json'), 'utf8'))
      const sha = git(repo.root, ['rev-parse', 'HEAD'], repo.env).trim()
      assert.deepEqual(Object.keys(meta).sort(), ['base', 'baseSha', 'branch', 'createdAt', 'createdBy', 'issue', 'path', 'purpose', 'schemaVersion', 'slug'])
      assert.equal(meta.schemaVersion, 1)
      assert.equal(meta.branch, 'wt/foo-1')
      assert.equal(meta.base, 'HEAD')
      assert.equal(meta.baseSha, sha)
      assert.equal(meta.issue, null)
      assert.equal(meta.createdBy, 'unknown')
      assert.equal(meta.purpose, '試験')
      assert.equal(meta.path, p)
      assert.match(meta.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
      assert.ok(!existsSync(join(p, 'foo-1.json')))
    } finally { repo.cleanup() }
  })

  test(`create: オプションが反映される (${bash})`, () => {
    const repo = makeRepo()
    try {
      git(repo.root, ['branch', 'dev'], repo.env)
      const r = run(bash, repo, ['create', '--slug', 'a', '--purpose', 'p', '--issue', 'Org/repo#12', '--branch', 'feat/x', '--base', 'dev', '--tool', 'claude-code'])
      assert.equal(r.status, 0, r.stderr)
      const meta = JSON.parse(readFileSync(join(repo.root, '_/worktrees/.meta/a.json'), 'utf8'))
      assert.equal(meta.issue, 'Org/repo#12')
      assert.equal(meta.branch, 'feat/x')
      assert.equal(meta.base, 'dev')
      assert.equal(meta.createdBy, 'claude-code')
      assert.equal(run(bash, repo, ['create', '--slug', 'b', '--purpose', 'p', '--issue', '7']).status, 0)
    } finally { repo.cleanup() }
  })

  test(`create: linked worktree の中から実行しても main 配下に作る (${bash})`, () => {
    const repo = makeRepo()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'first', '--purpose', 'p']).status, 0)
      const r = run(bash, repo, ['create', '--slug', 'second', '--purpose', 'p'], { cwd: join(repo.root, '_/worktrees/first') })
      assert.equal(r.status, 0, r.stderr)
      assert.ok(existsSync(join(repo.root, '_/worktrees/second/.git')))
      assert.ok(!existsSync(join(repo.root, '_/worktrees/first/_')))
    } finally { repo.cleanup() }
  })

  test(`create: 既定の base は呼び出し元 worktree の HEAD で解決する (${bash})`, () => {
    const repo = makeRepo()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'first', '--purpose', 'p']).status, 0)
      const first = join(repo.root, '_/worktrees/first')
      git(first, ['commit', '--allow-empty', '-m', 'x'], repo.env)
      const sha = git(first, ['rev-parse', 'HEAD'], repo.env).trim()
      assert.equal(run(bash, repo, ['create', '--slug', 'second', '--purpose', 'p'], { cwd: first }).status, 0)
      const meta = JSON.parse(readFileSync(join(repo.root, '_/worktrees/.meta/second.json'), 'utf8'))
      assert.equal(meta.baseSha, sha)
    } finally { repo.cleanup() }
  })

  test(`create: purpose のシェル特殊文字は展開されず逐語で入る (${bash})`, () => {
    const repo = makeRepo()
    try {
      const purpose = `$(touch pwned) \`touch pwned2\` it's "q" a  b`
      const r = run(bash, repo, ['create', '--slug', 'inj', '--purpose', purpose])
      assert.equal(r.status, 0, r.stderr)
      const meta = JSON.parse(readFileSync(join(repo.root, '_/worktrees/.meta/inj.json'), 'utf8'))
      assert.equal(meta.purpose, purpose)
      assert.ok(!existsSync(join(repo.root, 'pwned')) && !existsSync(join(repo.root, 'pwned2')))
    } finally { repo.cleanup() }
  })
}
