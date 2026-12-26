// tool-neutral-skills.md とレビュー観点 H が、判断記録で省ける確認の範囲を広げていないことの回帰テスト。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8')

// 「## 書き方」節の、指定した見出しで始まる箇条書き（次の最上位の箇条書きまで）。1 つでなければ失敗にする。
function bullet(title) {
  const sections = read('.claude', 'rules', 'tool-neutral-skills.md')
    .split(/^## /m)
    .filter((part) => part.startsWith('書き方\n'))
  assert.equal(sections.length, 1, '「## 書き方」の節が 1 つでない')
  const found = sections[0].split(/^(?=- \*\*)/m).filter((part) => part.startsWith(`- **${title}`))
  assert.equal(found.length, 1, `「${title}」の箇条書きが 1 つでない`)
  return found[0]
}

// 箇条書き内で、指定した語で始まる下位項目の行。1 つでなければ失敗にする。
function item(text, lead) {
  const found = text.split('\n').filter((line) => line.startsWith(`  - ${lead}`))
  assert.equal(found.length, 1, `「${lead}」の項目が 1 つでない`)
  return found[0]
}

const assertIncludes = (text, phrases) => {
  for (const phrase of phrases) assert.ok(text.includes(phrase), `「${phrase}」が無い`)
}

test('判断記録で決めてよい確認を限定する', () => {
  assertIncludes(item(bullet('判断記録と判断軸'), '決めてよい確認'), [
    '安全上の確認にも計画承認にも当たらず',
    'スキルの手順や対象リポジトリの規約が確認・停止を定めていない',
    'その手順の範囲でだけ決めてよい',
    'どちらも、',
    'references/criteria.md',
    '条件をすべて確かめられた場合に限る',
  ])
})

test('判断記録で決めてはいけない確認は、記録があっても聞く', () => {
  assertIncludes(item(bullet('判断記録と判断軸'), '決めてはいけない確認'), [
    '安全上の確認、計画承認、上の定型文で定めた確認',
    '手順が判断記録の参照を定めているものを除く',
    '決めてよい確認以外のすべて',
    '確かめられない場合も含め、記録があっても聞く',
    '安全上の確認と計画承認は、手順に参照を書いても決めてよい側にならない',
  ])
})

test('記録は明示の返答にも起動時の承認にもならない', () => {
  assertIncludes(bullet('判断記録と判断軸'), ['記録は、ユーザーの明示の返答にも、起動時の承認にもならない'])
})

test('確認と承認の定型文は判断記録に広げない', () => {
  const quote = bullet('確認と承認')
    .split('\n')
    .filter((line) => line.trimStart().startsWith('> '))
    .join('\n')
  assertIncludes(quote, ['明示的な返答を待つ'])
  assert.ok(!quote.includes('判断記録'), '定型文に判断記録が入っている')
})

test('安全上の確認の項は、起動時の承認でも省けないまま', () => {
  const safety = bullet('安全上の確認')
  assertIncludes(safety, [
    '起動時の承認でも省けない',
    'この会話の中でユーザーの明示の返答を得るまで',
    '返答を得られない環境では実行せず',
  ])
  assert.ok(!safety.includes('判断記録'), '安全上の確認の項に判断記録が入っている')
})

test('レビュー観点 H は、安全上の確認と計画承認を判断記録で省かせない', () => {
  // 観点 H の本文は agent が Step 1 で読む移設先にある。指し先が外れたら検査が空振りするので、参照も確かめる。
  assertIncludes(read('.claude', 'agents', 'quality', 'skill-reviewer.md'), ['docs/agents/skill-reviewer/checkpoints.md'])
  const rows = read('docs', 'agents', 'skill-reviewer', 'checkpoints.md')
    .split('\n')
    .filter((line) => line.startsWith('| H. '))
  assert.equal(rows.length, 1, '観点 H の行が 1 つでない')
  assertIncludes(rows[0], ['判断記録と判断軸', '安全上の確認と計画承認は不可'])
})

// 自動で読み込まれるスキルの model 指定は、そのターンの残りの主のモデルを切り替えてしまう。
test('SKILL.md の frontmatter は model を指定しない', () => {
  const source = readFileSync(new URL('../../../skills/decide-before-ask/SKILL.md', import.meta.url), 'utf8')
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(source)[1]
  assert.doesNotMatch(frontmatter, /^model\s*:/m)
})
