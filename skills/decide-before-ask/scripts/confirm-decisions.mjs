#!/usr/bin/env node
// 判断の候補を一覧・有効化・見送りする CLI。symlink 経由でも動くよう main 判定を置かない。
// - 使い方: confirm-decisions.mjs list | apply --ids <id,...> [--scope <範囲>] [--expires <日時>] | reject --ids <id,...>
// - apply は records.jsonl だけ、reject は candidates.jsonl だけを書く
// - 人が返答したかは確かめられない。呼び出しの規則は参照先
// - 標準出力: JSON 1 行。標準エラーに値・パス・例外文を出さない
// - 終了コード: 0 成功 / 2 引数・環境変数の誤り / 3 それ以外の失敗
// 契約の詳細: ../references/record-format.md
import { parseArgs } from 'node:util'
import { StoreError, loadCandidates, saveCandidates, saveRecords, withLock } from './lib/candidate-store.mjs'
import { RejectedError, applyCandidates, listCandidates, rejectCandidates } from './lib/confirm.mjs'
import { RecordError, UsageError, isScope, isTime, loadRecords, resolveHome } from './lib/decision-records.mjs'

const USAGE = '使い方: confirm-decisions.mjs list | apply --ids <id,...> [--scope <範囲>] [--expires <UTC の日時>] | reject --ids <id,...>'
const OPTIONS = { list: [], apply: ['ids', 'scope', 'expires'], reject: ['ids'] }

function readArgs([command, ...rest]) {
  if (!Object.hasOwn(OPTIONS, command ?? '')) throw new UsageError(USAGE)
  let values
  try {
    const options = Object.fromEntries(OPTIONS[command].map((name) => [name, { type: 'string', multiple: true }]))
    ;({ values } = parseArgs({ args: rest, options, strict: true }))
  } catch {
    throw new UsageError(USAGE)
  }
  if (Object.values(values).some((list) => list.length !== 1)) throw new UsageError('同じ引数は 1 回だけ指定する')
  if (command === 'list') return { command }

  const ids = values.ids?.[0].split(',')
  if (!ids || ids.includes('') || new Set(ids).size !== ids.length) {
    throw new UsageError('--ids は候補の id を重複なくカンマ区切りで指定する')
  }
  const scope = values.scope?.[0]
  if (scope !== undefined && !isScope(scope)) {
    throw new UsageError('--scope は global / org:<owner> / repo:<owner/repo> で指定する')
  }
  const expires = values.expires?.[0]
  if (expires !== undefined && !isTime(expires)) throw new UsageError('--expires は YYYY-MM-DDTHH:MM:SSZ の UTC で指定する')
  return { command, ids, scope, expires }
}

function confirm(argv, env) {
  const { command, ids, scope, expires } = readArgs(argv)
  const home = resolveHome(env)
  if (command === 'list') return listCandidates(loadCandidates(home).rows, loadRecords(home), new Date())

  return withLock(home, () => {
    const { lines, rows } = loadCandidates(home)
    const records = loadRecords(home)
    if (command === 'apply') {
      const applied = applyCandidates(rows, records, ids, { scope, expires, now: new Date() })
      saveRecords(home, applied.records)
      return { result: 'applied', ids, superseded: applied.superseded }
    }
    // rows の位置は lines の位置と一致する。
    for (const at of rejectCandidates(rows, records, ids)) {
      lines[at] = JSON.stringify({ ...rows[at], status: 'rejected' })
    }
    saveCandidates(home, lines)
    return { result: 'rejected', ids }
  })
}

try {
  process.stdout.write(`${JSON.stringify(confirm(process.argv.slice(2), process.env))}\n`)
} catch (error) {
  // 想定外の例外文はパスや入力の一部を含み得るため出さない。
  const known = [UsageError, RecordError, StoreError, RejectedError].some((type) => error instanceof type)
  process.stderr.write(`エラー: ${known ? error.message : '想定外の失敗'}\n`)
  process.exitCode = error instanceof UsageError ? 2 : 3
}
