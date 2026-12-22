// audit.sh の収集・不明値・読み取り専用・fetch・出力形式を確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, rmSync, mkdirSync, readFileSync, utimesSync, statSync, renameSync, symlinkSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, makeRepo, run, git } from './lib/sandbox.mjs'
import { runAudit, snapshot } from './lib/audit.mjs'

const T = 1700000000
const rowsOf = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
const byPath = (rows) => Object.fromEntries(rows.map((x) => [x.path, x]))

// tracked.txt と *.secret の無視規則を持つリポジトリ。
function repoWithFiles() {
  const repo = makeRepo()
  writeFileSync(join(repo.root, '.gitignore'), '_/\n*.secret\n')
  writeFileSync(join(repo.root, 'tracked.txt'), 'one\ntwo\nthree\nfour\nfive\n')
  git(repo.root, ['add', '-A'], repo.env)
  git(repo.root, ['commit', '-q', '-m', 'files'], repo.env)
  return repo
}
function addWt(repo, path, branch) {
  mkdirSync(join(path, '..'), { recursive: true })
  git(repo.root, ['worktree', 'add', '-q', '-b', branch, path], repo.env)
  return path
}

for (const bash of BASHES) {

  test(`未追跡ディレクトリ内の無視ファイルも ignored=true にする (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/ud'), 'ud')
      mkdirSync(join(w, 'newdir'))
      writeFileSync(join(w, 'newdir', 'a.txt'), 'x')
      writeFileSync(join(w, 'newdir', 'hidden.secret'), 'x')
      const row = byPath(rowsOf(runAudit(bash, repo, ['--json'])))[w]
      assert.equal(row.untracked, true)
      assert.equal(row.ignored, true)
    } finally { repo.cleanup() }
  })

  test(`登録先が別リポジトリに置き換わると status・最終更新・経過日数を不明にする (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/swap'), 'swap')
      rmSync(join(w, '.git'))
      git(w, ['init', '-q'], repo.env)
      git(w, ['commit', '-q', '--allow-empty', '-m', 'other'], repo.env)
      const r = runAudit(bash, repo, ['--json'])
      const row = byPath(rowsOf(r))[w]
      assert.deepEqual([row.dirty, row.untracked, row.ignored], [null, null, null])
      assert.equal(row.lastActivity, null)
      assert.equal(row.ageDays, null)
      assert.match(r.stderr, /git 管理領域がこの worktree と一致しない/)
    } finally { repo.cleanup() }
  })
  test(`.git が同じ HEAD の別 worktree の管理領域を指すと status・最終更新・経過日数を不明にする (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w1 = addWt(repo, join(repo.root, '.claude/worktrees/one'), 'one')
      const w2 = addWt(repo, join(repo.root, '.claude/worktrees/two'), 'two')
      git(w2, ['reset', '-q', '--hard', 'one'], repo.env)
      writeFileSync(join(w2, '.git'), readFileSync(join(w1, '.git'), 'utf8'))
      const r = runAudit(bash, repo, ['--json'])
      const row = byPath(rowsOf(r))[w2]
      assert.deepEqual([row.dirty, row.untracked, row.ignored], [null, null, null])
      assert.equal(row.lastActivity, null)
      assert.equal(row.ageDays, null)
      assert.match(r.stderr, /git 管理領域がこの worktree と一致しない/)
    } finally { repo.cleanup() }
  })
  test(`管理領域の親（.git/worktrees）が symlink なら status・最終更新を不明にする (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/ln'), 'ln')
      const store = join(repo.base, 'store')
      mkdirSync(store)
      renameSync(join(repo.root, '.git/worktrees'), join(store, 'worktrees'))
      symlinkSync(join(store, 'worktrees'), join(repo.root, '.git/worktrees'))
      // 相対の commondir は実体側から辿られるため、絶対パスにして git として有効な配置にする
      writeFileSync(join(store, 'worktrees/ln/commondir'), `${join(repo.root, '.git')}\n`)
      assert.equal(git(w, ['rev-parse', '--path-format=absolute', '--git-dir'], repo.env).trim(), join(store, 'worktrees/ln'))
      const r = runAudit(bash, repo, ['--json'])
      const row = byPath(rowsOf(r))[w]
      assert.deepEqual([row.dirty, row.untracked, row.ignored, row.hidden, row.ageDays, row.class], [null, null, null, null, null, 'review'])
      assert.match(r.stderr, /git 管理領域がこの worktree と一致しない/)
    } finally { repo.cleanup() }
  })
  test(`継承した GIT_DIR・GIT_WORK_TREE・GIT_INDEX_FILE に左右されない (${bash})`, () => {
    const repo = repoWithFiles()
    const other = makeRepo()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/envw'), 'envw')
      const env = { GIT_DIR: join(other.root, '.git'), GIT_WORK_TREE: other.root, GIT_COMMON_DIR: join(other.root, '.git'), GIT_INDEX_FILE: join(other.root, '.git', 'index') }
      const rows = byPath(rowsOf(runAudit(bash, repo, ['--json'], { env })))
      assert.ok(rows[w], '登録した worktree が出る')
      assert.equal(rows[w].branch, 'envw')
      assert.equal(rows[w].dirty, 0)
    } finally { repo.cleanup(); other.cleanup() }
  })

  test(`置き場所 3 種を出し、main を含めない (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'a', '--purpose', '目的']).status, 0)
      const b = addWt(repo, join(repo.root, '.claude/worktrees/b'), 'bb')
      const c = addWt(repo, join(repo.base, 'other', 'c'), 'cc')
      const rows = rowsOf(runAudit(bash, repo, ['--json']))
      assert.equal(rows.length, 3)
      const m = byPath(rows)
      const a = m[join(repo.root, '_/worktrees/a')]
      assert.deepEqual([a.location, a.meta, a.slug, a.branch], ['_/worktrees', 'yes', 'a', 'wt/a'])
      assert.deepEqual([m[b].location, m[b].meta, m[b].slug], ['.claude/worktrees', 'no', ''])
      assert.deepEqual([m[c].location, m[c].meta], ['other', 'no'])
      assert.match(a.head, /^[0-9a-f]{40}$/)
      assert.equal(typeof a.sizeKB, 'number')
      assert.equal(a.remote, 'no-remote')
      assert.equal(rows.find((x) => x.path === repo.root), undefined)
    } finally { repo.cleanup() }
  })

  test(`変更・未追跡・無視を別々の列に出し、無視ファイル名は出さない (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = { clean: 'k0', dirty: 'k1', untr: 'k2', ign: 'k3', ren: 'k4' }
      const p = Object.fromEntries(Object.entries(w).map(([k, v]) => [k, addWt(repo, join(repo.root, '.claude/worktrees', v), v)]))
      writeFileSync(join(p.dirty, 'tracked.txt'), 'changed\n')
      writeFileSync(join(p.untr, 'new.txt'), 'x')
      writeFileSync(join(p.ign, 'zzz-hidden.secret'), 'x')
      git(p.ren, ['mv', 'tracked.txt', 'renamed.txt'], repo.env)
      writeFileSync(join(p.ren, 'other.txt'), 'x')
      const r = runAudit(bash, repo, ['--json'])
      const m = byPath(rowsOf(r))
      const pick = (k) => [m[p[k]].dirty, m[p[k]].untracked, m[p[k]].ignored]
      assert.deepEqual(pick('clean'), [0, false, false])
      assert.deepEqual(pick('dirty'), [1, false, false])
      assert.deepEqual(pick('untr'), [0, true, false])
      assert.deepEqual(pick('ign'), [0, false, true])
      assert.deepEqual(pick('ren'), [1, true, false])
      assert.deepEqual(['clean', 'dirty', 'untr', 'ign', 'ren'].map((k) => m[p[k]].class), ['review', 'wip', 'wip', 'wip', 'wip'])
      assert.ok(!r.stdout.includes('zzz-hidden') && !r.stderr.includes('zzz-hidden'))
    } finally { repo.cleanup() }
  })

  test(`locked・prunable・消えたディレクトリは不明値で行を出し exit 0・警告 (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const l = addWt(repo, join(repo.root, '.claude/worktrees/lk'), 'lk')
      git(repo.root, ['worktree', 'lock', '--reason', 'secret-reason', l], repo.env)
      const g = addWt(repo, join(repo.root, '.claude/worktrees/gone'), 'gone')
      rmSync(g, { recursive: true })
      const r = runAudit(bash, repo, ['--json'])
      const m = byPath(rowsOf(r))
      assert.equal(m[l].locked, true)
      assert.equal(m[l].prunable, false)
      const x = m[g]
      assert.equal(x.prunable, true)
      for (const k of ['sizeKB', 'dirty', 'untracked', 'ignored', 'lastActivity', 'ageDays']) assert.equal(x[k], null, k)
      assert.match(r.stderr, /警告: .*gone: /)
      assert.ok(!r.stdout.includes('secret-reason'))
      const t = runAudit(bash, repo, [])
      const line = t.stdout.split('\n').find((s) => s.startsWith(g))
      assert.ok(line.split('\t').includes('?'))
    } finally { repo.cleanup() }
  })

  test(`meta: .meta を検索できなければ no にせず不明にする (${bash})`, { skip: process.getuid?.() === 0 }, () => {
    const repo = repoWithFiles()
    const d = join(repo.root, '_/worktrees/.meta')
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'm1', '--purpose', 'p']).status, 0)
      chmodSync(d, 0o600)
      const r = runAudit(bash, repo, ['--json', '--no-gh'])
      assert.equal(byPath(rowsOf(r))[join(repo.root, '_/worktrees/m1')].meta, null)
      assert.match(r.stderr, /^警告: .*メタ情報/m)
    } finally { chmodSync(d, 0o755); repo.cleanup() }
  })

  test(`meta: 壊れた JSON と path 不一致は invalid (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      for (const s of ['m1', 'm2']) assert.equal(run(bash, repo, ['create', '--slug', s, '--purpose', 'p']).status, 0)
      const meta = join(repo.root, '_/worktrees/.meta')
      writeFileSync(join(meta, 'm1.json'), '{bad')
      writeFileSync(join(meta, 'm2.json'), JSON.stringify({ path: '/elsewhere', purpose: 'p' }))
      const m = byPath(rowsOf(runAudit(bash, repo, ['--json'])))
      assert.equal(m[join(repo.root, '_/worktrees/m1')].meta, 'invalid')
      assert.equal(m[join(repo.root, '_/worktrees/m2')].meta, 'invalid')
    } finally { repo.cleanup() }
  })

  test(`読み取り専用: 全ツリーが不変で、index が古くても書き戻さない (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      assert.equal(run(bash, repo, ['create', '--slug', 'ro', '--purpose', 'p']).status, 0)
      const w = join(repo.root, '_/worktrees/ro')
      const f = join(w, 'tracked.txt')
      const old = new Date(Date.now() - 3600e3)
      utimesSync(f, old, old)
      writeFileSync(join(w, 'u.txt'), 'x')
      const idx = git(w, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], repo.env).trim()
      const before = snapshot(repo.base)
      const ib = readFileSync(idx); const im = statSync(idx).mtimeMs
      assert.equal(runAudit(bash, repo, ['--json']).status, 0)
      assert.equal(runAudit(bash, repo, []).status, 0)
      assert.deepEqual(snapshot(repo.base), before)
      assert.ok(readFileSync(idx).equals(ib) && statSync(idx).mtimeMs === im)
      // 感度: 素の git status は同じ状態で index を書き換える
      git(w, ['status', '--porcelain'], repo.env)
      assert.ok(!readFileSync(idx).equals(ib), '素の git status で index が変わらない: テストの前提が崩れた')
    } finally { repo.cleanup() }
  })

  test(`.meta が無いとき作らない (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      addWt(repo, join(repo.root, '.claude/worktrees/q'), 'q')
      assert.equal(runAudit(bash, repo, []).status, 0)
      assert.throws(() => statSync(join(repo.root, '_')))
    } finally { repo.cleanup() }
  })

  test(`経過日数と lastActivity は index の mtime と WT_AUDIT_NOW から決まる (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/age'), 'age')
      const idx = git(w, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], repo.env).trim()
      utimesSync(idx, T, T)
      const r = runAudit(bash, repo, ['--json'], { env: { WT_AUDIT_NOW: String(T + 10 * 86400 + 5) } })
      const row = rowsOf(r)[0]
      assert.equal(row.ageDays, 10)
      assert.equal(row.lastActivity, '2023-11-14T22:13:20Z')
      assert.match(row.headCommitted, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
      for (const bad of ['abc', '1.5', '']) assert.equal(runAudit(bash, repo, [], { env: { WT_AUDIT_NOW: bad } }).status, 2, bad)
    } finally { repo.cleanup() }
  })

  test(`fetch: 既定は ref を変えず、--fetch で origin を取り込む。失敗は警告で続行 (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const origin = join(repo.base, 'origin.git')
      git(repo.base, ['init', '-q', '--bare', origin], repo.env)
      git(repo.root, ['remote', 'add', 'origin', origin], repo.env)
      git(repo.root, ['push', '-q', 'origin', 'main'], repo.env)
      const other = join(repo.base, 'clone2')
      git(repo.base, ['clone', '-q', '-b', 'main', origin, other], repo.env)
      git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/x'], repo.env)
      const w = addWt(repo, join(repo.root, '.claude/worktrees/x'), 'x')
      const refs = () => git(repo.root, ['for-each-ref', 'refs/remotes'], repo.env)
      const before = refs()
      const r0 = rowsOf(runAudit(bash, repo, ['--json']))
      assert.equal(r0[0].remote, 'no-remote')
      assert.equal(refs(), before)
      const r1 = rowsOf(runAudit(bash, repo, ['--json', '--fetch']))
      assert.equal(r1[0].remote, 'pushed')
      writeFileSync(join(w, 'n.txt'), 'x')
      git(w, ['add', '-A'], repo.env)
      git(w, ['commit', '-q', '-m', 'n'], repo.env)
      assert.equal(rowsOf(runAudit(bash, repo, ['--json']))[0].remote, 'ahead:1')
      git(repo.root, ['remote', 'set-url', 'origin', join(repo.base, 'nope.git')], repo.env)
      const bad = runAudit(bash, repo, ['--json', '--fetch'])
      assert.equal(bad.status, 0)
      assert.match(bad.stderr, /fetch に失敗/)
      assert.equal(JSON.parse(bad.stdout)[0].remote, 'ahead:1')
    } finally { repo.cleanup() }
  })

  test(`detached と JSON の型・TSV の列数 (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/d'), 'd')
      git(w, ['checkout', '-q', '--detach'], repo.env)
      const row = rowsOf(runAudit(bash, repo, ['--json']))[0]
      assert.equal(row.branch, '(detached)')
      assert.equal(row.remote, 'detached')
      assert.deepEqual([typeof row.sizeKB, typeof row.ageDays, typeof row.dirty], ['number', 'number', 'number'])
      assert.deepEqual([typeof row.untracked, typeof row.ignored, typeof row.locked, typeof row.prunable], ['boolean', 'boolean', 'boolean', 'boolean'])
      const lines = runAudit(bash, repo, []).stdout.trimEnd().split('\n')
      assert.equal(lines[0].split('\t').length, 20)
      assert.equal(lines[1].split('\t').length, 20)
      assert.equal(lines.length, 2)
    } finally { repo.cleanup() }
  })

  test(`空白・日本語を含むパスも 1 行で出る (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      const w = addWt(repo, join(repo.root, '.claude/worktrees/日本 語 w'), 'jp')
      const out = runAudit(bash, repo, [])
      assert.equal(out.stdout.trimEnd().split('\n').length, 2)
      assert.equal(rowsOf(runAudit(bash, repo, ['--json']))[0].path, w)
    } finally { repo.cleanup() }
  })

  test(`使い方の誤りは exit 2、git リポジトリ外は exit 1 (${bash})`, () => {
    const repo = repoWithFiles()
    try {
      for (const a of [['--bogus'], ['x'], ['--json', 'x']]) assert.equal(runAudit(bash, repo, a).status, 2, a.join(' '))
      assert.equal(runAudit(bash, repo, [], { cwd: repo.base }).status, 1)
    } finally { repo.cleanup() }
  })
}
