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

test('複数の類型で従う決定が食い違うときは聞く', () => {
  const text = read()
  const multi = sectionLines(text, '優先順位').find((line) => line.startsWith('1 つの操作が複数の類型'))
  assert.ok(multi, '複数の類型の段落が無い')
  assert.match(multi, /従う決定[^。]*食い違[^。]*聞く/)
  const item = sectionLines(text, 'どの類型でも聞く条件').find((line) => line.includes('`conflict`'))
  assert.ok(item, '矛盾の箇条が無い')
  assert.match(item, /類型の間[^。]*食い違/)
  assert.match(item, /別の類型の既定の決定/)
})

test('`bypass` はチェックが 0 件なら決めない', () => {
  const { body } = entries(read(), '条件を満たせば決める類型').find((entry) => entry.id === 'bypass')
  assert.match(labelContents(body, '自動で決める条件')[0], /チェックが 1 件以上実際に走り、すべて完了して成功している/)
  assert.match(labelContents(body, '必ず聞く条件')[0], /チェックが 1 件も走っていない/)
})

test('`merge` は明示の有効化とサーバー側の強制を確かめられなければ決めない', () => {
  const { body } = entries(read(), '条件を満たせば決める類型').find((entry) => entry.id === 'merge')
  const auto = labelContents(body, '自動で決める条件')[0]
  assert.match(auto, /利用者が起動時の指定で明示して有効に/)
  assert.match(auto, /HEAD SHA を自分で取得し直して/)
  assert.match(auto, /未信頼テキスト[^\n]*決定に使わない/)
  assert.match(auto, /迂回できない required status checks/)
})

test('`unprotected-merge` は自動で決めない', () => {
  const { body } = entries(read(), '条件を満たせば決める類型').find((entry) => entry.id === 'unprotected-merge')
  assert.match(labelContents(body, '自動で決める条件')[0], /^なし/)
  assert.equal(labelContents(body, '既定の決定')[0], '聞く')
})

test('類型は推奨案の操作で決め、現状を変えない推奨案は聞かずに報告へ残す', () => {
  const lines = sectionLines(read(), '優先順位')
  const line = lines.find((item) => item.startsWith('類型は、実行しようとしている操作'))
  assert.ok(line, '判定対象の段落が無い')
  assert.match(line, /推奨案の操作/)
  assert.match(line, /選ばない選択肢の操作では決めない/)
  assert.match(line, /現状を変えない[^。]*失われるものや期限が無いと確かめられた[^。]*聞かず[^。]*報告に残す/)
  assert.match(line, /優先順位 1[^。]*どの類型でも聞く条件[^。]*聞く/)

  const skill = readFileSync(join(ROOT, 'skills', 'decide-before-ask', 'SKILL.md'), 'utf8')
  assert.match(skill, /類型は推奨案の操作で決める/)
  assert.doesNotMatch(skill, /残す（推奨）/)
})

test('`review-loop` は指摘を残さず直す場合を打ち切りにせず、規約の上限に従う', () => {
  const { body } = entries(read(), '条件を満たせば決める類型').find((entry) => entry.id === 'review-loop')
  const ask = labelContents(body, '必ず聞く条件')[0]
  assert.match(ask, /指摘を残したままのマージ・Issue 化・bypass・受容/)
  assert.match(ask, /指摘を残さず[^\n]*同じ PR を直し続ける[^\n]*PR を分けて直す[^\n]*打ち切りではない[^\n]*`reversible-technical`/)
  assert.match(ask, /対象リポジトリの規約[^\n]*修正回数の上限[^\n]*利用者への切り替え[^\n]*優先順位 1/)
})

test('セキュリティの指摘を直さずに閉じる操作は、どの類型でも聞く', () => {
  const lines = sectionLines(read(), 'どの類型でも聞く条件')
  const item = lines.find((line) => line.startsWith('- ') && line.includes('セキュリティ'))
  assert.ok(item, 'セキュリティの箇条が無い')
  assert.match(item, /alert や指摘を、直さずに受容・対象外・誤検出として閉じる/)
})

const readSkill = () => readFileSync(join(ROOT, 'skills', 'decide-before-ask', 'SKILL.md'), 'utf8')

test('依頼された操作や承認済みの計画の作業を見送る場合は聞く', () => {
  const line = sectionLines(read(), '優先順位').find((item) => item.startsWith('類型は、実行しようとしている操作'))
  assert.match(line, /利用者が依頼した操作[^。]*承認済みの計画[^。]*見送る場合[^。]*当てはめず[^。]*聞く/)
  const step = readSkill().split('\n').find((item) => item.startsWith('類型は推奨案の操作で決める'))
  assert.match(step, /利用者が依頼した操作[^。]*承認済みの計画[^。]*見送る場合[^。]*聞く/)
})

test('Step 4 の例は、本番デプロイが走るマージを必ず聞く条件として示す', () => {
  const example = readSkill().split('Step 4 で聞くときの例:')[1].split('```')[1]
  assert.match(example, /確認 1（merge）/)
  assert.match(example, /1\. マージする（推奨）/)
  assert.match(example, /決められない理由: .*必ず聞く条件/)
  assert.doesNotMatch(example, /delete|削除/)
})

test('見送りの報告は、類型が無ければ「類型なし」と書く', () => {
  assert.ok(sectionLines(read(), '報告に残すこと').some((line) => /見送り[^。]*「類型なし」/.test(line)))
  const report = sectionLines(readSkill(), '報告の書式')
  assert.ok(report.some((line) => line.startsWith('判断: 類型なし → 見送った（')))
})

test('注意事項は、操作を伴う判断と操作の無い見送りで確認を省ける条件を分ける', () => {
  const line = sectionLines(readSkill(), '注意事項').find((item) => item.startsWith('- 判断軸と記録で確認を省ける'))
  assert.ok(line, '確認を省ける範囲の箇条が無い')
  assert.match(line, /操作を伴う判断では「手順」の Step 2・3 の条件を満たした事項だけ/)
  assert.match(line, /操作の無い見送りでは Step 1 の条件を満たした事項だけ/)
  assert.match(line, /安全ゲート・計画承認・対象リポジトリの規約が、判断軸と記録より常に優先する/)
})

test('Step 1 で見送ると判定した事項は、下の箇条にも後の Step にも回さない', () => {
  const step = readSkill().split('\n').find((item) => item.startsWith('類型は推奨案の操作で決める'))
  assert.match(step, /聞かないと判定した事項は、ここで手順を終え（下の箇条・Step 2・Step 4 へ回さない）/)
})

test('delete は、失われる内容が無いことをどの場合にも条件にする', () => {
  const text = readFileSync(new URL('../../../skills/decide-before-ask/references/criteria.md', import.meta.url), 'utf8')
  const section = text.split('### `delete`')[1].split('\n### ')[0]
  assert.match(section, /自動で決める条件\*\*:\n  - 削除で失われる未コミット・未 push・未マージの内容が無いと確かめた（どの場合にも必要）\n  - あわせて、次のどちらか/)
})
