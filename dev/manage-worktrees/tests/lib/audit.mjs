// audit.sh のテスト用ヘルパー。実行・ツリーのスナップショット・stat/date の系統を差し替える shim を提供する。
import { mkdirSync, writeFileSync, chmodSync, readdirSync, lstatSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const AUDIT = resolve(HERE, '../../../../skills/manage-worktrees/scripts/audit.sh')

export function runAudit(bash, repo, args = [], { env = {}, cwd = repo.root } = {}) {
  return spawnSync(bash, [AUDIT, ...args], { cwd, env: { ...repo.env, ...env }, encoding: 'utf8' })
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
