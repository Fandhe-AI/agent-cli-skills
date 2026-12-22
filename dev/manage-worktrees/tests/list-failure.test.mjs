// `git worktree list` が途中で失敗したとき、空や途中までの一覧で進まず exit 1 で止まることを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fakeGh, runAudit } from './lib/audit.mjs'
import { BASHES, git, makeRepo, run } from './lib/sandbox.mjs'

const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

// FAIL_AT 回目の `git worktree list` だけ、main worktree の分だけを出して 128 で終わる偽の git。回数は count に 1 行ずつ残す。
function failingGit(repo) {
  const dir = join(fakeGh(repo).dir, 'fgit'); const count = join(dir, 'count')
  mkdirSync(dir)
  writeFileSync(join(dir, 'git'), `#!/bin/bash
case " $* " in *" worktree list "*)
  echo x >> '${count}'
  if [ "$(wc -l < '${count}' | tr -d ' ')" = "$FAIL_AT" ]; then
    printf 'worktree %s\\0HEAD %040d\\0branch refs/heads/main\\0\\0' '${repo.root}' 0
    exit 128
  fi ;;
esac
exec '${REAL_GIT}' "$@"
`)
  chmodSync(join(dir, 'git'), 0o755)
  return {
    calls: () => (existsSync(count) ? readFileSync(count, 'utf8').length / 2 : 0),
    env: (n) => ({ ...repo.env, PATH: `${dir}:${repo.env.PATH}`, FAIL_AT: String(n) }),
  }
}

const CMDS = {
  list: (bash, repo, env) => run(bash, { ...repo, env }, ['list']),
  'list --json': (bash, repo, env) => run(bash, { ...repo, env }, ['list', '--json']),
  create: (bash, repo, env) => run(bash, { ...repo, env }, ['create', '--slug', 'n', '--purpose', 'p']),
  'remove --dry-run': (bash, repo, env) => run(bash, { ...repo, env }, ['remove', '--slug', 'a', '--dry-run']),
  remove: (bash, repo, env) => run(bash, { ...repo, env }, ['remove', '--slug', 'a']),
  audit: (bash, repo, env) => runAudit(bash, repo, ['--no-gh'], { env }),
}

for (const bash of BASHES) {
  for (const [name, cmd] of Object.entries(CMDS)) {
    test(`${name}: 何回目の git worktree list が失敗しても、結果を出さず exit 1 (${bash})`, () => {
      const attempt = (n) => {
        const repo = makeRepo()
        try {
          for (const s of ['a', 'b']) assert.equal(run(bash, repo, ['create', '--slug', s, '--purpose', 'p']).status, 0)
          const fg = failingGit(repo)
          return { r: cmd(bash, repo, fg.env(n)), calls: fg.calls() }
        } finally { repo.cleanup() }
      }
      const ok = attempt(0)
      assert.equal(ok.r.status, 0, ok.r.stderr)
      assert.ok(ok.calls >= 2, `${ok.calls}`)
      const missed = []
      for (let n = 1; n <= ok.calls; n++) {
        const { r } = attempt(n)
        if (r.status !== 1 || r.stdout !== '' || !/^エラー: .*git worktree list/m.test(r.stderr)) missed.push({ n, status: r.status, stderr: r.stderr })
      }
      assert.deepEqual(missed, [], `${ok.calls} 回のうち見逃した失敗`)
    })
  }

  for (const c of ['\n', '\x01']) test(`パスに制御文字 ${JSON.stringify(c)} と lock の理由の改行があっても、項目を取り違えず実際のパスを調べる (${bash})`, () => {
    const repo = makeRepo()
    try {
      const w = join(repo.root, `x${c}y`)
      git(repo.root, ['worktree', 'add', '-q', '-b', 'nl', w], repo.env)
      git(repo.root, ['worktree', 'lock', '--reason', 'r\nworktree /evil', w], repo.env)
      const rows = JSON.parse(runAudit(bash, repo, ['--json', '--no-gh']).stdout)
      assert.deepEqual(rows.map((x) => [x.path, x.branch, x.locked, typeof x.sizeKB]), [[w.replace(c, ' '), 'nl', true, 'number']])
      assert.deepEqual(JSON.parse(run(bash, repo, ['list', '--json']).stdout).map((x) => [x.kind, x.path]), [['main', repo.root], ['unmanaged', w.replace(c, ' ')]])
    } finally { repo.cleanup() }
  })
}
