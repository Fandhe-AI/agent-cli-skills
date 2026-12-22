// worktree.sh remove の安全ゲート。残すべきものが残り、消してよいものだけが消えることを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, existsSync, rmSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { BASHES, SCRIPT, makeRepo, run, git } from './lib/sandbox.mjs'
import { snapshot } from './lib/audit.mjs'

const wtPath = (repo, s) => join(repo.root, '_/worktrees', s)
const metaPath = (repo, s) => join(repo.root, '_/worktrees/.meta', `${s}.json`)
const porcelain = (repo) => git(repo.root, ['worktree', 'list', '--porcelain'], repo.env)
const mk = (bash, repo, s) => assert.equal(run(bash, repo, ['create', '--slug', s, '--purpose', 'p']).status, 0)
const commit = (cwd, repo, msg) => { git(cwd, ['add', '-A'], repo.env); git(cwd, ['commit', '-q', '-m', msg], repo.env) }

function walk(dir, acc = []) {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      acc.push(join(dir, e.name))
      if (e.isDirectory()) walk(join(dir, e.name), acc)
    }
  } catch { /* 無ければ空 */ }
  return acc.sort()
}

// exit 4 で、ディレクトリ・登録・メタ情報がそのまま残ることを確かめる。
function assertKept(bash, repo, s, args = ['--slug', s]) {
  const before = walk(wtPath(repo, s))
  const r = run(bash, repo, ['remove', ...args])
  assert.equal(r.status, 4, r.stderr + r.stdout)
  assert.match(r.stderr, /保持:/)
  assert.deepEqual(walk(wtPath(repo, s)), before)
  assert.ok(porcelain(repo).includes(wtPath(repo, s)))
  assert.ok(existsSync(metaPath(repo, s)))
  return r
}

for (const bash of BASHES) {
  test(`remove: clean な managed を消し、ブランチは残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^removed=/m)
      assert.deepEqual(r.stdout.trimEnd().split('\n').map((l) => l.split('=')[0]), ['removed', 'branch', 'unpushed', 'meta-removed'])
      assert.match(r.stdout, /^unpushed=unknown$/m)
      assert.ok(!existsSync(wtPath(repo, 'a')))
      assert.ok(!existsSync(metaPath(repo, 'a')))
      assert.ok(!porcelain(repo).includes(wtPath(repo, 'a')))
      assert.match(git(repo.root, ['branch', '--list', 'wt/a'], repo.env), /wt\/a/)
    } finally { repo.cleanup() }
  })

  test(`remove: --dry-run は何も変えない (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      const before = walk(join(repo.root, '_')); const pb = porcelain(repo)
      const r = run(bash, repo, ['remove', '--slug', 'a', '--dry-run'])
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^would-remove=/m)
      assert.deepEqual(walk(join(repo.root, '_')), before)
      assert.equal(porcelain(repo), pb)
      writeFileSync(join(wtPath(repo, 'a'), 'u.txt'), 'x')
      assert.equal(run(bash, repo, ['remove', '--slug', 'a', '--dry-run']).status, 4)
      assert.ok(existsSync(join(wtPath(repo, 'a'), 'u.txt')))
    } finally { repo.cleanup() }
  })

  test(`remove: 未追跡ファイルがあれば残す。status.showUntrackedFiles=no でも同じ (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      git(repo.root, ['config', 'status.showUntrackedFiles', 'no'], repo.env)
      writeFileSync(join(wtPath(repo, 'a'), 'u.txt'), 'x')
      const r = assertKept(bash, repo, 'a')
      assert.match(r.stderr, /未追跡/)
      assert.ok(existsSync(join(wtPath(repo, 'a'), 'u.txt')))
      assert.ok(!r.stderr.includes('u.txt'))
    } finally { repo.cleanup() }
  })

  test(`remove: 無視ファイル（.env・dist/）があれば残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      const w = wtPath(repo, 'a')
      writeFileSync(join(w, '.gitignore'), '.env\ndist/\n')
      commit(w, repo, 'ignore')
      writeFileSync(join(w, '.env'), 'SECRET=1')
      mkdirSync(join(w, 'dist'))
      writeFileSync(join(w, 'dist/out.js'), 'x')
      const r = assertKept(bash, repo, 'a')
      assert.match(r.stderr, /無視ファイル/)
      assert.ok(existsSync(join(w, '.env')) && existsSync(join(w, 'dist/out.js')))
    } finally { repo.cleanup() }
  })

  test(`remove: 未コミットの変更と staged を残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a'); mk(bash, repo, 'b')
      for (const s of ['a', 'b']) { writeFileSync(join(wtPath(repo, s), 't.txt'), '1'); commit(wtPath(repo, s), repo, 't') }
      writeFileSync(join(wtPath(repo, 'a'), 't.txt'), '2')
      writeFileSync(join(wtPath(repo, 'b'), 't.txt'), '2')
      git(wtPath(repo, 'b'), ['add', 't.txt'], repo.env)
      assert.match(assertKept(bash, repo, 'a').stderr, /未コミット/)
      assert.match(assertKept(bash, repo, 'b').stderr, /未コミット/)
    } finally { repo.cleanup() }
  })

  test(`remove: assume-unchanged / skip-worktree の追跡ファイルがあれば残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a'); mk(bash, repo, 'b')
      for (const s of ['a', 'b']) { writeFileSync(join(wtPath(repo, s), 't.txt'), '1'); commit(wtPath(repo, s), repo, 't') }
      git(wtPath(repo, 'a'), ['update-index', '--assume-unchanged', 't.txt'], repo.env)
      git(wtPath(repo, 'b'), ['update-index', '--skip-worktree', 't.txt'], repo.env)
      writeFileSync(join(wtPath(repo, 'a'), 't.txt'), '2')
      writeFileSync(join(wtPath(repo, 'b'), 't.txt'), '2')
      assert.match(assertKept(bash, repo, 'a').stderr, /assume-unchanged/)
      assert.match(assertKept(bash, repo, 'b').stderr, /assume-unchanged/)
    } finally { repo.cleanup() }
  })

  test(`remove: 理由は全件出す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      writeFileSync(join(wtPath(repo, 'a'), 'u.txt'), 'x')
      git(repo.root, ['worktree', 'lock', wtPath(repo, 'a')], repo.env)
      const r = assertKept(bash, repo, 'a')
      assert.equal((r.stderr.match(/^保持:/gm) || []).length, 2)
      assert.match(git(repo.root, ['worktree', 'list', '--porcelain'], repo.env), /locked/)
    } finally { repo.cleanup() }
  })

  test(`remove: prunable（実体なし）は残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      rmSync(wtPath(repo, 'a'), { recursive: true })
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 4, r.stderr)
      assert.ok(porcelain(repo).includes(wtPath(repo, 'a')))
      assert.ok(existsSync(metaPath(repo, 'a')))
    } finally { repo.cleanup() }
  })

  test(`remove: detached は到達できるときだけ消す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'ok'); mk(bash, repo, 'lost')
      git(wtPath(repo, 'ok'), ['checkout', '-q', '--detach'], repo.env)
      git(wtPath(repo, 'lost'), ['checkout', '-q', '--detach'], repo.env)
      writeFileSync(join(wtPath(repo, 'lost'), 'x.txt'), '1'); commit(wtPath(repo, 'lost'), repo, 'orphan')
      assert.match(assertKept(bash, repo, 'lost').stderr, /辿れない/)
      const r = run(bash, repo, ['remove', '--slug', 'ok'])
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^branch=\(detached\)$/m)
    } finally { repo.cleanup() }
  })

  test(`remove: 未 push を通知してブランチを残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      const bare = join(repo.base, 'remote.git')
      git(repo.base, ['init', '-q', '--bare', bare], repo.env)
      git(repo.root, ['remote', 'add', 'origin', bare], repo.env)
      git(repo.root, ['push', '-q', 'origin', 'main'], repo.env)
      mk(bash, repo, 'a')
      writeFileSync(join(wtPath(repo, 'a'), 'x.txt'), '1'); commit(wtPath(repo, 'a'), repo, 'x')
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^unpushed=1$/m)
      assert.match(r.stderr, /未 push/)
      assert.match(git(repo.root, ['branch', '--list', 'wt/a'], repo.env), /wt\/a/)
    } finally { repo.cleanup() }
  })

  test(`remove: 初期化済みの submodule を含むと残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      const sub = join(repo.base, 'sub')
      spawnSync('mkdir', ['-p', sub])
      git(sub, ['init', '-q', '-b', 'main'], repo.env)
      git(sub, ['commit', '-q', '--allow-empty', '-m', 's'], repo.env)
      git(repo.root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor'], repo.env)
      commit(repo.root, repo, 'sub')
      mk(bash, repo, 'a')
      const w = wtPath(repo, 'a')
      git(w, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q'], repo.env)
      const r = assertKept(bash, repo, 'a')
      assert.match(r.stderr, /submodule/)
    } finally { repo.cleanup() }
  })

  test(`remove: 壊れた .git は残し、親を clean と誤判定しない (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a'); mk(bash, repo, 'b')
      writeFileSync(join(wtPath(repo, 'a'), '.git'), `gitdir: ${repo.root}/.git\n`)
      const ra = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(ra.status, 4, ra.stderr)
      assert.ok(existsSync(wtPath(repo, 'a')))
      rmSync(join(wtPath(repo, 'b'), '.git'))
      const rb = run(bash, repo, ['remove', '--slug', 'b'])
      assert.equal(rb.status, 4, rb.stderr)
      assert.ok(existsSync(wtPath(repo, 'b')))
    } finally { repo.cleanup() }
  })

  test(`remove: cwd が対象の中なら残す (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      const r = run(bash, repo, ['remove', '--slug', 'a'], { cwd: wtPath(repo, 'a') })
      assert.equal(r.status, 4, r.stderr)
      assert.ok(existsSync(wtPath(repo, 'a')))
    } finally { repo.cleanup() }
  })

  test(`remove: 拒否は exit 1 で何も消さない (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      const outside = join(repo.base, 'outside')
      git(repo.root, ['worktree', 'add', '-q', '-b', 'out', outside], repo.env)
      const w = wtPath(repo, 'a')
      const cases = [
        ['--slug', 'Bad_Slug'], ['--slug', 'nope'], ['--path', 'relative/a'], ['--path', `${repo.root}/_/worktrees/../worktrees/a`],
        ['--path', join(repo.base, 'stranger')], ['--path', repo.root], ['--path', outside], ['--path', `${w}\nx`],
      ]
      for (const c of cases) {
        const r = run(bash, repo, ['remove', ...c])
        assert.equal(r.status, 1, `${c.join(' ')}: ${r.stderr}`)
      }
      assert.ok(existsSync(w) && existsSync(outside))
      const link = join(repo.root, '_/worktrees/lnk')
      symlinkSync(w, link)
      assert.equal(run(bash, repo, ['remove', '--path', link]).status, 1)
      assert.ok(existsSync(w))
    } finally { repo.cleanup() }
  })

  test(`remove: _/worktrees が symlink なら拒否 (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      const real = join(repo.base, 'moved')
      spawnSync('mv', [join(repo.root, '_/worktrees'), real])
      symlinkSync(real, join(repo.root, '_/worktrees'))
      assert.equal(run(bash, repo, ['remove', '--slug', 'a']).status, 1)
      assert.ok(existsSync(join(real, 'a')))
    } finally { repo.cleanup() }
  })

  test(`remove: 使い方の誤りは exit 2 (${bash})`, () => {
    const repo = makeRepo()
    try {
      for (const a of [[], ['--slug', 'a', '--path', '/x'], ['--bogus'], ['--slug']]) {
        assert.equal(run(bash, repo, ['remove', ...a]).status, 2, a.join(' '))
      }
    } finally { repo.cleanup() }
  })

  test(`remove: unmanaged（.claude/worktrees）を --path で消し、メタ情報には触れない (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      mkdirSync(join(repo.root, '.claude/worktrees'), { recursive: true })
      const p = join(repo.root, '.claude/worktrees/x')
      git(repo.root, ['worktree', 'add', '-q', '-b', 'ext', p], repo.env)
      const r = run(bash, repo, ['remove', '--path', p])
      assert.equal(r.status, 0, r.stderr)
      assert.ok(!existsSync(p))
      assert.ok(existsSync(metaPath(repo, 'a')))
      assert.match(r.stdout, /^meta-removed=none$/m)
    } finally { repo.cleanup() }
  })

  test(`remove: メタ情報の path が違えば残して警告する (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      writeFileSync(metaPath(repo, 'a'), JSON.stringify({ path: '/elsewhere' }))
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 0, r.stderr)
      assert.ok(!existsSync(wtPath(repo, 'a')))
      assert.ok(existsSync(metaPath(repo, 'a')))
      assert.match(r.stderr, /メタ情報/)
    } finally { repo.cleanup() }
  })

  test(`remove: 削除後にメタ情報を消せなければ exit 1 で、残ったパスを知らせる (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'a')
      // .meta の *.json の削除だけ失敗する偽の rm（権限では root で再現しない）
      const bin = join(repo.base, 'frm'); const realRm = spawnSync('sh', ['-c', 'command -v rm'], { encoding: 'utf8' }).stdout.trim()
      mkdirSync(bin)
      writeFileSync(join(bin, 'rm'), `#!/bin/bash
for a in "$@"; do case "$a" in */.meta/*.json) echo "rm: $a: Permission denied" >&2; exit 1 ;; esac; done
exec '${realRm}' "$@"
`)
      chmodSync(join(bin, 'rm'), 0o755)
      const r = run(bash, { ...repo, env: { ...repo.env, PATH: `${bin}:${repo.env.PATH}` } }, ['remove', '--slug', 'a'])
      assert.equal(r.status, 1, r.stderr + r.stdout)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /^エラー: worktree は削除済み/m)
      assert.ok(r.stderr.includes(metaPath(repo, 'a')), r.stderr)
      assert.ok(!existsSync(wtPath(repo, 'a')))
      assert.ok(!porcelain(repo).includes(wtPath(repo, 'a')))
      assert.ok(existsSync(metaPath(repo, 'a')))
    } finally { repo.cleanup() }
  })

  test(`remove: .meta を検索できなければ、何も消さず exit 1 (${bash})`, { skip: process.getuid?.() === 0 }, () => {
    const repo = makeRepo()
    const d = join(repo.root, '_/worktrees/.meta')
    try {
      mk(bash, repo, 'a')
      chmodSync(d, 0o600)
      for (const extra of [['--dry-run'], []]) {
        const r = run(bash, repo, ['remove', '--slug', 'a', ...extra])
        assert.equal(r.status, 1, r.stderr + r.stdout)
        assert.equal(r.stdout, '')
        assert.match(r.stderr, /^エラー: .*\.meta/m)
      }
      assert.ok(existsSync(wtPath(repo, 'a')))
    } finally { chmodSync(d, 0o755); repo.cleanup() }
  })

  for (const gone of [['away'], ['away', 'det']]) test(`remove: 実体が一時的に無い別の worktree（${gone.join('・')}）の管理領域に触れず、戻せば元どおり使える (${bash})`, () => {
    const repo = makeRepo()
    try {
      for (const s of [...gone, 'a']) mk(bash, repo, s)
      const away = wtPath(repo, 'away'); const g = (...args) => git(away, args, repo.env)
      const obj = (msg) => g('commit-tree', '-m', msg, 'HEAD^{tree}').trim()
      const keep = obj('keep')
      g('update-ref', 'refs/worktree/keep', keep)
      writeFileSync(join(away, 'staged.txt'), 'staged\n')
      g('add', 'staged.txt')
      const admin = join(repo.root, '.git/worktrees')
      mkdirSync(join(admin, 'away/rebase-merge'))
      writeFileSync(join(admin, 'away/rebase-merge/autostash'), `${obj('autostash')}\n`)
      if (gone.includes('det')) git(wtPath(repo, 'det'), ['checkout', '-q', '--detach'], repo.env)
      const parked = join(repo.base, 'parked')
      mkdirSync(parked)
      for (const s of gone) renameSync(wtPath(repo, s), join(parked, s))
      const content = () => gone.flatMap((s) => walk(join(admin, s))).map((f) => [f, statSync(f).isFile() ? readFileSync(f, 'hex') : ''])
      const before = content()

      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(content(), before)
      assert.deepEqual(readdirSync(admin).sort(), gone, '消した対象の管理領域だけが無くなる')

      for (const s of gone) renameSync(join(parked, s), wtPath(repo, s))
      assert.equal(g('diff', '--cached', '--name-only').trim(), 'staged.txt')
      assert.equal(g('rev-parse', 'refs/worktree/keep').trim(), keep)
    } finally { repo.cleanup() }
  })

  test(`remove: 対象の外は、管理領域・ref・config・別の worktree のどれも書き換えない (${bash})`, () => {
    const repo = makeRepo()
    try {
      mk(bash, repo, 'b'); mk(bash, repo, 'a')
      const before = snapshot(repo.root)
      assert.equal(run(bash, repo, ['remove', '--slug', 'a']).status, 0)
      const after = snapshot(repo.root)
      const own = [wtPath(repo, 'a'), join(repo.root, '.git/worktrees/a'), metaPath(repo, 'a')]
      // 中身が減った親ディレクトリの更新時刻だけは変わる
      const parents = new Set(own.map((f) => dirname(f)))
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((f) => before[f] !== after[f] && !parents.has(f) && !own.some((o) => f === o || f.startsWith(`${o}/`)))
      assert.deepEqual(changed, [])
    } finally { repo.cleanup() }
  })
}

test('remove: スクリプトに --force 付きの worktree remove・worktree prune・再帰 rm が無い', () => {
  const src = readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  assert.ok(!/worktree remove[^\n]*(--force| -f\b)/.test(src))
  assert.ok(!/worktree prune/.test(src))
  assert.ok(!/\brm\s+-[a-zA-Z]*[rR]/.test(src))
})
