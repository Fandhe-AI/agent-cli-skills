// audit.sh のマージ判定（origin/HEAD への祖先・PR の状態）と分類を、偽 gh で確かめる。実物の gh は呼ばない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, makeRepo, run, git } from './lib/sandbox.mjs'
import { runAudit, snapshot, fakeGh, ghlessBin } from './lib/audit.mjs'

const rowsOf = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
const byPath = (rows) => Object.fromEntries(rows.map((x) => [x.path, x]))

// origin（GitHub の URL）と origin/HEAD（main）を ref だけで作ったリポジトリ。
function repoWithOrigin({ originHead = true, url = 'https://github.com/o/r.git' } = {}) {
  const repo = makeRepo()
  git(repo.root, ['remote', 'add', 'origin', url], repo.env)
  git(repo.root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo.env)
  if (originHead) git(repo.root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo.env)
  return repo
}
function addWt(repo, name, { commit = false } = {}) {
  const path = join(repo.root, '.claude/worktrees', name)
  mkdirSync(join(path, '..'), { recursive: true })
  git(repo.root, ['worktree', 'add', '-q', '-b', name, path], repo.env)
  if (commit) {
    writeFileSync(join(path, 'f.txt'), 'x')
    git(path, ['add', 'f.txt'], repo.env)
    git(path, ['commit', '-q', '-m', 'work'], repo.env)
  }
  return { path, head: git(path, ['rev-parse', 'HEAD'], repo.env).trim() }
}
const pr = (n, state, oid, base = 'main', cross = false) => ({ number: n, state, headRefOid: oid, baseRefName: base, isCrossRepository: cross })

for (const bash of BASHES) {
  const one = (repo, w, args = ['--json'], opt) => byPath(rowsOf(runAudit(bash, repo, args, opt)))[w.path]

  test(`squash merge は PR の状態で merged=pr・safe にし、呼び出しは読み取りだけ (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const w = addWt(repo, 'sq', { commit: true })
      fakeGh(repo).set('sq', [pr(12, 'MERGED', w.head)])
      const x = one(repo, w)
      assert.deepEqual([x.merged, x.pr, x.class], ['pr', 'merged:12', 'safe'])
      const calls = fakeGh(repo).calls()
      assert.equal(calls.length, 1)
      assert.match(calls[0], /-R github\.com\/o\/r /)
      assert.match(calls[0], /--head=sq /)
      assert.match(calls[0], /--state all/)
      assert.match(calls[0], /^pr list /)
    } finally { repo.cleanup() }
  })

  test(`MERGED でも oid・base・fork が合わなければ merged にしない (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const a = addWt(repo, 'oid', { commit: true })
      const b = addWt(repo, 'base', { commit: true })
      const c = addWt(repo, 'fork', { commit: true })
      fakeGh(repo).set('oid', [pr(1, 'MERGED', 'f'.repeat(40))])
      fakeGh(repo).set('base', [pr(2, 'MERGED', b.head, 'dev')])
      fakeGh(repo).set('fork', [pr(3, 'MERGED', c.head, 'main', true)])
      const m = byPath(rowsOf(runAudit(bash, repo, ['--json'])))
      assert.deepEqual([m[a.path].merged, m[a.path].pr, m[a.path].class], ['no', 'merged:1', 'review'])
      assert.deepEqual([m[b.path].merged, m[b.path].class], ['no', 'review'])
      assert.deepEqual([m[c.path].merged, m[c.path].pr, m[c.path].class], ['no', 'none', 'review'])
    } finally { repo.cleanup() }
  })

  test(`open PR は open-pr、未追跡があれば wip が先 (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const a = addWt(repo, 'op', { commit: true })
      const b = addWt(repo, 'opw', { commit: true })
      fakeGh(repo).set('op', [pr(5, 'OPEN', a.head)])
      fakeGh(repo).set('opw', [pr(6, 'OPEN', b.head)])
      writeFileSync(join(b.path, 'new.txt'), 'x')
      const m = byPath(rowsOf(runAudit(bash, repo, ['--json'])))
      assert.deepEqual([m[a.path].pr, m[a.path].class], ['open:5', 'open-pr'])
      assert.deepEqual([m[b.path].pr, m[b.path].class], ['open:6', 'wip'])
    } finally { repo.cleanup() }
  })

  test(`gh の失敗・JSON 不正は PR を不明にして review、警告を出す (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const a = addWt(repo, 'fail')
      const b = addWt(repo, 'junk')
      fakeGh(repo).set('fail', '[]', 1)
      fakeGh(repo).set('junk', 'not json')
      const r = runAudit(bash, repo, ['--json'])
      const m = byPath(rowsOf(r))
      for (const w of [a, b]) assert.deepEqual([m[w.path].pr, m[w.path].class], [null, 'review'])
      assert.match(r.stderr, /警告: .*fail: PR を調べられなかった/)
      assert.match(r.stderr, /警告: .*junk: PR を調べられなかった/)
    } finally { repo.cleanup() }
  })

  test(`gh が PATH に無ければ全行の PR が不明で、祖先でも review (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const w = addWt(repo, 'nogh')
      const bin = ghlessBin(repo)
      assert.equal(existsSync(join(bin, 'gh')), false)
      const r = runAudit(bash, repo, ['--json'], { env: { PATH: bin } })
      const x = byPath(rowsOf(r))[w.path]
      assert.deepEqual([x.merged, x.pr, x.class], ['ancestor', null, 'review'])
      assert.match(r.stderr, /gh が無い/)
    } finally { repo.cleanup() }
  })

  test(`--no-gh と github 以外の origin は gh を呼ばない (${bash})`, () => {
    const repo = repoWithOrigin()
    const local = repoWithOrigin({ url: '/tmp/some/local.git' })
    try {
      const w = addWt(repo, 'ng')
      const x = one(repo, w, ['--json', '--no-gh'])
      assert.deepEqual([x.pr, x.class], [null, 'review'])
      assert.equal(fakeGh(repo).calls().length, 0)
      const w2 = addWt(local, 'lc')
      const y = one(local, w2)
      assert.deepEqual([y.pr, y.class], [null, 'review'])
      assert.equal(fakeGh(local).calls().length, 0)
    } finally { repo.cleanup(); local.cleanup() }
  })

  test(`origin/HEAD が無ければ merged は不明で、MERGED PR が一致しても review (${bash})`, () => {
    const repo = repoWithOrigin({ originHead: false })
    try {
      const w = addWt(repo, 'nh', { commit: true })
      fakeGh(repo).set('nh', [pr(4, 'MERGED', w.head)])
      const x = one(repo, w)
      assert.deepEqual([x.merged, x.pr, x.class], [null, 'merged:4', 'review'])
    } finally { repo.cleanup() }
  })

  test(`create 直後でコミットの無い wt/<slug> は clean なら safe (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'fresh', '--purpose', '目的']).status, 0)
      const x = byPath(rowsOf(runAudit(bash, repo, ['--json'])))[join(repo.root, '_/worktrees/fresh')]
      assert.deepEqual([x.merged, x.pr, x.class], ['ancestor', 'none', 'safe'])
    } finally { repo.cleanup() }
  })

  test(`detached は PR を照会せず、祖先なら safe。locked は review (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const d = addWt(repo, 'det')
      git(d.path, ['checkout', '-q', '--detach'], repo.env)
      const l = addWt(repo, 'lk')
      git(repo.root, ['worktree', 'lock', l.path], repo.env)
      const m = byPath(rowsOf(runAudit(bash, repo, ['--json'])))
      assert.deepEqual([m[d.path].pr, m[d.path].class], ['-', 'safe'])
      assert.equal(m[l.path].class, 'review')
      assert.deepEqual(fakeGh(repo).calls().filter((c) => c.includes('--head=det')), [])
    } finally { repo.cleanup() }
  })

  test(`assume-unchanged・skip-worktree のファイルがあれば変更が status に出なくても safe にしない (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      writeFileSync(join(repo.root, 't.txt'), 'one\n')
      git(repo.root, ['add', 't.txt'], repo.env)
      git(repo.root, ['commit', '-q', '-m', 't'], repo.env)
      git(repo.root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo.env)
      const cl = addWt(repo, 'cl'); const au = addWt(repo, 'au'); const sw = addWt(repo, 'sw')
      git(au.path, ['update-index', '--assume-unchanged', 't.txt'], repo.env)
      git(sw.path, ['update-index', '--skip-worktree', 't.txt'], repo.env)
      for (const w of [au, sw]) writeFileSync(join(w.path, 't.txt'), 'changed\n')
      const m = byPath(rowsOf(runAudit(bash, repo, ['--json'])))
      const ws = [cl, au, sw]
      assert.deepEqual(ws.map((w) => [m[w.path].dirty, m[w.path].merged, m[w.path].pr]), Array(3).fill([0, 'ancestor', 'none']))
      assert.deepEqual(ws.map((w) => m[w.path].class), ['safe', 'review', 'review'])
      assert.deepEqual(ws.map((w) => m[w.path].hidden), [false, true, true])
    } finally { repo.cleanup() }
  })

  test(`偽 gh を有効にしても読み取り専用で、JSON の型と TSV の列数が合う (${bash})`, () => {
    const repo = repoWithOrigin()
    try {
      const w = addWt(repo, 'ro', { commit: true })
      fakeGh(repo).set('ro', [pr(1, 'OPEN', w.head)])
      const before = snapshot(repo.base)
      const x = one(repo, w)
      assert.deepEqual(snapshot(repo.base), before)
      assert.deepEqual([typeof x.merged, typeof x.pr, typeof x.class], ['string', 'string', 'string'])
      const lines = runAudit(bash, repo, []).stdout.trimEnd().split('\n')
      assert.equal(lines[0].split('\t').length, 20)
      assert.equal(lines[1].split('\t').length, 20)
    } finally { repo.cleanup() }
  })
}
