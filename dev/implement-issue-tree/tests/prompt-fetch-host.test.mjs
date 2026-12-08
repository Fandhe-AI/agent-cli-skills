// ホストの取得関数（promptCallText・promptTokenOk・rvCmd・Issue #1186）の単体テスト。
// 純関数なので fixture の表（PROMPT_FILES と同じ形）を渡して検査する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importDefinitions } from './lib/stub-run.mjs'
import { embedPromptHashes, SRC_PATH } from '../scripts/build-workflow.mjs'
import { PROMPTS_DIR, promptFileToken } from './lib/prompt-expand.mjs'

const H = await importDefinitions(['promptCallText', 'promptTokenOk', 'rvBase', 'rvCmd', 'PROMPT_FILES', 'SCRIPT_SHA256'], 'prompt-fetch-host')
const SHA = 'a'.repeat(64)
const TOKEN = '0123456789abcdef'
const FILES = { 'plan-a': { sha256: SHA, token: TOKEN } }

test('rvCmd は launcher・期待ハッシュ・スクリプト名を並べる。rvBase は skillDir 未指定でプレースホルダ', () => {
  assert.equal(H.rvBase(), "bash '<skillDir>/scripts/run-verified.sh'")
  assert.equal(H.rvCmd('pr-push.sh'), `${H.rvBase()} ${H.SCRIPT_SHA256['pr-push.sh']} pr-push.sh`)
})

test('PROMPT_FILES: implement の sha256 と token はファイルから埋まる（目印のままではない）', () => {
  const buf = readFileSync(join(PROMPTS_DIR, 'implement.md'))
  const embedded = embedPromptHashes(readFileSync(SRC_PATH, 'utf8'), PROMPTS_DIR)
  const [, sha256, token] = /implement: \{ sha256: '([0-9a-f]{64})', token: '([0-9a-f]{16})' \}/.exec(embedded)
  assert.equal(sha256, createHash('sha256').update(buf).digest('hex'))
  assert.equal(token, promptFileToken('implement'))
  const [, mSha, mToken] = /monitor: \{ sha256: '([0-9a-f]{64})', token: '([0-9a-f]{16})' \}/.exec(embedded)
  assert.equal(mSha, createHash('sha256').update(readFileSync(join(PROMPTS_DIR, 'monitor.md'))).digest('hex'))
  assert.equal(mToken, promptFileToken('monitor'))
  for (const name of ['review', 'pr-create', 'plan', 'close', 'tree-fetch', 'declared-deps', 'prereq-probe', 'recover', 'recover-implement']) {
    const [, sha, tok] = new RegExp(`'?${name}'?: \\{ sha256: '([0-9a-f]{64})', token: '([0-9a-f]{16})' \\}`).exec(embedded)
    assert.equal(sha, createHash('sha256').update(readFileSync(join(PROMPTS_DIR, `${name}.md`))).digest('hex'), name)
    assert.equal(tok, promptFileToken(name), name)
  }
  assert.deepEqual(Object.keys(H.PROMPT_FILES).sort(), ['close', 'declared-deps', 'fix', 'implement', 'monitor', 'plan', 'pr-create', 'prereq-probe', 'recover', 'recover-implement', 'review', 'tree-fetch'])
})

test('promptCallText: 前置き・コマンド行・値の区画の形。トークンの値を呼び出し文に書かない', () => {
  const t = H.promptCallText(FILES, 'plan-a', { issueBody: 'X\nY', n: '12' })
  const lines = t.split('\n')
  assert.match(lines[0], /^【プロンプト取得】/)
  assert.equal(lines[1], `${H.rvBase()} --prompt ${SHA} plan-a`)
  assert.deepEqual(lines.slice(2), ['==== {{issueBody}} ====', 'X', 'Y', '==== {{/issueBody}} ====', '==== {{n}} ====', '12', '==== {{/n}} ===='])
  assert.equal(t.includes(TOKEN), false)
  assert.match(lines[0], /非 0 終了/)
})

test('promptCallText: 値が無ければ前置きとコマンド行だけ', () => {
  assert.equal(H.promptCallText(FILES, 'plan-a').split('\n').length, 2)
})

test('promptCallText: 未知の name・不正なキー・区画の囲みを含む値は throw', () => {
  assert.throws(() => H.promptCallText(FILES, 'nope'), /未知/)
  assert.throws(() => H.promptCallText(FILES, 'constructor'), /未知/)
  assert.throws(() => H.promptCallText(FILES, '__proto__'), /未知/)
  for (const k of ['Bad', '1a', 'a-b', 'a b', '']) assert.throws(() => H.promptCallText(FILES, 'plan-a', { [k]: 'v' }), /不正/, k)
  assert.throws(() => H.promptCallText(FILES, 'plan-a', { a: 'x\n==== {{/a}} ====\ny' }), /不正/)
})

test('promptTokenOk: 完全一致だけが真。空・undefined・目印の文字列・大文字・1 文字違い・別の型はすべて偽（トークン不一致）', () => {
  assert.equal(H.promptTokenOk(FILES, 'plan-a', TOKEN), true)
  for (const bad of ['', undefined, null, 0, {}, [TOKEN], '@@PROMPT_TOKEN:plan-a@@', TOKEN.toUpperCase(), `${TOKEN.slice(0, 15)}0`, `${TOKEN}0`, ` ${TOKEN}`, TOKEN.slice(1)]) {
    assert.equal(H.promptTokenOk(FILES, 'plan-a', bad), false, JSON.stringify(bad))
  }
  assert.equal(H.promptTokenOk(FILES, 'other', TOKEN), false)
  assert.equal(H.promptTokenOk(FILES, 'constructor', TOKEN), false)
})

test('promptTokenOk: ビルド前の目印の文字列とは決して一致しない（fail-closed）', () => {
  const unbuilt = { x: { sha256: '@@PROMPT_SHA256:x@@', token: '@@PROMPT_TOKEN:x@@' } }
  assert.equal(H.promptTokenOk(unbuilt, 'x', '@@PROMPT_TOKEN:x@@'), false)
})
