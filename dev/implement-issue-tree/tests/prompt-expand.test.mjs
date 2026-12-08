// テスト補助 lib/prompt-expand.mjs（取得の呼び出し文を本文へ展開する）と、stub / 偽アダプタの入口への配線の回帰テスト（Issue #1186）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTmp } from './lib/tmp-track.mjs'
import { expandPromptCall, promptFileText, withPromptToken } from './lib/prompt-expand.mjs'
import { embedPromptHashes, promptToken, PROMPTS_DIR } from '../scripts/build-workflow.mjs'
import { BASE_ARGS, buildTree, importDefinitions, runScript, source } from './lib/stub-run.mjs'
import { makeFakeAdapterModule } from './lib/fake-adapter.mjs'

const H = await importDefinitions(['promptCallText', 'promptTokenOk'], 'prompt-expand')
const BODY = '手順: {{issueBody}} と {{n}} と {{unused}}\n'
const FILE = promptFileText(BODY)
const SHA = createHash('sha256').update(FILE).digest('hex')
const TOKEN = promptToken(BODY)
const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-prompt-expand-')))
mkdirSync(join(dir, 'prompts'))
writeFileSync(join(dir, 'prompts', 'plan-a.md'), FILE)
const promptsDir = join(dir, 'prompts')
const FILES = { 'plan-a': { sha256: SHA, token: TOKEN } }
const CALL = H.promptCallText(FILES, 'plan-a', { issueBody: 'X\nY', n: '12' })

test('dist 形（16 進）の呼び出しを本文へ展開し、値を {{k}} へ置換して、前後の文は保つ。トークンを返す', () => {
  const r = expandPromptCall(`前\n${CALL}\n後`, { promptsDir })
  assert.equal(r.text, `前\n手順: X\nY と 12 と {{unused}}\n${`読了トークン（promptToken に返す値）: ${TOKEN}`}\n後`)
  assert.equal(r.token, TOKEN)
  assert.equal(r.text.includes('run-verified.sh'), false)
})

test('src 形（目印）の呼び出しも展開できる。目印と名前が食い違えば throw', () => {
  const src = CALL.replace(SHA, '@@PROMPT_SHA256:plan-a@@')
  assert.equal(expandPromptCall(src, { promptsDir }).token, TOKEN)
  assert.throws(() => expandPromptCall(src.replace('@@PROMPT_SHA256:plan-a@@', '@@PROMPT_SHA256:other@@'), { promptsDir }), /名前/)
})

test('ハッシュがファイルと食い違えば throw。呼び出しが無ければ入力をそのまま返す', () => {
  assert.throws(() => expandPromptCall(CALL.replace(SHA, 'b'.repeat(64)), { promptsDir }), /sha256/)
  assert.deepEqual(expandPromptCall('ただの文', { promptsDir }), { text: 'ただの文', token: null })
})

test('値の区画が閉じていなければ throw', () => {
  assert.throws(() => expandPromptCall(`${CALL.split('\n').slice(0, -1).join('\n')}`, { promptsDir }), /閉じていない/)
})

test('withPromptToken: 既定応答にだけ足す。既に promptToken があれば触らない。非オブジェクトはそのまま', () => {
  assert.deepEqual(withPromptToken({ a: 1 }, TOKEN), { a: 1, promptToken: TOKEN })
  assert.deepEqual(withPromptToken({ promptToken: 'x' }, TOKEN), { promptToken: 'x' })
  assert.equal(withPromptToken(null, TOKEN), null)
  assert.deepEqual(withPromptToken({ a: 1 }, null), { a: 1 })
})

// agent を直接呼ぶ最小のスクリプト（stub の入口で展開されることだけを見る）
const MINI = (prompt) => `export const meta = { name: 'mini' }\nreturn await agent(${JSON.stringify(prompt)}, { label: 'plan:#2' })\n`

test('stub の入口: calls の prompt は展開後・rawPrompt は元の文。既定応答は promptToken を返し、promptTokenOk が真になる', async () => {
  process.env.IIT_TEST_PROMPTS_DIR = promptsDir
  try {
    const { result, calls } = await runScript({ args: BASE_ARGS, scriptText: MINI(CALL) })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].rawPrompt, CALL)
    assert.ok(calls[0].prompt.includes('手順: X\nY と 12'))
    assert.equal(result.promptToken, TOKEN)
    assert.equal(H.promptTokenOk(FILES, 'plan-a', result.promptToken), true)
  } finally {
    delete process.env.IIT_TEST_PROMPTS_DIR
  }
})

test('stub の入口: 誤ったトークンを返す override は promptTokenOk が偽（既定の stub が不一致の経路を覆い隠さない）', async () => {
  process.env.IIT_TEST_PROMPTS_DIR = promptsDir
  try {
    const { result } = await runScript({ args: BASE_ARGS, scriptText: MINI(CALL), override: () => ({ plan: 'p', summary: 's', promptToken: '0'.repeat(16) }) })
    assert.equal(H.promptTokenOk(FILES, 'plan-a', result.promptToken), false)
    // トークンを欠かせる試験は promptToken: undefined を明示する。キーの無い素のオブジェクトの応答には展開で得たトークンを補う
    const none = await runScript({ args: BASE_ARGS, scriptText: MINI(CALL), override: () => ({ plan: 'p', summary: 's', promptToken: undefined }) })
    assert.equal(H.promptTokenOk(FILES, 'plan-a', none.result.promptToken), false)
    const filled = await runScript({ args: BASE_ARGS, scriptText: MINI(CALL), override: () => ({ plan: 'p', summary: 's' }) })
    assert.equal(H.promptTokenOk(FILES, 'plan-a', filled.result.promptToken), true)
  } finally {
    delete process.env.IIT_TEST_PROMPTS_DIR
  }
})

test('偽アダプタの既定応答の入口でも展開して promptToken を足す', async () => {
  process.env.IIT_TEST_PROMPTS_DIR = promptsDir
  try {
    const mod = makeFakeAdapterModule({ defaults: { args: BASE_ARGS, nodes: buildTree([2]) } })
    const out = await mod.createAdapter({}).run({ prompt: CALL, label: 'plan:#2' })
    assert.equal(JSON.parse(out.text).promptToken, TOKEN)
  } finally {
    delete process.env.IIT_TEST_PROMPTS_DIR
  }
})

test('stub が評価する src は、prompts/ の目印を埋めると目印が 1 つも残らない', () => {
  assert.equal(embedPromptHashes(source, PROMPTS_DIR).includes('@@PROMPT_'), false)
})
