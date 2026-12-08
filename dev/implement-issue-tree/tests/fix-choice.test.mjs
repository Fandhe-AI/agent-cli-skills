// fix が指摘への対応を 3 つから選ぶ固定文（Issue #987。親 #985）の回帰テスト。
//
// 検証する契約:
//   - push する fix のプロンプトに、手順 2 の直後・手順 3 の前へ「選び方 1・2・3」が出る（Review ループには出ない）
//   - 巡の数が 3 以上の箇所があるときだけ、境界の外へ件数だけの案内が出る（path は境界の内側の印だけ）
//   - P0/P1・セキュリティは選び方 2 にも 3 にも回さず、問題そのものを直した push のときだけ resolve 対象にする。既存の禁止文言は残る
// 保証しないこと: ホストは選び方を検証しない（モデルの判断）。件数は monitor が申告した path から数えた助言値。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { definitionPart, importDefinitions } from './lib/stub-run.mjs'
import { expandPromptCall, withoutModeSection, PROMPTS_DIR } from './lib/prompt-expand.mjs'

const m = await importDefinitions(
  ['isHistoryPath', 'reviewHistoryLines', 'PATH_ROUNDS_MAX', 'REVIEW_HISTORY_EXCERPT', 'REVIEW_HISTORY_SHOWN', 'REVIEW_HISTORY_TOTAL', 'PATH_ROUNDS_SHOWN',
    'REVIEW_HISTORY_POLICY', 'FIX_NO_DISCUSSION_POLICY', 'FIX_CHOICE_ROUNDS', 'fixHotNote', 'fixPrompt', 'ensureBoundaryNonceSeed'],
  'fix-choice',
)

const item = { number: 42, title: 'サンプル', optinTests: [] }
const impl = { prNumber: 123, branch: 'fix/42-x', worktreePath: '/tmp/wt', summary: 's' }
const finding = { summary: '指摘', unresolvedComments: [{ threadId: 'T1', path: 'a.md', text: '指摘' }] }
const rc = (...rounds) => ({ history: [], pathRounds: rounds.map((r, i) => ({ path: `p${i}/secret-path.md`, rounds: r })) })

async function prompt(push, ctx) {
  globalThis.agent = async () => ({ seedHex: 'b'.repeat(64) })
  await m.ensureBoundaryNonceSeed()
  return expandPromptCall(m.fixPrompt(item, impl, finding, push, [], ctx)).text
}
const END = '_END（'
const STEP2 = '2. 指摘を重要度を問わずすべて修正する'

test('3 つの選び方が END の後・手順 2 の後・手順 3 の前に 1 → 2 → 3 の順で出る（reviewContext が null でも）', async () => {
  for (const ctx of [null, rc(1)]) {
    const out = await prompt(true, ctx)
    const end = out.indexOf(END)
    const s2 = out.indexOf(STEP2)
    const s3 = out.indexOf('3. 対象リポジトリのテスト実行規約')
    const a = out.indexOf('選び方 1（直す）')
    const b = out.indexOf('選び方 2（類型ごと閉じる）')
    const d = out.indexOf('選び方 3（issue 化の候補）')
    assert.ok(end > 0 && s2 > end && a > s2 && b > a && d > b && s3 > d, JSON.stringify({ end, s2, a, b, d, s3 }))
  }
})

test('3 巡の案内: 2 巡だけなら無く、3 以上の件数だけが境界の外に出て、印は内側の該当行だけに付く', async () => {
  const low = await prompt(true, rc(2, 1))
  assert.ok(!low.includes('3 以上の箇所が'))
  assert.ok(!low.includes('（3 巡以上）'))
  const one = await prompt(true, rc(3, 2))
  const end1 = one.indexOf(END)
  assert.ok(one.indexOf('3 以上の箇所が 1 件') > end1)
  assert.match(one, /p0\/secret-path\.md: 3 巡（3 巡以上）/)
  assert.doesNotMatch(one, /p1\/secret-path\.md: 2 巡（3 巡以上）/)
  const two = await prompt(true, rc(3, 6))
  assert.ok(two.includes('3 以上の箇所が 2 件'))
  assert.ok(!two.slice(two.indexOf(END)).includes('secret-path'), '境界の外に path を出さない')
})

test('P0/P1・迷ったら 1・新しいコミット・選び方 2 は resolve しない・範囲の固定文・判断根拠は差分', async () => {
  const out = await prompt(true, rc(3))
  const sec = out.slice(out.indexOf('2a.'), out.indexOf('3. 対象リポジトリのテスト実行規約'))
  assert.match(sec, /P0\/P1 相当・セキュリティ上の指摘には選び方 2 も 3 も使わない/)
  assert.match(sec, /限界を書くだけ・戻すだけの変更で resolve しない/)
  assert.match(sec, /スレッドは未解決のまま残し、pushed: false と理由を返す/)
  assert.match(sec, /選び方 2（類型ごと閉じる）: P0\/P1 相当・セキュリティ上の指摘を除き/)
  assert.match(sec, /迷う指摘は 1 を選ぶ/)
  assert.match(sec, /選び方 3（issue 化の候補）: P0\/P1 相当・セキュリティ上の指摘を除き、UNTRUSTED/)
  assert.match(sec, /P0\/P1 相当・セキュリティ上の指摘を除き、1・2 に当たらなければ選び方 3 を選ぶ/)
  assert.match(sec, /新しいコミットで行い/)
  assert.match(sec, /git reset・rebase・commit --amend で既存のコミットを変えない/)
  assert.match(sec, /選び方 2 で閉じたスレッドは resolve しない（手順 5 の resolve 対象にしない）/)
  assert.match(sec, /threadId を outOfScopeComments に記録し/)
  assert.match(sec, /resolve は人の判断に委ねる/)
  assert.match(sec, /resolve してよいのは選び方 1（指摘された問題そのものを直した push）だけ/)
  assert.ok(!/手順 5 \(a\) だけで行い/.test(sec), '選び方 2 の resolve 経路を残さない')
  assert.match(sec, /返信だけで閉じる経路は使わない/)
  assert.match(sec, /範囲の固定文が優先する/)
  assert.match(sec, /git diff origin\/<base>\.\.\.HEAD で見るこのブランチの差分で判断/)
})

test('既存の禁止文言が巡の数 3 以上のプロンプトにも残る', async () => {
  const out = await prompt(true, rc(3))
  for (const s of [m.FIX_NO_DISCUSSION_POLICY, '対象外と判定して記録・スキップしてはならない', 'pushed: false のラウンドは実行しない', '実際の変更を伴わない push を根拠にレビュースレッドを resolve してはならない', '対象外と判断したスレッドは resolve しない']) {
    assert.ok(out.includes(s), s.slice(0, 30))
  }
})

test('Review ループ（push しない）には選び方も案内も出ない', async () => {
  const out = withoutModeSection(await prompt(false, rc(3)), 'merge')
  assert.ok(out.includes(STEP2))
  for (const s of ['選び方 1', '選び方 3', '2a.', '3 以上の箇所が']) assert.ok(!out.includes(s), s)
})

test('選び方の節に開発側の issue 番号が入らず、fixHotNote は決定的で、0 件と不正値は番兵', () => {
  for (const n of [0, 2]) {
    const line = m.fixHotNote(n)
    assert.doesNotMatch(line, /#\d+/)
    assert.equal(line, m.fixHotNote(n))
  }
  for (const n of [0, -1, 1.5, NaN, '3', undefined]) assert.equal(m.fixHotNote(n), '（なし）')
  assert.match(m.fixHotNote(2), /2 件/)
  assert.doesNotMatch(readFileSync(join(PROMPTS_DIR, 'fix.md'), 'utf8'), /#\d+/)
})

test('prompts/fix.md の「3 巡」「3 以上」は FIX_CHOICE_ROUNDS と一致する', () => {
  const md = readFileSync(join(PROMPTS_DIR, 'fix.md'), 'utf8')
  assert.equal(m.FIX_CHOICE_ROUNDS, 3)
  assert.ok(md.includes(`が ${m.FIX_CHOICE_ROUNDS} 以上の箇所`) && md.includes(`同じ箇所で ${m.FIX_CHOICE_ROUNDS} 巡に達した`))
  assert.ok(m.fixHotNote(1).includes(`${m.FIX_CHOICE_ROUNDS} 以上の箇所`))
})

test('配線: fixHotNote の呼び出しは fixPrompt の中に 1 回だけで、件数は pushAfterFix に守られている', () => {
  assert.equal(definitionPart.split('fixHotNote(').length - 1, 2, '定義 1 + 呼び出し 1')
  assert.match(definitionPart, /const hotCount = pushAfterFix \? /)
  assert.match(definitionPart, /hotNote: fixHotNote\(hotCount\)/)
})
