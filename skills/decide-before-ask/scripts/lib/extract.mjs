// Claude Code と Codex のログ、memory の未処理分から候補を作り、置き場へ書く。import に副作用は無い。
// 差分処理と出力の規則: ../../references/extract-decisions.md
import { createHash } from 'node:crypto'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import * as zlib from 'node:zlib'
import { loadStore, saveStore } from './candidate-store.mjs'
import { memoryCandidate, parseMemory, questionCandidates } from './candidates.mjs'
import { listCodexFiles, readCodexEvents } from './codex-logs.mjs'
import { firstCwd, listLogFiles, listMemoryFiles, readEvents } from './log-sources.mjs'
import { assertMaskWorks } from './mask.mjs'
import { UNKNOWN_SCOPE, createScopeResolver } from './repo-scope.mjs'

const REASONS = [
  'json', 'shape', 'question', 'answer', 'timestamp', 'frontmatter', 'description',
  'noQuestion', 'asyncQuestion', 'compressed',
]

// state.json のキー。パス名に含まれ得る秘密情報を置き場へ残さない。
const stateKey = (path) => createHash('sha256').update(path).digest('hex')

// project 名と一致する cwd がすべて同じリポジトリを指すときだけ、そのリポジトリにする。
// 読んだ位置に依らないよう、毎回ログの先頭から引く。
async function projectScope({ dir, project }, resolve) {
  const scopes = new Set()
  try {
    for (const name of (await readdir(dir)).filter((n) => n.endsWith('.jsonl'))) {
      const path = join(dir, name)
      try {
        if (!(await stat(path)).isFile()) continue
        const cwd = await firstCwd(await realpath(path))
        if (cwd?.replace(/[^A-Za-z0-9]/g, '-') === project) scopes.add(resolve(cwd))
      } catch {
        // 読めないログは手掛かりにしない。
      }
    }
  } catch {
    return UNKNOWN_SCOPE
  }
  return scopes.size === 1 ? [...scopes][0] : UNKNOWN_SCOPE
}

async function readLog({ path }, cursor, { resolve, mask }) {
  const candidates = []
  const unknown = []
  const project = basename(dirname(path))
  for await (const event of readEvents(path, cursor)) {
    if (event.type === 'unknown') unknown.push(event.reason)
    if (event.type !== 'answer' || !event.result || event.answers === null) continue
    const { id: toolUseId, result, line } = event
    const made = questionCandidates({ toolUseId, result, scope: resolve(result.cwd), project, line, mask })
    candidates.push(...made.candidates)
    unknown.push(...made.unknown)
  }
  return { candidates, unknown }
}

async function readCodexLog({ path }, { resolve, mask, createDecompress }) {
  const candidates = []
  const unknown = []
  let asked = false
  for await (const event of readCodexEvents(path, { createDecompress })) {
    if (event.type === 'unknown') unknown.push(event.reason)
    if (event.type === 'asked') asked = true
    if (event.type !== 'answer') continue
    const { id: toolUseId, result, line } = event
    const scope = resolve(result.cwd)
    const made = questionCandidates({ toolUseId, result, scope, project: null, line, mask })
    candidates.push(...made.candidates)
    unknown.push(...made.unknown)
  }
  if (!asked) unknown.push('noQuestion')
  return { candidates, unknown }
}

async function readMemory(file, info, { scopeOf, mask }) {
  const parsed = parseMemory(await readFile(file.path, 'utf8'))
  if (parsed.unknown) return { candidates: [], unknown: [parsed.unknown] }
  const made = memoryCandidate({
    project: file.project,
    name: file.name,
    description: parsed.description,
    modifiedAt: parsed.modified ?? new Date(Number(info.mtimeMs)).toISOString(),
    scope: await scopeOf(file),
    mask,
  })
  return { candidates: [made], unknown: [] }
}

/** 抽出を実行し、件数だけの集計を返す。
 * - 引数: roots は Claude Code のログの親ディレクトリ、codexRoots は Codex のホーム、home は置き場の絶対パス、
 *   limit は読むファイル数の上限、mask は mask.mjs の形の関数。createDecompress はテスト用の差し替え
 * - エラー: マスクの自己テスト・置き場の検証・root の読み取りに失敗したら例外。何も書かない */
export async function extract({
  roots, codexRoots = [], home, limit = Infinity, mask, createDecompress = zlib.createZstdDecompress,
}) {
  assertMaskWorks(mask)
  const store = loadStore(home)
  const logs = await listLogFiles(roots)
  const codexLogs = await listCodexFiles(codexRoots)
  const memories = await listMemoryFiles(roots)
  const resolve = createScopeResolver()
  const scopes = new Map()
  const scopeOf = (file) => {
    if (!scopes.has(file.dir)) scopes.set(file.dir, projectScope(file, resolve))
    return scopes.get(file.dir)
  }

  const files = { read: 0, skipped: 0, remaining: 0, unreadable: logs.unreadable + codexLogs.unreadable + memories.unreadable }
  const counts = { added: 0, duplicate: 0, sessionOnly: 0, withheld: 0, unknownScope: 0, uncategorized: 0 }
  const unknown = Object.fromEntries(REASONS.map((reason) => [reason, 0]))
  const positions = new Map(store.files)
  const added = []
  const targets = [
    ...logs.files.map((path) => ({ path, log: true })),
    ...codexLogs.files.map((path) => ({ path, log: true, codex: true })),
    ...memories.files.map((file) => ({ ...file, log: false })),
  ].map((target) => ({ ...target, key: stateKey(target.path) }))
  // 上限で分けても全ファイルに届くよう、未読、次に前回の処理が古い順に読む。
  const lastRead = ({ key }) => store.files.get(key)?.mtimeMs ?? -1
  targets.sort((a, b) => lastRead(a) - lastRead(b))

  for (const target of targets) {
    let info
    let result
    let cursor
    const { key } = target
    try {
      info = await stat(target.path, { bigint: true })
      const seen = store.files.get(key)
      const now = { ino: String(info.ino), size: Number(info.size), mtimeMs: Number(info.mtimeMs) }
      if (seen && seen.ino === now.ino && seen.size === now.size && seen.mtimeMs === now.mtimeMs) {
        files.skipped++
        continue
      }
      // 展開できないファイルは位置を記録せず、Node の更新後に読めるようにする。
      if (target.codex && target.path.endsWith('.zst') && !createDecompress) {
        unknown.compressed++
        continue
      }
      // 読めないファイルは上限の枠を使わない。
      if (files.read >= limit) {
        files.remaining++
        continue
      }
      const resume = target.log && !target.codex && seen && seen.ino === now.ino && now.size >= seen.offset
      cursor = resume ? { offset: seen.offset, line: seen.line } : { offset: 0, line: 0 }
      if (target.codex) result = await readCodexLog(target, { resolve, mask, createDecompress })
      else if (target.log) result = await readLog(target, cursor, { resolve, mask })
      else result = await readMemory(target, info, { scopeOf, mask })
      // Codex のログは毎回先頭から読むため、位置は進めない。
      const position = target.log ? cursor : { offset: now.size, line: 0 }
      positions.set(key, { ...now, ...position })
    } catch {
      files.unreadable++
      continue
    }
    files.read++
    for (const reason of result.unknown) unknown[reason]++
    for (const row of result.candidates) {
      if (store.ids.has(row.id)) {
        counts.duplicate++
        continue
      }
      store.ids.add(row.id)
      added.push(row)
    }
  }

  // 件数は実際に書いた行で数える。読み取り後に別の実行が先に書いた行は duplicate にする。
  const written = saveStore(home, added, positions)
  counts.added = written.length
  counts.duplicate += added.length - written.length
  for (const row of written) {
    if (row.sessionOnly) counts.sessionOnly++
    if (row.withheld) counts.withheld++
    if (row.scope === UNKNOWN_SCOPE) counts.unknownScope++
    if (row.category === null) counts.uncategorized++
  }
  return { files, candidates: counts, unknown }
}
