// owner-label-guidance.test.mjs — Issue #897 ツリー（#901〜#906）の回帰テスト。
//
// SKILL.md の owner ラベルの判定・付与・報告の手順は、文面が壊れても実行時まで気づけない。
// 変えない契約を静的検査で固定する。各契約は「md を受けて壊れていれば throw する関数」にし、
// 実物では通ること、契約を崩した文字列では必ず失敗することを同じテストで確かめる（mutate の
// from が実物に無ければ、崩し方が空振りしているので失敗させる）。
// Step 5 のフェンスだけは、実際に bash で実行して gh の呼び出し引数を観測する（#904）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
const stripComments = (s) => s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')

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

// ---- #901: 変えない契約 ----

contract('付与できる owner ラベルは固定値だけで、Step 5 が他の値を拒否する', (md) => {
  for (const m of md.matchAll(/owner:[A-Za-z0-9_-]+/g)) {
    assert.ok(['owner:human', 'owner:joint'].includes(m[0]), `未知の owner ラベル: ${m[0]}`)
  }
  const fence = fences(step(md, 5))[0].body
  assert.match(fence, /case "\$\{LABEL_VALUE\}" in\n\s*""\|owner:human\) ;;\n\s*\*\) .*exit 1 ;;/)
}, [
  ['""|owner:human) ;;', '""|owner:human|owner:evil) ;;'],
  ['中止します。"; exit 1 ;;', '中止します。" ;;'],
])

contract('人手タスクに依存する issue は ## 前提 節の行頭 - #N で宣言する', (md) => {
  const s5 = step(md, 5)
  const md5 = fences(s5).find((f) => f.lang === 'markdown' && /^## 前提$/m.test(f.body))
  assert.ok(md5, '## 前提 の例が無い')
  assert.match(md5.body, /^- #\d+$/m)
  assert.match(s5, /行頭に `- #N`/)
}, [
  ['- #123', '#123'],
  ['行頭に `- #N`', '末尾に `#N`'],
])

contract('完了レポートの次のアクションに skipLabels の案内がある', (md) => {
  const report = fences(step(md, 7))[0].body
  const next = report.slice(report.indexOf('### 次のアクション'))
  assert.match(next, /skipLabels/)
}, [
  ['常に `skipLabels: ["owner:human","owner:joint"]` を渡す', '実際に使ったラベルだけを入れる'],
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
  assert.match(block, /取り消せない操作、公開範囲、法務、費用に関わる決定/)
  assert.match(block, /手順書、記録票、比較材料の作成/)
  assert.match(block, /元に戻せる技術判断/)
  assert.match(block, /「人の行為」と「それ以外」に分けられるか/)
  assert.doesNotMatch(s1, /自動実装できないものは `owner:human`/)
}, [
  ['<!-- owner-criteria:start -->', ''],
  ['<!-- owner-criteria:end -->', ''],
  ['- 手順書、記録票、比較材料の作成', '- 手順書の作成'],
  ['`owner:human` を付けないもの:', '付けないもの:'],
])

// ---- #903: 人の決定を起票前にまとめて聞く ----

contract('Step 1 が人の決定をまとめて確認し ## 決定事項 へ記録する', (md) => {
  const s1 = step(md, 1)
  assert.match(s1, /「人に決めてもらう事項」の一覧（各事項に選択肢と推奨案を付ける/)
  assert.match(s1, /決定だけの issue を作らず/)
  assert.match(s1, /`## 決定事項` 節/)
  assert.match(s1, /元に戻せる技術判断は確認に載せず、エージェントが既定案と根拠を `## 決定事項` へ書いて進める/)
  assert.match(s1, /`## 決定事項` に書くのは対象リポジトリの閲覧者に共有してよい要約だけにし、秘密情報、支払い情報、個人情報、非公開の契約や取引条件は転載しない。機密の根拠はアクセス制御された場所で扱い、issue には「根拠は非公開」とだけ書く/)
  assert.match(s1, /取り消せない決定で回答を得られない場合（非対話実行を含む）は、推測で進めない/)
  // 決定の回答と起票の承認は別（#917 の指摘 2）。承認が無ければ書き込まず止める
  assert.match(s1, /決定の回答と起票の承認は別で/)
  assert.match(s1, /その issue の追加を含む構成が下の確認で承認済みの場合か、起動時の指示で確認の省略が明示されている場合だけ行う/)
  assert.match(s1, /どちらでもなければ書き込まず、確認事項を報告して止める/)
  // 未回答の決定の issue は使う側より先に起票し、使う側の ## 前提 に番号を書く（指摘 3）
  assert.match(s1, /決定の issue を先に起票し、それを使うすべての issue の `## 前提` に決定の issue の番号を書く/)
  // 判定基準の文面は update-issue-tree と同期する約束を本文に持たない（指摘 7）
  assert.doesNotMatch(md, /update-issue-tree と同じ文面を保つ/)
  // tool-neutral の定型文（起動の依頼は承認にならない・非対話では止める）
  assert.match(s1, /このスキルを起動する依頼そのものは、この確認の承認にならない/)
  assert.match(s1, /非対話/)
}, [
  ['各事項に選択肢と推奨案を付ける', '各事項を付ける'],
  ['決定だけの issue を作らず', '決定ごとに issue を作り'],
  ['`## 決定事項` 節', '本文'],
  ['元に戻せる技術判断は確認に載せず', '元に戻せる技術判断も確認に載せ'],
  ['推測で進めない。', '既定案で進める。'],
  ['issue には「根拠は非公開」とだけ書く', 'issue に根拠を書く'],
  ['非公開の契約や取引条件は転載しない', ''],
  ['決定の回答と起票の承認は別で', '決定の回答があれば'],
  ['どちらでもなければ書き込まず、確認事項を報告して止める', 'どちらでもなくても起票する'],
  ['決定の issue を先に起票し、それを使うすべての issue の `## 前提` に決定の issue の番号を書く', '決定の issue を起票する'],
  ['基準は次のとおり。', '基準は次のとおり（update-issue-tree と同じ文面を保つ）。'],
  ['このスキルを起動する依頼そのものは、この確認の承認にならない', ''],
])

// ---- #904: sub-issue ごとの判定 ----

const step5Fence = (md) => fences(step(md, 5))[0].body

contract('SUB_ARGS は OWNER_LABEL を参照せず、子を持つ issue に付けないと明記する', (md) => {
  const f = stripComments(step5Fence(md))
  const block = f.slice(f.indexOf('SUB_ARGS=('), f.indexOf('SUB_URL='))
  assert.ok(block.includes('SUB_OWNER_LABEL'))
  assert.doesNotMatch(block, /(?<!SUB_)OWNER_LABEL/)
  const s1 = step(md, 1)
  assert.match(s1, /子を持つ issue には付けない/)
  assert.match(step5Fence(md), /子を持つ issue は空のまま/)
  assert.doesNotMatch(md, /各 sub-issue にも同じラベルを付ける/)
}, [
  ['SUB_ARGS+=(--label "${SUB_OWNER_LABEL}")', 'SUB_ARGS+=(--label "${OWNER_LABEL}")'],
  ['子を持つ issue には付けない', '子を持つ issue にも付ける'],
  ['子を持つ issue は空のまま', '子を持つ issue にも付ける'],
])

// Step 5 のフェンスを実際に実行し、gh の呼び出しを観測する。
// owner ラベルの値はシェルのソースへ埋め込まず、位置引数（spawnSync の引数）として渡す。
// 埋め込むと、コマンド置換を含む値が case に届く前に評価される。
// failTitle は、その title の `gh issue create` だけを失敗させる（#917 の指摘 5）。
function runStep5({ ownerLabel = '', subOwnerLabel = '', fence = step5Fence(MD), failTitle = '' }) {
  const body = fence
    .replace(/^OWNER_LABEL=""/m, () => 'OWNER_LABEL="$1"')
    .replace(/^SUB_OWNER_LABEL=""/m, () => 'SUB_OWNER_LABEL="$2"')
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-'))
  try {
    const script = `gh() {
  { printf 'GH'; printf ' [%s]' "$@"; printf '\\n'; } >> "$LOG"
  if [ "$1" = "issue" ]; then
    for a in "$@"; do [ -n "$FAIL_TITLE" ] && [ "$a" = "$FAIL_TITLE" ] && return 1; done
    echo "https://example.invalid/o/r/issues/5"
  else echo 7; fi
}
PHASE=1; MILESTONE=""; PHASE_NUMBER=9
${body}
`
    const r = spawnSync('bash', ['-c', script, 'bash', ownerLabel, subOwnerLabel], {
      env: { ...process.env, LOG: join(dir, 'log'), FAIL_TITLE: failTitle },
      encoding: 'utf8',
    })
    const log = existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').split('\n').filter((l) => l.startsWith('GH')) : []
    return { status: r.status, log, stderr: r.stderr, stdout: r.stdout }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const creates = (log) => log.filter((l) => l.startsWith('GH [issue] [create]'))
const subCreate = (log) => creates(log).find((l) => l.includes('サブタスク名'))
const childCreate = (log) => creates(log).find((l) => l.includes('タスク名]') && !l.includes('サブタスク名'))

test('Step 5 のフェンスは bash -n を通る', () => {
  const r = spawnSync('bash', ['-n'], { input: step5Fence(MD), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const bad = spawnSync('bash', ['-n'], { input: step5Fence(MD) + '\nif [[', encoding: 'utf8' })
  assert.notEqual(bad.status, 0)
})

// 子を持たない末端の子 issue だけを作る形（sub-issue の作成より前でフェンスを切る）。
const leafOnlyFence = (md) => {
  const f = step5Fence(md)
  return f.slice(0, f.indexOf('# 粒度基準'))
}

test('Step 5: 子を持たない末端の子 issue だけが owner:human を持ち、sub-issue は作られない', () => {
  const leaf = runStep5({ ownerLabel: 'owner:human', fence: leafOnlyFence(MD) })
  assert.equal(leaf.status, 0, leaf.stderr)
  assert.ok(childCreate(leaf.log).includes('[--label] [owner:human]'))
  assert.equal(subCreate(leaf.log), undefined, '末端の検証で sub-issue が作られた')
})

test('Step 5: 子を持つ親にはラベルを付けず、人手の末端 sub-issue にだけ付く', () => {
  const human = runStep5({ ownerLabel: '', subOwnerLabel: 'owner:human' })
  assert.equal(human.status, 0, human.stderr)
  assert.ok(subCreate(human.log).includes('[--label] [owner:human]'), '人の作業の sub-issue にラベルが付かない（#888 の再発）')
  assert.ok(!childCreate(human.log).includes('owner:'), '子を持つ親にラベルが付いた')

  const none = runStep5({})
  assert.ok(!creates(none.log).some((l) => l.includes('owner:')))
})

test('Step 5 の実行テストは親（子を持つ issue）へラベルを付ける壊れた手順で失敗する', () => {
  const broken = step5Fence(MD).replace('SUB_OWNER_LABEL=""', 'SUB_OWNER_LABEL=""\nOWNER_LABEL="owner:human"')
  assert.notEqual(broken, step5Fence(MD))
  const r = runStep5({ subOwnerLabel: 'owner:human', fence: broken })
  assert.ok(childCreate(r.log).includes('owner:human'), '壊れた手順では親へのラベルが観測できる')
})

test('Step 5: 固定値か空以外の owner ラベルは gh を呼ぶ前に拒否する', () => {
  for (const bad of ['owner:evil', 'owner:joint', 'x; touch /tmp/x', '$(id)']) {
    for (const key of ['ownerLabel', 'subOwnerLabel']) {
      const r = runStep5({ [key]: bad })
      assert.notEqual(r.status, 0, `${key}=${bad} が通った`)
      assert.equal(r.log.length, 0, `${key}=${bad} で gh が呼ばれた`)
    }
  }
})

test('Step 5: コマンド置換を含む owner ラベルは評価されず、拒否される', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-inj-'))
  try {
    const mark = join(dir, 'pwned')
    for (const key of ['ownerLabel', 'subOwnerLabel']) {
      const r = runStep5({ [key]: `$(touch ${mark})` })
      assert.notEqual(r.status, 0)
      assert.equal(r.log.length, 0)
      assert.ok(!existsSync(mark), `${key} のコマンド置換が評価された`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- #917 指摘 5: gh issue create の失敗で止まる ----

test('Step 5: 子 issue の作成失敗で番号抽出にも後続の書き込みにも進まない', () => {
  const r = runStep5({ failTitle: 'feat: タスク名' })
  assert.notEqual(r.status, 0)
  assert.equal(r.log.length, 1, `失敗後に gh が呼ばれた: ${r.log.join(' / ')}`)
  assert.ok(r.log[0].startsWith('GH [issue] [create]'))
})

test('Step 5: sub-issue の作成失敗で後続の書き込みに進まない', () => {
  const r = runStep5({ failTitle: 'feat: サブタスク名' })
  assert.notEqual(r.status, 0)
  const last = r.log[r.log.length - 1]
  assert.ok(last.includes('サブタスク名'), `失敗した create が最後の呼び出しではない: ${last}`)
  assert.equal(r.log.filter((l) => l.includes('サブタスク名')).length, 1)
})

test('Step 5: 失敗検査の無い手順では失敗後も書き込みが続く（実行テストが検査を捉える）', () => {
  const good = step5Fence(MD)
  const broken = good.replace(/ \|\| \{ echo "エラー: [^"]*"; exit 1; \}/g, '')
  assert.notEqual(broken, good)
  const c = runStep5({ failTitle: 'feat: タスク名', fence: broken })
  assert.ok(c.log.length > 1, '壊れた手順では失敗後も gh が呼ばれる')
  const s = runStep5({ failTitle: 'feat: サブタスク名', fence: broken })
  assert.ok(!s.log[s.log.length - 1].includes('サブタスク名'))
})

test('Step 5 の実行テストは複写する壊れた手順で失敗する', () => {
  // 親の値を複写する旧手順（#888 の形）へ、SUB_ARGS 組み立て部だけを戻す。
  // 親に値を入れた入力は、壊れた手順の複写を観測するための診断用で、有効なツリーの成功条件ではない
  const good = step5Fence(MD)
  const a = good.indexOf('SUB_ARGS=(')
  const b = good.indexOf('SUB_URL=')
  const broken = good.slice(0, a) + good.slice(a, b).replaceAll('SUB_OWNER_LABEL', 'OWNER_LABEL') + good.slice(b)
  assert.notEqual(broken, step5Fence(MD))
  const copied = runStep5({ ownerLabel: 'owner:human', subOwnerLabel: '', fence: broken })
  assert.ok(subCreate(copied.log).includes('owner:human'), '壊れた手順では複写が観測できる')
  const human = runStep5({ ownerLabel: '', subOwnerLabel: 'owner:human', fence: broken })
  assert.ok(!subCreate(human.log).includes('owner:human'), '壊れた手順では人手の sub-issue にラベルが付かない')
})

// ---- #905: 準備・人の作業・反映の分割 ----

contract('混在タスクを 3 段に分け、人の作業の雛形に 4 節がある', (md) => {
  const s1 = step(md, 1)
  assert.match(s1, /準備（エージェント[^）]*）→ 人の作業（`owner:human`）→ 反映（エージェント）の 3 段/)
  assert.match(s1, /後段の `## 前提` に前段を書いて繋ぐ/)
  assert.match(s1, /準備、人の作業、反映の順に起票する/)
  const tpl = fences(step(md, 5)).find((f) => /^## 人がやること$/m.test(f.body))
  assert.ok(tpl, '人の作業の雛形が無い')
  for (const h of ['## 人がやること', '## 使うもの', '## 結果の残し方', '## 完了の仕方']) {
    assert.match(tpl.body, new RegExp(`^${h}$`, 'm'))
  }
  assert.match(tpl.body, /close/)
  assert.doesNotMatch(tpl.body, /自動で進む/, 'close で自動で進むと断定しない')
  // 秘密情報の転載を禁じる（#917 の指摘 1）
  assert.match(tpl.body, /コメントに残すのは実施の有無・日時・成否などの非機密情報に限り、秘密情報・支払い情報・認証情報/)
  assert.match(tpl.body, /転載しない/)
  assert.match(tpl.body, /実行中の `implement-issue-tree` のランが close を検知すれば後続の issue へ進み、検知しなければ再実行したときに後続の issue へ着手する/)
  // 雛形の先頭は前提の節（準備の issue への依存）
  assert.match(tpl.body, /^## 前提\n\n- #先行 issue の番号\n\n## 人がやること\n/)
  // 先行 issue・資料が実在するときだけ書き、無ければ節ごと省く（#917 2 巡目の指摘 2）
  const s5 = step(md, 5)
  assert.match(s5, /`## 前提` は、実際に先行する issue（準備や未回答の決定の issue）がある場合にだけ書き、無ければ節ごと省く/)
  assert.match(s5, /`## 使うもの` も実際に利用できる資料だけを書き、無ければ節ごと省く/)
  assert.match(s5, /番号や資料が無いときにプレースホルダーを残さない/)
  assert.doesNotMatch(tpl.body, /準備の issue が作った/)
  assert.match(step(md, 5), /3 段は同じ親の兄弟として起票する。親を別に立てて本文に番号を書く場合は、番号が確定してから本文を編集する/)
  assert.match(section(md, /^## 注意事項/), /`owner:human` を付けて作成できないときは、ラベル無しで作らず中止する/)
}, [
  ['## 前提\n\n- #先行 issue の番号\n\n## 人がやること', '## 人がやること'],
  ['がある場合にだけ書き、無ければ節ごと省く。`## 使うもの`', 'がある場合に書く。`## 使うもの`'],
  ['も実際に利用できる資料だけを書き、無ければ節ごと省く', 'も書く'],
  ['番号や資料が無いときにプレースホルダーを残さない', ''],
  ['（実際に利用できる手順・記録票・判断材料へのリンク）', '（準備の issue が作った手順・記録票・判断材料へのリンク）'],
  ['3 段は同じ親の兄弟として起票する。', ''],
  ['番号が確定してから本文を編集する', '先に編集する'],
  ['ラベル無しで作らず中止する（', 'ラベル無しで作る（'],
  ['検知しなければ再実行したときに後続の issue へ着手する', '自動で進む'],
  ['の 3 段に分け', 'に分け'],
  ['後段の `## 前提` に前段を書いて繋ぐ', '繋ぐ'],
  ['準備、人の作業、反映の順に起票する', '人手 issue を先に起票する'],
  ['## 結果の残し方', '## 結果'],
  ['非機密情報に限り、', ''],
  ['は転載しない', 'も転載する'],
])

contract('新規起票では owner:joint を発行せず、既存の owner:joint を待たせる案内が残る', (md) => {
  const s4 = step(md, 4)
  const s5 = step(md, 5)
  for (const f of [...fences(s4), ...fences(s5)]) {
    assert.doesNotMatch(stripComments(f.body), /owner:joint/, 'フェンスに owner:joint が残っている')
  }
  assert.match(s4, /owner:joint は発行しない/)
  assert.match(s5, /既存ツリーに残る `owner:joint` も同じ `skipLabels` で待たせられる（新規には発行しない）。リポジトリに無いラベルは警告だけで実行は止まらない/)
}, [
  ['owner:joint は発行しない', 'owner:joint も発行する'],
  ['既存ツリーに残る `owner:joint` も同じ `skipLabels` で待たせられる（新規には発行しない）', ''],
  ['リポジトリに無いラベルは警告だけで実行は止まらない', ''],
  ['owner:human) COLOR="d93f0b" ;;', 'owner:human) COLOR="d93f0b" ;;\n    owner:joint) COLOR="fbca04" ;;'],
])

contract('人の作業の雛形は受け入れ条件に実施者を書かせ、基準は実施者不明を人手として扱う', (md) => {
  const tpl = fences(step(md, 5)).find((f) => /^## 人がやること$/m.test(f.body))
  assert.ok(tpl, '人の作業の雛形が無い')
  assert.match(tpl.body, /受け入れ条件には実施者を書く/)
  assert.match(tpl.body, /例: 人が〜を実施した記録がある/)
  const s1 = step(md, 1)
  assert.match(s1, /受け入れ条件から実施者を読み取れない場合は `owner:human` として扱う/)
}, [
  ['受け入れ条件には実施者を書く', '受け入れ条件を書く'],
  ['例: 人が〜を実施した記録がある', ''],
  ['実施者を読み取れない場合は `owner:human` として扱う', '実施者を読み取れない場合は付けない'],
])

// ---- #906: 完了レポート ----

contract('完了レポートに人手 issue の表・0 件文言・数え方・dryRun の案内がある', (md) => {
  const s7 = step(md, 7)
  const report = fences(s7)[0].body
  assert.match(report, /### 先に片付ける人手 issue/)
  assert.match(report, /\| issue \| やること \| 依存する後続 issue 数 \|/)
  assert.doesNotMatch(report, /close すると進む/)
  assert.match(s7, /close した数だけ着手可能になるとは限らない/)
  // 0 件判定とラベル選定は、既存 Phase を含む対象ツリー全体の open issue が基準（指摘 4）
  assert.match(report, /既存 Phase を含む対象ツリー全体の open issue を基準にする。今回起票した分だけで数えない/)
  assert.match(section(md, /^## よくある失敗/), /常に `skipLabels: \["owner:human","owner:joint"\]` を付けて実行する（無いラベルは警告だけで止まらない）/)
  assert.match(report, /人の作業なし。そのまま実行できる/)
  assert.match(s7, /ツリー内の open issue の `## 前提` を辿った推移的な後続（直接・間接にその人手 issue へ依存する open issue）の重複なしの数とする。closed issue は数えず、経由もしない。/)
  assert.match(s7, /重複なし/)
  const next = report.slice(report.indexOf('### 次のアクション'))
  assert.match(next, /`dryRun: true` を渡し/)
  assert.match(next, /常に `skipLabels: \["owner:human","owner:joint"\]` を渡す/)
  assert.doesNotMatch(md, /実際に使った|実際に付いている/)
  assert.match(next, /`notifyBlocked: true`/)
  assert.ok(next.indexOf('dryRun') < next.indexOf('skipLabels'), 'dryRun で確かめてから実行する順にする')
}, [
  ['| issue | やること | 依存する後続 issue 数 |', '| issue | やること |'],
  ['close した数だけ着手可能になるとは限らない', 'close した数だけ着手可能になる'],
  ['今回起票した分だけで数えない', ''],
  ['常に `skipLabels: ["owner:human","owner:joint"]` を付けて実行する（無いラベルは警告だけで止まらない）', '実際に付いているラベルだけを `skipLabels` に付けて実行する'],
  ['人の作業なし。そのまま実行できる', '人手なし'],
  ['ツリー内の open issue の `## 前提` を辿った推移的な後続', '直接の後続'],
  ['closed issue は数えず、経由もしない。', ''],
  ['（直接・間接にその人手 issue へ依存する open issue）', '（直接・間接にその人手 issue へ依存する issue）'],
  ['`dryRun: true` を渡し', '`dryRun` を渡し'],
  ['常に `skipLabels: ["owner:human","owner:joint"]` を渡す', '`skipLabels` に入れる'],
  ['`notifyBlocked: true` も付ける', '通知も付ける'],
])

contract('見積りの行に skipLabels があり、本実行は同じ引数から dryRun だけを外す', (md) => {
  const report = fences(step(md, 7))[0].body
  const next = report.slice(report.indexOf('### 次のアクション'))
  const est = next.split('\n').find((l) => l.startsWith('- 見積り:'))
  const run = next.split('\n').find((l) => l.startsWith('- 実装消化:'))
  assert.ok(est && run, '見積り・実装消化の行が無い')
  assert.match(est, /`dryRun: true` を渡し/)
  assert.match(est, /常に `skipLabels: \["owner:human","owner:joint"\]` を渡す（リポジトリに無いラベルは警告だけで実行に影響しない）/)
  assert.doesNotMatch(est, /phase:N/, '固定の 2 ラベルなので phase:N の注意は要らない')
  assert.doesNotMatch(run, /skipLabels/, '本実行の行で初めて skipLabels を案内してはならない')
  assert.match(run, /見積りと同じ引数から `dryRun` だけを外して実行する/)
  assert.match(run, /`notifyBlocked: true` も付ける/)
  assert.doesNotMatch(est, /notifyBlocked/, 'notifyBlocked は本実行側に置く')
}, [
  ['見積りと同じ引数から `dryRun` だけを外して実行する', '同じ引数から `dryRun` を外して実行する'],
  ['常に `skipLabels: ["owner:human","owner:joint"]` を渡す（', '実際に使ったラベルだけを入れる（'],
  ['リポジトリに無いラベルは警告だけで実行に影響しない', 'phase:N は入れない'],
  ['実装消化: 見積りと同じ引数から', '実装消化: `skipLabels` を付けて見積りと同じ引数から'],
  ['- 実装消化:', '- 実行:'],
])

// ---- ヘルパー自体の確認 ----

test('section はコードフェンス内の見出しを無視し、fences は節ごとに取り出す', () => {
  assert.ok(step(MD, 5).includes('## 人がやること'), 'フェンス内の ## を見出しとして切ってしまった')
  assert.ok(!step(MD, 5).includes('### Step 6'))
  assert.throws(() => section(MD, /^### Step 99:/))
})
