// 置き場の candidates.jsonl と state.json の読み込みと原子的な書き込み。records.jsonl は読むだけ。
// - 壊れたファイルと通常ファイル以外は StoreError / RecordError にし、何も書かない
// - エラー文にパスと値を入れない
// 形式と差分処理の規則: ../../references/extract-decisions.md
import { randomBytes } from 'node:crypto'
import {
  chmodSync, closeSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { loadRecords } from './decision-records.mjs'

export class StoreError extends Error {}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = (value) => Number.isSafeInteger(value) && value >= 0

/** ファイルが無ければ null。通常ファイルでなければ失敗にする。 */
function readRegular(home, name) {
  const file = join(home, name)
  try {
    if (!lstatSync(file).isFile()) throw new StoreError(`${name} が通常ファイルでない`)
    return readFileSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error instanceof StoreError) throw error
    throw new StoreError(`${name} を読めない`)
  }
}

function parseJson(buffer, name, split) {
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
    if (!split) return JSON.parse(content)
    return content === '' ? [] : content.replace(/\n$/, '').split('\n').map((line) => JSON.parse(line))
  } catch {
    throw new StoreError(`${name} が壊れている`)
  }
}

function candidateIds(buffer) {
  if (buffer === null) return []
  return parseJson(buffer, 'candidates.jsonl', true).map((row) => {
    if (!isObject(row) || typeof row.id !== 'string' || row.id === '') throw new StoreError('candidates.jsonl が壊れている')
    return row.id
  })
}

function stateFiles(buffer) {
  if (buffer === null) return new Map()
  const state = parseJson(buffer, 'state.json', false)
  const valid = (entry) => isObject(entry) && typeof entry.ino === 'string' && typeof entry.mtimeMs === 'number' &&
    isCount(entry.size) && isCount(entry.offset) && isCount(entry.line)
  if (!isObject(state) || state.version !== 1 || !isObject(state.files) || !Object.values(state.files).every(valid)) {
    throw new StoreError('state.json が壊れている')
  }
  return new Map(Object.entries(state.files))
}

/** 置き場の 3 ファイルを読んで検証する。何も書かない。
 * - 戻り値: 既存の候補のバイト列、候補と記録の id の集合、処理済みの位置 */
export function loadStore(home) {
  const existing = readRegular(home, 'candidates.jsonl')
  const files = stateFiles(readRegular(home, 'state.json'))
  const ids = new Set([...candidateIds(existing), ...loadRecords(home).map((record) => record.id)])
  return { existing, ids, files }
}

/** 同じディレクトリの一時ファイル（0600）へ書いてから rename する。失敗時は元のファイルを残し、一時ファイルを消す。 */
export function writeAtomic(file, data, { rename = renameSync } = {}) {
  const temporary = join(dirname(file), `.${basename(file)}.${randomBytes(8).toString('hex')}.tmp`)
  const descriptor = openSync(temporary, 'wx', 0o600)
  try {
    try {
      // umask に左右されないようにする。
      fchmodSync(descriptor, 0o600)
      writeFileSync(descriptor, data)
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    rename(temporary, file)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
}

/** 候補を末尾に足し、位置を書く。既存の行はバイト単位で残す。
 * - 順: candidates.jsonl → state.json（間で止まっても次回は id で重複しない） */
export function saveStore(home, { existing }, added, files) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
  const old = existing ?? Buffer.alloc(0)
  const newline = added.length > 0 && old.length > 0 && old[old.length - 1] !== 0x0a ? '\n' : ''
  const lines = added.map((row) => `${JSON.stringify(row)}\n`).join('')
  writeAtomic(join(home, 'candidates.jsonl'), Buffer.concat([old, Buffer.from(newline + lines)]))
  writeAtomic(join(home, 'state.json'), `${JSON.stringify({ version: 1, files: Object.fromEntries(files) })}\n`)
}
