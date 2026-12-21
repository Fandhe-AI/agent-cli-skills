// worktree.sh create の拒否・停止の経路。どれも worktree もメタ情報も作らない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, makeRepo, run, git } from './lib/sandbox.mjs'

const wtList = (repo) => git(repo.root, ['worktree', 'list', '--porcelain'], repo.env)
const metas = (repo) => { try { return readdirSync(join(repo.root, '_/worktrees/.meta')) } catch { return [] } }

for (const bash of BASHES) {
  test(`reject: 不正な slug (${bash})`, () => {
    const repo = makeRepo()
    try {
      const before = wtList(repo)
      for (const s of ['Foo', '..', 'a/b', '', '.meta', 'a'.repeat(65), '-a', 'a-', 'a--b', 'a b']) {
        const r = run(bash, repo, ['create', '--slug', s, '--purpose', 'p'])
        assert.equal(r.status, 1, `slug=${JSON.stringify(s)}: ${r.stderr}`)
      }
      assert.equal(wtList(repo), before)
      assert.deepEqual(metas(repo), [])
    } finally { repo.cleanup() }
  })

  test(`reject: 衝突 (${bash})`, () => {
    const repo = makeRepo()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'dup', '--purpose', 'p']).status, 0)
      assert.equal(run(bash, repo, ['create', '--slug', 'dup', '--purpose', 'p', '--branch', 'other']).status, 1)
      mkdirSync(join(repo.root, '_/worktrees/dir'))
      assert.equal(run(bash, repo, ['create', '--slug', 'dir', '--purpose', 'p']).status, 1)
      writeFileSync(join(repo.root, '_/worktrees/.meta/onlymeta.json'), '{}')
      assert.equal(run(bash, repo, ['create', '--slug', 'onlymeta', '--purpose', 'p']).status, 1)
      symlinkSync('/nonexistent-target', join(repo.root, '_/worktrees/broken'))
      assert.equal(run(bash, repo, ['create', '--slug', 'broken', '--purpose', 'p']).status, 1)
      // 登録済み（prunable）
      assert.equal(run(bash, repo, ['create', '--slug', 'pr', '--purpose', 'p']).status, 0)
      spawnRm(join(repo.root, '_/worktrees/pr'), join(repo.root, '_/worktrees/.meta/pr.json'))
      assert.equal(run(bash, repo, ['create', '--slug', 'pr', '--purpose', 'p', '--branch', 'other2']).status, 1)
    } finally { repo.cleanup() }
  })

  test(`reject: ブランチ・base・purpose・issue・tool (${bash})`, () => {
    const repo = makeRepo()
    try {
      git(repo.root, ['branch', 'exists'], repo.env)
      const bad = [
        ['--branch', 'exists'], ['--branch', 'a..b'], ['--branch', '-x'], ['--branch', 'a b'],
        ['--base', 'no-such-ref'], ['--base', '-x'],
        ['--issue', 'abc'], ['--issue', '1; rm'], ['--tool', 'a b'],
      ]
      for (const extra of bad) {
        const r = run(bash, repo, ['create', '--slug', 'x', '--purpose', 'p', ...extra])
        assert.equal(r.status, 1, `${extra.join(' ')}: ${r.stderr}`)
      }
      for (const purpose of ['a\nb', 'a\tb', 'a\u001b[0m', '']) {
        assert.equal(run(bash, repo, ['create', '--slug', 'x', '--purpose', purpose]).status, 1)
      }
      assert.ok(!existsSync(join(repo.root, '_')))
      assert.ok(!wtList(repo).includes('/_/worktrees/'))
    } finally { repo.cleanup() }
  })

  test(`reject: _/ が無視されていなければ exit 3 で何も書かない (${bash})`, () => {
    const repo = makeRepo({ ignore: false })
    try {
      const ex = join(repo.root, '.git/info/exclude')
      const before = readFileSync(ex)
      const r = run(bash, repo, ['create', '--slug', 'x', '--purpose', 'p'])
      assert.equal(r.status, 3, r.stderr)
      assert.ok(r.stderr.includes(ex), r.stderr)
      assert.ok(readFileSync(ex).equals(before))
      assert.ok(!existsSync(join(repo.root, '_')))
    } finally { repo.cleanup() }
  })

  test(`reject: _/worktrees が外を指す symlink (${bash})`, () => {
    const repo = makeRepo()
    try {
      const outside = join(repo.base, 'outside')
      mkdirSync(outside)
      mkdirSync(join(repo.root, '_'))
      symlinkSync(outside, join(repo.root, '_/worktrees'))
      const r = run(bash, repo, ['create', '--slug', 'x', '--purpose', 'p'])
      assert.equal(r.status, 1, r.stderr)
      assert.deepEqual(readdirSync(outside), [])
    } finally { repo.cleanup() }
  })

  test(`reject: 不明なサブコマンド・オプションは exit 2 (${bash})`, () => {
    const repo = makeRepo()
    try {
      for (const args of [[], ['nope'], ['list', '--x'], ['create', '--slug', 'x'], ['create', '--bogus', '1'], ['create', '--slug']]) {
        assert.equal(run(bash, repo, args).status, 2, JSON.stringify(args))
      }
    } finally { repo.cleanup() }
  })
}

import { rmSync } from 'node:fs'
function spawnRm(...paths) { for (const p of paths) rmSync(p, { recursive: true, force: true }) }
