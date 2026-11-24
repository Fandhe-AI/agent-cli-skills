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
// Step 4・Step 5 の起票は scripts/create-phase-issues.sh へ移した（Issue #918）。owner の許容値と色・`## 前提` の書式は
// スクリプトの文面も検査する
const SCRIPT = join(dirname(SKILL_MD), 'scripts', 'create-phase-issues.sh')
const SH = readFileSync(SCRIPT, 'utf8')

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

// ---- #901: 変えない契約（Step 4 の spec の説明とスクリプトの文面を静的に検査する。挙動は create-phase-issues.test.mjs） ----

contract('付与できる owner ラベルは固定値だけで、Step 4 の spec の説明が他の値を持たない', (md) => {
  for (const m of md.matchAll(/owner:[A-Za-z0-9_-]+/g)) {
    assert.ok(['owner:human', 'owner:joint'].includes(m[0]), `未知の owner ラベル: ${m[0]}`)
  }
  const s4 = step(md, 4)
  const row = s4.split('\n').find((l) => l.startsWith('| `owner` |'))
  assert.ok(row, 'spec の表に owner の行が無い')
  assert.match(row, /`""`（省略と同じ）\/ `"owner:human"` \/ `"owner:joint"` のどれか/)
  // sub-issue を持つ子には付けず、sub ごとに判定する（#904）
  assert.match(s4, /\*\*sub-issue を持つ child の `owner` は `""` にし\*\*/)
  assert.match(s4, /親の値を複写しない/)
  assert.match(s4, /sub-issue を持つ child に owner を書いた spec はスクリプトが拒否する/)
}, [
  ['/ `"owner:joint"` のどれか', '/ `"owner:evil"` のどれか'],
  ['/ `"owner:joint"` のどれか', '/ `"owner:joint"` / 任意の値のどれか'],
  ['**sub-issue を持つ child の `owner` は `""` にし**', '**sub-issue を持つ child の `owner` は親と同じにし**'],
  ['（親の値を複写しない。', '（親の値を複写する。'],
  ['sub-issue を持つ child に owner を書いた spec はスクリプトが拒否する。', ''],
])

// スクリプトの文面: 許容値の一覧と色の case に固定値以外が無い。崩し方は SH に対して当てる
test('create-phase-issues.sh の owner の許容値と色の case は固定値だけで、それ以外を拒否する', () => {
  const check = (sh) => {
    for (const m of sh.matchAll(/owner:[A-Za-z0-9_-]+/g)) {
      assert.ok(['owner:human', 'owner:joint'].includes(m[0]), `未知の owner ラベル: ${m[0]}`)
    }
    assert.match(sh, /any\(\("", "owner:human", "owner:joint"\); \. == \$o\)/)
    assert.match(sh, /^ {4}owner:human\) COLOR="[0-9a-f]{6}" ;;$/m)
    assert.match(sh, /^ {4}owner:joint\) COLOR="[0-9a-f]{6}" ;;$/m)
    assert.match(sh, /^ {4}\*\) die 1 "未知の owner ラベル/m)
    assert.match(sh, /sub-issue を持つ子には owner を付けない/)
  }
  check(SH)
  for (const [from, to] of [
    ['owner:joint) COLOR=', 'owner:evil) COLOR='],
    ['"owner:human", "owner:joint"); . == $o', '"owner:human", "owner:joint", "owner:x"); . == $o'],
    ['    *) die 1 "未知の owner ラベル', '    *) continue ;; # "未知の owner ラベル'],
  ]) {
    assert.ok(SH.includes(from), `崩し方の対象が実物に無い: ${from}`)
    assert.throws(() => check(SH.split(from).join(to)), undefined, `崩しても通った: ${from}`)
  }
})

contract('人手タスクに依存する issue は ## 前提 節の行頭 - #N で宣言する', (md) => {
  const s5 = step(md, 4)
  const md5 = fences(s5).find((f) => f.lang === 'markdown' && /^## 前提$/m.test(f.body))
  assert.ok(md5, '## 前提 の例が無い')
  // `## 前提` の行から次の同位以上の見出し（## か #）またはフェンス末尾までに、行頭 - #N がある
  const lines = md5.body.split('\n')
  const at = lines.findIndex((l) => l === '## 前提')
  let end = lines.length
  for (let i = at + 1; i < lines.length; i++) if (/^#{1,2} /.test(lines[i])) { end = i; break }
  assert.match(lines.slice(at, end).join('\n'), /^- #\d+$/m, '## 前提 の節内に行頭 - #N が無い')
  assert.match(s5, /行頭に `- #N`（依存先の番号）を\n?依存の数だけ書く/)
  assert.match(s5, /`depends_on` \/ `depends_on_children` \/ `depends_on_issues`\n?に依存先を書く/)
  // #918: sub-issue を持つ child の依存は sub-issue へ継承されない（implement-issue-tree は sub-issue だけを実装する）
  assert.match(s5, /\*\*親の依存は子へ継承されない。\*\*/)
  assert.match(s5, /依存は sub-issue の `depends_on_children` に書く/)
  // スクリプトは番号を重複を除いた昇順で書く（unique）。例も同じ並びにする（create-phase-issues.test.mjs の (d) が実物の並びを検査する）
  assert.match(s5, /番号の昇順で並ぶ/)
  const nums = lines.slice(at, end).filter((l) => /^- #\d+$/.test(l)).map((l) => Number(l.slice(3)))
  assert.ok(nums.length >= 2, '## 前提 の例に番号が 2 件以上無い')
  assert.deepEqual(nums, [...new Set(nums)].sort((x, y) => x - y), `## 前提 の例が昇順でない: ${nums}`)
}, [
  ['- #123\n- #201\n- #202', '#123 #201 #202'],
  ['- #123\n- #201\n- #202', '- #201\n- #202\n- #123'],
  ['番号の昇順で並ぶ', '依存の順に並ぶ'],
  ['行頭に `- #N`（依存先の番号）を', '末尾に `#N`（依存先の番号）を'],
  ['依存の数だけ書く', '1 件だけ書く'],
  ['**親の依存は子へ継承されない。**', '**親の依存は子にも効く。**'],
  ['依存は sub-issue の `depends_on_children` に書く', '依存は親 child に書く'],
  // 番号行を後続の見出しの下へ移す
  ['## 前提\n\n- #123', '## 前提\n\n## 補足\n\n- #123'],
])

test('create-phase-issues.sh は依存を本文末尾の ## 前提 節に行頭 - #N で全件書く', () => {
  const check = (sh) => {
    assert.match(sh, /"## 前提\\n\\n" \+ \(\$deps \| map\("- #\\\(\.\)"\) \| join\("\\n"\)\)/)
    assert.match(sh, /elem\(\$k\)\.body as \$b\n {4}\| \$b \+ /)
  }
  check(SH)
  for (const [from, to] of [['map("- #\\(.)")', 'map("#\\(.)")'], ['join("\\n")) + "\\n" end', 'first) + "\\n" end'], ['| $b + (if', '| (if']]) {
    assert.ok(SH.includes(from), `崩し方の対象が実物に無い: ${from}`)
    assert.throws(() => check(SH.split(from).join(to)), undefined, `崩しても通った: ${from}`)
  }
})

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
  assert.ok(none.includes('- 公開範囲・法務・費用のいずれにも関係しない、元に戻せる技術判断（'), '公開範囲・法務・費用に関係しない旨の限定つきの元に戻せる技術判断が「付けないもの」に無い')
  assert.ok(!human.includes('手順書、記録票、比較材料の作成'), '手順書等が「付けるもの」に入っている')
  assert.ok(!human.includes('元に戻せる技術判断'), '元に戻せる技術判断が「付けるもの」に入っている')
  assert.ok(!none.includes('取り消せない操作、公開範囲、法務、費用に関わる決定'), '取り消せない操作等が「付けないもの」に入っている')
  assert.ok(human.includes('- 依頼者が受け入れ条件に明示した人の承認（元に戻せる判断でも）\n'), '明示された人の承認が「付けるもの」に無い')
  assert.ok(none.includes('- 公開範囲・法務・費用のいずれにも関係しない、元に戻せる技術判断（既定案と根拠を本文へ記録して進める。人の承認が明示されたものは、判断材料の作成と承認を別 issue に分ける）\n'), '承認を別 issue に分ける注記が「付けないもの」に無い')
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
  // 限定を外した旧文言（公開範囲・法務・費用の判断まで例外に読める）に戻す
  ['- 公開範囲・法務・費用のいずれにも関係しない、元に戻せる技術判断（', '- 元に戻せる技術判断（'],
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
  assert.match(outside, /Phase 構成・issue 数の確認と上記の曖昧な人手タスクの確認だけを承認済みとみなす/)
}, [
  ['判定が曖昧なものは下の確認提示でユーザーに聞く。基準は', '基準は'],
  ['Phase 構成・issue 数の確認と上記の曖昧な人手タスクの確認だけ', 'Phase 構成・issue 数の確認だけ'],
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

contract('協働タスクの箇条は、人の行為とそれ以外を別の子 issue に起票し、owner ラベルは sub-issue ごとに判定して sub-issue を持つ issue には付けない', (md) => {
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
  // #918: 依存は spec に書き、`## 前提` はスクリプトが組み立てる（本文に依存の見出しを持つ spec はスクリプトが拒否する）
  assert.match(bullet, /人手の作業の結果を使う issue は、spec の `depends_on` \/ `depends_on_children` \/ `depends_on_issues` に人手 issue を書く（スクリプトが `## 前提` を組み立てる）/)
  assert.match(bullet, /sub-issue を持つ child の依存は sub-issue へ継承されないので、sub-issue 自身に `depends_on_children` で書く/)
  assert.doesNotMatch(bullet, /`## 前提` に人手 issue を書く/)
  assert.doesNotMatch(bullet, /`## 前提` で依存を結ぶ/)
  // #904: 親のラベルを sub-issue へ複写しない。sub-issue を持つ issue には付けない
  assert.match(bullet, /owner ラベルは sub-issue ごとに上の基準で判定して付け、sub-issue を持つ issue には付けない/)
  assert.match(bullet, /親の値を sub-issue へ複写しない/)
  assert.match(bullet, /Step 5 のスクリプトは sub-issue を持つ子に owner を指定した spec を拒否する/)
  assert.doesNotMatch(bullet, /親と同じラベルを各 sub-issue にも付ける/)
  assert.doesNotMatch(bullet, /その下には人の行為だけを置く/)
  assert.match(bullet, /判定が異なる作業は同じ親の sub-issue にせず、Phase 親の直下に別の子 issue として並べ、spec の `depends_on` で依存を結ぶ/)
  assert.match(bullet, /`skipLabels`/)
  assert.doesNotMatch(bullet, /各 sub-issue にも同じラベルを付ける/)
}, [
  ['同じ親の sub-issue にせず別の子 issue として起票し、', '同じ親の sub-issue に分け、'],
  ['owner ラベルは sub-issue ごとに上の基準で判定して付け、sub-issue を持つ issue には付けない', 'owner ラベルを付けた issue を sub-issue に分解したら親と同じラベルを各 sub-issue にも付ける'],
  ['（親の値を sub-issue へ複写しない。', '（'],
  ['Step 5 のスクリプトは sub-issue を持つ子に owner を指定した spec を拒否する', 'Step 5 のスクリプトは owner を受け付ける'],
  ['判定が異なる作業は同じ親の sub-issue にせず、Phase 親の直下に別の子 issue として並べ、spec の `depends_on` で依存を結ぶ', '判定が異なる作業も sub-issue にしてよい'],
  ['spec の `depends_on` で依存を結ぶ', '`## 前提` で依存を結ぶ'],
  ['人手の作業の結果を使う issue は、spec の `depends_on` / `depends_on_children` / `depends_on_issues` に人手 issue を書く（スクリプトが `## 前提` を組み立てる）。', ''],
  ['spec の `depends_on` / `depends_on_children` / `depends_on_issues` に人手 issue を書く（スクリプトが `## 前提` を組み立てる）', '`## 前提` に人手 issue を書く'],
  ['sub-issue を持つ child の依存は sub-issue へ継承されないので、sub-issue 自身に `depends_on_children` で書く。', '親の依存は sub-issue にも効く。'],
  ['を組み立てる）。', 'を組み立てる）。人手タスクを sub-issue に分解した場合は各 sub-issue にも同じラベルを付ける。'],
])

// ---- #903: 人の決定を起票前にまとめて聞く（Step 1 の該当箇条・確認の段落に限って検査する） ----

const decisionBullet = (md) => {
  const lines = step(md, 1).split('\n').filter((l) => l.startsWith('- **人の決定の扱い:**'))
  assert.equal(lines.length, 1, '人の決定の扱いの箇条が 1 つではない')
  return lines[0]
}
const confirmPara = (md) => {
  const lines = step(md, 1).split('\n').filter((l) => l.startsWith('分解結果と「人に決めてもらう事項」の一覧'))
  assert.equal(lines.length, 1, '確認の段落が 1 つではない')
  return lines[0]
}

contract('確認の段落が人に決めてもらう事項を選択肢と推奨案つきで提示し、起動の依頼は承認にならない', (md) => {
  const p = confirmPara(md)
  assert.match(p, /「人に決めてもらう事項」の一覧（各事項に選択肢と推奨案を付ける。無ければ「なし」）をユーザーに提示し/)
  assert.match(p, /Phase 構成・issue 数・人に決めてもらう事項について確認する/)
  assert.match(p, /明示的な返答を待つ。選択肢は番号付きで示す/)
  assert.match(p, /このスキルを起動する依頼そのものは、この確認の承認にならない/)
  assert.match(p, /承認が無く対話もできない環境では、書き込みをせず確認事項を報告して止める/)
  assert.match(p, /人に決めてもらう事項は、回答か推奨案を採る旨の指示がある場合だけ決定済みとする/)
}, [
  ['各事項に選択肢と推奨案を付ける', '各事項を付ける'],
  ['選択肢は番号付きで示す。人に決めてもらう事項は', '人に決めてもらう事項は'],
  ['Phase 構成・issue 数・人に決めてもらう事項について確認する', 'Phase 構成・issue 数について確認する'],
  ['このスキルを起動する依頼そのものは、この確認の承認にならない', ''],
  ['人に決めてもらう事項は、回答か推奨案を採る旨の指示がある場合だけ決定済みとする', ''],
])

contract('人の決定の扱い: 決定は使う issue の ## 決定事項 へ書き、決定だけの issue を作らない', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /決定だけの issue を作らず、下の確認で起票前にまとめて聞く/)
  assert.match(b, /その決定を使う issue の本文の `## 決定事項` 節へ「- 事項: 決定内容（根拠）」の形で書く/)
}, [
  ['決定だけの issue を作らず', '決定ごとに issue を作り'],
  ['`## 決定事項` 節へ「- 事項: 決定内容（根拠）」の形で書く', '本文へ書く'],
  ['下の確認で起票前にまとめて聞く', '起票後に聞く'],
])

contract('人の決定の扱い: 共有してよい要約だけを書き、秘密・個人・非公開の条件は転載しない', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /対象リポジトリの閲覧者に共有してよい要約だけにし、秘密情報、支払い情報、個人情報、非公開の契約や取引条件は転載しない/)
  assert.match(b, /issue には「根拠は非公開」とだけ書く/)
}, [
  ['共有してよい要約だけにし、', ''],
  ['秘密情報、', ''],
  ['個人情報、', ''],
  ['非公開の契約や取引条件は転載しない', '契約条件も書く'],
  ['issue には「根拠は非公開」とだけ書く', 'issue に根拠を書く'],
])

contract('人の決定の扱い: 元に戻せる技術判断は確認に載せないが、公開範囲・法務・費用は元に戻せる形でも聞く', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /取り消せない決定、公開範囲・法務・費用に関わる決定（元に戻せる形でも聞く）、依頼者が受け入れ条件に明示した人の承認/)
  const skip = '公開範囲・法務・費用のいずれにも関係せず、依頼者が人の承認を求めていない、元に戻せる技術判断は確認に載せず、エージェントが既定案と根拠を `## 決定事項` へ書いて進める'
  assert.ok(b.includes(skip), '確認に載せない技術判断の例外に、公開範囲・法務・費用を除く限定が無い')
  // 例外の文に公開範囲・法務・費用が含まれる決定を載せない限定が掛かっている（限定が無い文面に戻っていない）
  assert.doesNotMatch(b, /(^|。)元に戻せる技術判断は確認に載せず/)
  // 「関わらず」は「関係なく」とも読め、公開範囲・法務・費用の決定まで例外に入ると解釈できるため、例外の文に使わない
  assert.doesNotMatch(b, /公開範囲・法務・費用に(関わらず|かかわらず)/)
  assert.doesNotMatch(b, /(関わらず|かかわらず)[^。]*元に戻せる技術判断は確認に載せず/)
}, [
  ['（元に戻せる形でも聞く）', ''],
  ['公開範囲・法務・費用のいずれにも関係せず、', '公開範囲・法務・費用に関わらず、'],
  ['公開範囲・法務・費用のいずれにも関係せず、依頼者が人の承認を求めていない、元に戻せる技術判断は確認に載せず', '元に戻せる技術判断は確認に載せず'],
  ['、依頼者が受け入れ条件に明示した人の承認のうち、起票の時点で方針や選択肢として回答できるものである', 'である'],
])

contract('人の決定の扱い: 人に聞くと定めたすべての決定は未回答のまま推測で進めない', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /人に聞くと定めた決定（上に挙げたすべて）で回答を得られない場合（非対話実行を含む）は、推測で進めず/)
  assert.doesNotMatch(b, /取り消せない決定で回答を得られない場合/)
}, [
  ['人に聞くと定めた決定（上に挙げたすべて）で', '取り消せない決定で'],
  ['（非対話実行を含む）は、推測で進めず', 'は、既定案で進め'],
])

contract('人の決定の扱い: 回答が無いときは書き込まずに確認事項を報告して止め、決定の issue への切り替え経路を持たない', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /人に聞くと定めた決定（上に挙げたすべて）で回答を得られない場合（非対話実行を含む）は、推測で進めず、書き込まずに確認事項を報告して止める/)
  // 削った経路の文言が箇条に戻っていない
  assert.doesNotMatch(b, /`owner:human` の issue として起票する切り替え/)
  assert.doesNotMatch(b, /決定の issue を先に起票/)
  assert.doesNotMatch(b, /決定を `owner:human` の issue/)
  assert.doesNotMatch(b, /--phase/)
  assert.doesNotMatch(b, /対象外の Phase/)
  assert.doesNotMatch(b, /確認の省略が明示されている場合だけ行う/)
}, [
  ['推測で進めず、書き込まずに確認事項を報告して止める', '既定案で進める'],
  ['書き込まずに確認事項を報告して止める', '推測せず進める'],
  ['（非対話実行を含む）は、', 'は、'],
  // 削った経路を箇条の末尾へ戻す
  ['書き込まずに確認事項を報告して止める', '書き込まずに確認事項を報告して止める。決定を `owner:human` の issue として起票する切り替えは承認済みの場合だけ行う'],
  ['書き込まずに確認事項を報告して止める', '書き込まずに確認事項を報告して止める。決定の issue を先に起票する'],
  ['書き込まずに確認事項を報告して止める', '書き込まずに確認事項を報告して止める。`--phase` で絞る'],
  ['書き込まずに確認事項を報告して止める', '書き込まずに確認事項を報告して止める。決定の issue が対象外の Phase にある場合は番号を確かめる'],
])

contract('人の決定の扱い: 人の承認が明示された判断は、元に戻せる技術判断でも確認に載せ、例外より優先する', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /人の承認が明示された判断は、元に戻せる技術判断であっても確認に載せる（下の技術判断の例外より優先する）/)
  // 優先の文は例外の文より前にある
  assert.ok(b.indexOf('例外より優先する') < b.indexOf('確認に載せず、エージェントが既定案と根拠'), '優先の文が例外の文より後にある')
  assert.match(b, /依頼者が人の承認を求めていない、元に戻せる技術判断は確認に載せず/)
}, [
  ['元に戻せる技術判断であっても確認に載せる（下の技術判断の例外より優先する）', '元に戻せる技術判断なら確認に載せない'],
  ['人の承認が明示された判断は、', ''],
  ['依頼者が人の承認を求めていない、', ''],
])

contract('人の決定の扱い: 確認で聞くのは起票前に回答できる決定、成果物を見てからの承認は判断材料の作成と承認を別 issue に分ける', (md) => {
  const b = decisionBullet(md)
  assert.match(b, /確認で聞くのは起票前に回答できる決定（方針・選択肢の選択）で、回答は、その決定を使う issue の本文の `## 決定事項` 節/)
  assert.match(b, /成果物や判断材料を見てから行う承認は、上の判定基準のとおり、判断材料の作成と承認を別 issue に分け、承認の issue を `owner:human` にし、判断材料の issue を承認の issue の spec の `depends_on` \/ `depends_on_issues` に書く/)
}, [
  ['確認で聞くのは起票前に回答できる決定（方針・選択肢の選択）で、', '確認で聞くのは決定で、'],
  ['判断材料の作成と承認を別 issue に分け、', '承認も同じ issue に含め、'],
  ['承認の issue を `owner:human` にし、', ''],
  ['判断材料の issue を承認の issue の spec の `depends_on` / `depends_on_issues` に書く', '判断材料は書かない'],
])

contract('人の決定の扱い: 起票前の確認と停止条件は起票の時点で回答できる決定に限り、成果物を見てから行う承認の回答を起票の条件にしない', (md) => {
  const b = decisionBullet(md)
  const p = confirmPara(md)
  assert.match(b, /依頼者が受け入れ条件に明示した人の承認のうち、起票の時点で方針や選択肢として回答できるものである/)
  assert.match(b, /承認そのものの回答は起票の条件にしない/)
  assert.match(b, /書き込まずに確認事項を報告して止める。止める対象は起票の時点で回答できる決定だけで、成果物や判断材料を見てから行う承認の回答は含めない/)
  assert.match(p, /人に決めてもらう事項は起票の時点で回答できる決定に限り、成果物や判断材料を見てから行う承認は、承認の対象と分け方だけを一覧に示し、その回答を起票の条件にしない/)
}, [
  // 限定を消す
  ['人の承認のうち、起票の時点で方針や選択肢として回答できるものである', '人の承認である'],
  ['（承認の対象と分け方は確認の一覧に示してよいが、承認そのものの回答は起票の条件にしない）', ''],
  ['。止める対象は起票の時点で回答できる決定だけで、成果物や判断材料を見てから行う承認の回答は含めない', ''],
  ['人に決めてもらう事項は起票の時点で回答できる決定に限り、成果物や判断材料を見てから行う承認は、承認の対象と分け方だけを一覧に示し、その回答を起票の条件にしない。', ''],
  // 成果物を見てから行う承認を停止条件に含める文へ戻す
  ['成果物や判断材料を見てから行う承認の回答は含めない', '成果物や判断材料を見てから行う承認の回答も含める'],
  ['承認そのものの回答は起票の条件にしない', '承認そのものの回答も起票の条件にする'],
  ['その回答を起票の条件にしない', 'その回答も起票の条件にする'],
])

contract('確認の段落: 了承の旨で承認済みになるのは Phase 構成・issue 数と曖昧な人手タスクの確認だけで、人に決めてもらう事項を含まない', (md) => {
  const p = confirmPara(md)
  assert.match(p, /Phase 構成・issue 数の確認と上記の曖昧な人手タスクの確認だけを承認済みとみなす（人に決めてもらう事項は含まない）/)
  assert.doesNotMatch(p, /この確認と上記の曖昧な人手タスクの確認だけを承認済みとみなす/)
  assert.match(p, /（了承の旨だけでは決定済みにならない）/)
}, [
  ['（人に決めてもらう事項は含まない）', ''],
  ['Phase 構成・issue 数の確認と上記の曖昧な人手タスクの確認だけを', 'この確認と上記の曖昧な人手タスクの確認だけを'],
  ['（了承の旨だけでは決定済みにならない）', ''],
])

contract('確認の段落: 確認を省くことの明示で省けるのは列挙した確認だけで、人に決めてもらう事項は回答か推奨案がそろうまで止める', (md) => {
  const p = confirmPara(md)
  // 省略の明示で省ける確認を列挙している（対象を限らず「確認を省いて続行してよい」とは書かない）
  assert.match(p, /が含まれている場合に限り、Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認を省いて続行してよい/)
  assert.doesNotMatch(p, /場合に限り、確認を省いて続行してよい/)
  // 人に決めてもらう事項は省略の明示では省けず、回答か推奨案を採る旨の指示がそろうまで書き込まずに止める
  assert.match(p, /確認を省くことの明示でも人に決めてもらう事項は省けず、事項ごとの回答か推奨案を採る旨の指示がそろうまで、書き込まずに止める（非対話実行では確認事項を報告して止める）/)
  // 省ける確認の列挙に、人に決めてもらう事項を入れない
  const listed = /場合に限り、([^。]*)を省いて続行してよい/.exec(p)
  assert.ok(listed, '省ける確認の列挙が無い')
  assert.doesNotMatch(listed[1], /人に決めてもらう事項/)
}, [
  // 省略の明示で人に決めてもらう事項も省けるように読める文へ戻す
  ['Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認を省いて続行してよい', '確認を省いて続行してよい'],
  // 列挙から外す
  ['Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認を省いて', 'Phase 構成・issue 数の確認、暫定の `owner:human` 判定の確認を省いて'],
  ['Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認を省いて', 'Phase 構成・issue 数の確認、曖昧な人手タスクの確認を省いて'],
  // 列挙へ人に決めてもらう事項を入れる
  ['Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認を省いて', 'Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認、人に決めてもらう事項を省いて'],
  // 止める文を外す・省けると読める文へ変える
  ['確認を省くことの明示でも人に決めてもらう事項は省けず、事項ごとの回答か推奨案を採る旨の指示がそろうまで、書き込まずに止める（非対話実行では確認事項を報告して止める）。', ''],
  ['確認を省くことの明示でも人に決めてもらう事項は省けず、', '確認を省くことの明示があれば人に決めてもらう事項も省け、'],
  ['事項ごとの回答か推奨案を採る旨の指示がそろうまで、書き込まずに止める', '既定案で続行する'],
  ['（非対話実行では確認事項を報告して止める）', ''],
])

// ---- 起票順と部分起票の範囲（Step 1 の該当箇条・段落だけを見る） ----

const orderBullet = (md) => {
  const lines = step(md, 1).split('\n').filter((l) => l.startsWith('- 各タスクの依存関係・実行順を把握する。'))
  assert.equal(lines.length, 1, '依存関係・実行順の箇条が 1 つではない')
  return lines[0]
}
const phasePara = (md) => {
  const lines = step(md, 1).split('\n').filter((l) => l.startsWith('`--phase` オプションが指定されている場合は'))
  assert.equal(lines.length, 1, '--phase の段落が 1 つではない')
  return lines[0]
}

contract('起票順: 依存される issue を担当ラベルによらず先に起票し、判断材料 → 承認 → 承認結果を使う作業の順にする', (md) => {
  const b = orderBullet(md)
  assert.match(b, /依存される issue は担当ラベル（`owner:\*` の有無）にかかわらず先に起票する。そのため依存される issue を spec の前の位置に置く（既存の issue なら `depends_on_issues` に番号を書く）/)
  assert.match(b, /判断材料の作成と人の承認を分けた場合は、判断材料 → 承認（`owner:human`）→ 承認結果を使う作業の順に置く/)
  // 人手だけを先に起票する旧い言い方を残さない
  assert.doesNotMatch(step(md, 1), /人手 issue を先に起票/)
  assert.doesNotMatch(b, /人手 issue を先に/)
  // Step 4 の spec の依存の書き方（フェンスの外）も同じ原則で、人手だけを先に起票する言い方を残さない（#918 で起票の散文は Step 4 の spec 説明へ移った）
  const prose5 = step(md, 4).split('\n').reduce((acc, l) => {
    if (/^\s*```/.test(l)) acc.fence = !acc.fence
    else if (!acc.fence) acc.lines.push(l)
    return acc
  }, { fence: false, lines: [] }).lines.join('\n')
  assert.match(prose5, /番号が要るため、依存される issue を担当ラベルにかかわらず先に起票する（Step 1 参照）。spec では `children` の前の位置に置く。/)
  assert.doesNotMatch(prose5, /人手 issue を[^。\n]*先に起票/)
  assert.doesNotMatch(step(md, 1), /人手 issue を[^。\n]*より先に起票/)
}, [
  ['依存される issue は担当ラベル（`owner:*` の有無）にかかわらず先に起票する。そのため依存される issue を spec の前の位置に置く', '人手 issue を先に起票する。そのため人手 issue を spec の前の位置に置く'],
  ['判断材料 → 承認（`owner:human`）→ 承認結果を使う作業の順', '承認結果を使う作業 → 承認（`owner:human`）→ 判断材料の順'],
  ['判断材料 → 承認（`owner:human`）→ 承認結果を使う作業の順', '承認（`owner:human`）→ 判断材料 → 承認結果を使う作業の順'],
  ['依存される issue は担当ラベル（`owner:*` の有無）にかかわらず先に起票する', '人手 issue を先に起票する'],
  // Step 4 の依存の書き方の散文を旧文言へ戻す
  ['番号が要るため、依存される issue を担当ラベルにかかわらず先に起票する（Step 1 参照）。', '番号が要るため、人手 issue を実装 issue より先に起票する。'],
])

contract('部分起票: --phase 指定時は確認事項より前に対象 Phase を確定し、その Phase の issue が使う決定だけを聞いて起票の条件にする', (md) => {
  const p = phasePara(md)
  assert.match(p, /確認事項を作る前に対象 Phase を確定し、該当 Phase のタスクのみを対象とする/)
  assert.match(p, /人に決めてもらう事項は、その Phase で起票する issue が使う決定だけを聞き、起票の条件にする（範囲外の Phase だけが使う決定が未回答でも止めない）/)
  // --phase の段落は確認の段落より前にある
  const s1 = step(md, 1)
  assert.ok(s1.indexOf(p) < s1.indexOf(confirmPara(md)), '--phase の段落が確認の段落より後にある')
}, [
  ['確認事項を作る前に対象 Phase を確定し、', ''],
  ['その Phase で起票する issue が使う決定だけを聞き、起票の条件にする', '全 Phase の決定を聞き、起票の条件にする'],
  ['（範囲外の Phase だけが使う決定が未回答でも止めない）', ''],
  ['人に決めてもらう事項は、その Phase で起票する issue が使う決定だけを聞き、起票の条件にする（範囲外の Phase だけが使う決定が未回答でも止めない）。', ''],
])

test('部分起票: --phase の段落を確認の段落の後ろへ戻すと順序の検査が失敗する', () => {
  const p = phasePara(MD)
  const moved = MD.replace(`${p}\n\n`, '').replace(confirmPara(MD), `${confirmPara(MD)}\n${p}`)
  assert.notEqual(moved, MD)
  assert.throws(() => {
    const s1 = step(moved, 1)
    assert.ok(s1.indexOf(phasePara(moved)) < s1.indexOf(confirmPara(moved)))
  })
})

// ---- ヘルパー自体の確認 ----

test('section はコードフェンス内の見出しを無視し、fences は節ごとに取り出す', () => {
  assert.ok(step(MD, 4).includes('## 前提\n\n- #123'), 'フェンス内の ## を見出しとして切ってしまった')
  assert.ok(!step(MD, 4).includes('### Step 5'))
  assert.throws(() => section(MD, /^### Step 99:/))
})
