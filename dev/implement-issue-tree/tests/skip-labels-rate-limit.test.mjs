// 対象外ラベルの取得（fetchSkipLabelSets）の API 上限への対処の回帰テスト（Issue #1021）。
//
// 契約:
//   - 取得に失敗し、封筒がレート制限（rateLimited:1）を申告していれば、復帰まで待って取り直す。待ちの規則は依存宣言の抽出と同じ
//     （1 回 RATE_LIMIT_MAX_WAIT_S 秒以下・RATE_LIMIT_MAX_WAITS 回まで・待機は通常の再試行 2 回を消費しない）。
//   - 上限を超える待ち・待ち回数の上限・sleep が無い環境では待たずに pending を返す（駆動部がノードごとの処理の前に停止する）。
//   - レート制限でない失敗は sleep を呼ばず従来どおり 2 回で止まる。不正な申告（waitSeconds・resetAt）は無視する。
// 実時間では待たない（sleep は注入した関数）。ホスト全体の停止の形は skip-labels.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { runScript, BASE_ARGS } from './lib/stub-run.mjs'
import { skipLabelsReply } from './lib/signed-output.mjs'

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'implement-issue-tree.src.js')
const DRIVER_MARKER = '__IMPLEMENT_ISSUE_TREE_DRIVER_START__'
const source = readFileSync(SCRIPT_PATH, 'utf8')
const markerIndex = source.indexOf(DRIVER_MARKER)
if (markerIndex < 0) throw new Error(`テスト境界マーカー ${DRIVER_MARKER} が実装スクリプトに存在しない`)
const definitionPart = source.slice(0, source.lastIndexOf('\n', markerIndex))
const sliceDir = trackTmp(mkdtempSync(join(tmpdir(), 'implement-issue-tree-skip-rate-')))
const slicePath = join(sliceDir, 'defs.mjs')
writeFileSync(
  slicePath,
  `${definitionPart}\nexport { fetchSkipLabelSets, RATE_LIMIT_MAX_WAIT_S, RATE_LIMIT_MAX_WAITS }\nexport function __setBoundaryNonceSeedForTest(v) { boundaryNonceSeed = v }\n`,
)
globalThis.args = { skillDir: '/opt/skills/implement-issue-tree' }
const logs = []
globalThis.log = (m) => { logs.push(m) }
const { fetchSkipLabelSets, RATE_LIMIT_MAX_WAIT_S, RATE_LIMIT_MAX_WAITS, __setBoundaryNonceSeedForTest } = await import(pathToFileURL(slicePath).href)
__setBoundaryNonceSeedForTest('c'.repeat(64))

const REPO = 'o/r'
const NUMS = '2,3'
const LABELS = ['owner:human']
const RESET = '2026-12-02T10:00:00Z'
// 取得できた応答 / 失敗の応答（rate = レート制限の申告）
const ok = (prompt) => skipLabelsReply(prompt, { entries: [{ i: 1, numbers: [2] }] })
const ng = (prompt, rate = {}) => skipLabelsReply(prompt, { entries: [], ...rate })
const limited = (waitSeconds = 120) => ({ rateLimited: 1, resetAt: RESET, waitSeconds })
const run = (handler, sleep) => {
  const labels = []
  globalThis.agent = async (prompt, opts) => {
    labels.push(opts.label)
    return handler(prompt, labels.length)
  }
  return fetchSkipLabelSets(LABELS, REPO, NUMS, sleep).then((r) => ({ ...r, labels }))
}

test('レート制限つきの失敗は、申告秒数 + 5 秒を待って取り直し、取れれば pending は空になる', async () => {
  const waits = []
  const r = await run((p, n) => (n === 1 ? ng(p, limited(120)) : ok(p)), async (ms) => { waits.push(ms) })
  assert.deepEqual(waits, [125_000])
  assert.deepEqual([...r.byIndex], [[1, [2]]])
  assert.deepEqual(r.pending, [])
  assert.equal(r.rate, null)
  assert.deepEqual(r.labels, ['plan:skip-labels', 'plan:skip-labels-retry'])
  assert.ok(logs.some((l) => l.includes('レート制限') && l.includes(RESET)))
})

test('待ちは 30 秒を下限にする', async () => {
  const waits = []
  await run((p, n) => (n === 1 ? ng(p, limited(0)) : ok(p)), async (ms) => { waits.push(ms) })
  assert.deepEqual(waits, [30_000])
})

test('待機は通常の再試行回数（2 回）を消費しない（待機 → 通常の失敗 → 再試行で取れる）', async () => {
  const waits = []
  const r = await run((p, n) => (n === 1 ? ng(p, limited(10)) : n === 2 ? ng(p) : ok(p)), async (ms) => { waits.push(ms) })
  assert.equal(waits.length, 1)
  assert.equal(r.labels.length, 3)
  assert.deepEqual(r.pending, [])
})

test('待ち上限ちょうどは待つ。上限超過は待たずに pending と rate を返す', async () => {
  const w1 = []
  const r1 = await run((p, n) => (n === 1 ? ng(p, limited(RATE_LIMIT_MAX_WAIT_S)) : ok(p)), async (ms) => { w1.push(ms) })
  assert.deepEqual(w1, [(RATE_LIMIT_MAX_WAIT_S + 5) * 1000])
  assert.deepEqual(r1.pending, [])
  const w2 = []
  const r2 = await run((p) => ng(p, limited(RATE_LIMIT_MAX_WAIT_S + 1)), async (ms) => { w2.push(ms) })
  assert.deepEqual(w2, [])
  assert.equal(r2.labels.length, 1, '待てないなら取り直さない')
  assert.deepEqual(r2.pending, [1])
  assert.deepEqual(r2.rate, { waitSeconds: RATE_LIMIT_MAX_WAIT_S + 1, resetAt: RESET })
})

test('待ち回数は RATE_LIMIT_MAX_WAITS 回で止まる（エージェントの申告で無限に待たされない）', async () => {
  const waits = []
  const r = await run((p) => ng(p, limited(30)), async (ms) => { waits.push(ms) })
  assert.equal(waits.length, RATE_LIMIT_MAX_WAITS)
  assert.equal(r.labels.length, RATE_LIMIT_MAX_WAITS + 1)
  assert.deepEqual(r.pending, [1])
  assert.equal(r.rate.resetAt, RESET)
})

test('sleep が無い環境では待たずに pending を返す', async () => {
  const r = await run((p) => ng(p, limited(30)), null)
  assert.equal(r.labels.length, 1)
  assert.deepEqual(r.pending, [1])
  assert.equal(r.rate.waitSeconds, 30)
})

test('レート制限でない失敗は sleep を呼ばず、従来どおり初回 + 再試行 1 回で止まる', async () => {
  let slept = 0
  const r = await run((p) => ng(p), async () => { slept++ })
  assert.equal(slept, 0)
  assert.deepEqual(r.labels, ['plan:skip-labels', 'plan:skip-labels-retry'])
  assert.deepEqual(r.pending, [1])
  assert.equal(r.rate, null)
})

test('不正な waitSeconds・resetAt は無視する（既定の待ちへ。rateLimited が 1 以外なら申告として扱わない）', async () => {
  const waits = []
  const r = await run((p, n) => (n === 1 ? ng(p, { rateLimited: 1, waitSeconds: -5, resetAt: 'あした' }) : ok(p)), async (ms) => { waits.push(ms) })
  assert.deepEqual(waits, [65_000], 'waitSeconds が不正なら既定の 60 秒 + 5 秒')
  assert.deepEqual(r.pending, [])
  const w2 = []
  const r2 = await run((p) => ng(p, { rateLimited: 2, resetAt: RESET, waitSeconds: 10 }), async (ms) => { w2.push(ms) })
  assert.deepEqual(w2, [])
  assert.equal(r2.rate, null)
})

test('待った後の再試行は別の nonce で起動する（前回の封筒を流用しても受理されない）', async () => {
  const nonces = []
  await run((p, n) => { nonces.push(/--nonce (\S+)/.exec(p)[1]); return n === 1 ? ng(p, limited(10)) : ok(p) }, async () => {})
  assert.equal(nonces.length, 2)
  assert.notEqual(nonces[0], nonces[1])
})

test('ホスト全体: 上限超過のレート制限なら、復帰時刻つきで停止しノードごとのエージェントを 1 回も呼ばない', async () => {
  const { result, calls } = await runScript({
    args: { ...BASE_ARGS, skipLabels: LABELS },
    leaves: [2, 3, 4],
    override: (label, opts, prompt) => (label.startsWith('plan:skip-labels') ? ng(prompt, limited(RATE_LIMIT_MAX_WAIT_S + 100)) : undefined),
  })
  assert.equal(result.stoppedBeforeStart, true)
  assert.deepEqual(result.retry, { rateLimited: true, resetAt: RESET, waitSeconds: RATE_LIMIT_MAX_WAIT_S + 100 })
  assert.match(result.message, new RegExp(`レート制限.*${RESET}`))
  assert.equal(calls.filter((c) => c.opts.label.startsWith('plan:skip-labels')).length, 1, '待てないので取り直さない')
  assert.ok(!calls.some((c) => /^(plan|impl):#|^state:update|^state:init-all/.test(c.opts.label)))
})
