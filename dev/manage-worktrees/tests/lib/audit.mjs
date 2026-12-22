// audit.sh のテスト用ヘルパー。実行・ツリーのスナップショット・stat/date の系統を差し替える shim を提供する。
import { mkdirSync, writeFileSync, chmodSync, readdirSync, lstatSync, readFileSync, mkdtempSync, rmSync, existsSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const AUDIT = resolve(HERE, '../../../../skills/manage-worktrees/scripts/audit.sh')

// 偽 gh。repo.base の外（別の mkdtemp）に置き、repo.cleanup と同時に消す。
// FAKE_GH_DIR の <branch>.json（/ は __）を stdout へ、<branch>.rc を終了コードにする。呼び出しは calls.log に 1 行ずつ記録する。
const FAKES = new WeakMap()
const FAKE_GH = `#!/bin/bash
d="\${FAKE_GH_DIR}"
printf '%s\\n' "$*" >> "$d/calls.log"
br=""
for a in "$@"; do case "$a" in --head=*) br="\${a#--head=}" ;; esac; done
f="\${br//\\//__}"
if [ -f "$d/$f.json" ]; then cat "$d/$f.json"; else echo '[]'; fi
if [ -f "$d/$f.rc" ]; then exit "$(cat "$d/$f.rc")"; fi
exit 0
`
export function fakeGh(repo) {
  let f = FAKES.get(repo)
  if (f) return f
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wt-fakegh-')))
  const bin = join(dir, 'bin'); const data = join(dir, 'data'); const cfg = join(dir, 'cfg')
  for (const d of [bin, data, cfg]) mkdirSync(d)
  writeFileSync(join(bin, 'gh'), FAKE_GH); chmodSync(join(bin, 'gh'), 0o755)
  const key = (b) => b.replaceAll('/', '__')
  f = {
    dir, bin, data, cfg,
    set(branch, json, rc = 0) {
      writeFileSync(join(data, `${key(branch)}.json`), typeof json === 'string' ? json : JSON.stringify(json))
      writeFileSync(join(data, `${key(branch)}.rc`), String(rc))
    },
    calls() { const p = join(data, 'calls.log'); return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : [] },
  }
  FAKES.set(repo, f)
  const orig = repo.cleanup
  repo.cleanup = () => { orig(); rmSync(dir, { recursive: true, force: true }) }
  return f
}

// audit.sh が使う外部コマンドだけを symlink した bin（gh を含めない）を作り、そのパスを返す。
export function ghlessBin(repo) {
  const f = fakeGh(repo)
  const dir = join(f.dir, 'nogh'); mkdirSync(dir, { recursive: true })
  for (const c of ['git', 'jq', 'du', 'find', 'stat', 'date', 'mktemp', 'tr', 'dirname', 'head', 'rm', 'cat', 'bash', 'sh', 'env']) {
    const p = which(c)
    if (p && !existsSync(join(dir, c))) symlinkSync(p, join(dir, c))
  }
  return dir
}

// 既定で偽 gh を PATH の先頭に置き、認証情報を空にして実物の gh に触れさせない。env.PATH を渡すとそれを使う。
export function runAudit(bash, repo, args = [], { env = {}, cwd = repo.root } = {}) {
  const f = fakeGh(repo)
  const base = { PATH: `${f.bin}:${repo.env.PATH ?? process.env.PATH}`, GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: f.cfg, FAKE_GH_DIR: f.data }
  return spawnSync(bash, [AUDIT, ...args], { cwd, env: { ...repo.env, ...base, ...env }, encoding: 'utf8' })
}

// ディレクトリ配下（.git を含む）の全エントリの種別・サイズ・mtimeMs・内容のハッシュ。
export function snapshot(dir) {
  const out = {}
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      const st = lstatSync(p)
      if (e.isDirectory()) { out[p] = `d:${st.mtimeMs}`; walk(p) }
      else if (e.isSymbolicLink()) out[p] = `l:${st.mtimeMs}`
      else out[p] = `f:${st.size}:${st.mtimeMs}:${createHash('sha256').update(readFileSync(p)).digest('hex')}`
    }
  }
  walk(dir)
  return out
}

const which = (c) => spawnSync('sh', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim()

// 指定した系統の書式だけを受け付ける stat・date の shim を dir に作り、dir を返す。
// 実物の系統は shim が実行時に判定して書式を変換し、もう一方の書式には非 0 を返す。stat が 'none' なら常に失敗する。
export function makeShims(dir, { stat, date }) {
  mkdirSync(dir, { recursive: true })
  const realStat = which('stat')
  const realDate = which('date')
  const statBody = {
    none: 'exit 1',
    gnu: 'if [ "$1" = -c ] && [ "$2" = %Y ]; then mt "${@: -1}"; else exit 1; fi',
    bsd: 'if [ "$1" = -f ] && [ "$2" = %m ]; then mt "${@: -1}"; else exit 1; fi',
  }[stat]
  writeFileSync(join(dir, 'stat'), `#!/bin/bash
mt() {
  if ${JSON.stringify(realStat)} -c %Y / >/dev/null 2>&1; then ${JSON.stringify(realStat)} -c %Y -- "$1"; else ${JSON.stringify(realStat)} -f %m -- "$1"; fi
}
${statBody}
`)
  const dateBody = {
    none: 'if [ "$1" = +%s ]; then exec ' + JSON.stringify(realDate) + ' +%s; fi; exit 1',
    gnu: 'if [ "$1" = +%s ]; then exec ' + JSON.stringify(realDate) + ' +%s; fi; if [ "$1" = -u ] && [ "$2" = -d ]; then conv "${3#@}" "$4"; else exit 1; fi',
    bsd: 'if [ "$1" = +%s ]; then exec ' + JSON.stringify(realDate) + ' +%s; fi; if [ "$1" = -u ] && [ "$2" = -r ]; then conv "$3" "$4"; else exit 1; fi',
  }[date]
  writeFileSync(join(dir, 'date'), `#!/bin/bash
conv() {
  if [ "$(${JSON.stringify(realDate)} -u -d @0 +%Y 2>/dev/null)" = 1970 ]; then ${JSON.stringify(realDate)} -u -d "@$1" "$2"; else ${JSON.stringify(realDate)} -u -r "$1" "$2"; fi
}
${dateBody}
`)
  chmodSync(join(dir, 'stat'), 0o755)
  chmodSync(join(dir, 'date'), 0o755)
  return dir
}
