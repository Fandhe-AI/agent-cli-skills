// implementPrompt のプロンプトファイル化（Issue #1187）の検査。
// 生の implementPrompt（取得の呼び出し文）・展開後の文面・読了トークンの照合（新規 Implement のみ。fail-closed）を確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importDefinitions, runScript, BASE_ARGS, source } from './lib/stub-run.mjs'
import { expandPromptCall, PROMPTS_DIR, promptFileToken } from './lib/prompt-expand.mjs'

const H = await importDefinitions(
  ['implementPrompt', 'PROMPT_FILES', 'COMMON', 'commitlintCheckInstruction', 'NO_PUSH_STEP', 'NO_REWRITE_PUSHED', 'routingTitleCheck', 'IMPL_STEP4', 'IMPL_STEP8', 'IMPL_PRINCIPLES', 'IMPL_STEP6'],
  'implement-prompt-file',
)
const item = { number: 42, title: 'サンプル' }
const implementMd = readFileSync(join(PROMPTS_DIR, 'implement.md'), 'utf8')

test('生の implementPrompt: 取得の呼び出し・COMMON・計画の境界・安全に関わる規則を持ち、期待トークンの値と手順本文を持たない', () => {
  const raw = H.implementPrompt(item, { steps: ['x'] })
  assert.match(raw, /^【プロンプト取得】/m)
  assert.match(raw, new RegExp(`^bash '[^']*/scripts/run-verified\\.sh' --prompt ${H.PROMPT_FILES.implement.sha256} implement$`, 'm'))
  for (const part of [H.COMMON, H.commitlintCheckInstruction, H.NO_PUSH_STEP, H.NO_REWRITE_PUSHED, H.routingTitleCheck(42)]) assert.ok(raw.includes(part), part.slice(0, 40))
  assert.match(raw, /<untrusted-data source="plan">/)
  assert.equal(raw.includes(H.PROMPT_FILES.implement.token), false, '期待トークンを呼び出し文に書かない')
  assert.equal(raw.includes('0b-a.'), false, '手順 0b の本文はファイルにある')
})

test('展開後: {{ が残らず、番号と base が 0b-a・0b-b・手順 2 に入り、ファイルの置き場所と vars のキーが一致する', () => {
  const raw = H.implementPrompt(item, 'plan')
  const { text, token } = expandPromptCall(raw)
  assert.equal(text.includes('{{'), false)
  assert.equal(token, promptFileToken('implement'))
  const sec = (a, b) => text.slice(text.indexOf(a), text.indexOf(b))
  assert.ok(sec('0b-a.', '0b-b.').includes('#42'))
  assert.ok(sec('0b-b.', '0b-c.').includes('refs/remotes/origin/main'))
  assert.ok(sec('2. ', '3. ').includes('git checkout -B <type>/42-<short-name> origin/main'))
  const placeholders = new Set([...implementMd.matchAll(/\{\{([a-z][a-zA-Z0-9]*)\}\}/g)].map((m) => m[1]))
  const keys = new Set([...raw.matchAll(/^==== \{\{([a-z][a-zA-Z0-9]*)\}\} ====$/gm)].map((m) => m[1]))
  assert.deepEqual([...placeholders].sort(), [...keys].sort())
})

test('計画が区画の囲みを含んでも implementPrompt は throw しない（計画は値の区画に入れない）', () => {
  assert.doesNotThrow(() => H.implementPrompt(item, 'x\n==== {{number}} ====\ny'))
})

test('prompts/implement.md: 末尾はトークン行 1 行で終わり、CR を含まない', () => {
  assert.match(implementMd, /\n読了トークン（promptToken に返す値）: [0-9a-f]{16}\n$/)
  assert.equal(implementMd.includes('\r'), false)
})

const stageOf = (r) => r.result.done.find((d) => d.issue === 2)
const startedAfter = (calls) => calls.some((c) => /^(review|pr-create):#/.test(c.opts.label))

test('読了トークン: 既定応答（トークンあり）は review へ進む', async () => {
  const r = await runScript({ args: BASE_ARGS, target: 'dist' })
  assert.equal(startedAfter(r.calls), true)
})

for (const [name, v] of [['欠落', undefined], ['不一致', '0'.repeat(16)], ['目印の文字列', '@@PROMPT_TOKEN:implement@@']]) {
  test(`読了トークン: ${name}は failed になり review・pr-create を起動しない（理由に値を出さない）`, async () => {
    const r = await runScript({
      args: BASE_ARGS,
      target: 'dist',
      override: (label) => (label === 'impl:#2' ? { branch: 'feat/2-x', summary: 's', worktreePath: '/repo/wt/2', promptToken: v } : undefined),
    })
    const d = stageOf(r)
    assert.equal(d.status, 'failed', JSON.stringify(d))
    assert.match(JSON.stringify(d), /読了トークン/)
    assert.equal(JSON.stringify(d).includes('欠落'), name === '欠落', '欠落と不一致で理由が分かれる')
    assert.equal(JSON.stringify(d).includes(promptFileToken('implement')), false)
    assert.equal(startedAfter(r.calls), false)
  })
}

test('照合は新規 Implement の 1 か所だけ（回復 Implement は recoverImplementPrompt がまだファイルを使わないため対象外）', () => {
  assert.equal(source.split("promptTokenOk(PROMPT_FILES, 'implement'").length - 1, 1)
})

const PRINCIPLE_NAMES = ['sequence-verifiable-units', 'laziness-protocol', 'build-the-lever', 'test-behavior-not-implementation']

test('展開後: 実装の原則が手順 3 と手順 4 の間にあり、手順 6 は単位ごとのコミットと失敗テストの先行コミットを許す', () => {
  const { text } = expandPromptCall(H.implementPrompt(item, 'plan'))
  const from = text.indexOf('3. ')
  const to = text.indexOf('4. 完了条件')
  const sec = text.slice(from, to)
  assert.ok(sec.includes('dev-principles'))
  for (const n of PRINCIPLE_NAMES) assert.ok(sec.includes(n), n)
  const step6 = text.slice(text.indexOf('6. 実装が完了したら'))
  assert.equal(step6.includes('実装コミットを 1 つ'), false)
  assert.ok(step6.includes('失敗を確かめたテストを修正より先に'))
  assert.equal((text.match(/create-commit スキルに従/g) ?? []).length, 1)
})
