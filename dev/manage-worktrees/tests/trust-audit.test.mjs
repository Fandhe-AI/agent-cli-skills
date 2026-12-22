// audit.sh が、細工された worktree・submodule の設定を実行せず safe にもしないこと、正常な worktree は safe のままなことを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, git } from './lib/sandbox.mjs'
import { runAudit } from './lib/audit.mjs'
import { PLANTS, addWt, plantFires, plantSubmodule, traceGit, trustRepo } from './lib/trust.mjs'

const withRepo = (opts, fn) => { const repo = trustRepo(opts); try { fn(repo) } finally { repo.cleanup() } }
function rowOf(bash, repo, w) {
  const r = runAudit(bash, repo, ['--json'])
  assert.equal(r.status, 0, r.stderr)
  return { ...JSON.parse(r.stdout).find((x) => x.path === w), stderr: r.stderr }
}

for (const bash of BASHES) {
  for (const [name, plant] of Object.entries(PLANTS)) {
    test(`audit: ${name} の仕込みは実行せず不明にする (${bash})`, () => withRepo({}, (repo) => {
      const w = addWt(repo, 'a')
      plant(repo, w)
      assert.ok(plantFires(repo, w), '陽性対照で印が作られない')
      const row = rowOf(bash, repo, w)
      assert.ok(!existsSync(repo.marker), '仕込んだコマンドが実行された')
      assert.deepEqual([row.dirty, row.untracked, row.ignored, row.hidden, row.lastActivity, row.class], [null, null, null, null, null, 'review'])
      assert.match(row.stderr, /git 管理領域がこの worktree と一致しない/)
    }))

    test(`audit: ${name} の仕込みがある対象の中では git を 1 回も呼ばない (${bash})`, () => withRepo({}, (repo) => {
      const w = addWt(repo, 'a')
      plant(repo, w)
      const t = traceGit(repo)
      const r = runAudit(bash, repo, ['--no-gh'], { env: { PATH: repo.env.PATH } })
      assert.equal(r.status, 0, r.stderr)
      assert.ok(t.calls().length > 0)
      assert.deepEqual(t.calls().filter((l) => l.includes(`-C ${w}`) || l.startsWith(`${w} |`)), [])
    }))
  }

  test(`audit: 初期化済み submodule の中へ降りず safe にしない (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const w = addWt(repo, 'a')
    plantSubmodule(repo, w)
    assert.ok(plantFires(repo, w), '陽性対照で印が作られない')
    const row = rowOf(bash, repo, w)
    assert.ok(!existsSync(repo.marker), 'submodule の filter が実行された')
    assert.deepEqual([row.dirty, row.class], [null, 'review'])
    assert.match(row.stderr, /submodule/)
    writeFileSync(join(w, 'f'), 'changed\n')
    const wip = rowOf(bash, repo, w)
    assert.deepEqual([wip.dirty, wip.class], [1, 'wip'])
  }))

  test(`audit: 正常な worktree と未初期化 submodule だけの worktree は safe のまま (${bash})`, () => {
    for (const submodule of [false, true]) withRepo({ submodule }, (repo) => {
      const w = addWt(repo, 'a')
      const row = rowOf(bash, repo, w)
      assert.deepEqual([row.dirty, row.untracked, row.ignored, row.hidden, row.class], [0, false, false, false, 'safe'])
    })
  })

  test(`audit: 未初期化 submodule の gitlink の変更を dirty に数える (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const head = git(repo.root, ['rev-parse', 'HEAD'], repo.env).trim()
    const moved = addWt(repo, 'moved')
    git(moved, ['update-index', '--cacheinfo', `160000,${head},vendor`], repo.env)
    const dropped = addWt(repo, 'dropped')
    git(dropped, ['update-index', '--force-remove', 'vendor'], repo.env)
    const nodir = addWt(repo, 'nodir')
    rmSync(join(nodir, 'vendor'), { recursive: true })
    for (const w of [moved, dropped, nodir]) {
      const row = rowOf(bash, repo, w)
      assert.deepEqual([row.dirty, row.class], [1, 'wip'], w)
    }
  }))

  test(`audit: 細工された worktree を cwd にすると git を呼ばずに exit 1 (${bash})`, () => withRepo({}, (repo) => {
    const w = addWt(repo, 'a')
    PLANTS.commondir(repo, w)
    const t = traceGit(repo)
    const r = runAudit(bash, repo, ['--no-gh'], { cwd: w, env: { PATH: repo.env.PATH } })
    assert.equal(r.status, 1, r.stderr)
    assert.deepEqual(t.calls(), [])
  }))
}
