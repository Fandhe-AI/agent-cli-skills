// owner-label-guidance.test.mjs — Issue #897 ツリー（#901・#902・#904）の回帰テスト。
//
// SKILL.md の owner ラベルの判定・付与・報告の手順は、文面が壊れても実行時まで気づけない。
// 変えない契約を静的検査で固定する。各契約は「md を受けて壊れていれば throw する関数」にし、
// 実物では通ること、契約を崩した文字列では必ず失敗することを同じテストで確かめる（mutate の
// from が実物に無ければ、崩し方が空振りしているので失敗させる）。
// Step 5 のフェンスだけは、実際に bash で実行して gh の呼び出し引数を観測する（#904）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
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
  const caseRe = (v) => new RegExp(`case "\\$\\{${v}\\}" in\\n\\s*""\\|owner:human\\|owner:joint\\) ;;\\n\\s*\\*\\) .*exit 1 ;;`)
  assert.match(fence, caseRe('OWNER_LABEL'))
  // sub-issue の検証は、ブロックの内側で gh issue create の前にある
  const blockStart = fence.indexOf('if [[ "${HAS_SUB_ISSUES}" == "1" ]]; then')
  const block = fence.slice(blockStart)
  assert.ok(blockStart >= 0)
  const subCase = block.search(caseRe('SUB_OWNER_LABEL'))
  assert.ok(subCase >= 0, 'ブロック内に SUB_OWNER_LABEL の case 検証が無い')
  assert.ok(subCase < block.indexOf('gh issue create'), 'case 検証が gh issue create より後')
}, [
  ['""|owner:human|owner:joint) ;;', '""|owner:human|owner:joint|owner:evil) ;;'],
  ['中止します。"; exit 1 ;;', '中止します。" ;;'],
  ['case "${SUB_OWNER_LABEL}" in', 'case "${OWNER_LABEL}" in'],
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
  ['を使った場合は `skipLabels: ["owner:human","owner:joint"]`', 'を使った場合は `labels`'],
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
  const human = block.slice(block.indexOf('`owner:human` を付けるもの:'), block.indexOf('`owner:human` を付けないもの:'))
  assert.ok(human.includes('- 依頼者が受け入れ条件に明示した人の承認（元に戻せる判断でも）\n'), '明示された人の承認が「付けるもの」に無い')
  assert.ok(block.includes('- 元に戻せる技術判断（既定案と根拠を本文へ記録して進める。人の承認が明示されたものは、判断材料の作成と承認を別 issue に分ける）\n'), '承認を別 issue に分ける注記が無い')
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

// フェンスを実際に実行し、gh の呼び出しを観測する。
// 実物の gh・開発者の認証環境に触れないよう、一時ディレクトリの bin/ に gh のスタブ（実行可能な
// ファイル。`command gh` でも届く）と、フェンスが使うコマンドへの symlink だけを置き、それだけを
// PATH にする。環境変数は必要最小限を明示し、GH_TOKEN・GITHUB_TOKEN・BASH_ENV・ENV を継承しない。
const BASH = (process.env.PATH ?? '').split(':').map((d) => join(d, 'bash')).find((f) => existsSync(f))
const hostCmd = (name) => {
  const f = (process.env.PATH ?? '').split(':').map((d) => join(d, name)).find((x) => existsSync(x))
  assert.ok(f, `ホストに ${name} が無い`)
  return f
}
// issue の作成ごとに番号が 1 つずつ増える（最初は 5）。カウンタは一時ディレクトリのファイル $CNT に置く
// （gh は呼び出しごとに別プロセスで、隔離 PATH には cat と grep しか無いので read と printf だけで読み書きする）。
// id の取得は issue 番号から決まる値（番号 + 1000）を返す。作成・id・紐付けが sub-issue ごとに
// 食い違えば、紐付けの引数（sub_issue_id）で観測できる。
const STUB = `#!${BASH}
{ printf 'GH'; printf ' [%s]' "$@"; printf '\\n'; } >> "$LOG"
if [ "$1" = "issue" ]; then
  for a in "$@"; do [ -n "$FAIL_TITLE" ] && [ "$a" = "$FAIL_TITLE" ] && exit 1; done
  n=4
  [ -f "$CNT" ] && read -r n < "$CNT"
  n=$((n + 1))
  printf '%s\\n' "$n" > "$CNT"
  echo "https://example.invalid/o/r/issues/$n"
else
  [ -n "$FAIL_API" ] && case "$*" in *"$FAIL_API"*) exit 1 ;; esac
  case "$*" in
    *"--method POST"*) echo 7 ;;
    *)
      for a in "$@"; do
        case "$a" in */issues/[0-9]*) echo $((\${a##*/} + 1000)); exit 0 ;; esac
      done
      echo 7 ;;
  esac
fi
`

// 標準入力は閉じる。標準入力がソケット（Node の既定の pipe）だと bash は BASH_ENV を評価せず、
// 起動ファイルの混入を検査してもそもそも評価されないため素通りしてしまう。
const STDIO = ['ignore', 'pipe', 'pipe']

function runBash(script, { args = [], env = {}, cmds = ['cat', 'grep'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-'))
  try {
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), STUB, { mode: 0o755 })
    for (const c of cmds) symlinkSync(hostCmd(c), join(bin, c))
    const r = spawnSync(BASH, ['-c', script, 'bash', ...args], {
      env: { PATH: bin, HOME: dir, LOG: join(dir, 'log'), CNT: join(dir, 'count'), FAIL_TITLE: '', FAIL_API: '', ...env },
      stdio: STDIO,
      encoding: 'utf8',
    })
    const log = existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').split('\n').filter((l) => l.startsWith('GH')) : []
    return { status: r.status, log, stderr: r.stderr, stdout: r.stdout, bin }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// owner ラベルの値はシェルのソースへ埋め込まず、位置引数として渡す。
// 埋め込むと、コマンド置換を含む値が case に届く前に評価される。
// failTitle は、その title の `gh issue create` だけを失敗させる（#917 の指摘 5）。
// failApi は、引数にその文字列を含む `gh api` を失敗させる。
// hasSub は HAS_SUB_ISSUES の値（既定 0 = 末端の子）。phaseNumber が空なら PHASE_NUMBER を空にする。
function runStep5({ ownerLabel = '', subOwnerLabel = '', fence = step5Fence(MD), failTitle = '', failApi = '', hasSub = '0', phaseNumber = '9' }) {
  const body = fence
    .replace(/^OWNER_LABEL=""/m, () => 'OWNER_LABEL="$1"')
    .replace(/^([ \t]*)SUB_OWNER_LABEL=""/m, (_, indent) => `${indent}SUB_OWNER_LABEL="$2"`)
    .replace(/^HAS_SUB_ISSUES=0/m, () => 'HAS_SUB_ISSUES="$3"')
  return runBash(`PHASE=1; MILESTONE=""; PHASE_NUMBER=${phaseNumber}\n${body}\n`, {
    args: [ownerLabel, subOwnerLabel, hasSub],
    env: { FAIL_TITLE: failTitle, FAIL_API: failApi },
  })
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

test('Step 5: 子を持たない末端の子 issue だけが owner:human を持ち、sub-issue は作られない', () => {
  const leaf = runStep5({ ownerLabel: 'owner:human' })
  assert.equal(leaf.status, 0, leaf.stderr)
  assert.ok(childCreate(leaf.log).includes('[--label] [owner:human]'))
  assert.equal(subCreate(leaf.log), undefined, '末端の検証で sub-issue が作られた')
})

test('Step 5: 子を持つ親にはラベルを付けず、人手の末端 sub-issue にだけ付く', () => {
  const human = runStep5({ ownerLabel: '', subOwnerLabel: 'owner:human', hasSub: '1' })
  assert.equal(human.status, 0, human.stderr)
  assert.ok(subCreate(human.log).includes('[--label] [owner:human]'), '人の作業の sub-issue にラベルが付かない（#888 の再発）')
  assert.ok(!childCreate(human.log).includes('owner:'), '子を持つ親にラベルが付いた')

  const none = runStep5({ hasSub: '1' })
  assert.ok(!creates(none.log).some((l) => l.includes('owner:')))
})

test('Step 5 の実行テストは親（子を持つ issue）へラベルを付ける壊れた手順で失敗する', () => {
  // 親の値は拒否（最初の書き込みの前）を通り抜けた後、CHILD_ARGS へ付ける直前で入れる
  const broken = step5Fence(MD).replace('if [[ -n "${OWNER_LABEL}" ]]; then', 'OWNER_LABEL="owner:human"\nif [[ -n "${OWNER_LABEL}" ]]; then')
  assert.notEqual(broken, step5Fence(MD))
  const r = runStep5({ subOwnerLabel: 'owner:human', fence: broken, hasSub: '1' })
  assert.ok(childCreate(r.log).includes('owner:human'), '壊れた手順では親へのラベルが観測できる')
})

test('Step 5: 固定値か空以外の owner ラベルは gh を呼ぶ前に拒否する', () => {
  for (const bad of ['owner:evil', 'owner:Human', 'x; touch /tmp/x', '$(id)']) {
    const r = runStep5({ ownerLabel: bad })
    assert.notEqual(r.status, 0, `ownerLabel=${bad} が通った`)
    assert.equal(r.log.length, 0, `ownerLabel=${bad} で gh が呼ばれた`)
    // sub-issue の値は sub-issue ごとの検証が、その sub-issue の作成前に止める
    const s = runStep5({ subOwnerLabel: bad, hasSub: '1' })
    assert.notEqual(s.status, 0, `subOwnerLabel=${bad} が通った`)
    assert.equal(subCreate(s.log), undefined, `subOwnerLabel=${bad} で sub-issue が作られた`)
    assert.equal(phasePosts(s.log).length, 0, `subOwnerLabel=${bad} で Phase 親へ POST した`)
  }
})

test('Step 5: 子を持つ issue への owner ラベル指定は、書き込み 0 回で止まる', () => {
  for (const ownerLabel of ['owner:human', 'owner:joint']) {
    const r = runStep5({ ownerLabel, hasSub: '1' })
    assert.notEqual(r.status, 0, `ownerLabel=${ownerLabel} が通った`)
    assert.equal(r.log.length, 0, `gh が呼ばれた: ${r.log.join(' / ')}`)
  }
})

test('Step 5: sub-issue のブロックを繰り返すと、それぞれ自分のラベルだけが付く', () => {
  const good = step5Fence(MD)
  const open = 'if [[ "${HAS_SUB_ISSUES}" == "1" ]]; then'
  const start = good.indexOf(open)
  const end = good.indexOf('\n# 最後に子 issue')
  assert.ok(start >= 0 && end > start)
  const block = good.slice(start, end)
  const assign = '  SUB_OWNER_LABEL=""'
  assert.ok(block.includes(assign))
  const human = block.replace(assign, '  SUB_OWNER_LABEL="owner:human"')
  const fence = good.slice(0, end) + '\n' + human + good.slice(end)
  // 先頭のブロックは空のまま、2 件目の複製が人手
  const r = runStep5({ fence, hasSub: '1' })
  assert.equal(r.status, 0, r.stderr)
  const subs = creates(r.log).filter((l) => l.includes('サブタスク名'))
  assert.equal(subs.length, 2)
  assert.ok(!subs[0].includes('owner:'), `1 件目に前後のラベルが付いた: ${subs[0]}`)
  assert.ok(subs[1].includes('[--label] [owner:human]'), `2 件目に自分のラベルが付かない: ${subs[1]}`)
  // 作成・id 取得・紐付けが sub-issue ごとに独立している（2 件目の紐付けの抜け・1 件目の id の使い回しを検出する）
  assertLinkOrder(r.log, 2)
  // 逆順（人手が先）でも、後ろの自動の sub-issue にラベルが漏れない
  const fence2 = good.slice(0, start) + human + '\n' + block + good.slice(end)
  const r2 = runStep5({ fence: fence2, hasSub: '1' })
  assert.equal(r2.status, 0, r2.stderr)
  const subs2 = creates(r2.log).filter((l) => l.includes('サブタスク名'))
  assert.ok(subs2[0].includes('owner:human'))
  assert.ok(!subs2[1].includes('owner:'), `前の sub-issue のラベルが漏れた: ${subs2[1]}`)
  assertLinkOrder(r2.log, 2)
})

test('Step 5: 既存の owner:joint は固定値として受け付ける', () => {
  const r = runStep5({ ownerLabel: 'owner:joint' })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(childCreate(r.log).includes('[--label] [owner:joint]'))
})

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

contract('ラベルを付けて作成できないときは、ラベル無しで作らず中止すると注意事項にある', (md) => {
  assert.match(section(md, /^## 注意事項/), /`owner:human` を付けて作成できないときは、ラベル無しで作らず中止する/)
}, [
  ['ラベル無しで作らず中止する（', 'ラベル無しで作る（'],
])

test('Step 5: コマンド置換を含む owner ラベルは評価されず、拒否される', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-inj-'))
  try {
    const mark = join(dir, 'pwned')
    // 隔離 PATH には touch が無いので、マーカーは組み込みの printf とリダイレクトだけで作る
    const payload = `$(printf x > '${mark}')`
    // 対照: 値をフェンスのソースへ直接埋め込んだ壊れた形では、コマンド置換が評価されてマーカーができる
    const embedded = step5Fence(MD).replace(/^OWNER_LABEL=""/m, () => `OWNER_LABEL="${payload}"`)
    assert.notEqual(embedded, step5Fence(MD))
    runStep5({ fence: embedded })
    assert.ok(existsSync(mark), 'マーカーがコマンド置換の評価を検出できない（検査が空振りする）')
    rmSync(mark)
    const o = runStep5({ ownerLabel: payload })
    assert.notEqual(o.status, 0)
    assert.equal(o.log.length, 0)
    assert.ok(!existsSync(mark), 'ownerLabel のコマンド置換が評価された')
    const s = runStep5({ subOwnerLabel: payload, hasSub: '1' })
    assert.notEqual(s.status, 0)
    assert.equal(subCreate(s.log), undefined)
    assert.ok(!existsSync(mark), 'subOwnerLabel のコマンド置換が評価された')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- #917 指摘 1: 子は配下の紐付けが済んでから Phase 親へ紐付く ----

const phasePosts = (log) => log.filter((l) => l.includes('[repos/{owner}/{repo}/issues/9/sub_issues]'))
const linkPosts = (log) => log.filter((l) => l.includes('[--method] [POST]'))
const linkedId = (l) => /\[sub_issue_id=(\d+)\]/.exec(l)?.[1]

// 子 issue（番号 5）に sub-issue を n 件紐付けるとき、スタブの番号と id は次のとおり決まる。
// sub-issue は 6, 7, ... で id は番号 + 1000、子の id は 1005。
// 各 sub-issue が自分の id で 1 回ずつ子へ紐付き、子は最後に Phase 親へ 1 回だけ紐付くことを確かめる。
function assertLinkOrder(log, n) {
  const posts = linkPosts(log)
  assert.equal(posts.length, n + 1, posts.join(' / '))
  const subIds = Array.from({ length: n }, (_, i) => String(1006 + i))
  assert.deepEqual(posts.slice(0, n).map((l) => (l.includes('issues/5/sub_issues') ? linkedId(l) : l)), subIds, `sub-issue の紐付けが 1 件ずつ・作成順でない: ${posts.join(' / ')}`)
  const phase = posts.filter((l) => l.includes('issues/9/sub_issues'))
  assert.equal(phase.length, 1, 'Phase 親への POST が 1 回でない')
  assert.equal(linkedId(phase[0]), '1005', '子 issue の id で紐付いていない')
  assert.equal(posts.indexOf(phase[0]), n, 'Phase 親への POST が、すべての sub-issue の紐付けより後ではない')
}

test('Step 5: 分解ありの成功時、Phase 親への POST は sub-issue の紐付けより後に 1 回だけ', () => {
  const r = runStep5({ hasSub: '1' })
  assert.equal(r.status, 0, r.stderr)
  const posts = linkPosts(r.log)
  assert.equal(posts.length, 2, posts.join(' / '))
  assert.ok(posts[0].includes('issues/5/sub_issues'), `最初の POST が sub-issue の紐付けではない: ${posts[0]}`)
  assert.equal(phasePosts(r.log).length, 1)
  assert.ok(posts[1].includes('issues/9/sub_issues'), `最後の POST が Phase 親ではない: ${posts[1]}`)
  assertLinkOrder(r.log, 1)
})

test('Step 5: sub-issue の作成失敗・紐付け失敗はどちらも非ゼロで止まり、Phase 親へ POST しない', () => {
  for (const opt of [{ failTitle: 'feat: サブタスク名' }, { failApi: 'issues/5/sub_issues' }]) {
    const r = runStep5({ hasSub: '1', ...opt })
    assert.notEqual(r.status, 0, JSON.stringify(opt))
    assert.equal(phasePosts(r.log).length, 0, `${JSON.stringify(opt)}: Phase 親へ POST した`)
  }
})

test('Step 5: Phase 親への POST の失敗で非ゼロになる', () => {
  const r = runStep5({ failApi: 'issues/9/sub_issues' })
  assert.notEqual(r.status, 0)
  assert.equal(phasePosts(r.log).length, 1)
})

test('Step 5: 末端の子は sub-issue を作らず、Phase 親への POST が 1 回', () => {
  const r = runStep5({ hasSub: '0' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(subCreate(r.log), undefined)
  assert.equal(linkPosts(r.log).length, 1)
  assert.equal(phasePosts(r.log).length, 1)
})

test('Step 5: HAS_SUB_ISSUES が不正、または PHASE_NUMBER が空なら書き込み 0 回で止まる', () => {
  for (const hasSub of ['', '2', 'yes', '1; true']) {
    const r = runStep5({ hasSub })
    assert.notEqual(r.status, 0, `hasSub=${hasSub} が通った`)
    assert.equal(r.log.length, 0, `hasSub=${hasSub} で gh が呼ばれた`)
  }
  const r = runStep5({ phaseNumber: '' })
  assert.notEqual(r.status, 0)
  assert.equal(r.log.length, 0)
})

test('Step 5: 子 issue・sub-issue の番号が数字でなければ書き込みに進まない', () => {
  const good = step5Fence(MD)
  // URL の末尾から番号を取れない形（番号が空になる）にして、検査が止めることを確かめる
  const noNum = good.replaceAll("grep -oE '([0-9]+$)'", "grep -oE '([a-z]+$)'")
  assert.notEqual(noNum, good)
  for (const hasSub of ['0', '1']) {
    const r = runStep5({ fence: noNum, hasSub })
    assert.notEqual(r.status, 0, `hasSub=${hasSub}`)
    assert.equal(linkPosts(r.log).length, 0)
  }
  // sub-issue だけ番号が取れない形: 子の番号は通り、sub-issue の検査で止まる
  const subOnly = good.replace("SUB_NUMBER=$(printf '%s' \"${SUB_URL}\" | grep -oE '([0-9]+$)'", "SUB_NUMBER=$(printf '%s' \"${SUB_URL}\" | grep -oE '([a-z]+$)'")
  assert.notEqual(subOnly, good)
  const r = runStep5({ fence: subOnly, hasSub: '1' })
  assert.notEqual(r.status, 0)
  assert.equal(linkPosts(r.log).length, 0)
})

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
  ['（Step 5）。判定が曖昧なものは下の確認提示でユーザーに聞く。基準は', '（Step 5）。基準は'],
  ['この確認と上記の曖昧な人手タスクの確認だけ', 'この確認だけ'],
])

// ---- #917 指摘 5: gh issue create の失敗で止まる ----

test('Step 5: 子 issue の作成失敗で番号抽出にも後続の書き込みにも進まない', () => {
  const r = runStep5({ failTitle: 'feat: タスク名' })
  assert.notEqual(r.status, 0)
  assert.equal(r.log.length, 1, `失敗後に gh が呼ばれた: ${r.log.join(' / ')}`)
  assert.ok(r.log[0].startsWith('GH [issue] [create]'))
})

test('Step 5: sub-issue の作成失敗で後続の書き込みに進まない', () => {
  const r = runStep5({ failTitle: 'feat: サブタスク名', hasSub: '1' })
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
  const s = runStep5({ failTitle: 'feat: サブタスク名', fence: broken, hasSub: '1' })
  assert.ok(!s.log[s.log.length - 1].includes('サブタスク名'))
})

test('Step 5 の実行テストは複写する壊れた手順で失敗する', () => {
  // 親の値を複写する旧手順（#888 の形）へ、SUB_ARGS 組み立て部だけを戻す。
  // 親に値を入れた入力は、壊れた手順の複写を観測するための診断用で、有効なツリーの成功条件ではない
  const good = step5Fence(MD)
  const a = good.indexOf('SUB_ARGS=(')
  const b = good.indexOf('SUB_URL=')
  const copied0 = good.slice(0, a) + good.slice(a, b).replaceAll('SUB_OWNER_LABEL', 'OWNER_LABEL') + good.slice(b)
  // 複写を観測できるよう、親の値と分解の組み合わせを拒否する部分も外す
  const guard = /if \[\[ "\$\{HAS_SUB_ISSUES\}" == "1" && -n "\$\{OWNER_LABEL\}" \]\]; then\n[^\n]*\nfi\n/
  assert.match(copied0, guard)
  const broken = copied0.replace(guard, '')
  assert.notEqual(broken, copied0)
  assert.notEqual(broken, step5Fence(MD))
  const copied = runStep5({ ownerLabel: 'owner:human', subOwnerLabel: '', fence: broken, hasSub: '1' })
  assert.ok(subCreate(copied.log).includes('owner:human'), '壊れた手順では複写が観測できる')
  const human = runStep5({ ownerLabel: '', subOwnerLabel: 'owner:human', fence: broken, hasSub: '1' })
  assert.ok(!subCreate(human.log).includes('owner:human'), '壊れた手順では人手の sub-issue にラベルが付かない')
})

// ---- #917 指摘 3: 実物の gh・認証環境に触れない ----

test('フェンスの実行は実物の gh と開発者の認証環境を見ない（command gh もスタブに届く）', () => {
  const saved = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN, BASH_ENV: process.env.BASH_ENV, ENV: process.env.ENV }
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-env-'))
  try {
    const mark = join(dir, 'bash-env-ran')
    // 隔離 PATH には外部コマンドが無いので、マーカーは組み込みの printf とリダイレクトだけで作る
    writeFileSync(join(dir, 'rc'), `printf x > '${mark}'\n`)
    // 対照: 外部コマンドを解決できない PATH でも、起動ファイルが評価されればマーカーができる
    const control = spawnSync(BASH, ['-c', ':'], {
      env: { PATH: join(dir, 'no-such-dir'), BASH_ENV: join(dir, 'rc') },
      stdio: STDIO,
      encoding: 'utf8',
    })
    assert.equal(control.status, 0, control.stderr)
    assert.ok(existsSync(mark), 'マーカーが起動ファイルの評価を検出できない（検査が空振りする）')
    rmSync(mark)
    Object.assign(process.env, { GH_TOKEN: 'x', GITHUB_TOKEN: 'x', BASH_ENV: join(dir, 'rc'), ENV: join(dir, 'rc') })
    const r = runBash(
      '[ -z "${GH_TOKEN+x}${GITHUB_TOKEN+x}${BASH_ENV+x}${ENV+x}" ] || { echo LEAK; exit 3; }\n' +
      'command gh api probe\n' +
      'echo "gh=$(type -P gh)"\n',
    )
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(!existsSync(mark), 'BASH_ENV が評価された')
    assert.deepEqual(r.log, ['GH [api] [probe]'], 'command gh がスタブに届かない')
    assert.equal(r.stdout.trim().split('\n').pop(), `gh=${join(r.bin, 'gh')}`, 'PATH にスタブ以外の gh がある')
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- ヘルパー自体の確認 ----

test('section はコードフェンス内の見出しを無視し、fences は節ごとに取り出す', () => {
  assert.ok(step(MD, 5).includes('## 概要'), 'フェンス内の ## を見出しとして切ってしまった')
  assert.ok(!step(MD, 5).includes('### Step 6'))
  assert.throws(() => section(MD, /^### Step 99:/))
})
