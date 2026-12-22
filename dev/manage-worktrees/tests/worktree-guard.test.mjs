// lib/worktree-guard.sh の照合を、本物の worktree の管理情報を 1 か所ずつ崩して検査する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { BASHES, git } from './lib/sandbox.mjs'
import { addWt, adminOf, trustRepo } from './lib/trust.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'manage-worktrees', 'scripts', 'lib', 'worktree-guard.sh')
const call = (bash, fn, ...args) => {
  const r = spawnSync(bash, ['-c', 'set -euo pipefail; export LC_ALL=C; . "$1"; shift; "$@"', '_', LIB, fn, ...args], { encoding: 'utf8' })
  assert.equal(r.stderr, '')
  return r.status
}
const withWt = (fn) => {
  const repo = trustRepo()
  try {
    const w = addWt(repo, 'a')
    fn({ repo, w, g: adminOf(repo, w), common: join(repo.root, '.git') })
  } finally { repo.cleanup() }
}

const REJECT = {
  '.git が 2 行': ({ w, g }) => writeFileSync(join(w, '.git'), `gitdir: ${g}\n\n`),
  '.git が CR 付き': ({ w, g }) => writeFileSync(join(w, '.git'), `gitdir: ${g}\r\n`),
  '.git に NUL': ({ repo, w, g }) => writeFileSync(join(w, '.git'), `gitdir: ${repo.base}\0/../${relative(repo.base, g)}`),
  '.git に DEL': ({ repo, w, g }) => { mkdirSync(join(repo.base, 'x\x7f')); writeFileSync(join(w, '.git'), `gitdir: ${repo.base}/x\x7f/../${relative(repo.base, g)}\n`) },
  '.git が長すぎる': ({ w, g }) => writeFileSync(join(w, '.git'), `gitdir: ${'/.'.repeat(2100)}${g}\n`),
  '.git が空': ({ w }) => writeFileSync(join(w, '.git'), ''),
  '.git が gitdir: でない': ({ w, g }) => writeFileSync(join(w, '.git'), `${g}\n`),
  '.git が無い': ({ w }) => rmSync(join(w, '.git')),
  '.git がディレクトリ': ({ w, common }) => { rmSync(join(w, '.git')); cpSync(common, join(w, '.git'), { recursive: true }) },
  '.git が symlink': ({ repo, w }) => { renameSync(join(w, '.git'), join(repo.base, 'gf')); symlinkSync(join(repo.base, 'gf'), join(w, '.git')) },
  '管理エントリが共通領域の外': ({ repo, w, g }) => { cpSync(g, join(repo.base, 'a'), { recursive: true }); writeFileSync(join(w, '.git'), `gitdir: ${join(repo.base, 'a')}\n`) },
  '管理エントリが symlink': ({ repo, g, common }) => { writeFileSync(join(g, 'commondir'), `${common}\n`); renameSync(g, join(repo.base, 'a')); symlinkSync(join(repo.base, 'a'), g) },
  'commondir が無い': ({ g }) => rmSync(join(g, 'commondir')),
  'commondir が別の場所': ({ repo, g }) => writeFileSync(join(g, 'commondir'), `${repo.base}\n`),
  'commondir に NUL': ({ repo, g, common }) => writeFileSync(join(g, 'commondir'), `${repo.base}\0/../${relative(repo.base, common)}`),
  'commondir が symlink': ({ repo, g }) => { renameSync(join(g, 'commondir'), join(repo.base, 'cd')); symlinkSync(join(repo.base, 'cd'), join(g, 'commondir')) },
  'gitdir の逆参照が別の worktree': ({ repo, g }) => writeFileSync(join(g, 'gitdir'), `${join(repo.root, '.git')}\n`),
  'gitdir の逆参照が無い': ({ g }) => rmSync(join(g, 'gitdir')),
  'config.worktree がある': ({ g }) => writeFileSync(join(g, 'config.worktree'), ''),
  'config.worktree が切れた symlink': ({ g }) => symlinkSync('/nonexistent', join(g, 'config.worktree')),
}
const ACCEPT = {
  '手を加えない': () => {},
  '末尾の改行なし': ({ w, g }) => { writeFileSync(join(w, '.git'), `gitdir: ${g}`); writeFileSync(join(g, 'commondir'), '../..') },
  '相対パスの形': ({ w, g }) => { writeFileSync(join(w, '.git'), `gitdir: ${relative(w, g)}\n`); writeFileSync(join(g, 'gitdir'), `${relative(g, join(w, '.git'))}\n`) },
  'commondir が絶対パス': ({ g, common }) => writeFileSync(join(g, 'commondir'), `${common}\n`),
}

for (const bash of BASHES) {
  test(`wg_target_check: 正規の形だけを通す (${bash})`, () => {
    for (const [name, edit] of Object.entries(ACCEPT)) withWt((c) => { edit(c); assert.equal(call(bash, 'wg_target_check', c.w, c.common), 0, name) })
    for (const [name, edit] of Object.entries(REJECT)) withWt((c) => { edit(c); assert.equal(call(bash, 'wg_target_check', c.w, c.common), 1, name) })
    withWt((c) => assert.equal(call(bash, 'wg_target_check', c.w, ''), 1, '共通領域が空'))
  })

  test(`wg_no_admin_links: symlink が無いと確かめられたときだけ通す (${bash})`, () => withWt(({ repo, common }) => {
    const d = join(common, 'worktrees')
    const ok = () => call(bash, 'wg_no_admin_links', common)
    assert.equal(ok(), 0)
    for (const n of ['x', '.x', '..x', '日本 語']) {
      symlinkSync('/nonexistent', join(d, n)); assert.equal(ok(), 1, n)
      unlinkSync(join(d, n)); assert.equal(ok(), 0, n)
    }
    if (process.getuid?.() !== 0) {
      chmodSync(d, 0o300)
      try { assert.equal(ok(), 1, '読めない') } finally { chmodSync(d, 0o700) }
    }
    renameSync(d, join(repo.base, 'store')); assert.equal(ok(), 0, 'worktrees が無い')
    symlinkSync(join(repo.base, 'store'), d); assert.equal(ok(), 1, 'worktrees 自体が symlink')
    assert.equal(call(bash, 'wg_no_admin_links', ''), 1)
  }))

  test(`wg_scan_gitlinks: 追加・削除・付け替えだけを数える (${bash})`, () => {
    const z = '0'.repeat(40)
    const raw = [`:000000 160000 ${z} ${z} A\ta b`, `:160000 000000 ${z} ${z} D\tb`, `:160000 160000 ${z} ${z} M\tc`,
      `:160000 100644 ${z} ${z} T\td`, `:160000 000000 ${z} ${z} U\te`, `:100644 100644 ${z} ${z} M\tf`].join('\n')
    const r = spawnSync(bash, ['-c', 'set -eu; . "$1"; WG_SUB_CHANGED=0; wg_scan_gitlinks "$2"; echo "$WG_SUB_CHANGED"', '_', LIB, raw], { encoding: 'utf8' })
    assert.equal(r.stdout.trim(), '3', r.stderr)
  })
}

test('陽性対照: 通す形は git でも有効', () => {
  for (const [name, edit] of Object.entries(ACCEPT)) withWt((c) => {
    edit(c)
    assert.equal(git(c.w, ['rev-parse', '--path-format=absolute', '--git-common-dir'], c.repo.env).trim(), c.common, name)
  })
})
