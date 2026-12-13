// 止まった PR（返却値 strandedPrs）の回帰テスト。
//
// 背景: ランの終了時に止まった PR が返却値から読み取りにくく、人が見落とした。
// 検証する契約:
//   - buildStrandedPrs: 開始時の状態ファイルの記録にこのランで書けた分の写しを重ね、done・merged・closed と、このランで PR の MERGED / CLOSED を観測したものを除いて pr が正のものを返す。
//     pr が無い未監視の PR も含める。kind は固定語彙だけを採り、それ以外は other。このランの補足（checks・threads）を足す
//   - mirrorStatePatch: status / pr / strandedKind だけを写す
//   - notifyBlockedPrompt: 番号と固定語彙の分類だけを書く（チェック名・URL・理由を書かない）
//   - 終端の状態ファイルの patch に strandedKind が入り、再開時の同期で空にする
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'
import { savedStateOverride } from './lib/saved-state.mjs'

const m = await importDefinitions(['buildStrandedPrs', 'mirrorStatePatch', 'stateMirror', 'STRANDED_KINDS', 'STRANDED_KIND_TEXT', 'notifyBlockedPrompt'], 'stranded-prs')

test('buildStrandedPrs: done・merged・closed・pr なしを除き、写しを開始時の記録へ重ねる', () => {
  const saved = {
    2: { status: 'blocked', pr: 1002, strandedKind: 'base-red' },
    3: { status: 'merged', pr: 1003 },
    4: { status: 'blocked', pr: 0 },
    5: { status: 'monitoring', pr: 1005 },
    6: { status: 'failed', pr: 1006, strandedKind: 'bogus' },
    7: { status: 'blocked', pr: 1007 },
    10: { status: 'blocked', pr: 0, unverifiedPr: 1010 },
  }
  const mirror = new Map([[5, { status: 'merged' }], [7, { pr: 0 }], [8, { status: 'blocked', pr: 1008, strandedKind: 'fix-budget-exhausted' }]])
  const done = new Set([9])
  const unmonitored = new Map([[4, { pr: 1004, resumable: false }], [9, { pr: 1009 }]])
  const out = m.buildStrandedPrs([10, 9, 8, 7, 6, 5, 4, 3, 2], saved, mirror, done, unmonitored)
  assert.deepEqual(out, [
    { issue: 2, pr: 1002, status: 'blocked', kind: 'base-red' },
    { issue: 4, pr: 1004, status: 'blocked', kind: 'other' },
    { issue: 6, pr: 1006, status: 'failed', kind: 'other' },
    { issue: 8, pr: 1008, status: 'blocked', kind: 'fix-budget-exhausted' },
    { issue: 10, pr: 1010, status: 'blocked', kind: 'other' },
  ])
})

test('buildStrandedPrs: このランの分類と補足（checks・threads）を優先し、固定語彙だけを採る', () => {
  const saved = { 2: { status: 'blocked', pr: 1002, strandedKind: 'observe-failed' }, 3: { status: 'blocked', pr: 1003 } }
  const detail = new Map([[2, { kind: 'base-red', checks: ['audit deps'] }], [3, { kind: 'x', threads: [{ threadId: 'T1', url: '', reason: 'r' }] }]])
  const out = m.buildStrandedPrs([2, 3], saved, new Map(), new Set(), new Map(), detail)
  assert.deepEqual(out, [
    { issue: 2, pr: 1002, status: 'blocked', kind: 'base-red', checks: ['audit deps'] },
    { issue: 3, pr: 1003, status: 'blocked', kind: 'other', threads: [{ threadId: 'T1', url: '', reason: 'r' }] },
  ])
  assert.deepEqual(m.STRANDED_KINDS, ['base-red', 'out-of-scope-threads', 'fix-budget-exhausted', 'observe-failed'])
  for (const k of [...m.STRANDED_KINDS, 'other']) assert.ok(m.STRANDED_KIND_TEXT[k], k)
})

test('buildStrandedPrs: このランで PR の MERGED / CLOSED を観測した issue だけ除く（OPEN・観測なしは除かない）', () => {
  const saved = { 2: { status: 'blocked', pr: 1002 }, 3: { status: 'failed', pr: 1003 }, 4: { status: 'blocked', pr: 1004 }, 5: { status: 'blocked', pr: 1005 } }
  const observed = new Map([[2, 'MERGED'], [3, 'CLOSED'], [4, 'OPEN']])
  const out = m.buildStrandedPrs([2, 3, 4, 5], saved, new Map(), new Set(), new Map(), new Map(), observed)
  assert.deepEqual(out.map((e) => e.issue), [4, 5])
  // 観測の引数を省くと従来どおり全て返す
  assert.deepEqual(m.buildStrandedPrs([2, 3], saved, new Map(), new Set(), new Map()).map((e) => e.issue), [2, 3])
})

test('mirrorStatePatch: status / pr / strandedKind だけを写し、前の値に重ねる', () => {
  m.mirrorStatePatch(11, { status: 'blocked', pr: 5, note: '自由文', fixCount: 3 })
  m.mirrorStatePatch(11, { strandedKind: 'base-red' })
  m.mirrorStatePatch(11, { note: 'x' })
  assert.deepEqual(m.stateMirror.get(11), { status: 'blocked', pr: 5, strandedKind: 'base-red' })
  m.mirrorStatePatch(12, { note: 'x' })
  assert.equal(m.stateMirror.has(12), false)
})

test('notifyBlockedPrompt: 残った PR は番号と固定語彙だけ。多数は先頭 30 件', () => {
  const w = { outOfTree: [], skippedLabel: [], humanResult: [], waitingOn: [] }
  const p = m.notifyBlockedPrompt(7, w, [{ issue: 2, pr: 1002, kind: 'base-red', checks: ['INJECT-CHECK'] }, { issue: 3, pr: 1003, kind: 'weird' }], 'o/r')
  assert.ok(p.includes('- 止まった PR（2 件）:\n  - #2 → PR #1002: base 側の失敗\n  - #3 → PR #1003: その他'))
  assert.ok(!p.includes('INJECT-CHECK'))
  const many = m.notifyBlockedPrompt(7, w, Array.from({ length: 40 }, (_, i) => ({ issue: i + 2, pr: i + 100, kind: 'other' })), 'o/r')
  assert.match(many, /（40 件・先頭 30 件）/)
  assert.equal(many.split('\n').filter((l) => l.startsWith('  - #')).length, 30)
  assert.throws(() => m.notifyBlockedPrompt(7, w, [{ issue: '2; x', pr: 1, kind: 'other' }], 'o/r'))
})

test('結合: 状態ファイルに残った strandedKind は次のランの読込（照合・採用）を通り、このランで触れない PR の分類として返る', async () => {
  const saved = savedStateOverride({ 2: { type: 'implement', status: 'blocked', pr: 1002, branch: 'feat/9-x', fixCount: 1, strandedKind: 'base-red', baseRedChecks: ['audit deps'] } })
  const { result } = await runScript({ args: { ...BASE_ARGS }, leaves: [2], override: (label, opts, prompt) => saved(label, prompt) })
  assert.deepEqual(result.strandedPrs, [{ issue: 2, pr: 1002, status: 'blocked', kind: 'base-red' }])
})

test('駆動部: 終端の patch に strandedKind を書き、再開時の同期で空にする。返却値に strandedPrs を載せる', () => {
  assert.match(driverPart, /async function failMergeTerminal\(baseReason, terminalStatus = 'failed', strandedKind = '', detail = \{\}\)/)
  assert.match(driverPart, /note: reason, strandedKind, \.\.\.\(strandedKind === 'base-red' \? \{ baseRedChecks: arr\(detail\.checks\)\.slice\(0, 5\) \} : baseRedGateEnabled \? \{ baseRedChecks: \[\] \} : \{\}\), outOfScopeLog/)
  assert.match(driverPart, /\{ status: 'monitoring', pr: impl\.prNumber, unverifiedPr: 0, strandedKind: '' \}/)
  assert.match(driverPart, /const monitoringPatch = \{ status: 'monitoring', pr: impl\.prNumber, unverifiedPr: 0, strandedKind: '',/)
  assert.match(driverPart, /unmonitoredPrs: unmonitoredPrList, strandedPrs, /)
  assert.match(driverPart, /notifyBlockedPrompt\(parent, blockedWaiting, strandedPrs, scanRepo\)/)
})

// --- 結合: このランで PR の state を観測した issue は strandedPrs に入らない ---
const HEAD = 'a'.repeat(40)
const prBind = { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
const runWithMergeExec = (execReply, verifyState) =>
  runScript({
    args: { ...BASE_ARGS },
    leaves: [2],
    override: (label) => {
      if (label.startsWith('pr-bind:#')) return prBind
      if (label.startsWith('merge:#')) return { state: 'ready', summary: 'ok', headSha: HEAD }
      if (label.startsWith('merge-exec:#')) return execReply
      if (label.startsWith('merge-verify:#')) return { ...prBind, state: verifyState, mergeCommitOid: 'c'.repeat(40) }
      return undefined
    },
  })

test('結合: merge-exec が pr-closed を返した PR（CLOSED を観測）は strandedPrs に入らない', async () => {
  const { result } = await runWithMergeExec({ merged: false, reason: 'pr-closed', summary: '未マージのままクローズ', issueClosed: false }, 'CLOSED')
  const d = result.done.find((e) => e.issue === 2)
  assert.equal(d.status, 'failed', d.note)
  assert.deepEqual(result.strandedPrs, [])
})

test('結合: merge-verify が MERGED を確かめたが issue のクローズを確認できなかった PR は strandedPrs に入らない', async () => {
  const { result } = await runWithMergeExec({ merged: true, reason: 'already-merged', summary: '既にマージ済み', issueClosed: false, headSha: '' }, 'MERGED')
  const d = result.done.find((e) => e.issue === 2)
  assert.equal(d.status, 'blocked', d.note)
  assert.deepEqual(result.strandedPrs, [])
})

test('駆動部: 観測の記録（strandedPrState）は pr-closed とクローズ未確認の MERGED だけで、buildStrandedPrs へ渡す', () => {
  assert.match(driverPart, /const strandedPrState = new Map\(\)/)
  assert.match(driverPart, /mergedButIssueOpen = true\n\s+strandedPrState\.set\(item\.number, 'MERGED'\)/)
  assert.match(driverPart, /dispatchExec\(execReason\)\n\s+strandedPrState\.set\(item\.number, 'CLOSED'\)/)
  assert.match(driverPart, /unmonitoredPrs, strandedDetail, strandedPrState\)/)
})
