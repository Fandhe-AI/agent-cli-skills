// 細工した worktree のテスト用ヘルパー。印のファイルを作るだけのコマンドを設定に仕込み、一時リポジトリの中だけで使う。
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { git, makeRepo } from './sandbox.mjs'

// 全ファイルに filter=x を付けた（コマンドは未定義）リポジトリ。origin/HEAD は main と同じコミットを指す。
export function trustRepo({ submodule = false, files = {} } = {}) {
  const repo = makeRepo()
  repo.marker = join(repo.base, 'marker')
  writeFileSync(join(repo.root, '.gitattributes'), '* filter=x\n')
  writeFileSync(join(repo.root, 'f'), 'f\n')
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(repo.root, name, '..'), { recursive: true })
    writeFileSync(join(repo.root, name), body, { mode: 0o755 })
  }
  git(repo.root, ['add', '-A'], repo.env)
  if (submodule) {
    // filter と fsmonitor を持つ submodule の実体。gitlink はそのコミットを指す
    const src = repo.sub = join(repo.base, 'sub')
    mkdirSync(src)
    git(src, ['init', '-q', '-b', 'main'], repo.env)
    writeFileSync(join(src, 'f'), 'f\n')
    git(src, ['add', 'f'], repo.env)
    git(src, ['commit', '-q', '-m', 's'], repo.env)
    repo.subSha = git(src, ['rev-parse', 'HEAD'], repo.env).trim()
    writeFileSync(join(src, '.git/info/attributes'), '* filter=x\n')
    git(src, ['config', 'filter.x.clean', `touch '${repo.marker}'; cat`], repo.env)
    git(repo.root, ['update-index', '--add', '--cacheinfo', `160000,${repo.subSha},vendor`], repo.env)
    writeFileSync(join(repo.root, '.gitmodules'), `[submodule "vendor"]\n\tpath = vendor\n\turl = ${src}\n`)
    git(repo.root, ['add', '.gitmodules'], repo.env)
    mkdirSync(join(repo.root, 'vendor'))
  }
  git(repo.root, ['commit', '-q', '-m', 'files'], repo.env)
  git(repo.root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo.env)
  git(repo.root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo.env)
  return repo
}

export const wtPath = (repo, s) => join(repo.root, '_/worktrees', s)
export const adminOf = (repo, w) => join(repo.root, '.git/worktrees', w.split('/').pop())

// detached の worktree（PR 照会の対象外で、clean なら audit が safe にする）。f は同じ中身のまま mtime だけ古くし、status に読み直させる。
export function addWt(repo, s) {
  const w = wtPath(repo, s)
  git(repo.root, ['worktree', 'add', '-q', '--detach', w], repo.env)
  touchOld(join(w, 'f'))
  return w
}
export const touchOld = (f) => utimesSync(f, 1500000000, 1500000000)

const filterConfig = (repo) => `[filter "x"]\n\tclean = "touch '${repo.marker}'; cat"\n`

export const PLANTS = {
  // <管理領域>/commondir を、filter を定義した偽の共通ディレクトリへ向ける
  commondir(repo, w) {
    const fake = join(repo.base, 'fake-common')
    mkdirSync(fake)
    for (const n of ['objects', 'refs']) cpSync(join(repo.root, '.git', n), join(fake, n), { recursive: true })
    writeFileSync(join(fake, 'HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(fake, 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n${filterConfig(repo)}`)
    writeFileSync(join(adminOf(repo, w), 'commondir'), `${fake}\n`)
  },
  // 利用者が worktree 単位の config を有効にしたリポジトリで、管理領域の config.worktree に filter を置く
  'config.worktree'(repo, w) {
    git(repo.root, ['config', 'extensions.worktreeConfig', 'true'], repo.env)
    writeFileSync(join(adminOf(repo, w), 'config.worktree'), filterConfig(repo))
  },
}

// 初期化済みに見える submodule: vendor/.git が filter を定義したリポジトリを指す。中身は clean のまま。
export function plantSubmodule(repo, w) {
  mkdirSync(join(w, 'vendor'), { recursive: true })
  writeFileSync(join(w, 'vendor/.git'), `gitdir: ${join(repo.sub, '.git')}\n`)
  writeFileSync(join(w, 'vendor/f'), 'f\n')
  touchOld(join(w, 'vendor/f'))
}

// 陽性対照: 素の git status なら仕込みが印を作ること。作った印は消す。
export function plantFires(repo, w) {
  rmSync(repo.marker, { force: true })
  spawnSync('git', ['status', '--porcelain', '--ignore-submodules=none'], { cwd: w, env: { ...repo.env, GIT_OPTIONAL_LOCKS: '0' } })
  const fired = existsSync(repo.marker)
  rmSync(repo.marker, { force: true })
  return fired
}

// 引数を記録してから実物へ渡す git を PATH の先頭に置く。calls() は記録した行を返す。
export function traceGit(repo) {
  const bin = join(repo.base, 'trace-bin'); const log = join(repo.base, 'git-calls.log')
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  mkdirSync(bin)
  writeFileSync(join(bin, 'git'), `#!/bin/bash\nprintf '%s | %s\\n' "$PWD" "$*" >>'${log}'\nexec '${real}' "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  repo.env = { ...repo.env, PATH: `${bin}:${repo.env.PATH ?? process.env.PATH}` }
  return { calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []) }
}
