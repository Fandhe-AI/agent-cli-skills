// worktree.sh list の突き合わせ。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, rmSync, mkdirSync, readdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, makeRepo, run, git } from './lib/sandbox.mjs'

const rows = (r) => JSON.parse(r.stdout)

function walk(dir, acc = []) {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      acc.push(join(dir, e.name))
      if (e.isDirectory()) walk(join(dir, e.name), acc)
    }
  } catch { /* 無ければ空 */ }
  return acc.sort()
}

for (const bash of BASHES) {
  test(`list: main・managed・unmanaged を出す (${bash})`, () => {
    const repo = makeRepo()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'm1', '--purpose', '目的', '--issue', '5', '--tool', 'codex']).status, 0)
      mkdirSync(join(repo.root, '.claude/worktrees'), { recursive: true })
      git(repo.root, ['worktree', 'add', '-q', '-b', 'ext', join(repo.root, '.claude/worktrees/x')], repo.env)
      const r = run(bash, repo, ['list', '--json'])
      assert.equal(r.status, 0, r.stderr)
      const byKind = Object.fromEntries(rows(r).map((x) => [x.kind, x]))
      assert.equal(byKind.main.path, repo.root)
      assert.equal(byKind.managed.slug, 'm1')
      assert.equal(byKind.managed.purpose, '目的')
      assert.equal(byKind.managed.issue, '5')
      assert.equal(byKind.managed.createdBy, 'codex')
      assert.equal(byKind.unmanaged.branch, 'ext')
      const t = run(bash, repo, ['list'])
      const lines = t.stdout.trim().split('\n')
      assert.equal(lines[0].split('\t').length, 10)
      assert.equal(lines.length, 4)
    } finally { repo.cleanup() }
  })

  test(`list: orphan-meta・invalid-meta・flags を出し終了コードは 0 (${bash})`, () => {
    const repo = makeRepo()
    try {
      for (const s of ['bad', 'gone', 'lk', 'det']) assert.equal(run(bash, repo, ['create', '--slug', s, '--purpose', 'p']).status, 0)
      writeFileSync(join(repo.root, '_/worktrees/.meta/bad.json'), '{broken')
      writeFileSync(join(repo.root, '_/worktrees/.meta/orph.json'), '{}')
      git(repo.root, ['worktree', 'lock', join(repo.root, '_/worktrees/lk')], repo.env)
      git(join(repo.root, '_/worktrees/det'), ['checkout', '-q', '--detach'], repo.env)
      rmSync(join(repo.root, '_/worktrees/gone'), { recursive: true })
      const r = run(bash, repo, ['list', '--json'])
      assert.equal(r.status, 0, r.stderr)
      const by = Object.fromEntries(rows(r).filter((x) => x.slug).map((x) => [x.slug, x]))
      assert.equal(by.bad.kind, 'invalid-meta')
      assert.equal(by.orph.kind, 'orphan-meta')
      assert.match(by.gone.flags, /prunable/)
      assert.match(by.lk.flags, /locked/)
      assert.equal(by.det.branch, '(detached)')
    } finally { repo.cleanup() }
  })

  for (const mode of [0o600, 0o300]) test(`list: .meta を読めない（mode ${mode.toString(8)}）なら、0 件に見せず exit 1 (${bash})`, { skip: process.getuid?.() === 0 }, () => {
    const repo = makeRepo()
    const d = join(repo.root, '_/worktrees/.meta')
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'm1', '--purpose', 'p']).status, 0)
      writeFileSync(join(d, 'orph.json'), '{}')
      chmodSync(d, mode)
      const r = run(bash, repo, ['list', '--json'])
      assert.equal(r.status, 1, r.stderr + r.stdout)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /^エラー: .*\.meta/m)
    } finally { chmodSync(d, 0o755); repo.cleanup() }
  })

  test(`list: 何も作らない・.meta が無くても動く (${bash})`, () => {
    const repo = makeRepo()
    try {
      const before = walk(join(repo.root, '_'))
      const r = run(bash, repo, ['list'])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(walk(join(repo.root, '_')), before)
      assert.deepEqual(walk(join(repo.root, '_')), [])
    } finally { repo.cleanup() }
  })

  test(`list: メタ情報の制御文字は空白にする (${bash})`, () => {
    const repo = makeRepo()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'c', '--purpose', 'p']).status, 0)
      const f = join(repo.root, '_/worktrees/.meta/c.json')
      writeFileSync(f, JSON.stringify({ path: join(repo.root, '_/worktrees/c'), purpose: 'a\tb\u001b[31mc\nd' }))
      const r = run(bash, repo, ['list'])
      assert.equal(r.status, 0, r.stderr)
      assert.ok(!/\u001b/.test(r.stdout))
      assert.equal(r.stdout.trim().split('\n').length, 3)
    } finally { repo.cleanup() }
  })
}

for (const bash of BASHES) {
  test(`list: 日本語名の外部 worktree を引用なしのパスで出す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mkdirSync(join(repo.root, '.claude/worktrees'), { recursive: true })
      const p = join(repo.root, '.claude/worktrees/日本語')
      git(repo.root, ['worktree', 'add', '-q', '-b', 'jp', p], repo.env)
      const r = run(bash, repo, ['list', '--json'])
      assert.equal(r.status, 0, r.stderr)
      assert.ok(rows(r).some((x) => x.kind === 'unmanaged' && x.path === p), r.stdout)
    } finally { repo.cleanup() }
  })
}
