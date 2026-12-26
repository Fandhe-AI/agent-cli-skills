#!/usr/bin/env node
// Claude Code のログと memory、Codex のログから判断の候補を作る CLI。symlink 経由でも動くよう main 判定を置かない。
// - 使い方: extract-decisions.mjs [--root <dir>]... [--codex-root <dir>]... [--limit-files <N>]
// - 書くのは置き場の candidates.jsonl と state.json だけ。有効な記録は作らない
// - 標準出力: 件数だけの JSON 1 行。文・パス・例外文は出さない
// - 終了コード: 0 成功 / 2 引数・環境変数の誤り / 3 それ以外の失敗
// 契約の詳細: ../references/extract-decisions.md
import { parseArgs } from 'node:util'
import { StoreError } from './lib/candidate-store.mjs'
import { codexHome, exists, hasCodexLogDirectory, hasCodexLogs } from './lib/codex-logs.mjs'
import { RecordError, UsageError, resolveHome } from './lib/decision-records.mjs'
import { extract } from './lib/extract.mjs'
import { defaultRoots } from './lib/log-sources.mjs'
import { mask } from './lib/mask.mjs'
import { hasGit } from './lib/repo-scope.mjs'

const USAGE = '使い方: extract-decisions.mjs [--root <dir>]... [--codex-root <dir>]... [--limit-files <N>]'

class SourceError extends Error {}

function readArgs(argv) {
  let values
  try {
    const option = { type: 'string', multiple: true }
    ;({ values } = parseArgs({ args: argv, options: { root: option, 'codex-root': option, 'limit-files': option }, strict: true }))
  } catch {
    throw new UsageError(USAGE)
  }
  // 空文字はカレントディレクトリのログを読むことになる。
  if (values['codex-root']?.includes('')) throw new UsageError('--codex-root に空文字は指定できない')
  const limits = values['limit-files']
  if (limits && (limits.length !== 1 || !/^[1-9]\d{0,8}$/.test(limits[0]))) {
    throw new UsageError('--limit-files は 1 以上の整数を 1 回だけ指定する')
  }
  return { roots: values.root, codexRoots: values['codex-root'], limit: limits ? Number(limits[0]) : Infinity }
}

// 例外文はパスを含むため、原因を固定文へ置き換える。
function checkCodexHome(check, root) {
  try {
    return check(root)
  } catch {
    throw new SourceError('Codex のホームを確認できない。CODEX_HOME・~/.codex・--codex-root の権限を確認する')
  }
}

/** 読む場所を決める。`--codex-root` で明示した場所にログのディレクトリが無ければ失敗にする。
 * - Codex のログがあれば、存在しない既定の Claude Code の置き場は飛ばす */
function sources({ roots, codexRoots }) {
  if (codexRoots && !codexRoots.every((root) => checkCodexHome(hasCodexLogDirectory, root))) {
    throw new SourceError('--codex-root の下に sessions と archived_sessions のディレクトリが無い')
  }
  const codex = codexRoots ?? [codexHome(process.env)].filter((root) => checkCodexHome(hasCodexLogs, root))
  const claude = roots ?? (codex.length > 0 ? defaultRoots().filter(exists) : defaultRoots())
  return { roots: claude, codexRoots: codex }
}

try {
  const args = readArgs(process.argv.slice(2))
  if (!hasGit()) {
    process.stderr.write('エラー: git を実行できない。Git をインストールして PATH を通してから再実行する\n')
    process.exitCode = 3
  } else {
    const summary = await extract({ ...args, ...sources(args), home: resolveHome(process.env), mask })
    process.stdout.write(`${JSON.stringify(summary)}\n`)
  }
} catch (error) {
  // 想定外の例外文はパスやログの断片を含み得るため出さない。
  const known = [UsageError, RecordError, StoreError, SourceError].some((type) => error instanceof type)
  process.stderr.write(`エラー: ${known ? error.message : '抽出に失敗した'}\n`)
  process.exitCode = error instanceof UsageError ? 2 : 3
}
