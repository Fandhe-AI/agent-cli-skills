// verification-section.test.mjs — create-pr の Step 4 が Test plan を 3 つの小見出しで書かせることの静的回帰テスト。
//
// 契約: Summary → Test plan → Design の構成を保ち、Test plan に「実行した確認」「省いた手順と理由」
// 「未検証の範囲」をこの順で置く。後ろ 2 つは該当が無くても「なし」と書き、節を省かない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL = readFileSync(join(HERE, '..', '..', '..', 'skills', 'create-pr', 'SKILL.md'), 'utf8')

const start = SKILL.indexOf('\n### Step 4:')
const end = SKILL.indexOf('\n### Step 5:')
assert.ok(start >= 0 && end > start, 'Step 4 の区間が取れない')
const STEP4 = SKILL.slice(start, end)
const FENCE = STEP4.match(/```markdown\n([\s\S]*?)\n```/)
assert.ok(FENCE, 'Step 4 に markdown フェンスが無い')

function inOrder(text, marks) {
  let pos = -1
  for (const m of marks) {
    const i = text.indexOf(m, pos + 1)
    assert.ok(i > pos, `「${m}」が無い、または順序が違う`)
    pos = i
  }
}

test('Summary → Test plan → Design の構成を保つ', () => {
  inOrder(FENCE[1], ['## Summary', '## Test plan', '## Design'])
})

test('Test plan の中に 3 つの小見出しがこの順である', () => {
  inOrder(FENCE[1], ['## Test plan', '### 実行した確認', '### 省いた手順と理由', '### 未検証の範囲', '## Design'])
})

test('空でも省かず「なし」と書く規則がある', () => {
  const outside = STEP4.replace(FENCE[0], '')
  assert.match(outside, /省かず.*なし/)
})

test('実行した確認は新たに実行したものだけで、結果を添える', () => {
  const outside = STEP4.replace(FENCE[0], '')
  assert.match(outside, /このセッションで新たに実行/)
  assert.match(FENCE[1], /終了コード/)
})

test('よくある失敗に省く失敗の行がある', () => {
  const table = SKILL.slice(SKILL.indexOf('\n## よくある失敗'))
  assert.match(table, /未検証の範囲を書かずに欄ごと省く/)
})

test('gh pr create を含む bash フェンスは 1 つのまま', () => {
  const fences = [...SKILL.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1])
  assert.equal(fences.filter((f) => f.includes('gh pr create')).length, 1)
})
