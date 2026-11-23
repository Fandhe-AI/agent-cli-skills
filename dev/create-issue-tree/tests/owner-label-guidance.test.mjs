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
  assert.match(fence, /case "\$\{LABEL_VALUE\}" in\n\s*""\|owner:human\|owner:joint\) ;;\n\s*\*\) .*exit 1 ;;/)
}, [
  ['""|owner:human|owner:joint) ;;', '""|owner:human|owner:joint|owner:evil) ;;'],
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
  assert.doesNotMatch(s1, /自動実装できないものは `owner:human`/)
  // 判定基準の文面は update-issue-tree と同期する約束を本文に持たない
  assert.doesNotMatch(md, /update-issue-tree と同じ文面を保つ/)
}, [
  ['基準は次のとおり。', '基準は次のとおり（update-issue-tree と同じ文面を保つ）。'],
  ['<!-- owner-criteria:start -->', ''],
  ['<!-- owner-criteria:end -->', ''],
  ['- 手順書、記録票、比較材料の作成', '- 手順書の作成'],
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
const STUB = `#!${BASH}
{ printf 'GH'; printf ' [%s]' "$@"; printf '\\n'; } >> "$LOG"
if [ "$1" = "issue" ]; then
  for a in "$@"; do [ -n "$FAIL_TITLE" ] && [ "$a" = "$FAIL_TITLE" ] && exit 1; done
  for a in "$@"; do case "$a" in *サブタスク名*) echo "https://example.invalid/o/r/issues/6"; exit 0 ;; esac; done
  echo "https://example.invalid/o/r/issues/5"
else
  [ -n "$FAIL_API" ] && case "$*" in *"$FAIL_API"*) exit 1 ;; esac
  case "$*" in *"/sub_issues?per_page=1"*) echo "$PHASE_CHILDREN"; exit 0 ;; esac
  echo 7
fi
`

function runBash(script, { args = [], env = {}, cmds = ['cat', 'grep'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-'))
  try {
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), STUB, { mode: 0o755 })
    for (const c of cmds) symlinkSync(hostCmd(c), join(bin, c))
    const r = spawnSync(BASH, ['-c', script, 'bash', ...args], {
      env: { PATH: bin, HOME: dir, LOG: join(dir, 'log'), FAIL_TITLE: '', FAIL_API: '', PHASE_CHILDREN: '2', ...env },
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
function runStep5({ ownerLabel = '', subOwnerLabel = '', fence = step5Fence(MD), failTitle = '', failApi = '' }) {
  const body = fence
    .replace(/^OWNER_LABEL=""/m, () => 'OWNER_LABEL="$1"')
    .replace(/^SUB_OWNER_LABEL=""/m, () => 'SUB_OWNER_LABEL="$2"')
  return runBash(`PHASE=1; MILESTONE=""; PHASE_NUMBER=9\n${body}\n`, {
    args: [ownerLabel, subOwnerLabel],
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

// 子を持たない末端の子 issue だけを作る形（sub-issue の作成と紐付けの節を除く。Phase 親への紐付けは残る）。
const leafOnlyFence = (md) => {
  const f = step5Fence(md)
  return f.slice(0, f.indexOf('# 粒度基準')) + f.slice(f.indexOf('# 部分木が完成してから'))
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
  for (const bad of ['owner:evil', 'owner:Human', 'x; touch /tmp/x', '$(id)']) {
    for (const key of ['ownerLabel', 'subOwnerLabel']) {
      const r = runStep5({ [key]: bad })
      assert.notEqual(r.status, 0, `${key}=${bad} が通った`)
      assert.equal(r.log.length, 0, `${key}=${bad} で gh が呼ばれた`)
    }
  }
})

test('Step 5: 既存の owner:joint は固定値として受け付ける', () => {
  const r = runStep5({ ownerLabel: 'owner:joint', fence: leafOnlyFence(MD) })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(childCreate(r.log).includes('[--label] [owner:joint]'))
})

// ---- #917 指摘 1: 部分木が完成してから Phase 親へ紐付ける ----

// Phase 親（PHASE_NUMBER=9）への紐付けの POST と、子への sub-issue 紐付け（CHILD_NUMBER=5）の POST。
const phasePosts = (log) => log.filter((l) => l.includes('issues/9/sub_issues]'))
const subPosts = (log) => log.filter((l) => l.includes('issues/5/sub_issues]'))
const idx = (log, l) => log.indexOf(l)

test('Step 5: 成功時は sub-issue の紐付けの後に Phase 親への紐付けが来る', () => {
  const r = runStep5({ subOwnerLabel: 'owner:human' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(subPosts(r.log).length, 1)
  assert.equal(phasePosts(r.log).length, 1)
  assert.ok(idx(r.log, subPosts(r.log)[0]) < idx(r.log, phasePosts(r.log)[0]), 'Phase への紐付けが sub-issue の紐付けより先')
})

test('Step 5: sub-issue を持たない末端の子も Phase 親へ紐付く', () => {
  const r = runStep5({ ownerLabel: 'owner:human', fence: leafOnlyFence(MD) })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(subCreate(r.log), undefined)
  assert.equal(phasePosts(r.log).length, 1)
})

for (const [name, opts] of [
  ['sub-issue の作成失敗', { failTitle: 'feat: サブタスク名' }],
  ['sub-issue の id 取得失敗', { failApi: 'issues/6 --jq' }],
  ['sub-issue の紐付け失敗', { failApi: 'issues/5/sub_issues' }],
]) {
  test(`Step 5: ${name}では Phase 親への POST が 0 回で止まる`, () => {
    const r = runStep5(opts)
    assert.notEqual(r.status, 0)
    assert.equal(phasePosts(r.log).length, 0, `親が Phase へ紐付いた: ${r.log.join(' / ')}`)
  })
}

test('Step 5: 子の id 取得失敗・Phase 親への紐付け失敗でも非ゼロで止まる', () => {
  for (const failApi of ['issues/5 --jq', 'issues/9/sub_issues']) {
    const r = runStep5({ failApi })
    assert.notEqual(r.status, 0, `${failApi} で止まらなかった`)
    assert.match(r.stdout + r.stderr, /エラー:/)
  }
})

test('Step 5: 失敗検査の無い手順では sub-issue の失敗後も Phase 親へ紐付く（実行テストが検査を捉える）', () => {
  const broken = step5Fence(MD).replace(/ \|\| \{ echo "エラー: [^"]*"; exit 1; \}/g, '')
  assert.notEqual(broken, step5Fence(MD))
  for (const opts of [{ failTitle: 'feat: サブタスク名' }, { failApi: 'issues/6 --jq' }, { failApi: 'issues/5/sub_issues' }]) {
    const r = runStep5({ ...opts, fence: broken })
    assert.ok(phasePosts(r.log).length > 0, `壊れた手順では Phase へ紐付く: ${JSON.stringify(opts)}`)
  }
})

test('Step 5: Phase 紐付けを sub-issue より先に戻した手順では順序の検査が失敗する', () => {
  const good = step5Fence(MD)
  const a = good.indexOf('# 粒度基準')
  const b = good.indexOf('# 部分木が完成してから')
  const reordered = good.slice(0, a) + good.slice(b) + '\n' + good.slice(a, b)
  assert.notEqual(reordered, good)
  const r = runStep5({ fence: reordered })
  assert.ok(idx(r.log, phasePosts(r.log)[0]) < idx(r.log, subPosts(r.log)[0]), '壊れた手順では Phase が先になる')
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

// ---- #917 指摘 3: 実物の gh・認証環境に触れない ----

test('フェンスの実行は実物の gh と開発者の認証環境を見ない（command gh もスタブに届く）', () => {
  const saved = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN, BASH_ENV: process.env.BASH_ENV, ENV: process.env.ENV }
  const dir = mkdtempSync(join(tmpdir(), 'owner-label-env-'))
  try {
    const mark = join(dir, 'bash-env-ran')
    writeFileSync(join(dir, 'rc'), `touch ${mark}\n`)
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

// ---- #917 指摘 1: 新設の Phase 親は子の紐付け後にルートへ紐付ける ----

// Step 5 末尾の、新設の Phase 親をルートへ紐付けるフェンス（ROOT_NUMBER=3・PHASE_NUMBER=9）。
const rootLinkFence = (md) => {
  const f = fences(step(md, 5)).find((x) => x.body.includes('PHASE_IS_NEW') && x.body.includes('--method'))
  assert.ok(f, '新設の Phase 親をルートへ紐付けるフェンスが無い')
  return f.body
}
const rootPosts = (log) => log.filter((l) => l.includes('issues/3/sub_issues]'))
const runRootLink = ({ isNew = '1', children = '2', failApi = '', fence = rootLinkFence(MD), pre = 'ROOT_NUMBER=3; PHASE_NUMBER=9' } = {}) =>
  runBash(`${pre}${isNew === null ? '' : `; PHASE_IS_NEW=${isNew}`}\n${fence}\n`, { env: { PHASE_CHILDREN: children, FAIL_API: failApi } })

test('Step 4: 新設の Phase 親の作成ではルートへ紐付けず、新設か再利用かを区別する', () => {
  const s4 = fences(step(MD, 4))
  const find = s4.find((f) => f.body.includes('PAGE=1'))
  const create = s4.find((f) => f.body.includes('gh issue create'))
  assert.match(find.body, /^PHASE_IS_NEW=0$/m)
  assert.match(create.body, /^PHASE_IS_NEW=1$/m)
  assert.ok(!/--method|sub_issues/.test(create.body), '作成のフェンスがルートへ紐付けている')
  // 作成のフェンスを実行しても、gh の書き込みは issue create だけ
  const r = runBash(`ROOT_NUMBER=3; PHASE=1; MILESTONE=""\n${create.body}\necho "new=$PHASE_IS_NEW num=$PHASE_NUMBER"\n`)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.log.length, 1)
  assert.ok(r.log[0].startsWith('GH [issue] [create]'))
  assert.match(r.stdout, /new=1 num=5/)
})

test('Step 5 末尾: 新設の Phase 親は子が紐付いていればルートへ POST する', () => {
  const r = runRootLink()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.equal(rootPosts(r.log).length, 1)
  assert.ok(idx(r.log, r.log.find((l) => l.includes('per_page=1'))) < idx(r.log, rootPosts(r.log)[0]), '子の確認が POST より後')
})

test('Step 5 末尾: 再利用の Phase 親（PHASE_IS_NEW=0）はルートへ POST しない', () => {
  const r = runRootLink({ isNew: '0' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.log.length, 0)
})

test('Step 5 末尾: 子が 0 件・取得失敗・id 取得失敗・POST 失敗では止まり、子 0 件と取得失敗では POST しない', () => {
  const zero = runRootLink({ children: '0' })
  assert.notEqual(zero.status, 0)
  assert.equal(rootPosts(zero.log).length, 0)
  const empty = runRootLink({ children: '' })
  assert.notEqual(empty.status, 0)
  assert.equal(rootPosts(empty.log).length, 0)
  const noCount = runRootLink({ failApi: 'per_page=1' })
  assert.notEqual(noCount.status, 0)
  assert.equal(rootPosts(noCount.log).length, 0)
  const noId = runRootLink({ failApi: 'issues/9 --jq' })
  assert.notEqual(noId.status, 0)
  assert.equal(rootPosts(noId.log).length, 0)
  const post = runRootLink({ failApi: 'issues/3/sub_issues' })
  assert.notEqual(post.status, 0)
  assert.match(post.stdout + post.stderr, /エラー:/)
})

test('Step 5 末尾: 必要な変数が未設定なら gh を呼ぶ前に止まる', () => {
  for (const pre of ['PHASE_NUMBER=9', 'ROOT_NUMBER=3', 'ROOT_NUMBER=3; PHASE_NUMBER=9']) {
    const r = runRootLink({ pre, isNew: pre.includes('PHASE_NUMBER') && pre.includes('ROOT_NUMBER') ? null : '1' })
    assert.notEqual(r.status, 0, pre)
    assert.equal(r.log.length, 0, pre)
  }
})

test('Step 5 末尾: 子の確認を外した手順では子 0 件でもルートへ紐付く（実行テストが検査を捉える）', () => {
  const good = rootLinkFence(MD)
  const broken = good.replace(/\[\[ "\$\{CHILD_COUNT\}" =~[\s\S]*?exit 1; \}\n/, '')
  assert.notEqual(broken, good)
  const r = runRootLink({ children: '0', fence: broken })
  assert.equal(rootPosts(r.log).length, 1)
})

// ---- #917 指摘 2: 最後の POST が失敗したときの状態 ----

contract('止まった場合は、再実行の前に実際の紐付け状態を確認する（ツリー外と断定しない）', (md) => {
  const s5 = step(md, 5)
  assert.match(s5, /GitHub が保存した後に応答が途切れると、`gh api` は失敗を返しても紐付いていることがある/)
  assert.match(s5, /親（Phase 親・ルート）の sub-issues を取得し/)
  assert.match(s5, /未紐付けの新設 Phase 親が残っていれば、再利用するか close するかを判断する/)
  assert.doesNotMatch(s5, /ツリーの外に残る/)
}, [
  ['応答が途切れると、`gh api` は失敗を返しても紐付いていることがある', '応答が途切れると、`gh api` は失敗を返す'],
  ['再利用するか close するかを判断する', '無視する'],
  ['再実行の前に実際の紐付け状態を確認する。', 'ツリーの外に残る。'],
])

// ---- ヘルパー自体の確認 ----

test('section はコードフェンス内の見出しを無視し、fences は節ごとに取り出す', () => {
  assert.ok(step(MD, 5).includes('## 概要'), 'フェンス内の ## を見出しとして切ってしまった')
  assert.ok(!step(MD, 5).includes('### Step 6'))
  assert.throws(() => section(MD, /^### Step 99:/))
})
