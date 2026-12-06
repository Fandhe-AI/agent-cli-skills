// 対象外の記録だけが残ったスレッドのゲートの回帰テスト。
//
// 背景: fix が「前提が成り立たない」と判断した指摘を outOfScopeComments に記録しても、返信も resolve もしない設計のため、
// マージ条件（全スレッドの resolve）を満たさず必ず blocked になり、同じスレッドで fix が繰り返し起動された。
// 検証する契約:
//   - outOfScopeOnlyThreads: 全件の観測の unresolved-comments で、threadId がすべて記録済みのときだけ id を返す（それ以外は null）
//   - outOfScopeThreadDetails / outOfScopeOnlyBlockedReason: 検証を通った URL と記録の理由だけを載せる
//   - withoutRecordedOutOfScope: 記録済みのスレッドを fix の入力から外し、外した id を skippedOutOfScope に入れる
//   - 結合: 記録済みだけが残ったら fix を起動せず blocked（strandedKind: out-of-scope-threads）。fixCount を使わない。
//     記録済みと未記録が混ざれば、fix には未記録のスレッドだけを渡す。上限（20 件）で切れた一覧が全件記録済みで、除いた後に空になるときも、
//     fix を起動せず blocked で止める（指摘が何も無いまま fixCount を使わない）。CI の失敗（needs-fix）は要約が残るので止めない
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'

const m = await importDefinitions(['outOfScopeOnlyThreads', 'outOfScopeThreadDetails', 'outOfScopeOnlyBlockedReason', 'withoutRecordedOutOfScope'], 'oos-only-gate')

const T = (id, url = `https://github.com/o/r/pull/1003#discussion_r${id.slice(1)}`) => ({ threadId: id, text: `指摘 ${id}`, url, path: 'src/a.rs' })

test('outOfScopeOnlyThreads: 全件の観測の unresolved-comments で、全 threadId が記録済みのときだけ返す', () => {
  const seen = new Set(['T1', 'T2'])
  assert.deepEqual(m.outOfScopeOnlyThreads('unresolved-comments', [T('T1'), T('T2')], seen), ['T1', 'T2'])
  assert.equal(m.outOfScopeOnlyThreads('unresolved-comments', [T('T1'), T('T3')], seen), null, '未記録が混ざる')
  assert.equal(m.outOfScopeOnlyThreads('needs-fix', [T('T1')], seen), null, 'CI 失敗の経路は止めない')
  assert.equal(m.outOfScopeOnlyThreads('unresolved-comments', [], seen), null, '一覧が空（全件の観測でない）')
  assert.equal(m.outOfScopeOnlyThreads('unresolved-comments', Array.from({ length: 20 }, () => T('T1')), seen), null, '20 件（上限で切れた一覧）')
  assert.equal(m.outOfScopeOnlyThreads('unresolved-comments', [{ text: 'id なし' }], seen), null, 'threadId の無い要素')
  assert.equal(m.outOfScopeOnlyThreads('unresolved-comments', [T('T1')], new Set()), null)
})

test('outOfScopeThreadDetails / outOfScopeOnlyBlockedReason: 検証を通った URL と記録の理由だけを載せる', () => {
  const log = ['threadId: T1 / reason: 前提が成り立たない', 'threadId: T2 / reason: 別 issue の範囲', '（他 1 件省略）']
  const d = m.outOfScopeThreadDetails(['T1', 'T2', 'T9'], [T('T1'), T('T2', 'javascript:alert(1)')], log)
  assert.deepEqual(d, [
    { threadId: 'T1', url: 'https://github.com/o/r/pull/1003#discussion_r1', reason: '前提が成り立たない' },
    { threadId: 'T2', url: '', reason: '別 issue の範囲' },
    { threadId: 'T9', url: '', reason: '' },
  ])
  const r = m.outOfScopeOnlyBlockedReason(1003, d)
  assert.match(r, /PR #1003 の未解決スレッドは、fix が前の巡で対象外と記録したものだけになった（3 件: https:\/\/github\.com\/o\/r\/pull\/1003#discussion_r1〔理由: 前提が成り立たない〕 \/ T2〔理由: 別 issue の範囲〕 \/ T9）/)
  assert.match(r, /fix を起動せず停止した（fix の回数は使わない）/)
  assert.doesNotMatch(r, /javascript/)
  const cut = m.outOfScopeOnlyBlockedReason(1003, d, true)
  assert.match(cut, /monitor が返した先頭の一覧（上限で切れた 3 件: .*）がすべて、fix が前の巡で対象外と記録したものだった。一覧の外に別の未解決スレッドが残っているかは確かめられない。fix を起動せず停止した（fix の回数は使わない）/)
})

test('withoutRecordedOutOfScope: 記録済みを外し、外した id を skippedOutOfScope に入れる。無ければ同じ finding', () => {
  const f = { summary: 's', unresolvedComments: [T('T1'), T('T3')] }
  assert.equal(m.withoutRecordedOutOfScope(f, new Set(['T9'])), f)
  assert.deepEqual(m.withoutRecordedOutOfScope(f, new Set(['T1'])), { summary: 's', unresolvedComments: [T('T3')], skippedOutOfScope: ['T1'] })
  assert.equal(m.withoutRecordedOutOfScope(null, new Set(['T1'])), null)
})

test('駆動部: ゲートは fixCount の上限判定より前・fix 起動の前に 1 か所', () => {
  assert.equal(driverPart.split('__OUT_OF_SCOPE_ONLY_GATE__').length, 2)
  const gate = driverPart.indexOf('__OUT_OF_SCOPE_ONLY_GATE__')
  assert.ok(driverPart.indexOf('if (fixCount >= maxFixes) {', gate) > gate, '上限判定より前')
  assert.ok(driverPart.indexOf('label: `fix:#${item.number}`', gate) > gate, 'fix 起動の前')
  assert.match(driverPart, /failMergeTerminal\(capText\(oosReason\), 'blocked', 'out-of-scope-threads', \{ threads \}\)/)
})

// ---- 結合: #3 の monitor が unresolved-comments を返し続ける ----
async function runTree({ monitorThreads, fixReply }) {
  const fixes = []
  let monitorCalls = 0
  const out = await runScript({
    args: { ...BASE_ARGS },
    leaves: [3],
    override: (label, opts, prompt) => {
      if (label.startsWith('merge:#3')) {
        monitorCalls += 1
        const threads = monitorThreads(monitorCalls)
        if (!threads) return { state: 'blocked', blockedReason: 'quality', summary: '打ち切り', unresolvedComments: [] }
        return { state: 'unresolved-comments', summary: '未解決あり', unresolvedComments: threads }
      }
      if (label.startsWith('fix:#3')) {
        fixes.push(prompt)
        return { worktreePath: `/repo/wt/f${fixes.length}`, summary: 'fix', ...fixReply(fixes.length) }
      }
      return undefined
    },
  })
  return { ...out, fixes, monitorCalls: () => monitorCalls }
}
const entryOf = (result, issue) => result.done.find((d) => d.issue === issue)

test('結合: 対象外と記録したスレッドだけが残ったら fix を起動せず blocked。strandedPrs に URL と理由が載る', async () => {
  const { result, fixes, calls } = await runTree({
    monitorThreads: () => [T('T1'), T('T2')],
    fixReply: () => ({ pushed: false, outOfScopeComments: [{ threadId: 'T1', reason: '前提が成り立たない' }, { threadId: 'T2', reason: '前提が成り立たない' }] }),
  })
  assert.equal(fixes.length, 1, 'fix は記録した 1 回だけ')
  const e = entryOf(result, 3)
  assert.equal(e.status, 'blocked')
  assert.equal(e.strandedKind, 'out-of-scope-threads')
  assert.match(e.note, /fix が前の巡で対象外と記録したものだけになった（2 件/)
  const st = result.strandedPrs.find((x) => x.issue === 3)
  assert.equal(st.kind, 'out-of-scope-threads')
  assert.deepEqual(st.threads, [
    { threadId: 'T1', url: 'https://github.com/o/r/pull/1003#discussion_r1', reason: '前提が成り立たない' },
    { threadId: 'T2', url: 'https://github.com/o/r/pull/1003#discussion_r2', reason: '前提が成り立たない' },
  ])
  // 終端の状態ファイルの patch に分類と fixCount（1 のまま）が入る
  const terminal = calls.filter((c) => c.opts.label === 'state:update:#3').map((c) => c.prompt).find((p) => p.includes('"strandedKind":"out-of-scope-threads"'))
  assert.ok(terminal, '終端の patch に strandedKind が無い')
  assert.match(terminal, /"fixCount":1/)
})

test('結合: 記録済みと未記録が混ざれば、fix には未記録のスレッドだけを渡し、外した id を示す', async () => {
  const { fixes } = await runTree({
    monitorThreads: (n) => (n === 1 ? [T('T1')] : n === 2 ? [T('T1'), T('T3')] : null),
    fixReply: (n) => (n === 1 ? { pushed: false, outOfScopeComments: [{ threadId: 'T1', reason: '前提が成り立たない' }] } : { pushed: true }),
  })
  assert.equal(fixes.length, 2)
  assert.match(fixes[0], /- threadId: T1 \//)
  assert.doesNotMatch(fixes[1], /- threadId: T1 \//, '記録済みの T1 を fix に渡さない')
  assert.match(fixes[1], /- threadId: T3 \//)
  assert.match(fixes[1], /対象外として記録済みのため一覧から外したスレッド（扱わず、outOfScopeComments へ再記録もしない）: T1/)
})

// ---- 結合: 一覧が上限（20 件）で切れている ----
const TWENTY = Array.from({ length: 20 }, (_, i) => T(`T${i + 1}`))
const allRecorded = () => ({ pushed: false, outOfScopeComments: TWENTY.map((t) => ({ threadId: t.threadId, reason: '前提が成り立たない' })) })

test('結合: 上限で切れた 20 件の一覧が全件記録済みなら、除いた後に空になるので fix を起動せず blocked（fixCount を使わない）', async () => {
  const { result, fixes, calls } = await runTree({ monitorThreads: (n) => (n <= 2 ? TWENTY : null), fixReply: allRecorded })
  assert.equal(fixes.length, 1, '2 巡目で止まる（空の指摘で fix を起動しない）')
  const e = entryOf(result, 3)
  assert.equal(e.status, 'blocked')
  assert.equal(e.strandedKind, 'out-of-scope-threads')
  assert.match(e.note, /上限で切れた 20 件/)
  assert.match(e.note, /一覧の外に別の未解決スレッドが残っているかは確かめられない/)
  const st = result.strandedPrs.find((x) => x.issue === 3)
  assert.equal(st.kind, 'out-of-scope-threads')
  assert.equal(st.threads.length, 20)
  const terminal = calls.filter((c) => c.opts.label === 'state:update:#3').map((c) => c.prompt).find((p) => p.includes('"strandedKind":"out-of-scope-threads"'))
  assert.match(terminal, /"fixCount":1/, 'fixCount は 1 のまま')
})

test('結合: 上限で切れた一覧に未記録のスレッドが 1 件でもあれば fix へ進む。CI の失敗（needs-fix）の経路は一覧が空になっても止めない', async () => {
  const mixed = await runTree({ monitorThreads: (n) => (n === 1 ? TWENTY : n === 2 ? [...TWENTY.slice(0, 19), T('T99')] : null), fixReply: (n) => (n === 1 ? allRecorded() : { pushed: true }) })
  assert.equal(mixed.fixes.length, 2)
  assert.match(mixed.fixes[1], /- threadId: T99 \//)
  // needs-fix: 一覧が全件記録済みでも CI の失敗の要約があるので fix を起動する
  const fixes = []
  let calls = 0
  await runScript({
    args: { ...BASE_ARGS },
    leaves: [3],
    override: (label, opts, prompt) => {
      if (label.startsWith('merge:#3')) {
        calls += 1
        if (calls === 1) return { state: 'unresolved-comments', summary: '未解決あり', unresolvedComments: TWENTY }
        if (calls === 2) return { state: 'needs-fix', summary: 'テストが落ちた', unresolvedComments: TWENTY }
        return { state: 'blocked', blockedReason: 'quality', summary: '打ち切り', unresolvedComments: [] }
      }
      if (label.startsWith('fix:#3')) {
        fixes.push(prompt)
        return { worktreePath: `/repo/wt/f${fixes.length}`, summary: 'fix', ...(fixes.length === 1 ? allRecorded() : { pushed: true }) }
      }
      return undefined
    },
  })
  assert.equal(fixes.length, 2, 'needs-fix は一覧が空でも fix を起動する')
})
