// worktree.sh が、細工された worktree・管理エントリ・submodule に置かれた設定を実行せず、範囲外を消さないことを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, run, git } from './lib/sandbox.mjs'
import { PLANTS, addWt, adminOf, plantFires, plantSubmodule, touchOld, traceGit, trustRepo, wtPath } from './lib/trust.mjs'

const listed = (repo, w) => git(repo.root, ['worktree', 'list', '--porcelain'], repo.env).includes(`worktree ${w}\n`)
const withRepo = (opts, fn) => { const repo = trustRepo(opts); try { fn(repo) } finally { repo.cleanup() } }

for (const bash of BASHES) {
  for (const [name, plant] of Object.entries(PLANTS)) {
    test(`remove: ${name} の仕込みは実行せず保持する (${bash})`, () => withRepo({}, (repo) => {
      const w = addWt(repo, 'a')
      plant(repo, w)
      assert.ok(plantFires(repo, w), '陽性対照で印が作られない')
      for (const extra of [['--dry-run'], []]) {
        const r = run(bash, repo, ['remove', '--slug', 'a', ...extra])
        assert.ok(!existsSync(repo.marker), '仕込んだコマンドが実行された')
        assert.equal(r.status, 4, r.stderr + r.stdout)
        assert.match(r.stderr, /^保持: .*検査不能/m)
      }
      assert.ok(existsSync(join(w, 'f')))
    }))
  }

  test(`remove: 照合に外れた対象の中では git を 1 回も呼ばない (${bash})`, () => withRepo({}, (repo) => {
    const w = addWt(repo, 'a')
    PLANTS.commondir(repo, w)
    const t = traceGit(repo)
    assert.equal(run(bash, repo, ['remove', '--slug', 'a']).status, 4)
    assert.ok(t.calls().length > 0)
    assert.deepEqual(t.calls().filter((l) => l.includes(`-C ${w}`) || l.startsWith(`${w} |`)), [])
  }))

  test(`remove: 初期化済み submodule の中へ降りず保持する (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const w = addWt(repo, 'a')
    plantSubmodule(repo, w)
    assert.ok(plantFires(repo, w), '陽性対照で印が作られない')
    const r = run(bash, repo, ['remove', '--slug', 'a'])
    assert.ok(!existsSync(repo.marker), 'submodule の filter が実行された')
    assert.equal(r.status, 4, r.stderr)
    assert.match(r.stderr, /^保持: 初期化済みの submodule を含む/m)
    assert.ok(existsSync(join(w, 'vendor/f')))
  }))

  test(`remove: パスに改行を含む初期化済み submodule も見落とさない (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const w = addWt(repo, 'a')
    git(w, ['update-index', '--add', '--cacheinfo', `160000,${repo.subSha},x\ny`], repo.env)
    git(w, ['commit', '-q', '-m', 'nl'], repo.env)
    mkdirSync(join(w, 'x\ny'))
    writeFileSync(join(w, 'x\ny/.git'), `gitdir: ${join(repo.sub, '.git')}\n`)
    const r = run(bash, repo, ['remove', '--slug', 'a', '--dry-run'])
    assert.equal(r.status, 4, r.stderr)
    assert.match(r.stderr, /初期化済みの submodule/)
  }))

  test(`remove: 未初期化の submodule だけなら従来どおり消す (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const w = addWt(repo, 'a')
    const r = run(bash, repo, ['remove', '--slug', 'a'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!existsSync(w) && !listed(repo, w))
  }))

  test(`remove: 管理領域に submodule の実体（modules）が残っていれば保持する (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const w = addWt(repo, 'a')
    mkdirSync(join(adminOf(repo, w), 'modules/vendor'), { recursive: true })
    const r = run(bash, repo, ['remove', '--slug', 'a', '--dry-run'])
    assert.equal(r.status, 4, r.stderr + r.stdout)
    assert.match(r.stderr, /初期化済みの submodule/)
  }))

  test(`remove: 未初期化 submodule の gitlink の変更は未コミットに数える (${bash})`, () => withRepo({ submodule: true }, (repo) => {
    const head = git(repo.root, ['rev-parse', 'HEAD'], repo.env).trim()
    const edits = {
      moved: ['update-index', '--cacheinfo', `160000,${head},vendor`],
      dropped: ['update-index', '--force-remove', 'vendor'],
    }
    for (const [s, args] of Object.entries(edits)) {
      git(addWt(repo, s), args, repo.env)
      const r = run(bash, repo, ['remove', '--slug', s, '--dry-run'])
      assert.equal(r.status, 4, `${s}: ${r.stderr}`)
      assert.match(r.stderr, /未コミットの変更がある（1 件）/, s)
    }
    rmSync(join(addWt(repo, 'nodir'), 'vendor'), { recursive: true })
    assert.match(run(bash, repo, ['remove', '--slug', 'nodir', '--dry-run']).stderr, /未コミットの変更がある（1 件）/)
  }))

  test(`remove: 管理領域の親に symlink があれば prune せず、リンク先を残す (${bash})`, () => withRepo({}, (repo) => {
    const w = addWt(repo, 'a')
    const victim = join(repo.base, 'victim')
    mkdirSync(victim)
    writeFileSync(join(victim, 'keep'), 'x')
    symlinkSync(victim, join(repo.root, '.git/worktrees/evil'))
    const r = run(bash, repo, ['remove', '--slug', 'a'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(join(victim, 'keep')), 'リンク先の中身が消えた')
    assert.match(r.stdout, /^prune=skipped$/m)
    assert.match(r.stderr, /^警告: .*symlink.*prune/m)
    assert.ok(!existsSync(w))
    git(repo.root, ['worktree', 'prune'], repo.env)
    assert.ok(!existsSync(join(victim, 'keep')), '陽性対照: 素の prune はリンク先を消す')
  }))

  test(`remove: 対象の管理エントリや worktrees 自体が symlink なら保持し、リンク先を残す (${bash})`, () => {
    for (const whole of [false, true]) withRepo({}, (repo) => {
      const w = addWt(repo, 'a')
      const from = whole ? join(repo.root, '.git/worktrees') : adminOf(repo, w)
      const store = join(repo.base, 'store')
      writeFileSync(join(adminOf(repo, w), 'commondir'), `${join(repo.root, '.git')}\n`)
      renameSync(from, store)
      symlinkSync(store, from)
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 4, r.stderr + r.stdout)
      assert.ok(existsSync(join(store, whole ? 'a/HEAD' : 'HEAD')), 'リンク先の中身が消えた')
      assert.ok(existsSync(join(w, 'f')))
    })
  })

  test(`remove: 共通 config の相対 hooksPath から対象の中のフックを実行しない (${bash})`, () => {
    const files = { '.hk/post-index-change': '#!/bin/sh\ntouch "$MARK"\n' }
    withRepo({ files }, (repo) => {
      const w = addWt(repo, 'a')
      git(repo.root, ['config', 'core.hooksPath', '.hk'], repo.env)
      repo.env = { ...repo.env, MARK: repo.marker }
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 0, r.stderr)
      assert.ok(!existsSync(repo.marker), '対象の中のフックが実行された')
      assert.ok(!existsSync(w))
      const w2 = addWt(repo, 'b')
      rmSync(repo.marker, { force: true }); touchOld(join(w2, 'f'))
      git(repo.root, ['worktree', 'remove', w2], repo.env)
      assert.ok(existsSync(repo.marker), '陽性対照: 素の worktree remove でフックが走らない')
    })
  })

  test(`細工された worktree を cwd にすると git を呼ばずに exit 1 (${bash})`, () => withRepo({}, (repo) => {
    const w = addWt(repo, 'a')
    addWt(repo, 'b')
    PLANTS.commondir(repo, w)
    mkdirSync(join(w, 'd'))
    const t = traceGit(repo)
    for (const args of [['remove', '--slug', 'b'], ['list'], ['create', '--slug', 'c', '--purpose', 'p']]) {
      const r = run(bash, repo, args, { cwd: join(w, 'd') })
      assert.equal(r.status, 1, `${args[0]}: ${r.stderr}`)
      assert.match(r.stderr, /エラー: .*管理領域/)
    }
    assert.deepEqual(t.calls(), [])
    assert.ok(existsSync(wtPath(repo, 'b')) && !existsSync(wtPath(repo, 'c')))
  }))

  test(`正常な linked worktree を cwd にすると従来どおり動く。config.worktree があってもよい (${bash})`, () => withRepo({}, (repo) => {
    const w = addWt(repo, 'a')
    git(repo.root, ['config', 'extensions.worktreeConfig', 'true'], repo.env)
    writeFileSync(join(adminOf(repo, w), 'config.worktree'), '[core]\n\tsparseCheckout = false\n')
    mkdirSync(join(w, 'd'))
    const cwd = join(w, 'd')
    assert.equal(run(bash, repo, ['list'], { cwd }).status, 0)
    assert.equal(run(bash, repo, ['create', '--slug', 'c', '--purpose', 'p'], { cwd }).status, 0)
    const r = run(bash, repo, ['remove', '--slug', 'c'], { cwd })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^prune=done$/m)
    assert.ok(!existsSync(wtPath(repo, 'c')))
  }))
}
