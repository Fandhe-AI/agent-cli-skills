// worktree.sh のテスト用ヘルパー。一時 git リポジトリを作り、利用者の git 設定から隔離して実行する。
import { mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SCRIPT = resolve(HERE, '../../../../skills/manage-worktrees/scripts/worktree.sh')

const PATH_BASH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// 実体で重複を除いた bash の一覧（macOS の /bin/bash 3.2 と PATH の bash 5 系の両方を回す）
export const BASHES = (() => {
  const seen = new Set()
  const out = []
  for (const p of ['/bin/bash', PATH_BASH]) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  return out.length ? out : ['bash']
})()

export function cleanEnv(home) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v
  return { ...env, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
}

export function git(cwd, args, env) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}

// ignore=true なら .gitignore に _/ を置く。root は realpath 済み。
export function makeRepo({ ignore = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wt-test-')))
  const root = join(base, 'repo')
  const home = join(base, 'home')
  const env = cleanEnv(home)
  spawnSync('mkdir', ['-p', root, home])
  git(root, ['init', '-q', '-b', 'main'], env)
  if (ignore) writeFileSync(join(root, '.gitignore'), '_/\n')
  git(root, ['add', '-A'], env)
  git(root, ['commit', '-q', '--allow-empty', '-m', 'init'], env)
  return { base, root, env, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

export function run(bash, repo, args, { cwd = repo.root } = {}) {
  return spawnSync(bash, [SCRIPT, ...args], { cwd, env: repo.env, encoding: 'utf8' })
}
