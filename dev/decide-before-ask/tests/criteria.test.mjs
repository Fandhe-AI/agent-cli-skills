// references/criteria.md が、類型の定数と過不足なく対応し、各類型に必要な項目を持つことの回帰テスト。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ALWAYS_ASK_CATEGORIES, DECIDABLE_CATEGORIES } from '../../../skills/decide-before-ask/scripts/lib/decision-records.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const read = () => readFileSync(join(ROOT, 'skills', 'decide-before-ask', 'references', 'criteria.md'), 'utf8')

const SECTIONS = [
  ['必ず聞く類型', ALWAYS_ASK_CATEGORIES],
  ['条件を満たせば決める類型', DECIDABLE_CATEGORIES],
]
const LABELS = ['自動で決める条件', '既定の決定', '必ず聞く条件']
const HEADING = /^### `([a-z-]+)`（[^（）]+）$/

// 指定した `## ` 節の本文行。節が 1 つでなければ失敗にする。
function sectionLines(text, title) {
  const parts = text.split(/^## /m).filter((part) => part.split('\n')[0] === title)
  assert.equal(parts.length, 1, `「## ${title}」の節が 1 つでない`)
  return parts[0].split('\n').slice(1)
}

// 節内の `### ` ごとに { id, body } を返す。固定の形でない見出しは失敗にする。
function entries(text, title) {
  const found = []
  for (const line of sectionLines(text, title)) {
    if (line.startsWith('### ')) {
      const match = HEADING.exec(line)
      assert.ok(match, `見出しが固定の形でない: ${line}`)
      found.push({ id: match[1], body: [] })
    } else {
      found.at(-1)?.body.push(line)
    }
  }
  return found
}

// ラベル行の内容は、同じ行の文か、続く字下げした箇条書き。
function labelContents(body, label) {
  const prefix = `- **${label}**:`
  return body.flatMap((line, i) => {
    if (!line.startsWith(prefix)) return []
    const rest = body.slice(i + 1)
    const end = rest.findIndex((next) => !/^\s+- \S/.test(next))
    return [[line.slice(prefix.length), ...rest.slice(0, end === -1 ? rest.length : end)].join('\n').trim()]
  })
}

for (const [title, categories] of SECTIONS) {
  test(`「${title}」の識別子が定数と過不足・重複なく一致する`, () => {
    const ids = entries(read(), title).map((entry) => entry.id)
    assert.deepEqual(ids.sort(), [...categories].sort())
  })

  test(`「${title}」の各類型に 3 ラベルが 1 回ずつあり、内容がある`, () => {
    for (const { id, body } of entries(read(), title)) {
      for (const label of LABELS) {
        const contents = labelContents(body, label)
        assert.equal(contents.length, 1, `${id}: 「${label}」が 1 回でない`)
        assert.notEqual(contents[0], '', `${id}: 「${label}」の内容が空`)
      }
    }
  })
}

test('類型の見出しは 2 つの節の外に無い', () => {
  const text = read()
  const inside = SECTIONS.reduce((sum, [title]) => sum + entries(text, title).length, 0)
  assert.equal(text.split('\n').filter((line) => line.startsWith('### ')).length, inside)
})
