// status に出ないまま git worktree remove が通って失われるものを、remove は保持し audit は safe にしないことを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { BASHES, git, run } from './lib/sandbox.mjs'
import { ghlessBin, runAudit } from './lib/audit.mjs'
import { addWt, trustRepo } from './lib/trust.mjs'

const isRoot = process.getuid?.() === 0
const MK = 'c=$(git commit-tree -p HEAD -m only "HEAD^{tree}")'

// setup: worktree の中で実行する bash。keep: 保持の理由。plain: 素の git worktree remove の終了コード（既定 0 = 消えてしまう）。
// HEAD は origin/HEAD のコミットのままにし、ほかに理由が無ければ safe になる状態にそろえる。
const CASES = {
  'gitlink のディレクトリにファイル': { setup: 'echo x >vendor/lost', keep: /submodule のパス/ },
  'gitlink のディレクトリに隠しファイル': { setup: 'echo x >vendor/.lost', keep: /submodule のパス/ },
  'gitlink のディレクトリに空のディレクトリ': { setup: 'mkdir vendor/d', keep: /submodule のパス/ },
  'gitlink のディレクトリが読めない': { setup: 'echo x >vendor/lost; chmod 000 vendor', keep: /submodule のパス/, plain: null, noRoot: true },
  'gitlink のパスが symlink': { setup: 'rmdir vendor; mkdir ../../../t; ln -s ../../../t vendor', keep: /submodule のパス/, plain: null },
  'rebase（autostash）': { setup: 'echo z >>.gitignore; GIT_SEQUENCE_EDITOR="echo break >" git rebase -q -i --autostash HEAD', keep: /進行中.*rebase-merge/, state: 'rebase-merge/autostash' },
  merge: { setup: `${MK}; git merge -q --no-ff --no-commit "$c"`, keep: /進行中.*MERGE_HEAD/, state: 'MERGE_HEAD' },
  'cherry-pick': { setup: `${MK}; git cherry-pick "$c"`, keep: /進行中.*CHERRY_PICK_HEAD/, state: 'CHERRY_PICK_HEAD' },
  revert: { setup: 'echo 2 >f; git commit -qam 2; git revert --no-commit HEAD; git reset -q --soft HEAD~1; git reset -q; rm -f "$(git rev-parse --git-dir)/ORIG_HEAD"; git rev-parse HEAD >"$(git rev-parse --git-dir)/REVERT_HEAD"', keep: /進行中.*REVERT_HEAD/, state: 'REVERT_HEAD' },
  bisect: { setup: 'git bisect start', keep: /進行中.*BISECT_/, state: 'BISECT_LOG' },
  am: { setup: 'printf "From: a <a@example.com>\\nSubject: s\\n\\n---\\n--- a/none\\n+++ b/none\\n@@ -1 +1 @@\\n-a\\n+b\\n" | git am', keep: /進行中.*rebase-apply/, state: 'rebase-apply' },
  'notes のマージ': { setup: 'git notes add -m a HEAD; git notes --ref=o add -m b HEAD; git notes merge o', keep: /進行中.*NOTES_MERGE_PARTIAL/, state: 'NOTES_MERGE_PARTIAL' },
  'refs/worktree': { setup: `${MK}; git update-ref refs/worktree/keep "$c"`, keep: /worktree 固有の ref/ },
  'refs/bisect': { setup: `${MK}; git update-ref refs/bisect/keep "$c"`, keep: /worktree 固有の ref/ },
  'refs/worktree がコミット以外を指す': { setup: 'git update-ref refs/worktree/blob "$(echo lost | git hash-object -w --stdin)"', keep: /worktree 固有の ref/ },
  'HEAD が refs/worktree を指す': { setup: `${MK}; git update-ref refs/worktree/w "$c"; git symbolic-ref HEAD refs/worktree/w`, keep: /worktree 固有の ref/, audit: false },
  '追跡ディレクトリの中の git リポジトリ': { setup: 'cd d; git init -q; git commit -q --allow-empty -m lost', keep: /入れ子の \.git/ },
  '読めない未追跡ディレクトリ': { setup: 'mkdir d/s; echo x >d/s/x; chmod 000 d/s', keep: /読めないディレクトリ/, plain: null, noRoot: true },
  'core.checkStat=minimal で隠れる書き換え': { setup: 'git config core.checkStat minimal; git config core.trustctime false; git update-index -q --refresh; cp -p f ../ref; sleep 1.1; echo g >f; touch -r ../ref f', keep: /未コミットの変更がある（1 件）/, cls: 'wip' },
  'core.ignorecase=true で隠れる未追跡ファイル': { setup: 'git config core.ignorecase true; echo lost >F', keep: /未追跡ファイルがある（1 件）/, cls: 'wip', caseSensitive: true },
}

const withRepo = (fn) => {
  const repo = trustRepo({ submodule: true, files: { 'd/t': 't\n' } })
  try { fn(repo) } finally { spawnSync('chmod', ['-R', 'u+rwx', repo.base]); repo.cleanup() }
}
const prepare = (repo, c) => {
  const w = addWt(repo, 'a')
  git(w, ['config', 'filter.x.clean', 'cat'], repo.env)
  spawnSync('bash', ['-c', c.setup], { cwd: w, env: repo.env, encoding: 'utf8' })
  if (c.state) assert.ok(existsSync(join(repo.root, '.git/worktrees/a', c.state)), `前提: ${c.state} が無い`)
  return w
}
const auditRow = (bash, repo, w) => {
  const r = runAudit(bash, repo, ['--json'])
  assert.equal(r.status, 0, r.stderr)
  return { ...JSON.parse(r.stdout).find((x) => x.path === w), stderr: r.stderr }
}
const caseSensitive = (repo) => { writeFileSync(join(repo.base, 'cs'), ''); return !existsSync(join(repo.base, 'CS')) }

for (const bash of BASHES) {
  for (const [name, c] of Object.entries(CASES)) {
    const skip = (t, repo) => {
      if (c.noRoot && isRoot) { t.skip('root は権限の検査を受けない'); return true }
      if (c.caseSensitive && !caseSensitive(repo)) { t.skip('大文字小文字を区別しないファイルシステム'); return true }
      return false
    }
    test(`remove: ${name} を保持する (${bash})`, (t) => withRepo((repo) => {
      if (skip(t, repo)) return
      const w = prepare(repo, c)
      const r = run(bash, repo, ['remove', '--slug', 'a'])
      assert.equal(r.status, 4, r.stderr + r.stdout)
      assert.match(r.stderr, new RegExp(`^保持: .*${c.keep.source}`, 'm'))
      assert.ok(existsSync(join(w, 'f')))
      if (c.plain !== null) assert.equal(spawnSync('git', ['worktree', 'remove', w], { cwd: repo.root, env: repo.env }).status, 0, '陽性対照: 素の remove が拒む')
    }))

    if (c.audit === false) continue
    test(`audit: ${name} を safe にしない (${bash})`, (t) => withRepo((repo) => {
      if (skip(t, repo)) return
      const w = prepare(repo, c)
      const row = auditRow(bash, repo, w)
      assert.equal(row.class, c.cls ?? 'review', JSON.stringify(row))
      if (!c.cls) assert.match(row.stderr, new RegExp(`^警告: ${w}: .*${c.keep.source}`, 'm'))
    }))
  }

  test(`正常な worktree は safe のまま消せる。ほかから辿れるコミットを指す固有の ref があってもよい (${bash})`, () => withRepo((repo) => {
    const w = prepare(repo, { setup: 'git config core.checkStat minimal; git config core.trustctime false; git update-ref refs/worktree/pr-push/base HEAD; git update-ref refs/bisect/x origin/main' })
    const row = auditRow(bash, repo, w)
    assert.deepEqual([row.dirty, row.untracked, row.ignored, row.hidden, row.class], [0, false, false, false, 'safe'])
    assert.ok(!row.stderr.includes(`警告: ${w}`), row.stderr)
    assert.equal(run(bash, repo, ['remove', '--slug', 'a']).status, 0)
  }))

  test(`remove: find が無ければ保持ではなく exit 1 で止まる (${bash})`, () => withRepo((repo) => {
    const w = addWt(repo, 'a')
    const bin = ghlessBin(repo)
    rmSync(join(bin, 'find'))
    repo.env = { ...repo.env, PATH: bin }
    const r = run(bash, repo, ['remove', '--slug', 'a'])
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /^エラー: find が無い/)
    assert.ok(existsSync(w))
    assert.equal(run(bash, repo, ['list']).status, 0)
  }))

  test(`remove: --path の末尾の / をいくつ付けても symlink を拒否する (${bash})`, () => withRepo((repo) => {
    const w = addWt(repo, 'a')
    const link = join(repo.root, '_/worktrees/lnk')
    spawnSync('ln', ['-s', w, link])
    for (const s of ['', '/', '//', '////']) {
      const r = run(bash, repo, ['remove', '--path', link + s, '--dry-run'])
      assert.equal(r.status, 1, `${s}: ${r.stdout}`)
      assert.match(r.stderr, /symlink のため拒否/)
    }
    for (const s of ['/', '//']) assert.equal(run(bash, repo, ['remove', '--path', s]).status, 1)
    assert.ok(statSync(w).isDirectory())
    assert.equal(run(bash, repo, ['remove', '--path', `${w}///`]).status, 0)
  }))

  test(`remove: rename・copy は 1 件、改行入りの名前も 1 件に数える (${bash})`, () => withRepo((repo) => {
    const setup = { ren: 'git mv f g', two: 'git mv f g; git mv d/t "?? x"', copy: 'git config status.renames copies; cp f g; echo more >>f; git add f g', nl: `git mv f $'n\\n?? l'`, both: 'git mv f g; echo x >u' }
    const want = { ren: 1, two: 2, copy: 2, nl: 1, both: 1 }
    for (const [s, cmd] of Object.entries(setup)) {
      const w = addWt(repo, s)
      assert.equal(spawnSync('bash', ['-c', cmd], { cwd: w, env: repo.env }).status, 0, s)
      const r = run(bash, repo, ['remove', '--slug', s, '--dry-run'])
      assert.equal(r.status, 4)
      assert.match(r.stderr, new RegExp(`未コミットの変更がある（${want[s]} 件）`), `${s}: ${r.stderr}`)
      assert.equal(/未追跡/.test(r.stderr), s === 'both', s)
      assert.equal(auditRow(bash, repo, w).dirty, want[s], s)
    }
  }))
}
