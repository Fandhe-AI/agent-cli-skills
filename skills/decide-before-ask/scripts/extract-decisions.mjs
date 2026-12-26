#!/usr/bin/env node
// Claude Code のログと memory から判断の候補を作る CLI。symlink 経由でも動くよう main 判定を置かない。
// - 使い方: extract-decisions.mjs [--root <dir>]... [--limit-files <N>]
// - 書くのは置き場の candidates.jsonl と state.json だけ。有効な記録は作らない
// - 標準出力: 件数だけの JSON 1 行。文・パス・例外文は出さない
// - 終了コード: 0 成功 / 2 引数・環境変数の誤り / 3 それ以外の失敗
// 契約の詳細: ../references/extract-decisions.md
import { parseArgs } from 'node:util'
import { StoreError } from './lib/candidate-store.mjs'
import { RecordError, UsageError, resolveHome } from './lib/decision-records.mjs'
import { extract } from './lib/extract.mjs'
import { defaultRoots } from './lib/log-sources.mjs'
import { mask } from './lib/mask.mjs'
import { hasGit } from './lib/repo-scope.mjs'

const USAGE = '使い方: extract-decisions.mjs [--root <dir>]... [--limit-files <N>]'

function readArgs(argv) {
  let values
  try {
    const option = { type: 'string', multiple: true }
    ;({ values } = parseArgs({ args: argv, options: { root: option, 'limit-files': option }, strict: true }))
  } catch {
    throw new UsageError(USAGE)
  }
  const limits = values['limit-files']
  if (limits && (limits.length !== 1 || !/^[1-9]\d{0,8}$/.test(limits[0]))) {
    throw new UsageError('--limit-files は 1 以上の整数を 1 回だけ指定する')
  }
  return { roots: values.root ?? defaultRoots(), limit: limits ? Number(limits[0]) : Infinity }
}

try {
  const args = readArgs(process.argv.slice(2))
  if (!hasGit()) {
    process.stderr.write('エラー: git を実行できない。Git をインストールして PATH を通してから再実行する\n')
    process.exitCode = 3
  } else {
    const summary = await extract({ ...args, home: resolveHome(process.env), mask })
    process.stdout.write(`${JSON.stringify(summary)}\n`)
  }
} catch (error) {
  // 想定外の例外文はパスやログの断片を含み得るため出さない。
  const known = error instanceof UsageError || error instanceof RecordError || error instanceof StoreError
  process.stderr.write(`エラー: ${known ? error.message : '抽出に失敗した'}\n`)
  process.exitCode = error instanceof UsageError ? 2 : 3
}
