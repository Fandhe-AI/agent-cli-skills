// base 側の失敗のゲート（observe-pr.sh --mode failed-checks とホストの判定）の回帰テスト。
//
// 背景: 依存に新しい advisory が出て、base で落ちるチェックが全 PR の同じチェックを落とした。fix は依存を更新できない（承認が要る）のに
// PR ごとに fix を回し、回数の上限まで使い切って blocked にした。新規着手も止まらなかった。
// 検証する契約:
//   - lib の checks_failed_names: checks_classify と同じ分類・重複排除で不合格の名前を集め、安全な形の名前だけを重複なし・昇順・20 件まで出す
//   - observe-pr.sh --mode failed-checks: 偽 gh で実行し、封筒に headSha・failed・unsafe・names を入れる。取得失敗は err:1（0 件に畳まない）。--wait は取らない
//   - classifyFailedChecks: 照合を通った封筒だけを ok にする。形の違う名前・件数の矛盾は skip
//   - noteFailedChecks: 同じ名前が BASE_RED_MIN_PRS 件以上の PR で落ちたら返す
//   - 結合: 2 件目の PR で同じチェックが落ちたら fix を起動せず blocked（base-red。fixCount を使わない）。新規着手を控え、未着手の note に理由が出る。
//     monitor の申告が無ければ観測しない。baseRedGate は既定 false の opt-in で、未指定・false なら観測も集計も新規着手の控えも保存済みの読み戻しもしない。無関係な PR の通過では他の PR の記録も控えも消さず、
//     控えの対象のチェックで落ちていた PR が通ったときだけ控えを解く。前のランで止めた同じ PR が同じチェックで落ち続けていれば 1 件でも停止を維持する。
//     monitor の failedChecks は件数・長さの上限で schema を落とさない
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, expectedSha256, inputSha256, makeEnvelope, nonceOf, toolExists } from './lib/signed-output.mjs'
import { createObserveStubPages as createObserveStub } from './lib/gh-observe-stub.mjs'
import { BASE_ARGS, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'
import { savedStateOverride } from './lib/saved-state.mjs'

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts')
const SCRIPT = join(SCRIPTS, 'observe-pr.sh')
const LIB = join(SCRIPTS, 'lib', 'observe-checks-lib.sh')
const jq = toolExists('jq')
const HEAD = 'a1'.repeat(20)

const m = await importDefinitions(['classifyFailedChecks', 'noteFailedChecks', 'forgetFailedChecks', 'seedFailedChecks', 'carriedBaseRedChecks', 'baseRedHoldAfterPass', 'MERGE_SCHEMA', 'baseRedBlockedReason', 'BASE_RED_MIN_PRS', 'observeInputText', 'observeCommand', 'stopNote'], 'base-red-gate')

const cr = (id, name, status, conclusion = null, app = 1) => ({ id, name, status, conclusion, app: { id: app } })
const st = (id, context, state) => ({ id, context, state })

for (const bash of availableBashes()) {
  const t = (name, fn) => test(`[${bash}] ${name}`, { skip: !jq }, fn)
  const names = (runs, sts) => {
    const r = spawnSync(bash, ['-c', '. "$1" || exit 9; checks_failed_names "$2" "$3"', 'x', LIB, JSON.stringify(runs), JSON.stringify(sts)], { encoding: 'utf8' })
    return r.status === 0 ? JSON.parse(r.stdout) : { rc: r.status }
  }

  t('checks_failed_names: app.id が null の同名の check-run は畳まず、新しい success が古い failure を消さない', () => {
    const nul = (id, name, conclusion) => ({ id, name, app: { id: null }, status: 'completed', conclusion })
    assert.deepEqual(names([nul(1, 'build', 'failure'), nul(2, 'build', 'success')], []), { failed: 1, names: ['build'], unsafe: 0 })
    // app.id が数値なら従来どおり id 最大の 1 件に畳む
    assert.deepEqual(names([cr(1, 'build', 'completed', 'failure'), cr(2, 'build', 'completed', 'success')], []), { failed: 0, names: [], unsafe: 0 })
  })

  t('checks_failed_names: 不合格だけを集め、重複は最新の 1 件で数える。安全でない名前は unsafe に数える', () => {
    assert.deepEqual(names([
      cr(1, 'audit deps', 'completed', 'failure'),
      cr(2, 'lint', 'completed', 'failure'), cr(3, 'lint', 'completed', 'success'),
      cr(4, 'test', 'in_progress', 'failure'),
      cr(5, 'neutral', 'completed', 'neutral'),
      cr(6, '日本語のチェック', 'completed', 'timed_out'),
      cr(7, 'a'.repeat(101), 'completed', 'failure'),
      cr(8, 'Rust CI / clippy (ubuntu) [x]', 'completed', 'cancelled'),
      cr(9, 'audit deps', 'completed', 'failure', 2),
    ], [st(1, 'ci/legacy', 'error'), st(2, 'ci/ok', 'success'), st(3, 'ci/wait', 'pending'), st(4, 'ci/legacy', 'failure')]), {
      failed: 6,
      names: ['Rust CI / clippy (ubuntu) [x]', 'audit deps', 'ci/legacy'],
      unsafe: 2,
    })
    assert.deepEqual(names([], []), { failed: 0, names: [], unsafe: 0 })
    const many = Array.from({ length: 25 }, (_, i) => cr(i + 1, `check-${String(i).padStart(2, '0')}`, 'completed', 'failure'))
    const r = names(many, [])
    assert.equal(r.names.length, 20)
    assert.deepEqual([r.failed, r.unsafe], [25, 5])
    assert.deepEqual(names({ x: 1 }, []), { rc: 1 }, '形の違う入力は何も出さない')
  })

  const exec = (stub, args) => spawnSync(bash, [SCRIPT, '--nonce', 'n1o2n3c4e5', '--mode', 'failed-checks', '--pr', '12', ...args], { encoding: 'utf8', env: stub.env({}) })
  const envelope = (r) => {
    assert.equal(r.status, 0, `exit ${r.status} / ${r.stderr}`)
    const e = JSON.parse(r.stdout)
    assert.equal(e.sha256, expectedSha256('n1o2n3c4e5', e.payload))
    return e.payload
  }
  const runsOut = (rs) => ({ out: JSON.stringify([{ total_count: rs.length, check_runs: rs }]) })
  const stOut = (ss) => ({ out: JSON.stringify({ state: 'pending', statuses: ss }) })

  t('observe-pr.sh --mode failed-checks: 封筒に headSha・failed・unsafe・names を入れる。取得失敗は err:1。--wait は取らない', () => {
    const stub = createObserveStub({ prview: { out: JSON.stringify({ headRefOid: HEAD }) }, 'check-runs': runsOut([cr(1, 'audit deps', 'completed', 'failure'), cr(2, 'ok', 'completed', 'success')]), status: stOut([st(1, 'ci/x', 'error')]) })
    const p = envelope(exec(stub, []))
    assert.deepEqual(p, {
      mode: 'failed-checks', inputSha256: inputSha256(['observe-pr', 'failed-checks', '12', '', '', '', '', '', ''].join('\n')), outcome: 'observed', err: 0,
      headSha: HEAD, failed: 2, unsafe: 0, names: ['audit deps', 'ci/x'],
    })
    const bad = createObserveStub({ prview: { out: JSON.stringify({ headRefOid: HEAD }) }, 'check-runs': { out: '{"message":"x"}', exit: 1 }, status: stOut([]) })
    const q = envelope(exec(bad, []))
    assert.deepEqual([q.err, q.outcome, q.failed, q.names, q.headSha], [1, 'error', 0, [], ''])
    assert.equal(exec(stub, ['--wait', '--attempt', '1']).status, 2)
  })
}

const inputOf = (pr) => ['observe-pr', 'failed-checks', String(pr), '', '', '', '', '', ''].join('\n')
const payloadOf = (over = {}) => ({ mode: 'failed-checks', inputSha256: inputSha256(inputOf(7)), outcome: 'observed', err: 0, headSha: HEAD, failed: 2, unsafe: 0, names: ['audit deps', 'lint'], ...over })
const classify = (payload, nonce = 'k1') => m.classifyFailedChecks(makeEnvelope(nonce, payload), 'k1', inputSha256(inputOf(7)))

test('classifyFailedChecks: 照合を通った封筒だけを ok にする。形・件数の矛盾は skip', () => {
  assert.deepEqual(classify(payloadOf()), { kind: 'ok', names: ['audit deps', 'lint'], failed: 2, headSha: HEAD, reason: '' })
  assert.equal(classify(payloadOf(), 'other').kind, 'skip')
  assert.equal(classify(payloadOf({ err: 1, outcome: 'error' })).reason, 'fetch-error')
  for (const over of [{ names: ['bad;name'] }, { names: ['a', 'a'], failed: 2 }, { failed: 1 }, { unsafe: -1 }, { headSha: '' }, { headSha: 'x'.repeat(40) }, { names: 'lint' },
    { names: Array.from({ length: 21 }, (_, i) => `c${i}`), failed: 30 }]) {
    assert.equal(classify(payloadOf(over)).kind, 'skip', JSON.stringify(over))
  }
})

test('noteFailedChecks: 同じ名前が 2 件以上の PR で落ちたら返す。同じ PR の繰り返しは数えず、PR の分は最新の観測に置き換える', () => {
  assert.equal(m.BASE_RED_MIN_PRS, 2)
  const map = new Map()
  assert.deepEqual(m.noteFailedChecks(map, 1001, ['lint', 'audit deps']), [])
  assert.deepEqual(m.noteFailedChecks(map, 1001, ['audit deps']), [], '同じ PR（lint は直った）')
  assert.deepEqual(m.noteFailedChecks(map, 1002, ['test', 'audit deps', 'lint']), ['audit deps'], '1001 の lint は直ったので数えない')
  m.forgetFailedChecks(map, 1001)
  assert.deepEqual(m.noteFailedChecks(map, 1003, ['audit deps']), ['audit deps'], '1002 と 1003')
  assert.deepEqual(m.noteFailedChecks(map, 1004, ['lint']), ['lint'], '1002 と 1004')
  assert.match(m.baseRedBlockedReason(1002, { checks: ['audit deps'], prs: [1001, 1002] }), /PR #1002 で失敗したチェック（audit deps）は、このランと前のランで合わせて 2 件の PR（#1001, #1002）で落ちている。base 側の失敗とみて、fix を起動せず停止した/)
})

test('baseRedHoldAfterPass: 通った PR の記録だけを外す。控えは、対象のチェックで落ちていた PR が通って落ちている PR が 2 件未満になったときだけ解く', () => {
  const mk = () => new Map([['audit deps', new Set([1002, 1003, 1004])], ['lint', new Set([1002, 1003])], ['test', new Set([1005])]])
  const hold = { checks: ['audit deps', 'lint'], prs: [1002, 1003, 1004] }
  // 無関係な PR（控えの対象のチェックでは落ちていなかった）が通っても、他の PR の記録も控えも残る
  let map = mk()
  assert.deepEqual(m.baseRedHoldAfterPass(hold, map, 1005), hold)
  assert.deepEqual([...map].map(([k, v]) => [k, [...v]]), [['audit deps', [1002, 1003, 1004]], ['lint', [1002, 1003]], ['test', []]], '通った PR の分だけ外れる')
  // 控えの対象で落ちていた PR が通っても、まだ 2 件以上で落ちているチェックが残れば、その分に絞って続ける
  map = mk()
  assert.deepEqual(m.baseRedHoldAfterPass(hold, map, 1002), { checks: ['audit deps'], prs: [1003, 1004] }, 'lint は 1003 だけになり外れる')
  // 2 件未満になったら解く
  map = new Map([['audit deps', new Set([1002, 1003])]])
  assert.equal(m.baseRedHoldAfterPass({ checks: ['audit deps'], prs: [1002, 1003] }, map, 1003), null)
  assert.deepEqual([...map.get('audit deps')], [1002], '他の PR の記録は残る')
  // 控えが無ければそのまま
  assert.equal(m.baseRedHoldAfterPass(null, mk(), 1002), null)
})

test('carriedBaseRedChecks: 前のランで止めたのと同じ PR（blocked・base-red・PR 番号が一致）が同じチェックで落ち続けているときだけ返す', () => {
  const saved = { status: 'blocked', strandedKind: 'base-red', pr: 1002, baseRedChecks: ['audit deps', 'lint', 'bad;name', 5] }
  assert.deepEqual(m.carriedBaseRedChecks(saved, 1002, ['test', 'lint', 'audit deps']), ['audit deps', 'lint'])
  assert.deepEqual(m.carriedBaseRedChecks(saved, 1002, ['test']), [], '保存済みの名前が落ちていなければ止めない')
  assert.deepEqual(m.carriedBaseRedChecks(saved, 1003, ['lint']), [], 'PR が作り直されていれば引き継がない')
  for (const over of [{ status: 'monitoring' }, { strandedKind: 'fix-budget-exhausted' }, { strandedKind: '' }, { baseRedChecks: 'lint' }, { baseRedChecks: undefined }, { pr: '1002' }]) {
    assert.deepEqual(m.carriedBaseRedChecks({ ...saved, ...over }, 1002, ['lint', 'audit deps']), [], JSON.stringify(over))
  }
  assert.deepEqual(m.carriedBaseRedChecks(undefined, 1002, ['lint']), [])
  assert.deepEqual(m.carriedBaseRedChecks({ ...saved, baseRedChecks: ['a', 'b', 'c', 'd', 'e', 'lint'] }, 1002, ['lint']), [], '5 件までしか読まない')
  assert.match(m.baseRedBlockedReason(1002, { checks: ['audit deps'], prs: [1002] }), /前のランで base 側の失敗とみて止めたチェックで、今回も落ちている。.*fix を起動せず停止した/)
})

test('MERGE_SCHEMA.failedChecks: 起動の合図にすぎないので件数・長さの上限を置かない（大きな CI マトリクスで schema 検証が落ち、monitor の結果ごと失われない）', () => {
  const p = m.MERGE_SCHEMA.properties.failedChecks
  assert.equal(p.type, 'array')
  assert.deepEqual(p.items, { type: 'string' })
  assert.equal(p.maxItems, undefined)
})

test('observeInputText / observeCommand: failed-checks は追加の行を持たない', () => {
  assert.equal(m.observeInputText({ mode: 'failed-checks', pr: 7 }), inputOf(7))
  assert.match(m.observeCommand('k1', { mode: 'failed-checks', pr: 7 }), /observe-pr\.sh --nonce k1 --mode failed-checks --pr 7$/)
})

test('stopNote: base 側の失敗の控えは実装の新規着手にだけ理由として出る', () => {
  const b = { limit: 1000, starts: 0 }
  const red = { checks: ['audit deps'], prs: [1, 2] }
  assert.match(m.stopNote({ resume: false, kind: 'implement', baseRed: red }, b), /base 側の失敗とみたチェック（audit deps）があるため新規着手を控えた/)
  assert.doesNotMatch(m.stopNote({ resume: true, kind: 'implement', baseRed: red }, b), /base 側の失敗/)
  assert.doesNotMatch(m.stopNote({ resume: false, kind: 'verify-close', baseRed: red }, b), /base 側の失敗/)
})

test('駆動部: ゲートは対象外ゲート・fixCount の上限判定より前で、fix 起動の前に 1 か所。新規着手の控えは実装だけ', () => {
  assert.equal(driverPart.split('__BASE_RED_GATE__').length, 2)
  const gate = driverPart.indexOf('__BASE_RED_GATE__')
  assert.ok(driverPart.indexOf('__OUT_OF_SCOPE_ONLY_GATE__') > gate)
  assert.ok(driverPart.indexOf('label: `fix:#${item.number}`', gate) > gate)
  assert.equal(driverPart.split('observeFailedChecks(').length, 2)
  assert.match(driverPart, /if \(baseRedHold && item\.kind === 'implement'\) continue/)
})

// ---- 結合 ----
const failingMonitor = (over = {}) => ({ state: 'needs-fix', summary: 'audit deps が落ちた', failedChecks: ['audit deps'], ...over })
const failedChecksReply = (prompt, names) => {
  const pr = /--pr (\d+)/.exec(prompt)[1]
  return makeEnvelope(nonceOf(prompt), { mode: 'failed-checks', inputSha256: inputSha256(['observe-pr', 'failed-checks', pr, '', '', '', '', '', ''].join('\n')), outcome: 'observed', err: 0, headSha: HEAD, failed: names.length, unsafe: 0, names })
}
// ゲートは既定 false の opt-in なので、ゲートを前提にするテストは baseRedGate: true を明示する。omitGate: true は引数の未指定（既定）を試す
const gateArgs = (args, omitGate) => {
  const a = { ...BASE_ARGS, baseRedGate: true, ...args }
  if (omitGate) delete a.baseRedGate
  return a
}
async function runTree({ args = {}, leaves = [2, 3, 4], parallel = 2, monitor, names = () => ['audit deps'], omitGate = false }) {
  const observed = []
  const fixes = {}
  const monitorCalls = {}
  const out = await runScript({
    args: { ...gateArgs(args, omitGate), parallel },
    leaves,
    override: (label, opts, prompt) => {
      const n = Number(/#(\d+)/.exec(label)?.[1])
      if (label.startsWith('merge:failed-checks:#')) {
        observed.push(n)
        return failedChecksReply(prompt, names(n))
      }
      if (label.startsWith('merge:#')) {
        monitorCalls[n] = (monitorCalls[n] ?? 0) + 1
        return monitor(n, monitorCalls[n])
      }
      if (label.startsWith('fix:#')) {
        fixes[n] = (fixes[n] ?? 0) + 1
        return { pushed: true, summary: 'fix', worktreePath: `/repo/wt/f${n}-${fixes[n]}` }
      }
      return undefined
    },
  })
  return { ...out, observed, fixes }
}
const entry = (result, issue) => result.done.find((d) => d.issue === issue)

test('結合: 2 件目の PR で同じチェックが落ちたら fix を起動せず blocked（base-red）。新規着手を控え、未着手の note に理由が出る', async () => {
  const { result, observed, fixes } = await runTree({ parallel: 2, monitor: (n, k) => (k <= 3 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }) })
  const red = [2, 3].map((n) => entry(result, n))
  assert.ok(red.every((e) => e.status === 'blocked' && e.strandedKind === 'base-red'), JSON.stringify(red))
  assert.ok((fixes[2] ?? 0) + (fixes[3] ?? 0) <= 1, `fix は最初の 1 件の 1 回まで（${JSON.stringify(fixes)}）`)
  assert.ok(observed.length >= 2)
  const four = entry(result, 4)
  assert.equal(four.status, 'not-started')
  assert.match(four.note, /base 側の失敗とみたチェック（audit deps）があるため新規着手を控えた/)
  assert.deepEqual(result.baseRed, { checks: ['audit deps'], prs: [1002, 1003], active: true })
  for (const n of [2, 3]) {
    const s = result.strandedPrs.find((x) => x.issue === n)
    assert.equal(s.kind, 'base-red')
    assert.deepEqual(s.checks, ['audit deps'])
  }
})

test('結合: 別々の名前のチェックが落ちても止めない。monitor の申告が無ければ観測しない', async () => {
  const diff = await runTree({ leaves: [2, 3], monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: [`lint-${n}`] }) : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }), names: (n) => [`lint-${n}`] })
  assert.equal(diff.result.baseRed, null)
  assert.ok(diff.fixes[2] >= 1 && diff.fixes[3] >= 1)
  const silent = await runTree({ leaves: [2, 3], monitor: (n, k) => (k <= 2 ? { state: 'needs-fix', summary: 'x' } : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }) })
  assert.deepEqual(silent.observed, [], '申告が無ければ観測しない')
  assert.equal(silent.result.baseRed, null)
})

test('結合: baseRedGate: false なら観測せず従来どおり fix へ進む。boolean 以外はエラー', async () => {
  const { observed, fixes, result } = await runTree({ args: { baseRedGate: false }, leaves: [2, 3], monitor: (n, k) => (k <= 2 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }) })
  assert.deepEqual(observed, [])
  assert.ok(fixes[2] >= 1 && fixes[3] >= 1)
  assert.equal(result.baseRed, null)
  await assert.rejects(runScript({ args: { ...BASE_ARGS, baseRedGate: 'yes' } }), /args\.baseRedGate は boolean/)
})

test('結合: baseRedGate を指定しない（既定 false）なら、同名のチェックが 2 件の PR で落ちても観測せず fix を起動し、新規着手も控えない', async () => {
  const { observed, fixes, result } = await runTree({ omitGate: true, parallel: 2, monitor: (n, k) => (k <= 3 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }) })
  assert.deepEqual(observed, [], 'failed-checks の観測を起動しない')
  assert.ok(fixes[2] >= 1 && fixes[3] >= 1, `fix を従来どおり起動する（${JSON.stringify(fixes)}）`)
  assert.equal(result.baseRed, null)
  assert.ok(result.done.every((e) => e.strandedKind !== 'base-red'), JSON.stringify(result.done))
  const four = entry(result, 4)
  assert.doesNotMatch(four.note ?? '', /base 側の失敗/, '新規着手を控えない（未着手でも理由は base 側の失敗ではない）')
  assert.notEqual(four.status, 'not-started', JSON.stringify(four))
})

test('結合: 既定 false では、前のランの base-red の保存値を読み戻さず、控えも引き継ぎもかからない。ゲートを明示した対照は止まる', async () => {
  const off = await runResume({ omitGate: true, saved: savedRed([2, 3]), leaves: [2, 3] })
  assert.deepEqual(off.observed, [], '観測しない')
  assert.ok(off.fixes[2] >= 1 && off.fixes[3] >= 1, `読み戻しがなければ fix へ進む（${JSON.stringify(off.fixes)}）`)
  assert.equal(off.result.baseRed, null)
  const single = await runResume({ omitGate: true, saved: savedRed([2]), leaves: [2] })
  assert.deepEqual(single.observed, [])
  assert.ok(single.fixes[2] >= 1, '同じ PR が同じチェックで落ち続けていても、ゲートが無効なら維持しない')
  const on = await runResume({ saved: savedRed([2, 3]), leaves: [2, 3] })
  assert.deepEqual(on.fixes, {}, '対照: baseRedGate: true なら fix を呼ばずに止まる')
})

test('駆動部: ゲートの本体・保存値の読み戻しは baseRedGateEnabled の下にあり、既定は false', () => {
  assert.match(driverPart, /if \(baseRedGateEnabled\) seedFailedChecks\(/)
  assert.match(driverPart, /if \(baseRedGateEnabled && lastState === 'needs-fix' && finding === m/)
})

// 同じ名前のチェックが落ちた 2 件目の PR の観測まで、前の PR の分の処理を先に流し切る（agent の応答は微小タスクだけなので setImmediate で流れ切る）
const settle = () => new Promise((r) => setImmediate(r))

test('結合: 控えの後に、控えの対象のチェックで落ちていなかった PR（無関係な PR）が ready になっても控えを解除しない', async () => {
  // #2・#3 は 1 回目の監視で同じチェックが落ちる（base-red）。#4 は 1 回目に指摘だけの needs-fix で fix を経て、2 回目の監視で ready。#4 はそのチェックでは落ちていない（パスフィルタで走らない等）
  const { result, logs } = await runTree({
    parallel: 3,
    leaves: [2, 3, 4],
    monitor: (n, k) => (n === 4 ? (k === 1 ? { state: 'needs-fix', summary: '指摘' } : { state: 'ready', summary: 'ok', headSha: HEAD }) : k === 1 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }),
  })
  assert.deepEqual(result.baseRed, { checks: ['audit deps'], prs: [1002, 1003], active: true })
  assert.ok(!logs.some((l) => /控えを解除する/.test(l)))
})

test('結合: 控えの対象のチェックで落ちていた PR が、そのチェックを含めて通ったら、落ちている PR が 2 件未満になる限り控えを解除する', async () => {
  // #2 が落ちる → fix。#3 が落ちる → 2 件目で base-red（控え）。#2 の fix の後の監視が ready（#2 は #3 の観測が済んだ後に返す）→ 落ちているのは #3 だけになり解除（解除後に別の PR が着手して同じチェックで落ちれば、再び控える）
  const { result, logs } = await runTree({
    parallel: 2,
    leaves: [2, 3],
    monitor: async (n, k) => {
      if (n === 2 && k === 2) {
        await settle()
        return { state: 'ready', summary: 'ok', headSha: HEAD }
      }
      return k === 1 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }
    },
  })
  assert.deepEqual(result.baseRed, { checks: ['audit deps'], prs: [1002, 1003], active: false })
  assert.ok(logs.some((l) => /base 側の失敗とみたチェック（audit deps）の控えを解除する（落ちていた PR #1002 の CI が通り/.test(l)))
})

test('結合: 無関係な PR が通っても、他の PR の失敗の記録は消えない（後の PR の同じチェックの失敗で base 側の失敗と判定される）', async () => {
  // #2 が落ちる（1 件目・fix）。#4 は同時に ready（無関係）。#3 は #4 が処理された後に同じチェックで落ちる → #2 の記録が残っているので 2 件目で base-red
  const { result, fixes } = await runTree({
    parallel: 3,
    leaves: [2, 3, 4],
    monitor: async (n, k) => {
      if (n === 4) return { state: 'ready', summary: 'ok', headSha: HEAD }
      if (n === 3 && k === 1) {
        await settle()
        return failingMonitor()
      }
      return k === 1 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }
    },
  })
  assert.equal(fixes[3], undefined, '#3 は fix を起動せず base-red')
  assert.equal(entry(result, 3).strandedKind, 'base-red')
  assert.deepEqual(result.baseRed.prs, [1002, 1003])
})

test('結合: monitor が大きな CI マトリクスの失敗名を 20 件を超えて申告しても、ゲートは起動する（件数は合図にすぎない）', async () => {
  const many = Array.from({ length: 40 }, (_, i) => `matrix-${i}-${'x'.repeat(120)}`)
  const { result, observed } = await runTree({ leaves: [2, 3], parallel: 2, monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: many }) : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }) })
  assert.ok(observed.length >= 2)
  assert.equal(entry(result, 3).strandedKind, 'base-red')
})

test('結合: 先に落ちた PR が直った（ready）後に、別の PR が同じ名前のチェックを落としても base 側の失敗とみない', async () => {
  // 直列: #2 が落ちる → fix → ready。続いて #3 が同じ名前で落ちる → fix が呼ばれる
  const { result, fixes } = await runTree({
    parallel: 1,
    leaves: [2, 3],
    monitor: (n, k) => (n === 2 ? (k === 1 ? failingMonitor() : { state: 'ready', summary: 'ok', headSha: HEAD }) : k === 1 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }),
  })
  assert.equal(fixes[3], 1, '#3 は fix へ進む')
  assert.equal(result.baseRed, null)
  assert.notEqual(entry(result, 3).strandedKind, 'base-red')
})

test('結合: CI が通ったうえで未解決スレッドだけが残る PR（unresolved-comments）も集計から外す。後の PR の自前の失敗を base 側の失敗とみない', async () => {
  // 直列: #2 が落ちる → fix → CI が通ったがスレッドが未解決（unresolved-comments）→ fix → 打ち切り。続いて #3 が同じ名前で落ちる → fix が呼ばれる
  const thread = { threadId: 'T1', text: '指摘', url: 'https://github.com/o/r/pull/1002#discussion_r1' }
  const { result, fixes } = await runTree({
    parallel: 1,
    leaves: [2, 3],
    monitor: (n, k) => (n === 2 ? (k === 1 ? failingMonitor() : k === 2 ? { state: 'unresolved-comments', summary: '未解決', unresolvedComments: [thread] } : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' })
      : k === 1 ? failingMonitor() : { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }),
  })
  assert.equal(fixes[2], 2, '#2 は失敗の fix とスレッドの fix')
  assert.equal(fixes[3], 1, '#3 は fix へ進む（#2 の古い失敗を数えない）')
  assert.equal(result.baseRed, null)
  assert.notEqual(entry(result, 3).strandedKind, 'base-red')
})

test('seedFailedChecks: 開いている issue の blocked・base-red の記録だけを読み戻す。安全でない名前・型の崩れ・他の分類は読まない', () => {
  const saved = {
    2: { status: 'blocked', strandedKind: 'base-red', pr: 1002, baseRedChecks: ['audit deps', 'bad;name', 5, 'lint'] },
    3: { status: 'blocked', strandedKind: 'fix-budget-exhausted', pr: 1003, baseRedChecks: ['audit deps'] },
    4: { status: 'monitoring', strandedKind: 'base-red', pr: 1004, baseRedChecks: ['audit deps'] },
    5: { status: 'blocked', strandedKind: 'base-red', pr: 0, baseRedChecks: ['audit deps'] },
    6: { status: 'blocked', strandedKind: 'base-red', pr: 1006, baseRedChecks: 'audit deps' },
    7: { status: 'blocked', strandedKind: 'base-red', pr: 1007, baseRedChecks: ['audit deps'] },
    8: { status: 'blocked', strandedKind: 'base-red', pr: 1008 },
  }
  const map = new Map()
  m.seedFailedChecks(map, saved, [2, 3, 4, 5, 6, 8, 9])
  assert.deepEqual([...map].map(([k, v]) => [k, [...v]]).sort(), [['audit deps', [1002]], ['lint', [1002]]], '7 は閉じた issue（openIssues に無い）')
  assert.deepEqual(m.noteFailedChecks(map, 1003, ['audit deps']), ['audit deps'], '読み戻した 1002 と合わせて 2 件')
  m.seedFailedChecks(map, undefined, [2])
})

// 保存済みの base-red の PR（前のランで止めた分）を引き継ぐ。blocked は次のランで monitoring から再開し、fixCount は残る
const redSaved = (extra = {}) => ({ type: 'implement', status: 'blocked', pr: 0, branch: 'feat/0-x', fixCount: 0, strandedKind: 'base-red', baseRedChecks: ['audit deps'], ...extra })
const savedRed = (issues) => Object.fromEntries(issues.map((n) => [n, redSaved({ pr: 1000 + n, branch: `feat/${n}-x` })]))
async function runResume({ saved, leaves, observedNames = ['audit deps'], omitGate = false }) {
  const observed = []
  const fixes = {}
  const monitorCalls = {}
  const override = savedStateOverride(saved)
  const out = await runScript({
    args: { ...gateArgs({}, omitGate), parallel: 1 },
    leaves,
    override: (label, opts, prompt) => {
      const s = override(label, prompt)
      if (s !== undefined) return s
      const n = Number(/#(\d+)/.exec(label)?.[1])
      if (label.startsWith('merge:failed-checks:#')) {
        observed.push(n)
        return failedChecksReply(prompt, observedNames)
      }
      if (label.startsWith('merge:#')) {
        monitorCalls[n] = (monitorCalls[n] ?? 0) + 1
        return failingMonitor()
      }
      if (label.startsWith('fix:#')) {
        fixes[n] = (fixes[n] ?? 0) + 1
        return { pushed: true, summary: 'fix', worktreePath: `/repo/wt/f${n}-${fixes[n]}` }
      }
      return undefined
    },
  })
  return { ...out, observed, fixes }
}

test('結合: 前のランで base-red として止めた PR が別にあれば、再開した PR は 1 件目の観測でも fix を呼ばずに blocked（base-red）のまま止まる', async () => {
  const { result, fixes, observed, calls } = await runResume({ saved: savedRed([2, 3]), leaves: [2, 3] })
  assert.deepEqual(fixes, {}, 'fix を 1 回も呼ばない（fixCount を使わず failed にならない）')
  assert.deepEqual(observed, [2, 3])
  for (const n of [2, 3]) {
    const e = entry(result, n)
    assert.equal(e.status, 'blocked', JSON.stringify(e))
    assert.equal(e.strandedKind, 'base-red')
  }
  assert.ok(calls.some((c) => c.opts.label === 'state:update:#2' && c.prompt.includes('"strandedKind":"base-red"') && c.prompt.includes('"baseRedChecks":["audit deps"]')), '止めた PR のチェック名を状態ファイルへ書く')
})

test('結合: 前のランで止めた別の PR（保存済みの base-red）の分を読み戻し、新しく着手した PR の 1 件目の観測で fix を呼ばずに止める', async () => {
  const { result, fixes } = await runResume({ saved: { 3: redSaved({ pr: 1003, branch: 'feat/3-x' }) }, leaves: [2, 3] })
  assert.equal(fixes[2], undefined, '#2 は読み戻した #3 と合わせて 2 件になり fix を呼ばない')
  assert.equal(entry(result, 2).strandedKind, 'base-red')
})

test('結合: 前のランで止めた PR が 1 件だけでも、再開した同じ PR が同じチェックで落ち続けていれば、fix を呼ばずに blocked（base-red）を維持する', async () => {
  // 先頭の PR が修正上限で止まり 2 件目だけが base-red になった実行の再実行（保存済みの停止は 1 件）に当たる
  const { result, fixes, observed } = await runResume({ saved: savedRed([2]), leaves: [2] })
  assert.deepEqual(fixes, {}, 'fix を呼ばない')
  assert.deepEqual(observed, [2])
  const e = entry(result, 2)
  assert.deepEqual([e.status, e.strandedKind], ['blocked', 'base-red'])
  assert.match(e.note, /前のランで base 側の失敗とみて止めたチェックで、今回も落ちている/)
  assert.deepEqual(result.baseRed, { checks: ['audit deps'], prs: [1002], active: true })
})

test('結合: 保存済みのチェックが今回落ちていなければ、1 件だけの引き継ぎでは止めず従来どおり fix へ進む（止める向きにだけ働く）', async () => {
  const { fixes } = await runResume({ saved: savedRed([2]), leaves: [2], observedNames: ['lint'] })
  assert.ok(fixes[2] >= 1)
})

test('結合: 保存済みの分類が base-red でない PR は引き継がない', async () => {
  const other = (n) => redSaved({ pr: 1000 + n, branch: `feat/${n}-x`, strandedKind: 'fix-budget-exhausted' })
  const own = await runResume({ saved: { 2: other(2) }, leaves: [2] })
  assert.ok(own.fixes[2] >= 1, '同じ PR でも分類が base-red でなければ維持しない')
  const peer = await runResume({ saved: { 3: other(3) }, leaves: [2, 3] })
  assert.ok(peer.fixes[2] >= 1, '#3 は base-red として数えない')
})
