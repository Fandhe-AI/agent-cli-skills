// merged 確定時に、そのイシューの review・pr-create の worktree を照合つきで削除する配線の回帰テスト（Issue #1246）。
//
// 契約: 対象は本ランの台帳に記録した本イシューの review / security-review / pr-create のパスだけ。--head には merge-gate の封筒と独立観測で
// 裏付けたマージ済み head だけを渡し（checks 封筒の head は使わない）、エージェントの自己申告の sha・ほかのイシューの状態に記録されたパスは渡さない。削除を確認できた分だけ台帳の
// 件数・バイトから差し引き（追記専用のまま removed の印）、保持・失敗はイシューの状態を変えず台帳に残す。
//
// 二層: 1. 定義部の純粋関数・台帳  2. 実装スクリプト全体（stub agent）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, importDefinitions, runScript } from './lib/stub-run.mjs'
import { inputSha256, makeEnvelope, nonceOf } from './lib/signed-output.mjs'
import { savedStateOverride } from './lib/saved-state.mjs'

globalThis.args = { parent: 1, skillDir: '/opt/skills/implement-issue-tree' }

const names = ['canonWorktreePath', 'pickEphemeralHead', 'selectEphemeralRemovalTargets', 'liveLedgerCount', 'countRemovedSince', 'markEphemeralRemoved', 'noteStateWorktree', 'otherIssuesWorktreePaths', 'stateWorktreeByIssue', 'projectResidualBytes', 'worktreeRemoveRest', 'ephemeralWorktrees', 'confirmedRemovedPaths', 'sweepEligiblePaths']
async function fresh(tag) {
  globalThis.agent = async (_p, opts) => (opts.label === 'nonce:seed' ? { seedHex: '0'.repeat(64) } : null)
  globalThis.log = () => {}
  return importDefinitions(names, tag)
}

const H1 = '1'.repeat(40)
const H2 = '2'.repeat(40)
const HF = 'f'.repeat(40)

// ---- 1. 純粋関数 ----

test('pickEphemeralHead: merge-gate と独立観測で裏付けた head だけを使う。checks 封筒の head は渡されても使わない', async () => {
  const f = await fresh('eph-pick')
  assert.equal(f.pickEphemeralHead({ firstVerifiedHead: H1, mergeGateHead: H2 }), H2)
  assert.equal(f.pickEphemeralHead({ firstVerifiedHead: H1, mergeGateHead: '' }), '', 'checks 封筒の head だけでは削除しない')
  assert.equal(f.pickEphemeralHead({ mergeGateHead: H2 }), H2)
  assert.equal(f.pickEphemeralHead({}), '')
  for (const bad of ['A'.repeat(40), 'abc', '1'.repeat(39), '1'.repeat(41), 'g'.repeat(40), null, 5]) {
    assert.equal(f.pickEphemeralHead({ mergeGateHead: bad }), '', String(bad))
  }
})

const L = (issue, kind, path, extra = {}) => ({ issue, kind, path, ...extra })
const selFull = (f, over = {}) => f.selectEphemeralRemovalTargets({ issue: 2, head: H1, ledger: [], ...over })
const sel = (f, over = {}) => selFull(f, over).map(({ path, head }) => ({ path, head }))

test('selectEphemeralRemovalTargets: review・security-review・pr-create だけを記録順・重複なしで選ぶ', async () => {
  const f = await fresh('eph-sel-1')
  const ledger = [L(2, 'implement', '/w/i'), L(2, 'review', '/w/r1'), L(2, 'security-review', '/w/s1'), L(2, 'pr-create', '/w/p'), L(2, 'review', '/w/r1'), L(2, 'fix-terminal', '/w/ft'), L(2, 'base-merge', '/w/bm'), L(2, 'retained', '/w/rt'), L(2, 'replacement', '/w/rp')]
  assert.deepEqual(sel(f, { ledger }), [{ path: '/w/r1', head: H1 }, { path: '/w/s1', head: H1 }, { path: '/w/p', head: H1 }])
})

test('selectEphemeralRemovalTargets: ほかのイシューの状態・台帳のパス、同じイシューの別 kind のパス、開始時の残置・引き継ぎ・自分の現行・メインは選ばない', async () => {
  const f = await fresh('eph-sel-2')
  const ledger = [
    L(2, 'review', '/w/other-state'), L(2, 'review', '/w/other-ledger'), L(3, 'implement', '/w/other-ledger'), L(2, 'review', '/w/own-impl'), L(2, 'implement', '/w/own-impl'),
    L(2, 'pr-create', '/w/start'), L(2, 'review', '/w/slot'), L(2, 'review', '/w/cur'), L(2, 'review', '/w/main'), L(2, 'review', '/w/ok'),
    L(2, 'review', ''), L(2, 'review', '(検証不可: x)'), L(2, 'review', '/w/done', { removed: true }),
  ]
  const out = sel(f, { ledger, otherWorktreePaths: new Set(['/w/other-state']), excludePaths: new Set(['/w/start', '/w/slot', '/w/cur', '/w/main']) })
  assert.deepEqual(out, [{ path: '/w/ok', head: H1 }])
})

test('selectEphemeralRemovalTargets: パスの別表記（/./・連続スラッシュ・末尾スラッシュ）でも除外が効き、選ぶパスは正規形', async () => {
  const f = await fresh('eph-sel-canon')
  const ledger = [
    L(2, 'review', '/w/./start'), L(2, 'review', '/w//slot/'), L(2, 'review', '/w/other-state/.'), L(2, 'review', '/w//other-ledger'), L(3, 'implement', '/w/other-ledger/'),
    L(2, 'review', '/w/./ok//'), L(2, 'pr-create', '/w/ok'),
  ]
  const out = sel(f, { ledger, otherWorktreePaths: new Set(['/w/other-state']), excludePaths: new Set(['/w/start/', '/w//slot']) })
  assert.deepEqual(out, [{ path: '/w/ok', head: H1 }])
  const out2 = sel(f, { ledger: [L(2, 'review', '/w/a/')], excludePaths: new Set(['/w/./a']) })
  assert.deepEqual(out2, [])
})

test('selectEphemeralRemovalTargets: head が不正なら何も選ばない', async () => {
  const f = await fresh('eph-sel-3')
  for (const head of ['', 'A'.repeat(40), 'abc', undefined]) assert.deepEqual(sel(f, { head, ledger: [L(2, 'review', '/w/r')] }), [], String(head))
})

test('状態ファイルの worktree の記録: 自分以外のイシューの和集合（空・不正なパスは入れない）', async () => {
  const f = await fresh('eph-state')
  f.noteStateWorktree(2, '/w/a')
  f.noteStateWorktree(3, '/w/b')
  f.noteStateWorktree(3, '/w/c')
  f.noteStateWorktree(4, '')
  f.noteStateWorktree(4, '../etc')
  f.noteStateWorktree(4, undefined)
  assert.deepEqual([...f.otherIssuesWorktreePaths(2)].sort(), ['/w/b', '/w/c'])
  assert.deepEqual([...f.otherIssuesWorktreePaths(3)].sort(), ['/w/a'])
})

test('markEphemeralRemoved: 最初の 1 件だけに印を付け、2 回目は何もしない。台帳は追記専用のまま・件数だけ減る', async () => {
  const f = await fresh('eph-mark')
  f.ephemeralWorktrees.push(L(2, 'implement', '/w/i'), L(2, 'review', '/w/r'), L(2, 'review', '/w/r'), L(3, 'review', '/w/r'), L(2, 'pr-create', '/w/p'))
  assert.equal(f.liveLedgerCount(f.ephemeralWorktrees), 5)
  assert.equal(f.markEphemeralRemoved(2, '/w/r'), 1)
  assert.equal(f.liveLedgerCount(f.ephemeralWorktrees), 4)
  assert.equal(f.ephemeralWorktrees.length, 5, '追記専用（長さがオフセットとして使われる）')
  assert.ok(f.confirmedRemovedPaths.has('/w/r'))
  // 同じパスの重複 2 件目は別の確認がない限り印を付けない（過大側）。2 回目の確認は 2 件目に付く
  assert.equal(f.markEphemeralRemoved(2, '/w/p'), 4)
  assert.equal(f.markEphemeralRemoved(2, '/w/p'), -1, '同じ呼び出しの繰り返しは何もしない')
  assert.equal(f.markEphemeralRemoved(2, '/w/i'), -1, 'implement は対象外')
  assert.equal(f.markEphemeralRemoved(9, '/w/r'), -1, '別イシューは対象外')
  assert.equal(f.liveLedgerCount(f.ephemeralWorktrees), 3)
  assert.equal(f.sweepEligiblePaths.has('/w/r'), false, '最終スイープ（--force）の候補に載せない')
})

test('countRemovedSince と projectResidualBytes: 基準以降に足して消えた分だけ予約から外す。基準以前の分は外さない', async () => {
  const f = await fresh('eph-bytes')
  f.ephemeralWorktrees.push(L(2, 'review', '/w/a', { removed: true }), L(2, 'review', '/w/b'), L(2, 'review', '/w/c', { removed: true }))
  assert.equal(f.countRemovedSince(f.ephemeralWorktrees, 1), 1)
  assert.equal(f.countRemovedSince(f.ephemeralWorktrees, 0), 2)
  const base = { baselineBytes: 1000, ledgerLength: 3, baselineLedgerCount: 1, reservedUnits: 0, extraReserveUnits: 0, perWorktreeByteReserve: 100 }
  assert.equal(f.projectResidualBytes(base), 1200)
  assert.equal(f.projectResidualBytes({ ...base, removedUnbaselined: f.countRemovedSince(f.ephemeralWorktrees, 1) }), 1100)
  assert.equal(f.projectResidualBytes({ ...base, removedUnbaselined: 99 }), 1000, '負にはならない')
})

test('selectEphemeralRemovalTargets: 各対象は自分以外の保護パス（ほかのイシュー・除外・ほかの kind）を exclude に持ち、削除プロセスが実体のパスで照合できる', async () => {
  const f = await fresh('eph-sel-excl')
  const ledger = [L(2, 'review', '/w/r'), L(2, 'pr-create', '/w/p'), L(3, 'review', '/w/o3'), L(2, 'implement', '/w/i')]
  const out = selFull(f, { ledger, otherWorktreePaths: new Set(['/w/st3']), excludePaths: new Set(['/w/start/']) })
  assert.deepEqual(out.map((t) => t.path), ['/w/r', '/w/p'])
  for (const t of out) assert.deepEqual([...t.exclude].sort(), ['/w/i', '/w/o3', '/w/st3', '/w/start'])
})

test('selectEphemeralRemovalTargets: パスでない値（検証不可の記録など）は exclude に渡さず、対象にもしない。本物の保護パスは exclude に残る', async () => {
  const f = await fresh('eph-sel-nonpath')
  const NP = '(検証不可: 日本)'
  const ledger = [L(2, 'review', '/w/r'), L(2, 'review', NP), L(2, 'pr-create', '/w/日本'), L(3, 'review', '(検証不可: x)'), L(3, 'review', '/w/o3'), L(2, 'implement', '(検証不可: y)')]
  const out = selFull(f, { ledger, otherWorktreePaths: new Set(['/w/st3', '(検証不可: z)']), excludePaths: new Set([NP, '/w/start', '/w/日本2']) })
  assert.deepEqual(out.map((t) => t.path), ['/w/r'])
  for (const t of out) {
    assert.deepEqual([...t.exclude].sort(), ['/w/o3', '/w/st3', '/w/start'])
    assert.doesNotThrow(() => f.worktreeRemoveRest('ephemeral', t.path, '', H1, '', false, t.exclude))
  }
  // 非パス値と同じ字面の記録は対象にならない（除外から外しても削除側へ回らない）
  assert.deepEqual(sel(f, { ledger: [L(2, 'review', '(検証不可: z)')], excludePaths: new Set(['(検証不可: z)']) }), [])
})

test('worktreeRemoveRest: --exclude は ephemeral だけ・保護パスを 1 つずつ引用して渡す。引用できないパスは例外（保護を落とさない）', async () => {
  const f = await fresh('eph-rest-excl')
  assert.equal(f.worktreeRemoveRest('ephemeral', '/w/r', '', H1, '', false, ['/w/a', '/w/b c']), ` remove --mode ephemeral --path '/w/r' --head '${H1}' --exclude '/w/a' --exclude '/w/b c'`)
  assert.equal(f.worktreeRemoveRest('ephemeral', '/w/r', '', H1, '', false, []), ` remove --mode ephemeral --path '/w/r' --head '${H1}'`)
  assert.throws(() => f.worktreeRemoveRest('discard', '/w/r', '', H1, '', false, ['/w/a']), /ephemeral/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '/w/r', '', H1, '', false, ["/w/a'; x"]), /使えない文字/)
})

test('worktreeRemoveRest: ephemeral は --path と --head だけ。足りない・ほかの結びつけとの併用・不正な sha は例外で、discard の出力は変えない', async () => {
  const f = await fresh('eph-rest')
  assert.equal(f.worktreeRemoveRest('ephemeral', '/w/r', '', H1), ` remove --mode ephemeral --path '/w/r' --head '${H1}'`)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '/w/r', '', ''), /ephemeral/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '', '', H1), /ephemeral/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '/w/r', 'feat/2-x', H1), /ephemeral/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '/w/r', '', H1, 'feat/2-x'), /ephemeral/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '/w/r', '', H1, '', true), /ephemeral/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', '/w/r', '', 'A'.repeat(40)), /40 桁/)
  assert.throws(() => f.worktreeRemoveRest('ephemeral', "/w/r'; rm -rf /", '', H1), /使えない文字/)
  assert.equal(f.worktreeRemoveRest('discard', '/w/r', '', H1), ` remove --mode discard --path '/w/r' --head '${H1}'`)
  assert.equal(f.worktreeRemoveRest('superseded', '/w/r', ''), ` remove --mode superseded --path '/w/r'`)
  // superseded に --head は付かない（従来どおり）
  assert.equal(f.worktreeRemoveRest('superseded', '/w/r', '', H1), ` remove --mode superseded --path '/w/r'`)
})

// ---- 2. 実装スクリプト全体 ----

const ARGS = { ...BASE_ARGS, autoMerge: true, externalChecks: [] }
const PR = 1002
const HEAD = 'a'.repeat(40)
const REVIEW = '/repo/wt/r2'
const PRC = '/repo/wt/p2'
const verifyReply = { state: 'MERGED', headRefOid: HEAD, mergeCommitOid: 'c'.repeat(40), headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
const inputOf = (pr) => ['merge-gate', String(pr), '', 'main', '', ''].join('\n')
const gateOf = (prompt) => {
  const m = /--pr (\d+) --base \S+/.exec(prompt)
  return makeEnvelope(nonceOf(prompt), { mode: 'merge-gate', err: 0, verdict: 'ok', stage: 'done', detail: 'ok', headSha: HEAD, inputSha256: inputSha256(inputOf(Number(m[1]))), checks: 2, notGreen: 0, unresolved: 0, requiredTotal: 2, clientOnly: 0, unbound: 0, unissued: 0 })
}
const checksInput = inputSha256(['observe-pr', 'checks', String(PR), '', '', '', '', '', ''].join('\n'))
const checksEnv = (prompt, headSha) => makeEnvelope(nonceOf(prompt), { mode: 'checks', err: 0, total: 3, checkRuns: 3, statuses: 0, headSha, attempt: 0, maxAttempts: 0, outcome: 'observed', inputSha256: checksInput })
const isEph = (opts, prompt) => opts.label.startsWith('state:cleanup:#') && prompt.includes('--mode ephemeral')
const ephCalls = (calls) => calls.filter((c) => isEph(c.opts, c.prompt))
const pathOf = (prompt) => /--path '([^']+)'/.exec(prompt)?.[1]
const headOf = (prompt) => /--head '([0-9a-f]+)'/.exec(prompt)?.[1]
const GONE = { ok: true, retained: false, worktree: 'removed' }
const doneOf = (result) => result.done.find((d) => d.issue === 2)

// 新規マージ（merge-exec merged + merge-gate の封筒 + 独立観測）の筋。cleanup は ephemeral への応答を cleanup(prompt) で決める
function mergedOverride({ cleanup = () => GONE, review = REVIEW, saved = {}, unverifiedState = false, monitor = () => ({ state: 'ready', summary: 'ok', headSha: HEAD }), reviewSummary = 's', mergeReason = 'merged' } = {}) {
  // 状態ファイルは実ランと同じく『存在し、全件照合できる』（読込が作る）。unverifiedState は照合が成立しない状態の再現
  const real = savedStateOverride(saved)
  // 読込側が項目 9 を返さない（検証側にはある）= 項目 9 が未照合。この項目の worktree は判別できない
  const base = unverifiedState ? (label, prompt) => (label === 'state:load' ? { ok: true, fileExisted: true, items: {}, highWaterBytes: 0, highWaterVersion: 2 } : real(label, prompt)) : real
  return (label, opts, prompt) => {
    const b = base(label, prompt)
    if (b !== undefined) return b
    if (label.startsWith('review:#')) return { state: 'ok', highestSeverity: 'none', summary: reviewSummary, worktreePath: review }
    if (label.startsWith('pr-create:#')) return { prNumber: PR, summary: reviewSummary, worktreePath: PRC, checksStarted: true, mergeableAfterPush: 'MERGEABLE' }
    if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
    if (label.startsWith('merge:#')) return monitor(prompt)
    if (label.startsWith('merge-exec:#')) {
      return mergeReason === 'merged'
        ? { merged: true, reason: 'merged', summary: 'マージ済み', issueClosed: true, headSha: HEAD, gate: gateOf(prompt) }
        : { merged: true, reason: 'already-merged', summary: '既にマージ済み', issueClosed: true, headSha: '' }
    }
    if (label.startsWith('merge-verify:#')) return verifyReply
    if (isEph(opts, prompt)) return cleanup(prompt)
    if (label.startsWith('state:cleanup:#')) return GONE
    return undefined
  }
}

test('結合: merged 確定で review・pr-create の worktree を ephemeral で削除し、--head は merge-gate で裏付けた sha。件数が減り一覧から消える', async () => {
  const { result, calls, logs } = await runScript({ args: ARGS, override: mergedOverride() })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
  const eph = ephCalls(calls)
  assert.deepEqual(eph.map((c) => pathOf(c.prompt)), [REVIEW, PRC])
  for (const c of eph) assert.equal(headOf(c.prompt), HEAD)
  assert.equal(result.residualWorktrees.removedThisRun, 2)
  assert.equal(result.residualWorktrees.addedThisRun, 1, '実装の 1 件だけが残る（review・pr-create は差し引く）')
  assert.deepEqual(result.ephemeralWorktrees.map((e) => e.path), [], '削除した使い捨ては一覧に出さない')
  assert.ok(logs.some((l) => l.includes('merged 確定時に削除した使い捨て worktree: 2 件')), logs.join('\n'))
  // 最終スイープ（--force）へ渡さない
  for (const c of calls.filter((x) => x.opts.label === 'worktree:sweep')) assert.ok(!c.prompt.includes(REVIEW) && !c.prompt.includes(PRC))
})

test('結合: checks 封筒の head（monitor が作れる）は --head に使わず、merge-gate と独立観測で裏付けた head を使う', async () => {
  const { result, calls } = await runScript({
    args: ARGS,
    override: mergedOverride({ monitor: (prompt) => ({ state: 'ready', summary: 'ok', headSha: HEAD, checksObservation: checksEnv(prompt, H1) }) }),
  })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
  const eph = ephCalls(calls)
  assert.equal(eph.length, 2)
  for (const c of eph) {
    assert.equal(headOf(c.prompt), HEAD)
    assert.ok(!c.prompt.includes(H1), 'checks 封筒の head を渡さない')
  }
})

test('結合: エージェントの summary にある別の sha・別のイシューの状態に記録されたパスは削除に渡さない', async () => {
  const OTHER = '/repo/wt/other9'
  const saved = { 9: { type: 'implement', status: 'blocked', branch: 'feat/9-x', worktree: OTHER, pr: 0 } }
  const { result, calls } = await runScript({ args: ARGS, override: mergedOverride({ review: OTHER, saved, reviewSummary: `head は ${HF}` }) })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
  const eph = ephCalls(calls)
  assert.deepEqual(eph.map((c) => pathOf(c.prompt)), [PRC], 'ほかのイシューのパスは対象外')
  for (const c of eph) assert.ok(!c.prompt.includes(HF), '自己申告の sha を --head に使わない')
  assert.deepEqual(result.ephemeralWorktrees.map((e) => e.path), [OTHER], '渡さなかった分は台帳と一覧に残る')
})

test('結合: 状態ファイルの内容照合が全件成立していない・既に MERGED の回復（照合済みの head なし）なら削除を呼ばない', async () => {
  const { result, calls } = await runScript({ args: ARGS, override: mergedOverride({ mergeReason: 'already-merged' }) })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
  assert.equal(ephCalls(calls).length, 0, '照合済みの sha が無いので呼ばない')
  assert.deepEqual(result.ephemeralWorktrees.map((e) => e.path).sort(), [PRC, REVIEW].sort())
  assert.equal(result.residualWorktrees.removedThisRun, 0)
})

for (const [name, cleanup] of [
  ['保持（retained: true）', () => ({ ok: true, retained: true, worktree: 'retained-dirty' })],
  ['ok: false', () => ({ ok: false, retained: true, worktree: '' })],
  ['結果なし（null）', () => null],
  ['例外', () => { throw new Error('boom') }],
]) {
  test(`結合: 削除が ${name} でもイシューは merged のまま・台帳と一覧に残る（状態を変えない）`, async () => {
    const { result, calls, logs } = await runScript({ args: ARGS, override: mergedOverride({ cleanup }) })
    assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
    assert.equal(result.residualWorktrees.removedThisRun, 0)
    assert.equal(result.residualWorktrees.addedThisRun, 3)
    assert.deepEqual(result.ephemeralWorktrees.map((e) => e.path).sort(), [PRC, REVIEW].sort())
    assert.ok(logs.some((l) => l.includes('使い捨て worktree を保持した')), logs.join('\n'))
    // 保持したものを最終スイープ（--force）へ載せない
    for (const c of calls.filter((x) => x.opts.label === 'worktree:sweep')) assert.ok(!c.prompt.includes(REVIEW) && !c.prompt.includes(PRC))
    // 状態の書き込みに ephemeral の掃除（cleanupWorktree）を混ぜない: state:update の patch に使い捨てのパスが入らない
    for (const c of calls.filter((x) => x.opts.label.startsWith('state:update'))) assert.ok(!c.prompt.includes(REVIEW) && !c.prompt.includes(PRC))
  })
}

test('結合: 状態ファイルの内容照合が全件成立していないラン（ほかのイシューの worktree を判別できない）では削除を呼ばず、台帳に残す', async () => {
  const { result, calls, logs } = await runScript({ args: ARGS, override: mergedOverride({ unverifiedState: true, saved: { 9: { type: 'implement', status: 'blocked', branch: 'feat/9-x', worktree: '/repo/wt/other9', pr: 0 } } }) })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
  assert.equal(ephCalls(calls).length, 0)
  assert.deepEqual(result.ephemeralWorktrees.map((e) => e.path).sort(), [PRC, REVIEW].sort())
  assert.ok(logs.some((l) => l.includes('内容照合が全件成立していないため、使い捨て worktree の削除を見送った')), logs.join('\n'))
})

test('結合: 開始時の残置に検証できないパスがあっても、そのイシューの削除は中断せず、正しいパスの使い捨てを削除する', async () => {
  const base = mergedOverride()
  const entries = [{ path: '/repo', branch: 'main', isMain: true }, { path: '/w/日本', branch: '', isMain: false }]
  const override = (label, opts, prompt) => {
    if (label === 'worktree:orphan-scan') return { entries }
    if (label === 'worktree:record-count') return { count: entries.length }
    return base(label, opts, prompt)
  }
  const { result, calls, logs } = await runScript({ args: ARGS, override })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
  assert.ok(result.residualWorktrees.paths.some((p) => p.startsWith('(検証不可:')), JSON.stringify(result.residualWorktrees.paths))
  assert.ok(!logs.some((l) => l.includes('削除が例外で終わった')), logs.join('\n'))
  const eph = ephCalls(calls)
  assert.deepEqual(eph.map((c) => pathOf(c.prompt)), [REVIEW, PRC])
  for (const c of eph) assert.ok(!c.prompt.includes('検証不可'), 'パスでない値を --exclude に渡さない')
  assert.equal(result.residualWorktrees.removedThisRun, 2)
})

test('selectEphemeralRemovalTargets（#1306）: 保護パスが <main>/_/worktrees/ 配下でも除外が効き、削除プロセスへ exclude として渡る', async () => {
  const f = await fresh('eph-sel-newparent')
  const P = '/w/_/worktrees'
  const ledger = [L(2, 'review', `${P}/wf_a-1`), L(2, 'pr-create', `${P}/wf_a-2`), L(2, 'review', `${P}/wf_a-3`), L(3, 'review', `${P}/wf_o-1`), L(2, 'implement', `${P}/wf_i-1`)]
  const out = selFull(f, { ledger, otherWorktreePaths: new Set([`${P}/wf_st-1`]), excludePaths: new Set([`${P}/wf_a-3`]) })
  assert.deepEqual(out.map((t) => t.path), [`${P}/wf_a-1`, `${P}/wf_a-2`])
  for (const t of out) assert.ok([`${P}/wf_o-1`, `${P}/wf_st-1`, `${P}/wf_a-3`, `${P}/wf_i-1`].every((x) => t.exclude.includes(x)), [...t.exclude].join(','))
  assert.match(f.worktreeRemoveRest('ephemeral', `${P}/wf_a-1`, '', H1, '', false, [`${P}/wf_o-1`]), new RegExp(`--path '${P}/wf_a-1' --head '${H1}' --exclude '${P}/wf_o-1'$`))
})
