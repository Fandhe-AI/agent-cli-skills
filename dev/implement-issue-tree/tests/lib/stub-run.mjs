// 実装スクリプト（開発ファイル implement-issue-tree.src.js）全体を Workflow ランタイムと同じ評価形態
// （AsyncFunction。agent は引数）で stub agent に対して実行する共有ハーネス。agent() へ渡った opts
// （label・model 等）とプロンプトを記録し、引数ごとの agent 呼び出しの違いを結合テストで検証するために使う。
//
// stub は 1 issue が plan → impl → review → pr-create → PR 照合 → monitor まで進む最小の応答を返し、
// monitor は blocked(quality) で終端させる（マージまでは進めない）。個別の応答は override で差し替える。
// 構成は agent-call-budget.test.mjs の runScript と同じ（そちらは予算の検証専用の分岐を持つため共有しない）。
//
// ファイル名が `*.test.mjs` に一致しないため node --test の glob には拾われない（テストが import するライブラリ）。
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripMetaExport } from './workflow-script-contract.mjs'
import { trackTmp } from './tmp-track.mjs'
import { externalChecksReply, hashPrecheckReply, rateLimitReply, humanResultReply, skipLabelsReply, stateVerifyReply, wrapSkipLabelsReply, wrapTreeReply, toFetchForm } from './signed-output.mjs'
import { requestedNumbersOf } from './declared-deps-prompt.mjs'
import { embedPromptHashes } from '../../scripts/build-workflow.mjs'
import { expandPromptCall, withPromptToken, promptFileToken, PROMPTS_DIR } from './prompt-expand.mjs'

export const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'implement-issue-tree.src.js')
// 配布する生成物（コメント・空白除去と識別子短縮済み）。ランナーが評価する対象で、runScript の target: 'dist' で選べる。
export const DIST_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'implement-issue-tree.js')
const DRIVER_MARKER = ['__IMPLEMENT', 'ISSUE', 'TREE', 'DRIVER', 'START__'].join('_')

export const source = readFileSync(SCRIPT_PATH, 'utf8')
// プロンプトの目印だけを埋める（@@SCRIPT_SHA256 は従来どおり残す）。prompts/ が空の間は恒等
const embeddedSource = embedPromptHashes(source, PROMPTS_DIR)
const markerIndex = embeddedSource.indexOf(DRIVER_MARKER)
if (markerIndex < 0) throw new Error(`テスト境界マーカー ${DRIVER_MARKER} が実装スクリプトに存在しない`)
export const definitionPart = embeddedSource.slice(0, embeddedSource.lastIndexOf('\n', markerIndex))
export const driverPart = embeddedSource.slice(markerIndex)

/**
 * 定義部（マーカーより上）をスライスして names を export したモジュールとして読み込む。
 * 実装スクリプトは `export const meta` 以外の top-level export を持てないため、スライス側で export を付ける。
 */
export async function importDefinitions(names, tag) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), `implement-issue-tree-${tag}-`)))
  const path = join(dir, 'defs.mjs')
  writeFileSync(path, `${definitionPart}\nexport { ${names.join(', ')} }\n`)
  return import(pathToFileURL(path).href)
}

const { declaredDepsChecksum, outOfTreeStateChecksum } = await importDefinitions(
  ['declaredDepsChecksum', 'outOfTreeStateChecksum'],
  'stub-run',
)

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const scriptBody = stripMetaExport(embeddedSource)

export function buildTree(leaves) {
  const nodes = [{ number: 1, title: 'root', state: 'open', parent: 0, siblingIndex: 0, dependsOn: [], subIssuesTotal: leaves.length }]
  leaves.forEach((n, i) => nodes.push({ number: n, title: `issue ${n}`, state: 'open', parent: 1, siblingIndex: i, dependsOn: [], subIssuesTotal: 0 }))
  return nodes
}

/**
 * 測定スクリプトを使わない最小の引数（残置上限の両軸を無効化する）。skillDir は dryRun 以外で必須（Issue #603）。
 * stub agent は測定・観測スクリプトを実行しないため、値は検証を通る形式のダミーでよい。
 */
export const BASE_ARGS = { parent: 1, parallel: 1, maxResidualWorktrees: 0, maxResidualWorktreeBytes: 0, skillDir: '/repo/.claude/skills/implement-issue-tree' }

/**
 * ラベル別の既定応答表（1 issue が plan → impl → review → pr-create → PR 照合 → monitor まで進む最小の応答）。
 * override 処理を含まない素の表で、runScript と、ランナーの偽アダプタ（runner-e2e-stub）が共有する。
 * @param {{ args: object, nodes: object[] }} ctx
 * @returns {(prompt: string, opts: object) => any}
 */
export function makeDefaultReply({ args, nodes }) {
  return (prompt, opts) => {
    const label = opts.label
    const n = Number(/#(\d+)/.exec(label)?.[1])
    if (label === 'nonce:seed') return { seedHex: 'b'.repeat(64) }
    if (label === 'script-hash-precheck') return hashPrecheckReply(prompt)
    if (label === 'rate-limit:measure') return rateLimitReply(prompt)
    if (label === 'worktree:untracked-scan') return { count: 0, paths: [] }
    if (label === 'state:load') return { ok: true, fileExisted: false, items: {}, highWaterBytes: 0, highWaterVersion: 0 }
    if (label === 'state:load-verify') return stateVerifyReply(prompt, { fileExists: false, hashes: {}, keysSha256: '', keysCount: 0, highWaterBytes: 0, highWaterVersion: 0 })
    if (label === 'plan:issue-tree') return toFetchForm(wrapTreeReply(prompt, { nodes: structuredClone(nodes) }))
    if (label === 'detect:external-checks') return externalChecksReply(prompt)
    if (label.startsWith('plan:declared-deps')) {
            return { entries: requestedNumbersOf(prompt).map((x) => ({ number: x, deps: [], sig: declaredDepsChecksum(x, []) })) }
    }
    if (label.startsWith('plan:root-ancestors')) return { fetched: true, chain: [{ number: args.parent, parent: 0 }] }
    if (label.startsWith('plan:out-of-tree-deps')) {
      const m = /for n in ([0-9 ]+); do/.exec(prompt)
      return { entries: m[1].trim().split(' ').map(Number).map((x) => ({ number: x, state: 'OPEN', sig: outOfTreeStateChecksum(x, 'OPEN') })) }
    }
    // 対象外ラベル（args.skipLabels）の既定の応答: どのラベルにも該当する open issue なし。通知コメントは成功
    if (label.startsWith('plan:skip-labels')) return skipLabelsReply(prompt, { entries: [...new Set(args.skipLabels ?? [])].map((_, k) => ({ i: k + 1, numbers: [] })) })
    if (label.startsWith('plan:human-result')) return humanResultReply(prompt)
    if (label === 'notify-blocked') return { ok: true }
    if (label === 'worktree:orphan-scan') return { entries: [{ path: '/repo', branch: 'main', isMain: true }] }
    if (label === 'worktree:record-count') return { count: 1 }
    // 読了トークン欠落時の再取得。既定は取得に成功して正しい値を返す
    if (label.startsWith('token-recheck:')) return { promptToken: promptFileToken(label.split(':')[1]) }
    if (label.startsWith('plan:#')) return { plan: 'p', summary: 's' }
    if (label.startsWith('impl:#')) return { branch: `feat/${n}-x`, summary: 's', worktreePath: `/repo/wt/${n}` }
    // セキュリティ専用の Review（args.securityReview）も既定は ok（通常の Review と同じスキーマ）
    if (label.startsWith('review:#') || label.startsWith('security-review:#')) return { state: 'ok', highestSeverity: 'none', summary: 's', worktreePath: `/repo/wt/r${n}` }
    if (label.startsWith('fix:#')) return { pushed: false, summary: 'fixed', worktreePath: `/repo/wt/f${n}` }
    if (label.startsWith('pr-create:#')) return { prNumber: 1000 + n, summary: 's', worktreePath: `/repo/wt/p${n}`, checksStarted: true, mergeableAfterPush: 'MERGEABLE' }
    if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: 'a'.repeat(40), headRefName: `feat/${n}-x`, baseRefName: 'main', isCrossRepository: false, closingIssues: [n] }
    if (label.startsWith('merge:#')) return { state: 'blocked', blockedReason: 'quality', summary: '監視中断', unresolvedComments: [] }
    if (label.startsWith('state:')) return { ok: true }
    return null
  }
}

/**
 * `scriptText` は実行する実装スクリプトのテキストの選択（既定は開発ファイル src。stage1 など `export const meta` で
 * 始まる任意のテキストを渡すと、同じ stub・同じ条件でそれを実行する）。定義部のスライス（importDefinitions）は常に src を使う。
 * `target: 'dist'` は生成物（DIST_PATH）を評価する（scriptText より優先）。既定は src。
 * @param {{ args: object, leaves?: number[], scriptText?: string, target?: 'src'|'dist', override?: (label: string, opts: object, prompt: string) => any }} params
 *   override が undefined 以外を返したらその値を応答にする。
 * @returns {Promise<{ result: any, calls: Array<{ prompt: string, opts: object }>, logs: string[] }>}
 */
export async function runScript({ args, leaves = [2], scriptText = source, target = 'src', override = () => undefined, tree = null }) {
  if (target !== 'src' && target !== 'dist') throw new Error(`target は src か dist: ${target}`)
  if (target === 'dist') scriptText = readFileSync(DIST_PATH, 'utf8')
  const nodes = tree ?? buildTree(leaves)
  const calls = []
  const logs = []
  const defaultReply = makeDefaultReply({ args, nodes })
  const handler = (prompt, opts, token = null) => {
    const label = opts.label
    const overridden = override(label, opts, prompt)
    // ツリー取得は封筒つきで返る（Issue #668）。override が平らな { nodes } を返したら封筒に包む（封筒の形・null・Error はそのまま）
    if (overridden !== undefined) return withPromptToken(/^plan:issue-tree(-retry)?$/.test(label) ? toFetchForm(wrapTreeReply(prompt, overridden)) : label.startsWith('plan:issue-tree') ? wrapTreeReply(prompt, overridden) : label.startsWith('plan:skip-labels') ? wrapSkipLabelsReply(prompt, overridden) : label.startsWith('state:load-verify') ? stateVerifyReply(prompt, overridden) : overridden, token)
    return withPromptToken(defaultReply(prompt, opts), token)
  }
  const agent = async (rawPrompt, opts) => {
    const { text: prompt, token } = expandPromptCall(rawPrompt)
    calls.push({ prompt, rawPrompt, opts })
    await Promise.resolve()
    return handler(prompt, opts, token)
  }
  const fn = new AsyncFunction('args', 'agent', 'log', 'phase', scriptText === source ? scriptBody : stripMetaExport(scriptText))
  const result = await fn(args, agent, (m) => { logs.push(m) }, () => {})
  return { result, calls, logs }
}
