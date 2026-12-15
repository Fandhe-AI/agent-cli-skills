// SKILL.md の引数テンプレート（プレースホルダ入りの ```json ブロック）が JSON として解析できることの回帰テスト。
// 値のプレースホルダは文字列として書かれているため、そのまま JSON.parse に通る。行末のカンマ抜けのような
// 追記時の崩れ（models の次へ securityReview を足したときに起きた）を拾う。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSkillDetails } from './lib/skill-details.mjs'

const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'SKILL.md'), 'utf8')
const blocks = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1])

test('SKILL.md の ```json ブロックはすべて JSON として解析できる', () => {
  assert.ok(blocks.length >= 3, `json ブロックが見つからない: ${blocks.length}`)
  for (const b of blocks) assert.doesNotThrow(() => JSON.parse(b), b.slice(0, 80))
})

test('引数テンプレート: scriptPath と args を持ち、args のキーが重複しない・securityReview と models を含む', () => {
  const tpl = blocks.find((b) => b.includes('"<このスキルディレクトリ>/scripts/implement-issue-tree.js"'))
  assert.ok(tpl, '引数テンプレートのブロックが見つからない')
  const parsed = JSON.parse(tpl)
  assert.equal(typeof parsed.scriptPath, 'string')
  const keys = Object.keys(parsed.args)
  for (const k of ['parent', 'skillDir', 'agentCallLimit', 'models', 'securityReview']) assert.ok(keys.includes(k), k)
  const written = [...tpl.matchAll(/^ {4}"([A-Za-z]+)":/gm)].map((m) => m[1])
  assert.deepEqual(written, keys, '同じキーを 2 回書いていない（JSON.parse は後勝ちで黙って潰す）')
  for (const v of Object.values(parsed.args)) assert.equal(typeof v, 'string', 'プレースホルダは文字列')
})

// 引数テンプレートのプレースホルダ全文は SKILL.md から references/skill-details*.md（索引と主題別ファイル）へ逐語で移した。
// 移動先の json ブロックも同じ強度で検査する（外すと移した範囲の崩れを拾えなくなる）。
const details = readSkillDetails(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree'))
const detailBlocks = [...details.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1])

test('skill-details.md の ```json ブロックはすべて JSON として解析できる', () => {
  assert.ok(detailBlocks.length >= 1, `json ブロックが見つからない: ${detailBlocks.length}`)
  for (const b of detailBlocks) assert.doesNotThrow(() => JSON.parse(b), b.slice(0, 80))
})

test('skill-details.md の引数テンプレート（全文）: キーが重複せず、SKILL.md のテンプレートと同じキー集合・順序を持つ', () => {
  const tpl = detailBlocks.find((b) => b.includes('"<このスキルディレクトリ>/scripts/implement-issue-tree.js"'))
  assert.ok(tpl, '移動先に引数テンプレートのブロックが見つからない')
  const parsed = JSON.parse(tpl)
  const keys = Object.keys(parsed.args)
  const written = [...tpl.matchAll(/^ {4}"([A-Za-z]+)":/gm)].map((m) => m[1])
  assert.deepEqual(written, keys, '同じキーを 2 回書いていない（JSON.parse は後勝ちで黙って潰す）')
  for (const v of Object.values(parsed.args)) assert.equal(typeof v, 'string', 'プレースホルダは文字列')
  const main = JSON.parse(blocks.find((b) => b.includes('"<このスキルディレクトリ>/scripts/implement-issue-tree.js"')))
  assert.deepEqual(keys, Object.keys(main.args), '要約版（SKILL.md）と全文版（skill-details.md）で args のキーが一致する')
})
