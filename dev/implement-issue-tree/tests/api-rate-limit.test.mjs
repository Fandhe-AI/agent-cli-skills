// API 残量ゲートと使用回数の返却（Issue #1022）。
//
// 検証の二層構造: 定義部のスライスから純粋関数を直接実行し（単体）、実装スクリプト全体を stub agent で実行する（結合）。
// 結合では globalThis.setTimeout を即時発火に差し替え、実時間を待たない。
//
// 契約:
//   - 残量が下限を割ったら新規着手・monitoring 再開を保留する。実行中があれば待たずに保留し、実行中が 0 なら有界に待つ
//   - 待ちの上限を超えたら新規着手を止め、理由と再開可能時刻を返す（実行中は完了まで進む）
//   - 待ちは再試行の回数に数えない（halted にならない・失敗に数えない）
//   - 測定失敗は fail-open で、連続 2 回失敗したらそのランの測定を止める
//   - dryRun では測定しない
//   - 返却値 apiRate の使用回数は標本の差分（推定）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importDefinitions, runScript, BASE_ARGS } from './lib/stub-run.mjs'
import { makeEnvelope, nonceOf, rateLimitReply } from './lib/signed-output.mjs'

globalThis.args = { parent: 1 }
globalThis.agent = async () => null
globalThis.log = () => {}
const {
  parseRateLimitArgs, rateGateLow, rateGatePlan, rateUsageAccumulate, rateStopNote, stopReasons, stopNote,
} = await importDefinitions(['parseRateLimitArgs', 'rateGateLow', 'rateGatePlan', 'rateUsageAccumulate', 'rateStopNote', 'stopReasons', 'stopNote'], 'api-rate-limit')

// ---------------------------------------------------------------------------
// 単体
// ---------------------------------------------------------------------------

test('単体: parseRateLimitArgs は既定値・境界・不正（負・小数・文字列・範囲外）を扱う', () => {
  const get = (o) => (k) => o[k]
  assert.deepEqual(parseRateLimitArgs(get({})), { coreMin: 500, graphqlMin: 500, maxWaitSeconds: 3600 })
  assert.deepEqual(parseRateLimitArgs(get({ rateLimitCoreMin: 0, rateLimitGraphqlMin: 100000, rateLimitMaxWaitSeconds: 14400 })), { coreMin: 0, graphqlMin: 100000, maxWaitSeconds: 14400 })
  assert.equal(parseRateLimitArgs(get({ rateLimitMaxWaitSeconds: 0 })).maxWaitSeconds, 0)
  for (const [k, bad] of [['rateLimitCoreMin', -1], ['rateLimitCoreMin', 100001], ['rateLimitCoreMin', 1.5], ['rateLimitCoreMin', '500'], ['rateLimitGraphqlMin', -1], ['rateLimitGraphqlMin', true], ['rateLimitMaxWaitSeconds', 14401], ['rateLimitMaxWaitSeconds', -5], ['rateLimitMaxWaitSeconds', NaN]]) {
    assert.throws(() => parseRateLimitArgs(get({ [k]: bad })), new RegExp(k), `${k}=${String(bad)}`)
  }
})

const reading = (core, graphql) => ({ core: { remaining: 4000, reset: 1, resetAt: '2030-01-01T00:00:00Z', wait: 10, ...core }, graphql: { remaining: 4000, reset: 1, resetAt: '2030-01-01T00:00:00Z', wait: 10, ...graphql } })

test('単体: rateGateLow は軸ごと・両軸を見て、min が 0 の軸と下限以上の軸は無視する', () => {
  const th = { coreMin: 500, graphqlMin: 500, maxWaitSeconds: 3600 }
  assert.equal(rateGateLow(reading({}, {}), th), null)
  assert.equal(rateGateLow(reading({ remaining: 500 }, {}), th), null, '下限ちょうどは割っていない')
  const c = rateGateLow(reading({ remaining: 499, wait: 100 }, {}), th)
  assert.deepEqual([c.resource, c.remaining, c.min, c.waitSeconds], ['core', 499, 500, 100])
  const g = rateGateLow(reading({}, { remaining: 3, wait: 50, resetAt: '2030-02-02T00:00:00Z' }), th)
  assert.deepEqual([g.resource, g.waitSeconds, g.resetAt], ['graphql', 50, '2030-02-02T00:00:00Z'])
  const both = rateGateLow(reading({ remaining: 1, wait: 100 }, { remaining: 1, wait: 700 }), th)
  assert.equal(both.axes.length, 2)
  assert.deepEqual([both.resource, both.waitSeconds], ['graphql', 700], '待ちは長い方の軸に合わせる')
  assert.equal(rateGateLow(reading({ remaining: 0 }, {}), { ...th, coreMin: 0 }), null, 'min 0 の軸は対象外')
})

test('単体: rateGatePlan は実行中があれば hold、実行中 0 で wait、上限・回数・タイマー無しで stop', () => {
  const low = { waitSeconds: 100 }
  const base = { low, running: 0, waitedSeconds: 0, maxWaitSeconds: 3600, waits: 0, canSleep: true }
  assert.deepEqual(rateGatePlan({ ...base, running: 2 }), { action: 'hold' })
  assert.deepEqual(rateGatePlan(base), { action: 'wait', seconds: 105 })
  assert.deepEqual(rateGatePlan({ ...base, low: { waitSeconds: 0 } }), { action: 'wait', seconds: 30 }, '下限 30 秒')
  assert.deepEqual(rateGatePlan({ ...base, waitedSeconds: 3495 }), { action: 'wait', seconds: 105 }, '合計がちょうど上限なら待てる')
  assert.deepEqual(rateGatePlan({ ...base, waitedSeconds: 3496 }), { action: 'stop', reason: 'wait-budget' })
  assert.deepEqual(rateGatePlan({ ...base, maxWaitSeconds: 0 }), { action: 'stop', reason: 'wait-budget' }, '0 は待たずに停止')
  assert.deepEqual(rateGatePlan({ ...base, waits: 8 }), { action: 'stop', reason: 'wait-count' })
  assert.deepEqual(rateGatePlan({ ...base, waits: 7 }), { action: 'wait', seconds: 105 })
  assert.deepEqual(rateGatePlan({ ...base, canSleep: false }), { action: 'stop', reason: 'no-timer' })
})

test('単体: rateUsageAccumulate は同一窓の差分・窓切替の下限扱い・used の減少で負にならない', () => {
  const zero = { used: 0, windowRolls: 0, lowerBound: false }
  assert.deepEqual(rateUsageAccumulate(zero, null, { used: 50, reset: 1 }), zero, '基準標本は加算しない')
  const a = rateUsageAccumulate(zero, { used: 50, reset: 1 }, { used: 80, reset: 1 })
  assert.deepEqual(a, { used: 30, windowRolls: 0, lowerBound: false })
  const b = rateUsageAccumulate(a, { used: 80, reset: 1 }, { used: 5, reset: 2 })
  assert.deepEqual(b, { used: 35, windowRolls: 1, lowerBound: true }, '窓切替は新しい窓の used だけを足して下限扱い')
  const c = rateUsageAccumulate(b, { used: 5, reset: 2 }, { used: 2, reset: 2 })
  assert.equal(c.used, 35, '同じ窓で used が減っても負にしない')
})

test('単体: stopReasons / stopNote は rate を halt の次に並べ、観測事実だけを書く', () => {
  const stop = { reason: 'wait-budget', resource: 'core', remaining: 12, min: 500, resetAt: '2030-01-01T00:00:00Z', waitSeconds: 900, waitedSeconds: 60, maxWaitSeconds: 60 }
  assert.deepEqual(stopReasons({ rate: stop }), ['rate'])
  assert.deepEqual(stopReasons({ halted: { reason: 'x' }, rate: stop, latch: null }), ['halt', 'rate'])
  const note = stopNote({ rate: stop, resume: false, kind: 'implement' }, { limit: 1000, starts: 0 })
  for (const s of ['core', '12', '500', '2030-01-01T00:00:00Z', '900', 'wait-budget']) assert.ok(note.includes(s), s)
  assert.equal(rateStopNote(stop), note)
  assert.doesNotMatch(note, /次ラン|再実行すると/, '次ランの挙動を予測しない')
})

// ---------------------------------------------------------------------------
// 結合
// ---------------------------------------------------------------------------

const realSetTimeout = globalThis.setTimeout
async function withImmediateTimers(fn) {
  const slept = []
  globalThis.setTimeout = (f, ms) => {
    slept.push(ms)
    f()
    return 0
  }
  try {
    return { ...(await fn()), slept }
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
}

const rateCalls = (calls) => calls.filter((c) => c.opts.label === 'rate-limit:measure')
const doneNote = (result, n) => result.done.find((d) => d.issue === n)?.note

test('結合: 残量が十分なら全件着手し、apiRate.usage が標本の差分（推定）と一致する', async () => {
  let k = 0
  const { result, calls } = await runScript({
    args: { ...BASE_ARGS, parallel: 1 },
    leaves: [2, 3],
    override: (label, _o, prompt) => (label === 'rate-limit:measure' ? rateLimitReply(prompt, { core: { Used: 1000 + 10 * k++ }, graphql: { Used: 5 } }) : undefined),
  })
  const reads = rateCalls(calls).length
  assert.ok(reads >= 3, `開始・周回・終了で読む（${reads}）`)
  assert.equal(result.apiRate.usage.estimated, true)
  assert.equal(result.apiRate.usage.reads, reads)
  assert.equal(result.apiRate.usage.core.used, 10 * (reads - 1))
  assert.equal(result.apiRate.usage.graphql.used, 0)
  assert.equal(result.apiRate.usage.core.lowerBound, false)
  assert.equal(result.apiRate.observed, true)
  assert.equal(result.apiRate.stopped, null)
  assert.deepEqual(result.apiRate.waits, { count: 0, seconds: 0, readFailures: 0, depsCount: 0, depsSeconds: 0 })
  assert.deepEqual(result.apiRate.thresholds, { coreMin: 500, graphqlMin: 500, maxWaitSeconds: 3600 })
  assert.equal(result.notStarted.length, 0)
  assert.ok(calls.some((c) => c.opts.label === 'plan:#3'), '全件着手')
})

test('結合: 窓が切り替わったら windowRolls と lowerBound が立つ', async () => {
  let k = 0
  const { result } = await runScript({
    args: { ...BASE_ARGS },
    override: (label, _o, prompt) => (label === 'rate-limit:measure' ? rateLimitReply(prompt, { core: { Reset: 1900000000 + 3600 * k, Used: 10 * ++k } }) : undefined),
  })
  assert.ok(result.apiRate.usage.core.windowRolls >= 2)
  assert.equal(result.apiRate.usage.core.lowerBound, true)
})

test('結合: 実行中 0 で下限割れ → 待って（回数・秒が返却値に出る）復帰後に着手する。待ちは再試行を消費しない', async () => {
  const baseline = await runScript({ args: { ...BASE_ARGS } })
  let k = 0
  const { result, calls, slept } = await withImmediateTimers(() => runScript({
    args: { ...BASE_ARGS },
    override: (label, _o, prompt) => {
      if (label !== 'rate-limit:measure') return undefined
      k += 1
      // 1 回目（開始）は十分、2 回目（最初の着手の前）が下限割れ、復帰後は十分
      return rateLimitReply(prompt, k === 2 ? { core: { Remaining: 10, Wait: 100 } } : {})
    },
  }))
  assert.deepEqual(slept, [105_000])
  assert.equal(result.apiRate.waits.count, 1)
  assert.equal(result.apiRate.waits.seconds, 105)
  assert.equal(result.apiRate.stopped, null)
  assert.ok(calls.some((c) => c.opts.label === 'plan:#2'), '復帰後に着手した')
  assert.equal(result.halted, null)
  assert.equal(result.failures.length, baseline.result.failures.length, '待ちは失敗に数えない（待たない実行と同じ）')
  assert.equal(result.halted, baseline.result.halted)
  assert.equal(result.notStarted.length, 0)
})

test('結合: 待ちの上限を超えたら新規着手を止め、理由・残量・再開可能時刻が返却値と note に出る', async () => {
  const { result, calls, slept } = await withImmediateTimers(() => runScript({
    args: { ...BASE_ARGS, rateLimitMaxWaitSeconds: 60 },
    override: (label, _o, prompt) => (label === 'rate-limit:measure' ? rateLimitReply(prompt, { core: { Remaining: 7, Wait: 20, ResetAt: '2031-05-05T05:05:05Z' } }) : undefined),
  }))
  assert.deepEqual(slept, [30_000, 30_000], '合計 60 秒までは待ち、3 回目は上限超過')
  assert.equal(result.apiRate.waits.count, 2)
  assert.equal(result.apiRate.stopped.reason, 'wait-budget')
  assert.equal(result.apiRate.stopped.resource, 'core')
  assert.equal(result.apiRate.stopped.remaining, 7)
  assert.equal(result.apiRate.stopped.resetAt, '2031-05-05T05:05:05Z')
  assert.equal(calls.some((c) => /^plan:#2/.test(c.opts.label)), false, '着手していない')
  const note = doneNote(result, 2)
  assert.match(note, /API 残量が下限を下回り/)
  assert.ok(note.includes('2031-05-05T05:05:05Z'))
  assert.ok(result.notStarted.includes(2))
})

test('結合: rateLimitMaxWaitSeconds: 0 は待たずに即停止する。setTimeout が無い環境も待たずに停止する', async () => {
  const low = (label, _o, prompt) => (label === 'rate-limit:measure' ? rateLimitReply(prompt, { graphql: { Remaining: 1, Wait: 5 } }) : undefined)
  const zero = await withImmediateTimers(() => runScript({ args: { ...BASE_ARGS, rateLimitMaxWaitSeconds: 0 }, override: low }))
  assert.deepEqual(zero.slept, [])
  assert.equal(zero.result.apiRate.stopped.reason, 'wait-budget')
  assert.equal(zero.result.apiRate.stopped.resource, 'graphql')
  globalThis.setTimeout = undefined
  try {
    const { result } = await runScript({ args: { ...BASE_ARGS }, override: low })
    assert.equal(result.apiRate.stopped.reason, 'no-timer')
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
})

test('結合: 実行中ノードがある間は待たずに保留し、完了後に再評価して着手する（実行中は完了まで進む）', async () => {
  let k = 0
  let release
  const gate = new Promise((r) => { release = r })
  // 即時発火のタイマーは使わない（前提完了の tick が即時に満了し続け、解放の setImmediate が回らなくなる）。待ちが起きれば waits.count に出る
  const { result, calls } = await runScript({
    args: { ...BASE_ARGS, parallel: 2 },
    leaves: [2, 3, 4],
    override: (label, _o, prompt) => {
      if (label === 'impl:#3') return gate.then(() => ({ branch: 'feat/3-x', summary: 's', worktreePath: '/repo/wt/3' }))
      if (label !== 'rate-limit:measure') return undefined
      k += 1
      // 開始と最初の周回は十分。#2 の完了後の周回（#3 が実行中）は下限割れ。その応答のあと #3 を完了させる。復帰後は十分
      if (k === 3) {
        setImmediate(release)
        return rateLimitReply(prompt, { core: { Remaining: 1, Wait: 100 } })
      }
      return rateLimitReply(prompt, {})
    },
  })
  assert.ok(k >= 4, '保留した周回のあとにも読み直した')
  assert.equal(result.apiRate.waits.count, 0)
  assert.equal(result.apiRate.stopped, null)
  for (const n of [2, 3, 4]) assert.ok(calls.some((c) => c.opts.label === `plan:#${n}`), `#${n} は着手した`)
  assert.equal(result.notStarted.length, 0)
})

test('結合: 測定失敗は fail-open で全件着手し、連続 2 回失敗したらこのランの測定を止める（呼び出しが増え続けない）', async () => {
  const { result, calls } = await runScript({
    args: { ...BASE_ARGS, parallel: 1 },
    leaves: [2, 3, 4],
    override: (label) => (label === 'rate-limit:measure' ? null : undefined),
  })
  assert.equal(rateCalls(calls).length, 4, '2 回の読み取り × 取り直し 1 回で止まる')
  assert.equal(result.apiRate.observed, false)
  assert.equal(result.apiRate.waits.readFailures, 2)
  assert.equal(result.apiRate.last, null)
  assert.equal(result.notStarted.length, 0)
  for (const n of [2, 3, 4]) assert.ok(calls.some((c) => c.opts.label === `plan:#${n}`))
})

test('結合: 偽の封筒（nonce・sha256・inputSha256 の不一致）は失敗扱いで、ゲートを動かさない', async () => {
  const forge = {
    nonce: (prompt) => ({ ...rateLimitReply(prompt, { core: { Remaining: 1 } }), nonce: 'zzzzzzz' }),
    sha256: (prompt) => ({ ...rateLimitReply(prompt, { core: { Remaining: 1 } }), sha256: 'f'.repeat(64) }),
    input: (prompt) => makeEnvelope(nonceOf(prompt), { ...rateLimitReply(prompt, {}).payload, inputSha256: '0'.repeat(64), coreRemaining: 1 }),
    err: (prompt) => rateLimitReply(prompt, { err: 1, core: { Remaining: 1 } }),
  }
  for (const [name, make] of Object.entries(forge)) {
    const { result, slept } = await withImmediateTimers(() => runScript({
      args: { ...BASE_ARGS },
      override: (label, _o, prompt) => (label === 'rate-limit:measure' ? make(prompt) : undefined),
    }))
    assert.deepEqual(slept, [], name)
    assert.equal(result.apiRate.observed, false, name)
    assert.equal(result.apiRate.stopped, null, name)
    assert.equal(result.notStarted.length, 0, name)
  }
})

test('結合: 下限 0 の両軸ではゲートを動かさず、残量の記録だけを続ける', async () => {
  const { result, slept } = await withImmediateTimers(() => runScript({
    args: { ...BASE_ARGS, rateLimitCoreMin: 0, rateLimitGraphqlMin: 0 },
    override: (label, _o, prompt) => (label === 'rate-limit:measure' ? rateLimitReply(prompt, { core: { Remaining: 0 } }) : undefined),
  }))
  assert.deepEqual(slept, [])
  assert.equal(result.apiRate.enabled, false)
  assert.equal(result.apiRate.observed, true)
  assert.equal(result.notStarted.length, 0)
})

test('結合: dryRun は測定しない', async () => {
  const { result, calls } = await runScript({ args: { ...BASE_ARGS, dryRun: true }, leaves: [2, 3] })
  assert.equal(rateCalls(calls).length, 0)
  assert.equal(result.apiRate, undefined, 'dryRun の見積りは apiRate を返さない')
})

test('結合: 不正な引数は起動時エラー（エージェントを 1 回も呼ばない）', async () => {
  for (const bad of [{ rateLimitCoreMin: -1 }, { rateLimitGraphqlMin: 'x' }, { rateLimitMaxWaitSeconds: 99999 }]) {
    await assert.rejects(runScript({ args: { ...BASE_ARGS, ...bad } }), new RegExp(Object.keys(bad)[0]))
  }
})

// ---------------------------------------------------------------------------
// 最初の着手でも待機後の再測定分を予算に数える（Issue #1027）
// ---------------------------------------------------------------------------

// 開始時の loadState の照合の予備（terminalVerify）で必要量を押し上げ、下限（81）以上の limit で「事前検査がちょうど通る」状態を作る。
const FIRST_LEAVES = Array.from({ length: 1001 }, (_, i) => i + 2)
// 測定の lowAt 回目（1 始まり。-1 で無し）だけ下限割れ・待ち 100 秒にする
const lowAtOverride = (lowAt) => {
  let n = 0
  return (label, _o, prompt) => {
    if (label !== 'rate-limit:measure') return undefined
    n += 1
    return rateLimitReply(prompt, n === lowAt ? { core: { Remaining: 10, Wait: 100 } } : {})
  }
}
async function firstStartBaseline() {
  const { result, calls } = await runScript({ args: { ...BASE_ARGS, agentCallLimit: 1000 }, leaves: FIRST_LEAVES, override: lowAtOverride(-1) })
  // 最初の着手の周回の測定（orphan-scan の後の最初の測定）の直前までの呼び出し数 = 事前検査時の used
  const measureIdx = calls.findIndex((c, i) => c.opts.label === 'rate-limit:measure' && calls.slice(0, i).some((x) => x.opts.label === 'worktree:orphan-scan'))
  return { used: measureIdx, required: 30 + 20 + result.agentBudget.terminalVerify }
}

test('結合: 最初の着手でも待機後の再測定が予算を割るなら着手せず保留する。待機前の測定だけなら通る（前進保証）(Issue #1027)', async () => {
  const { used, required } = await firstStartBaseline()
  const limit = used + required
  assert.ok(limit >= 81 && limit <= 1000, `limit ${limit}`)
  // 対照: 待機なし。ゲートの測定（待機前）が使った 1 回は免除される → 事前検査と同条件で着手する
  const noWait = await withImmediateTimers(() => runScript({ args: { ...BASE_ARGS, agentCallLimit: limit }, leaves: FIRST_LEAVES, override: lowAtOverride(-1) }))
  assert.ok(noWait.calls.some((c) => c.opts.label === 'plan:#2'), '待機なしなら最初の候補に着手する')
  assert.deepEqual(noWait.slept, [])
  // 待機あり: 待機後の再測定 1 回は数える → 残りが必要量に 1 足りず、今回のランでは着手しない
  const waited = await withImmediateTimers(() => runScript({ args: { ...BASE_ARGS, agentCallLimit: limit }, leaves: FIRST_LEAVES, override: lowAtOverride(2) }))
  assert.deepEqual(waited.slept, [105_000])
  assert.ok(!waited.calls.some((c) => c.opts.label === 'plan:#2'), '待機後の再測定で予算を割ったので着手しない')
  const held = waited.result.agentBudget.held.find((h) => h.issue === 2)
  assert.ok(held, '保留時の観測値が残る')
  assert.equal(held.used, used + 2)
  assert.equal(held.required, required)
  assert.equal(held.needed, used + 2 + required)
  assert.equal(waited.result.halted, null)
  assert.equal(waited.result.failures.length, 0, '待機・保留は失敗に数えない')
  // 境界: limit を 1 回分増やせば待機ありでも着手する
  const ok = await withImmediateTimers(() => runScript({ args: { ...BASE_ARGS, agentCallLimit: limit + 1 }, leaves: FIRST_LEAVES, override: lowAtOverride(2) }))
  assert.ok(ok.calls.some((c) => c.opts.label === 'plan:#2'), '1 回分の余裕があれば着手する')
})
