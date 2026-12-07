// harness.mjs — comment-code のテスト用ヘルパー。
// 役割: 実 git の一時リポジトリ作成・スクリプトの実行（/bin/bash と PATH の bash）・環境の固定。
// 境界: gh は使わない。GH_TOKEN・GITHUB_TOKEN は空、GH_CONFIG_DIR は一時ディレクトリにする。
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO = join(HERE, '..', '..', '..', '..')
export const SKILL = join(REPO, 'skills', 'comment-code')
export const SCRIPTS = join(SKILL, 'scripts')

// 実体（realpath）で重複を除く。macOS は /bin/bash（3.2）と PATH の bash（5 系）の両方を回す。
function uniqueBashes(paths) {
  const seen = new Set()
  const out = []
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  return out.length ? out : ['bash']
}
const pathBash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
export const BASHES = uniqueBashes(['/bin/bash', pathBash])

const dirs = []
export function cleanup() { for (const d of dirs) rmSync(d, { recursive: true, force: true }) }
export function tmp(prefix = 'comment-code-test-') {
  const d = mkdtempSync(join(realpathSync(tmpdir()), prefix))
  dirs.push(d)
  return d
}

// gh を呼ばない環境。認証トークンは空、gh の設定は一時ディレクトリにする。
export function baseEnv(extra = {}) {
  const home = tmp('cc-home-')
  return {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: tmp('cc-tmpdir-'),
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GH_CONFIG_DIR: join(home, 'gh'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    ...extra,
  }
}

export function git(root, args, env = baseEnv()) {
  const r = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}

export function write(root, path, text) {
  const p = join(root, path)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
}

// files（パス → 内容）を初期コミットにした一時リポジトリを作る。
export function makeRepo(files) {
  const root = tmp('cc-repo-')
  const env = baseEnv()
  git(root, ['init', '-q'], env)
  git(root, ['config', 'commit.gpgsign', 'false'], env)
  for (const [p, t] of Object.entries(files)) write(root, p, t)
  git(root, ['add', '-A'], env)
  git(root, ['commit', '-qm', 'init'], env)
  return { root, env }
}

export function runScript(bash, root, env, name, args, scriptsDir = SCRIPTS) {
  return spawnSync(bash, [join(scriptsDir, name), ...args], { cwd: root, env, encoding: 'utf8' })
}

// 偽の git を置いたディレクトリを返す。第 1 引数が sub のときだけ exit 1 にし、他は実物へ渡す。
export function fakeGitFailing(sub) {
  const real = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  const d = tmp('cc-fakegit-')
  const p = join(d, 'git')
  writeFileSync(p, `#!/bin/sh\n[ "$1" = '${sub}' ] && exit 1\nexec '${real}' "$@"\n`)
  chmodSync(p, 0o755)
  return d
}

// pathspec magic（`:(` 始まりの引数）を渡されたら exit 1 にする偽 git。除外を pathspec に頼る実装を落とす。
export function fakeGitRejectingPathspecMagic() {
  const real = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  const d = tmp('cc-fakegit-')
  const p = join(d, 'git')
  writeFileSync(p, `#!/bin/sh\nfor a in "$@"; do case "$a" in ':('*) echo 'pathspec magic rejected' >&2; exit 1 ;; esac; done\nexec '${real}' "$@"\n`)
  chmodSync(p, 0o755)
  return d
}

// 常に exit 2 になる偽コマンドを置いたディレクトリを返す（grep の異常終了の再現）。
export function fakeCommandFailing(cmd) {
  const d = tmp('cc-fakecmd-')
  const p = join(d, cmd)
  writeFileSync(p, '#!/bin/sh\nexit 2\n')
  chmodSync(p, 0o755)
  return d
}

// 指定したコマンドだけを実物へ symlink した PATH 用ディレクトリを返す（コマンド不在の再現）。
export function pathWith(cmds) {
  const d = tmp('cc-path-')
  for (const c of cmds) {
    const real = spawnSync('bash', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim()
    if (!real) throw new Error(`コマンドが無い: ${c}`)
    spawnSync('ln', ['-s', real, join(d, c)])
  }
  return d
}

// 見つかった awk 実装。同じ実体は 1 つにまとめる（ubuntu の awk は mawk へのリンク）。
export function findAwks() {
  const found = []
  const seen = new Map()
  for (const name of ['awk', 'gawk', 'mawk']) {
    const r = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
    const bin = r.status === 0 ? r.stdout.trim() : ''
    if (!bin) { found.push({ name, bin: null }); continue }
    const real = realpathSync(bin)
    if (seen.has(real)) { found.push({ name, bin: null, same: seen.get(real) }); continue }
    seen.set(real, name)
    found.push({ name, bin })
  }
  return found
}
