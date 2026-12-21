// Issue #1318: 判断ログ・実行の契約の純粋関数（decisionLogEntry / buildRunContract）と、state-lib.sh の語彙との一致の回帰テスト。
// 定義部（駆動部マーカーより上）をスライスして import する。ホストは副作用なしで値を組むだけで、ログ・契約を読む処理は無い。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', 'scripts', 'implement-issue-tree.src.js')
const LIB = join(HERE, '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib', 'state-lib.sh')
const DRIVER_MARKER = '__IMPLEMENT_ISSUE_TREE_DRIVER_START__'

const source = readFileSync(SRC, 'utf8')
const markerIndex = source.indexOf(DRIVER_MARKER)
const definitionPart = source.slice(0, source.lastIndexOf('\n', markerIndex))
globalThis.args = { parent: 1, skillDir: '/skill' }
const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-decision-log-')))
const slicePath = join(dir, 'defs.mjs')
writeFileSync(slicePath, `${definitionPart}\nexport { decisionLogEntry, buildRunContract, logOfPatch, DECISION_CODE_SRC, DECISION_CODE_RE, STRANDED_KINDS, stopReasons }\n`)
const { decisionLogEntry, buildRunContract, logOfPatch, DECISION_CODE_SRC, DECISION_CODE_RE, STRANDED_KINDS, stopReasons } = await import(slicePath)

test('decisionLogEntry: status の無い patch は null', () => {
  assert.equal(decisionLogEntry(1, { note: 'x' }), null)
  assert.equal(decisionLogEntry(1, {}), null)
  assert.equal(decisionLogEntry(1, undefined), null)
  assert.equal(decisionLogEntry(1, { status: 'has space' }), null)
})

test('decisionLogEntry: 自由文を出力に含めない（note・lastUnresolvedInfo・halted.reason 等）', () => {
  const secret = 'ghp_SECRETTOKEN0123456789 と 日本語'
  const e = decisionLogEntry(5, { status: 'blocked', pr: 9, note: secret, lastUnresolvedInfo: secret, halted: { reason: secret }, branch: secret }, secret)
  assert.deepEqual(e, { event: 'status', issue: 5, status: 'blocked', pr: 9 })
  assert.equal(JSON.stringify(e).includes('SECRET'), false)
})

test('decisionLogEntry: reason は引数、無ければ strandedKind（語彙内のとき）。不正な値は落とす。pr は 0 以上の整数だけ', () => {
  assert.equal(decisionLogEntry(1, { status: 'blocked' }, 'dep').reason, 'dep')
  assert.equal(decisionLogEntry(1, { status: 'blocked', strandedKind: 'fix-budget-exhausted' }).reason, 'fix-budget-exhausted')
  assert.equal(decisionLogEntry(1, { status: 'blocked', strandedKind: 'free text' }).reason, undefined)
  assert.equal('reason' in decisionLogEntry(1, { status: 'blocked' }, 'a b'), false)
  assert.equal(decisionLogEntry(1, { status: 'blocked' }, 'x'.repeat(65)).reason, undefined)
  assert.equal(decisionLogEntry(1, { status: 'merged', pr: 0 }).pr, 0)
  for (const pr of [-1, 1.5, '7', null, 1e15]) assert.equal('pr' in decisionLogEntry(1, { status: 'x', pr }), false, String(pr))
})

test('logOfPatch: issue を除く（state.sh が numbers から付ける）', () => {
  assert.deepEqual(logOfPatch(3, { status: 'blocked', pr: 0 }, 'dep'), { event: 'status', status: 'blocked', pr: 0, reason: 'dep' })
  assert.equal(logOfPatch(3, { note: 'x' }), undefined)
})

const BASE = { parent: 7, baseBranch: 'main', parallel: 3, autoMergeRequested: false, autoMerge: false, phaseGate: false, skipLabels: undefined, notifyBlocked: false, agentCallLimit: 1000, maxFixes: 6, externalChecks: [], optinTests: false }

test('buildRunContract: 実効 autoMerge で done と squash-merge が切り替わる', () => {
  const off = buildRunContract(BASE)
  assert.equal(off.done, 'mergeable')
  assert.equal(off.allowed.includes('squash-merge'), false)
  const on = buildRunContract({ ...BASE, autoMergeRequested: true, autoMerge: true })
  assert.equal(on.done, 'merged')
  assert.equal(on.allowed.includes('squash-merge'), true)
  // 要求だけ true で実効が false（外部チェック未確定）なら許可しない
  const req = buildRunContract({ ...BASE, autoMergeRequested: true, autoMerge: false })
  assert.equal(req.allowed.includes('squash-merge'), false)
  assert.equal(req.args.autoMergeRequested, true)
  assert.equal(req.args.autoMerge, false)
  assert.ok(on.forbidden.includes('no-verify') && on.forbidden.includes('ruleset-change'))
})

test('buildRunContract: skipLabels・phaseGate・optinTests の有無で stops が切り替わる', () => {
  assert.deepEqual(buildRunContract(BASE).stops, ['halt', 'rate', 'latch', 'baseRed', 'dep', 'gate', 'budget', 'fix-budget'])
  const all = buildRunContract({ ...BASE, skipLabels: ['owner:human'], phaseGate: true, optinTests: true })
  assert.deepEqual(all.stops.slice(8), ['skip-label', 'phase-gate', 'optin-latch'])
  assert.deepEqual(all.args.skipLabels, ['owner:human'])
})

test('buildRunContract: args 以外の値を持たず、長さを state.sh の上限に収める（秘密情報・本文由来の文は入らない）', () => {
  const c = buildRunContract({ ...BASE, externalChecks: Array.from({ length: 40 }, () => 'c'.repeat(300)), skipLabels: Array.from({ length: 10 }, () => 'l'.repeat(50)), token: 'ghp_x', env: { A: 1 } })
  assert.deepEqual(Object.keys(c), ['version', 'parent', 'baseBranch', 'goal', 'done', 'allowed', 'forbidden', 'stops', 'args'])
  assert.deepEqual(Object.keys(c.args), ['parallel', 'autoMergeRequested', 'autoMerge', 'phaseGate', 'skipLabels', 'notifyBlocked', 'agentCallLimit', 'maxFixes', 'externalChecks'])
  assert.equal(c.args.externalChecks.length, 15)
  assert.ok(c.args.externalChecks.every((x) => x.length <= 100))
  assert.ok(Buffer.byteLength(JSON.stringify(c)) <= 8192)
  assert.equal(JSON.stringify(c).includes('ghp_'), false)
})

test('パリティ: DECISION_CODE_SRC は state-lib.sh の ST_LOG_CODE_RE と同じ文字列で、ホストが作る語彙はすべて通る', () => {
  const lib = readFileSync(LIB, 'utf8')
  assert.ok(lib.includes(`ST_LOG_CODE_RE='${DECISION_CODE_SRC}'`))
  const statuses = ['planning', 'implementing', 'reviewing', 'monitoring', 'merged', 'closed', 'blocked', 'failed', 'skipped', 'not-started', 'pending']
  for (const v of [...statuses, ...STRANDED_KINDS, 'skip-label', 'phase-gate', 'optin-latch', 'fix-budget', 'run-start', 'status']) assert.ok(DECISION_CODE_RE.test(v), v)
  const all = stopReasons({ halted: { reason: 'x' }, rate: { resource: 'core' }, latch: { reason: 'x' }, kind: 'implement', baseRed: { checks: [] }, waiting: [1], gate: 'g', held: { used: 1 } })
  assert.deepEqual(all, ['halt', 'rate', 'latch', 'baseRed', 'dep', 'gate', 'budget'])
  assert.ok(DECISION_CODE_RE.test(all.join('+')))
})
