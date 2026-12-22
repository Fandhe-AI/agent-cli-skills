// audit.sh の通信（fetch と gh pr list）が応答しないとき、期限で打ち切って子孫を残さず、不明として続けることを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { AUDIT, fakeGh, runAudit } from './lib/audit.mjs'
import { BASHES, git, makeRepo } from './lib/sandbox.mjs'

const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (ok, ms) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); return ok() }

// 応答しないコマンドの本体。孫を 1 つ作り、自分と孫の PID を記録する。stubborn は TERM を無視する。
const hang = (log, stubborn) => `${stubborn ? "trap '' TERM\n" : ''}sleep 300 &
echo "$$ $!" >> '${log}'
wait
sleep 300
`
function setup({ gh = '', fetch = '', stubborn = false, url = 'https://github.com/o/r.git', names = ['a', 'b', 'c'] } = {}) {
  const repo = makeRepo()
  git(repo.root, ['remote', 'add', 'origin', url], repo.env)
  git(repo.root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo.env)
  git(repo.root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo.env)
  for (const n of names) git(repo.root, ['worktree', 'add', '-q', '-b', n, join(repo.root, '.claude/worktrees', n)], repo.env)
  const f = fakeGh(repo); const log = join(f.dir, 'pids')
  const put = (name, body) => { writeFileSync(join(f.bin, name), `#!/bin/bash\n${body}`); chmodSync(join(f.bin, name), 0o755) }
  if (gh === 'hang') put('gh', hang(log, stubborn))
  if (fetch === 'hang') put('git', `for a in "$@"; do if [ "$a" = fetch ]; then\n${hang(log, stubborn)}fi; done\nexec '${REAL_GIT}' "$@"\n`)
  const pids = () => (existsSync(log) ? readFileSync(log, 'utf8').split(/\s+/).filter(Boolean).map(Number) : [])
  const clean = repo.cleanup
  repo.cleanup = () => { for (const p of pids()) if (alive(p)) process.kill(p, 'SIGKILL'); clean() }
  return { repo, pids, f }
}
const timed = (fn) => { const t = Date.now(); const r = fn(); return { r, ms: Date.now() - t } }
const LIMIT1 = { env: { WT_AUDIT_TIMEOUT: '1' } }

for (const bash of BASHES) {
  for (const stubborn of [false, true]) {
    test(`gh が応答しなければ 1 回だけ期限まで待ち、全行の PR を不明にして子孫を残さない（TERM を${stubborn ? '無視' : '受ける'}）(${bash})`, () => {
      const { repo, pids } = setup({ gh: 'hang', stubborn })
      try {
        const { r, ms } = timed(() => runAudit(bash, repo, ['--json'], LIMIT1))
        assert.equal(r.status, 0, r.stderr)
        assert.deepEqual(JSON.parse(r.stdout).map((x) => [x.merged, x.pr, x.class]), Array(3).fill(['ancestor', null, 'review']))
        assert.equal(pids().length, 2, 'gh は 1 回だけ呼ぶ')
        assert.deepEqual(pids().filter(alive), [])
        assert.ok(ms < 20_000, `${ms}ms`)
        assert.equal(r.stderr.match(/^警告: .*1 秒以内に終わらない/gm)?.length, 1, r.stderr)
        assert.ok(r.stderr.split('\n').every((l) => !l || l.startsWith('警告: ')), r.stderr)
      } finally { repo.cleanup() }
    })
  }

  test(`fetch が応答しなければ警告し、既存の ref で続ける (${bash})`, () => {
    const { repo, pids } = setup({ fetch: 'hang' })
    try {
      const { r, ms } = timed(() => runAudit(bash, repo, ['--json', '--fetch'], LIMIT1))
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(JSON.parse(r.stdout).map((x) => [x.merged, x.pr, x.class]), Array(3).fill(['ancestor', 'none', 'safe']))
      assert.match(r.stderr, /^警告: .*fetch .*1 秒以内に終わらない.*既存の ref で続行する$/m)
      assert.equal(pids().length, 2)
      assert.deepEqual(pids().filter(alive), [])
      assert.ok(ms < 20_000, `${ms}ms`)
    } finally { repo.cleanup() }
  })

  test(`実物の git fetch が起動した応答しない ssh も残さない (${bash})`, () => {
    const { repo, pids, f } = setup({ url: 'ssh://example.invalid/o/r.git', names: ['a'] })
    try {
      const ssh = join(f.dir, 'ssh.sh')
      writeFileSync(ssh, `#!/bin/bash\n${hang(join(f.dir, 'pids'), true)}`); chmodSync(ssh, 0o755)
      const r = runAudit(bash, repo, ['--fetch', '--no-gh'], { env: { WT_AUDIT_TIMEOUT: '1', GIT_SSH: ssh, GIT_SSH_VARIANT: 'simple' } })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(pids().length, 2, r.stderr)
      assert.deepEqual(pids().filter(alive), [])
    } finally { repo.cleanup() }
  })

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    test(`${sig} で止めても子孫と一時ファイルを残さない (${bash})`, async () => {
      const { repo, pids, f } = setup({ gh: 'hang', names: ['a'] })
      try {
        const tmp = join(f.dir, 'tmp'); mkdirSync(tmp)
        const env = { ...repo.env, PATH: `${f.bin}:${repo.env.PATH}`, GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: f.cfg, FAKE_GH_DIR: f.data, WT_AUDIT_TIMEOUT: '60', TMPDIR: tmp }
        const c = spawn(bash, [AUDIT], { cwd: repo.root, env, stdio: 'ignore' })
        const exit = new Promise((r) => c.on('exit', (st, s) => r({ st, s })))
        assert.ok(await until(() => pids().length === 2, 20_000), 'gh が起動しない')
        const own = () => spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))
        const kids = own().filter(([, pp]) => pp === c.pid).map(([p]) => p)
        const all = [...kids, ...own().filter(([, pp]) => kids.includes(pp)).map(([p]) => p)]
        assert.ok(all.length >= 3, '見張りも数える')
        c.kill(sig)
        assert.notEqual((await exit).st, 0)
        assert.ok(await until(() => ![...pids(), ...all].some(alive), 5000), '子孫が残った')
        assert.equal(spawnSync('ls', ['-A', tmp], { encoding: 'utf8' }).stdout, '')
      } finally { repo.cleanup() }
    })
  }

  test(`応答すれば期限まで待たず、終了コードと出力を取りこぼさない。見張りも残さない (${bash})`, () => {
    const { repo, f } = setup()
    try {
      const head = git(repo.root, ['rev-parse', 'HEAD'], repo.env).trim()
      f.set('a', [{ number: 7, state: 'OPEN', headRefOid: head, baseRefName: 'main', isCrossRepository: false }])
      f.set('b', '[]', 3)
      f.set('c', '')
      const { r, ms } = timed(() => runAudit(bash, repo, ['--json'], { env: { WT_AUDIT_TIMEOUT: '9973' } }))
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(JSON.parse(r.stdout).map((x) => x.pr), ['open:7', null, null])
      assert.ok(ms < 60_000, `${ms}ms`)
      assert.ok(!spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).stdout.split('\n').includes('sleep 9973'))
    } finally { repo.cleanup() }
  })

  test(`WT_AUDIT_TIMEOUT は 1 から 9999 の整数だけを受け付ける (${bash})`, () => {
    const { repo } = setup({ names: [] })
    try {
      for (const v of ['', '0', '01', '-1', '1.5', '10000', '1s', 'x']) assert.equal(runAudit(bash, repo, [], { env: { WT_AUDIT_TIMEOUT: v } }).status, 2, v)
      assert.equal(runAudit(bash, repo, [], LIMIT1).status, 0)
    } finally { repo.cleanup() }
  })
}
