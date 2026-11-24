// owner-label-guidance.test.mjs — Issue #902 の回帰テスト（owner ラベルの判定基準と確認の段落）。
//
// SKILL.md の判定基準は、文面が壊れても実行時まで気づけない。変えない契約を静的検査で固定する。
// 各契約は「md を受けて壊れていれば throw する関数」にし、実物では通ること、契約を崩した文字列
// では必ず失敗することを同じテストで確かめる（mutate の from が実物に無ければ、崩し方が空振り
// しているので失敗させる）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_MD = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'create-issue-tree', 'SKILL.md')
const MD = readFileSync(SKILL_MD, 'utf8')

// 見出し単位で節を切り出す。コードフェンス内の `## 概要` 等は見出しとみなさない。
// 次の同位以上の見出しの手前までを返す。
function section(md, headingRe) {
  const lines = md.split('\n')
  let inFence = false
  let start = -1
  let level = 0
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inFence = !inFence; continue }
    if (inFence) continue
    const m = /^(#{1,6}) /.exec(lines[i])
    if (!m) continue
    if (start < 0) {
      if (headingRe.test(lines[i])) { start = i; level = m[1].length }
    } else if (m[1].length <= level) {
      return lines.slice(start, i).join('\n')
    }
  }
  if (start < 0) throw new Error(`見出しが見つからない: ${headingRe}`)
  return lines.slice(start).join('\n')
}

// 節の本文からコードフェンスを順に取り出す（インデント付きも可）。
function fences(text) {
  const out = []
  let cur = null
  for (const line of text.split('\n')) {
    const m = /^\s*```(\w*)\s*$/.exec(line)
    if (m) {
      if (cur) { out.push(cur); cur = null } else { cur = { lang: m[1], lines: [] } }
    } else if (cur) cur.lines.push(line)
  }
  return out.map((f) => ({ lang: f.lang, body: f.lines.join('\n') }))
}

const step = (md, n) => section(md, new RegExp(`^### Step ${n}:`))

// 契約を 1 つ登録する。実物は通り、mutations の各 [from, to] で失敗する。
function contract(name, check, mutations) {
  test(name, () => {
    check(MD)
    assert.ok(mutations.length > 0, '崩し方が無い契約は登録できない')
    for (const [from, to] of mutations) {
      assert.ok(MD.includes(from), `崩し方の対象が実物に無い: ${from}`)
      assert.throws(() => check(MD.split(from).join(to)), undefined, `崩しても通った: ${from}`)
    }
  })
}

// ---- #901: 変えない契約（main の Step 4・Step 5 の文面を静的に検査する。フェンスは実行しない） ----

contract('付与できる owner ラベルは固定値だけで、Step 4 の case と Step 5 の説明が他の値を持たない', (md) => {
  for (const m of md.matchAll(/owner:[A-Za-z0-9_-]+/g)) {
    assert.ok(['owner:human', 'owner:joint'].includes(m[0]), `未知の owner ラベル: ${m[0]}`)
  }
  const s4 = fences(step(md, 4)).map((f) => f.body).join('\n')
  assert.match(s4, /owner:human\) COLOR="[0-9a-f]{6}" ;;/)
  assert.match(s4, /owner:joint\) COLOR="[0-9a-f]{6}" ;;/)
  const s5 = fences(step(md, 5))[0].body
  assert.match(s5, /OWNER_LABEL は owner:human \/ owner:joint の固定値のみ。それ以外は空/)
}, [
  ['owner:joint) COLOR=', 'owner:evil) COLOR='],
  ['OWNER_LABEL は owner:human / owner:joint の固定値のみ。それ以外は空', 'OWNER_LABEL は任意の値'],
])

contract('人手タスクに依存する issue は ## 前提 節の行頭 - #N で宣言する', (md) => {
  const s5 = step(md, 5)
  const md5 = fences(s5).find((f) => f.lang === 'markdown' && /^## 前提$/m.test(f.body))
  assert.ok(md5, '## 前提 の例が無い')
  // `## 前提` の行から次の同位以上の見出し（## か #）またはフェンス末尾までに、行頭 - #N がある
  const lines = md5.body.split('\n')
  const at = lines.findIndex((l) => l === '## 前提')
  let end = lines.length
  for (let i = at + 1; i < lines.length; i++) if (/^#{1,2} /.test(lines[i])) { end = i; break }
  assert.match(lines.slice(at, end).join('\n'), /^- #\d+$/m, '## 前提 の節内に行頭 - #N が無い')
  assert.match(s5, /行頭に `- #N`/)
}, [
  ['- #123', '#123'],
  ['行頭に `- #N`（人手 issue の番号）', '末尾に `#N`（人手 issue の番号）'],
  // 番号行を後続の見出しの下へ移す
  ['## 前提\n\n- #123\n```', '## 前提\n\n## 補足\n\n- #123\n```'],
])

contract('完了レポートの次のアクションに skipLabels の案内がある', (md) => {
  const report = fences(step(md, 7))[0].body
  const next = report.slice(report.indexOf('### 次のアクション'))
  assert.ok(report.includes('### 次のアクション'), '次のアクション見出しが無い')
  const line = next.split('\n').find((l) => l.includes('skipLabels'))
  assert.ok(line, 'skipLabels の案内が無い')
  assert.ok(line.includes('owner:human'), 'skipLabels の案内に owner:human が無い')
  assert.ok(line.includes('owner:joint'), 'skipLabels の案内に owner:joint が無い')
  assert.match(line, /skipLabels: \["owner:human","owner:joint"\]/)
}, [
  ['を使った場合は `skipLabels: ["owner:human","owner:joint"]`', 'を使った場合は `labels`'],
  ['skipLabels: ["owner:human","owner:joint"]`（待ち', 'skipLabels: ["owner:joint"]`（待ち'],
  ['skipLabels: ["owner:human","owner:joint"]`（待ち', 'skipLabels: ["owner:human"]`（待ち'],
  ['### 次のアクション', '### 次の案内'],
])

// ---- #902: 判定基準 ----

contract('Step 1 の判定基準がマーカーで囲まれ、付けるもの・付けないものを持つ', (md) => {
  const s1 = step(md, 1)
  assert.equal(s1.split('<!-- owner-criteria:start -->').length - 1, 1)
  assert.equal(s1.split('<!-- owner-criteria:end -->').length - 1, 1)
  const a = s1.indexOf('<!-- owner-criteria:start -->')
  const b = s1.indexOf('<!-- owner-criteria:end -->')
  assert.ok(a < b)
  const block = s1.slice(a, b)
  assert.match(block, /`owner:human` を付けるもの:/)
  assert.match(block, /`owner:human` を付けないもの:/)
  assert.match(block, /「人の行為」と「それ以外」に分けられるか/)
  // 区間を 2 つの一覧に切り出し、各項目を対応する一覧の中で検証する
  const hi = block.indexOf('`owner:human` を付けるもの:')
  const ni = block.indexOf('`owner:human` を付けないもの:')
  assert.ok(hi >= 0 && ni > hi, '一覧の見出しの順序が崩れている')
  const human = block.slice(hi, ni)
  const none = block.slice(ni)
  assert.ok(human.includes('- 取り消せない操作、公開範囲、法務、費用に関わる決定\n'), '取り消せない操作等が「付けるもの」に無い')
  assert.ok(none.includes('- 手順書、記録票、比較材料の作成\n'), '手順書等が「付けないもの」に無い')
  assert.ok(none.includes('- 元に戻せる技術判断'), '元に戻せる技術判断が「付けないもの」に無い')
  assert.ok(!human.includes('手順書、記録票、比較材料の作成'), '手順書等が「付けるもの」に入っている')
  assert.ok(!human.includes('- 元に戻せる技術判断'), '元に戻せる技術判断が「付けるもの」に入っている')
  assert.ok(!none.includes('取り消せない操作、公開範囲、法務、費用に関わる決定'), '取り消せない操作等が「付けないもの」に入っている')
  assert.ok(human.includes('- 依頼者が受け入れ条件に明示した人の承認（元に戻せる判断でも）\n'), '明示された人の承認が「付けるもの」に無い')
  assert.ok(none.includes('- 元に戻せる技術判断（既定案と根拠を本文へ記録して進める。人の承認が明示されたものは、判断材料の作成と承認を別 issue に分ける）\n'), '承認を別 issue に分ける注記が「付けないもの」に無い')
  assert.doesNotMatch(s1, /自動実装できないものは `owner:human`/)
  // 判定基準の文面は update-issue-tree と同期する約束を本文に持たない
  assert.doesNotMatch(md, /update-issue-tree と同じ文面を保つ/)
}, [
  ['基準は次のとおり。', '基準は次のとおり（update-issue-tree と同じ文面を保つ）。'],
  ['<!-- owner-criteria:start -->', ''],
  ['<!-- owner-criteria:end -->', ''],
  ['- 手順書、記録票、比較材料の作成', '- 手順書の作成'],
  ['- 依頼者が受け入れ条件に明示した人の承認（元に戻せる判断でも）\n', ''],
  ['。人の承認が明示されたものは、判断材料の作成と承認を別 issue に分ける）', '）'],
  ['`owner:human` を付けないもの:', '付けないもの:'],
  // 付けない側の 1 項目を付与側の末尾へ移す
  ['（元に戻せる判断でも）\n\n`owner:human` を付けないもの:\n\n- 手順書、記録票、比較材料の作成\n', '（元に戻せる判断でも）\n- 手順書、記録票、比較材料の作成\n\n`owner:human` を付けないもの:\n\n'],
  // 付与側の 1 項目を付けない側へ移す
  ['- 取り消せない操作、公開範囲、法務、費用に関わる決定\n', ''],
  ['`owner:human` を付けないもの:\n\n', '`owner:human` を付けないもの:\n\n- 取り消せない操作、公開範囲、法務、費用に関わる決定\n'],
])

// ---- #917 指摘 2: 実施者不明の暫定判定は確認に含める ----

contract('実施者不明で owner:human にした判定は暫定で、起票前の確認に含める（区間の外）', (md) => {
  const s1 = step(md, 1)
  const a = s1.indexOf('<!-- owner-criteria:start -->')
  const b = s1.indexOf('<!-- owner-criteria:end -->')
  const inside = s1.slice(a, b)
  const outside = s1.slice(0, a) + s1.slice(b)
  assert.match(inside, /受け入れ条件から実施者を読み取れない場合は `owner:human` として扱う/)
  assert.doesNotMatch(inside, /暫定/)
  const para = outside.split('\n').find((l) => l.includes('暫定'))
  assert.ok(para, '区間の外に暫定の記述が無い')
  assert.match(para, /実施者を読み取れず `owner:human` にした判定は暫定/)
  assert.match(para, /確認を省くことの明示が無ければ/)
  assert.match(para, /該当 issue とラベル案を起票前のこの確認に含める/)
  assert.match(para, /上記の曖昧な人手タスクの確認/)
  assert.match(para, /非対話実行では、上記のとおり書き込まず報告して止める/)
}, [
  ['実施者を読み取れず `owner:human` にした判定は暫定であり、', '実施者を読み取れず `owner:human` にした判定であり、'],
  ['該当 issue とラベル案を起票前のこの確認に含める', '該当 issue を確認に含める'],
  ['<!-- owner-criteria:end -->', '暫定\n<!-- owner-criteria:end -->'],
])

// ---- #917 指摘 2: 判定が曖昧なものの確認は区間の外に残る ----

contract('判定が曖昧なものは確認提示でユーザーに聞く一般則が、区間の外（人手タスクの判定の箇条）に残る', (md) => {
  const s1 = step(md, 1)
  const a = s1.indexOf('<!-- owner-criteria:start -->')
  const b = s1.indexOf('<!-- owner-criteria:end -->')
  const inside = s1.slice(a, b)
  const outside = s1.slice(0, a) + s1.slice(b)
  assert.ok(!inside.includes('下の確認提示でユーザーに聞く'))
  // 協働タスクの箇条にも同じ文があるので、人手タスクの判定の箇条に置かれていることを見る
  const bullet = outside.split('\n').find((l) => l.startsWith('- **人手タスクの判定:**'))
  assert.ok(bullet, '人手タスクの判定の箇条が無い')
  assert.ok(bullet.includes('判定が曖昧なものは下の確認提示でユーザーに聞く。'))
  assert.match(outside, /この確認と上記の曖昧な人手タスクの確認だけを承認済みとみなす/)
}, [
  ['判定が曖昧なものは下の確認提示でユーザーに聞く。基準は', '基準は'],
  ['この確認と上記の曖昧な人手タスクの確認だけ', 'この確認だけ'],
])

// ---- #917 レビュー指摘: 実機の付与条件と、人の行為とそれ以外の分け方 ----

contract('実機・物理機材は人の操作が要る場合だけ付与側にあり、エージェントが操作できる機材での測定の自動実行は付けない側に残る', (md) => {
  const s1 = step(md, 1)
  const a = s1.indexOf('<!-- owner-criteria:start -->')
  const b = s1.indexOf('<!-- owner-criteria:end -->')
  const block = s1.slice(a, b)
  const human = block.slice(block.indexOf('`owner:human` を付けるもの:'), block.indexOf('`owner:human` を付けないもの:'))
  const none = block.slice(block.indexOf('`owner:human` を付けないもの:'))
  assert.ok(human.includes('- 人の操作が要る実機や物理機材での作業、エージェントが触れない環境での操作（本文が人の担当と明記しているものを含む。エージェントが操作できる機材での測定の自動実行は付けない側）\n'), '実機の付与条件が人の操作に限られていない')
  assert.doesNotMatch(human, /^- 実機、物理機材、/m)
  assert.match(none, /測定の自動実行/)
}, [
  ['- 人の操作が要る実機や物理機材での作業、', '- 実機、物理機材、'],
  ['エージェントが操作できる機材での測定の自動実行は付けない側', '測定は付けない側'],
  ['調査、測定の自動実行、結果の整理', '調査、結果の整理'],
])

contract('協働タスクの箇条は、人の行為とそれ以外を別の子 issue に起票し、owner ラベル付き issue の sub-issue は全件が親と同じ判定の場合だけに限る', (md) => {
  const s1 = step(md, 1)
  const a = s1.indexOf('<!-- owner-criteria:start -->')
  const b = s1.indexOf('<!-- owner-criteria:end -->')
  const outside = s1.slice(0, a) + s1.slice(b)
  const bullet = outside.split('\n').find((l) => l.startsWith('- **協働タスク:**'))
  assert.ok(bullet, '協働タスクの箇条が無い')
  assert.match(bullet, /`owner:joint`/)
  assert.ok(bullet.includes('判定が曖昧なものは下の確認提示でユーザーに聞く。'))
  assert.match(bullet, /子孫へは継承されない/)
  assert.match(bullet, /同じ親の sub-issue にせず別の子 issue として起票し、issue ごとに上の基準で判定する/)
  assert.match(bullet, /`## 前提` に人手 issue を書く/)
  assert.match(bullet, /Step 5 が親と同じラベルを各 sub-issue にも付ける/)
  assert.doesNotMatch(bullet, /その下には人の行為だけを置く/)
  assert.match(bullet, /sub-issue に分解してよいのは、.*すべての sub-issue が親と同じ判定（同じ owner ラベル）になる場合だけ/)
  assert.match(bullet, /判定が異なる作業は sub-issue にせず、Phase 親の直下に別の子 issue として並べ、`## 前提` で依存を結ぶ/)
  assert.match(bullet, /`skipLabels`/)
  assert.doesNotMatch(bullet, /各 sub-issue にも同じラベルを付ける/)
}, [
  ['同じ親の sub-issue にせず別の子 issue として起票し、', '同じ親の sub-issue に分け、'],
  ['すべての sub-issue が親と同じ判定（同じ owner ラベル）になる場合だけとする', 'その下には人の行為だけを置く'],
  ['判定が異なる作業は sub-issue にせず、Phase 親の直下に別の子 issue として並べ、`## 前提` で依存を結ぶ', '判定が異なる作業も sub-issue にしてよい'],
  ['人手の作業の結果を使う issue は `## 前提` に人手 issue を書く。', ''],
  ['人手 issue を書く。', '人手 issue を書く。人手タスクを sub-issue に分解した場合は各 sub-issue にも同じラベルを付ける。'],
])

// ---- ヘルパー自体の確認 ----

test('section はコードフェンス内の見出しを無視し、fences は節ごとに取り出す', () => {
  assert.ok(step(MD, 5).includes('## 概要'), 'フェンス内の ## を見出しとして切ってしまった')
  assert.ok(!step(MD, 5).includes('### Step 6'))
  assert.throws(() => section(MD, /^### Step 99:/))
})
