// 監視の観測の失敗（gh の取得失敗）を再試行にする回帰テスト。
//
// 背景: 監視中に gh の check-runs の取得が続けて失敗すると、監視エージェントが blocked を返し、その PR はそのランで止まった。
// 検証する契約:
//   - monitor が observeFailed: true（または checks 封筒の取得失敗）で blocked / quality を返したら、待って監視し直す（OBSERVE_FAIL_RETRY_MAX 回まで。
//     監視の回数は消費しない）
//   - 上限に届いたら従来どおり blocked で終え、分類 observe-failed を返す
//   - 合図の無い blocked は従来どおり 1 回で終える。unrecoverable は再試行しない
//   - args.observeRetryWaitSeconds は 0〜600 の整数だけを受理する
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'
import { inputSha256, makeEnvelope, nonceOf } from './lib/signed-output.mjs'

const m = await importDefinitions(['parseObserveRetryWaitSeconds', 'OBSERVE_FAIL_RETRY_MAX'], 'observe-fail-retry')

test('parseObserveRetryWaitSeconds: 省略時 60。0〜600 の整数だけを受理する。OBSERVE_FAIL_RETRY_MAX は 2', () => {
  assert.equal(m.parseObserveRetryWaitSeconds(undefined), 60)
  for (const v of [0, 1, 600]) assert.equal(m.parseObserveRetryWaitSeconds(v), v)
  for (const bad of [-1, 601, 1.5, '60', false]) assert.throws(() => m.parseObserveRetryWaitSeconds(bad), /args\.observeRetryWaitSeconds/, String(bad))
  assert.equal(m.OBSERVE_FAIL_RETRY_MAX, 2)
})

test('駆動部: 再試行は monitor の blocked 分岐の 1 か所で、監視の回数を消費しない', () => {
  assert.equal(driverPart.split('__OBSERVE_FAIL_RETRY__').length, 2)
  const at = driverPart.indexOf('__OBSERVE_FAIL_RETRY__')
  const body = driverPart.slice(at, driverPart.indexOf('terminalStrandedKind = \'observe-failed\'', at))
  assert.match(body, /monitorsLeft\+\+/)
  assert.match(body, /if \(rescueRoundActive\) rescueRoundPending = true/)
  assert.match(body, /continue/)
})

async function runTree(monitor, args = {}) {
  let k = 0
  const out = await runScript({
    args: { ...BASE_ARGS, observeRetryWaitSeconds: 0, ...args },
    leaves: [3],
    override: (label, opts, prompt) => (label.startsWith('merge:#3') ? monitor(++k, prompt) : undefined),
  })
  return { ...out, monitors: () => k }
}
const blocked = (over = {}) => ({ state: 'blocked', blockedReason: 'quality', summary: 'check-runs の取得に失敗した', ...over })
const entry = (result) => result.done.find((d) => d.issue === 3)

test('結合: 観測の失敗の blocked は待って監視し直し、解消すれば従来の判定へ進む', async () => {
  const { result, monitors, logs } = await runTree((k) => (k <= 2 ? blocked({ observeFailed: true }) : blocked({ summary: '外部レビュー未到着' })))
  assert.equal(monitors(), 3)
  assert.equal(logs.filter((l) => /監視が観測の失敗で blocked を返した。0 秒待って監視し直す/.test(l)).length, 2)
  const e = entry(result)
  assert.equal(e.status, 'blocked')
  assert.equal(e.strandedKind, undefined, '観測の失敗以外の blocked は分類しない')
  assert.match(e.note, /外部レビュー未到着/)
})

test('結合: 上限まで観測の失敗が続けば blocked（observe-failed）で終える', async () => {
  const { result, monitors } = await runTree(() => blocked({ observeFailed: true }))
  assert.equal(monitors(), 1 + 2)
  const e = entry(result)
  assert.equal(e.status, 'blocked')
  assert.equal(e.strandedKind, 'observe-failed')
  assert.match(e.note, /観測の失敗で 2 回監視し直しても解消しなかった/)
  assert.deepEqual(result.strandedPrs.map((x) => [x.issue, x.kind]), [[3, 'observe-failed']])
})

test('結合: checks 封筒の取得失敗（err:1）も合図にする（monitor の申告が無くても）', async () => {
  const failedChecks = (prompt) => makeEnvelope(nonceOf(prompt), { mode: 'checks', err: 1, total: 0, checkRuns: 0, statuses: 0, headSha: '', attempt: 0, maxAttempts: 0, outcome: 'error', inputSha256: inputSha256(['observe-pr', 'checks', '1003', '', '', '', '', '', ''].join('\n')) })
  const { monitors } = await runTree((k, prompt) => (k === 1 ? blocked({ checksObservation: failedChecks(prompt) }) : blocked({ summary: '別の理由' })))
  assert.equal(monitors(), 2)
})

test('結合: 合図の無い blocked と unrecoverable は再試行しない', async () => {
  const plain = await runTree(() => blocked())
  assert.equal(plain.monitors(), 1)
  const unrec = await runTree(() => blocked({ blockedReason: 'unrecoverable', observeFailed: true }))
  assert.equal(unrec.monitors(), 1)
})

test('observeRetryWaitSeconds の型不正は起動時に止まる', async () => {
  await assert.rejects(runScript({ args: { ...BASE_ARGS, observeRetryWaitSeconds: -1 } }), /args\.observeRetryWaitSeconds/)
})

test('結合: 再試行したラウンドは blocked の判定を残さない（その後の終端は再試行なしと同じ status で、note に blocked の文が無い）', async () => {
  const needsFix = { state: 'needs-fix', summary: 'CI 失敗' }
  const retried = await runTree((k) => (k === 1 ? blocked({ observeFailed: true }) : needsFix), { maxFixes: 1 })
  const plain = await runTree(() => needsFix, { maxFixes: 1 })
  const a = entry(retried.result)
  const b = entry(plain.result)
  assert.equal(a.status, b.status)
  assert.equal(a.strandedKind, b.strandedKind)
  assert.doesNotMatch(a.note, /監視エージェントが blocked と判定/)
})
