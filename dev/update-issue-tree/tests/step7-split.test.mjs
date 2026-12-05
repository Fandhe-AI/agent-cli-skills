// step7-split.test.mjs — update-issue-tree Step 7（粒度基準超の issue を sub-issue に分解する）の検査。
//
// (1) Step 7 の bash フェンスを偽 gh で実行する。題名と本文は非信頼データなのでシェルに評価させず、
//     検証（題名が 1 行で空でない・本文が空でない・owner の許可リスト・番号の形式）はすべて gh を呼ぶ前に終える。
//     作成が失敗した場合や番号を取れない場合は sub_issues へ POST せずに止まる。ラベル無しで作り直さない。
// (2) Step 7 の散文の契約（sub-issue ごとの owner 判定・判定が混ざる分解は提案だけ・分解元のラベルを複写しない等）を、
//     owner-relabel-skill.test.mjs と同じく「実物では通り、崩した文字列では失敗する」形で確かめる。
// 実行は PATH の bash。/bin/bash があれば（macOS の 3.2）同じ結果になることも確かめ、zsh が無ければ zsh は skip する。
// 偽 gh の PATH ミスで実物の gh が動かないよう、GH_TOKEN を空・GH_CONFIG_DIR と HOME を一時ディレクトリにして、
// 偽 gh が先頭に解決されることを先に確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const MD = readFileSync(join(ROOT, 'skills', 'update-issue-tree', 'SKILL.md'), 'utf8')

// 見出し単位で節を切り出す（コードフェンス内の `### ` 行は見出しとみなさない）。
function step(md, n) {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`### Step ${n}:`))
  assert.ok(start >= 0, `Step ${n} の見出しが無い`)
  let inFence = false
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) inFence = !inFence
    else if (!inFence && /^#{2,3} /.test(lines[i])) return lines.slice(start, i).join('\n')
  }
  return lines.slice(start).join('\n')
}

// Step 7 の分解フェンス（SUB_BODY_EOF を含む bash フェンス）をちょうど 1 件取り出す。
function fence(md) {
  const found = [...step(md, 7).matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1]).filter((f) => f.includes('SUB_BODY_EOF'))
  assert.equal(found.length, 1, 'Step 7 の分解フェンスがちょうど 1 件でない')
  return found[0]
}

const TITLE_LINE = 'feat: サブタスク名\n'
const BODY_LINES = '## 概要\n\nサブタスクの内容。\n'

const FAKE_GH = `#!/bin/sh
# 偽 gh: 呼ばれた引数を gh.log へ残す（1 呼び出し = CALL 行 + 引数ごとの A: 行）。応答は環境変数で決める。
{ echo CALL; for a in "$@"; do printf 'A:%s\\n' "$a"; done; } >> "$FAKE_DIR/gh.log"
case "$1" in
  label)
    if [ "$2" = "create" ] && [ "$3" = "owner:human" ]; then : > "$FAKE_DIR/owner-created"; fi
    exit "\${GH_LABEL_CREATE_RC:-0}" ;;
  issue)
    printf '%s\\n' "\${GH_CREATE_OUT-https://github.com/o/r/issues/42}"
    exit "\${GH_CREATE_RC:-0}" ;;
  api)
    case "$*" in
      *--method*POST*) exit "\${GH_POST_RC:-0}" ;;
      */labels/*)
        if [ -e "$FAKE_DIR/owner-created" ] && [ "\${GH_LABEL_CREATE_FIXES:-1}" = 1 ]; then exit 0; fi
        exit "\${GH_LABEL_GET_RC:-0}" ;;
      */issues/*) printf '%s\\n' "\${GH_ID_OUT-777}"; exit "\${GH_ID_RC:-0}" ;;
    esac
    exit 0 ;;
esac
exit 0
`

const FAKE_MKTEMP_FAIL = '#!/bin/sh\nexit 1\n'
// mktemp -d が、body という名前のディレクトリを含むディレクトリを返す（本文ファイルを書けない）。
const FAKE_MKTEMP_BODYDIR = `#!/bin/sh
d=$(/usr/bin/mktemp -d) || exit 1
mkdir "$d/body"
printf '%s\\n' "$d"
`

// 回す bash。実体（realpathSync）で重複を除き、先に並べたパスを残す。ubuntu の /bin は /usr/bin へのリンクで PATH の bash と同じ実体なので
// 1 つだけ回し、macOS の /bin/bash（3.2）と PATH の bash（5 系）は別物なので両方回す（イシュー #989）。
// implement-issue-tree の tests/lib/signed-output.mjs の availableBashes と同じ考え方。スキルは個別に配布されるため import せず複製する
function uniqueBashes(paths) {
  const seen = new Set()
  const out = []
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  if (out.length === 0) out.push('bash')
  return out
}
// PATH の bash は名前（'bash'）のまま起動する。run() が子に渡す PATH は `${bin}:${process.env.PATH}` で bin に bash を置かないため、
// 子でもこのプロセスと同じ BASH_IN_PATH に解決される（重複の判定に使う実体と、実際に起動する bash が一致する）
const BASH_IN_PATH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
const BASHES = uniqueBashes([BASH_IN_PATH, '/bin/bash'])
  .map((p) => (p === BASH_IN_PATH ? { name: 'PATH の bash', cmd: ['bash', []] } : { name: p, cmd: [p, []] }))
const HAS_ZSH = spawnSync('/bin/sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).status === 0

// フェンスを組み立てて偽 gh で実行する。戻りは { rc, stdout, stderr, calls, dir }。
function run({ title = TITLE_LINE, body = BODY_LINES, issue = '12', phase = 'phase:3', owner = '', env = {}, mktemp, shell = BASHES[0].cmd } = {}) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-step7-')))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), FAKE_GH)
  chmodSync(join(bin, 'gh'), 0o755)
  // 書き込みの間隔の sleep。0 でない秒数だけを gh と同じ gh.log へ CALL として記録し、実時間は待たない
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\n[ "$1" = 0 ] && exit 0\n{ echo CALL; printf \'A:sleep\\nA:%s\\n\' "$1"; } >> "$FAKE_DIR/gh.log"\nexit 0\n')
  chmodSync(join(bin, 'sleep'), 0o755)
  if (mktemp) {
    writeFileSync(join(bin, 'mktemp'), mktemp)
    chmodSync(join(bin, 'mktemp'), 0o755)
  }
  let f = fence(MD)
  f = f.replace("ISSUE_NUMBER='<分解元の issue 番号>'", `ISSUE_NUMBER='${issue}'`)
    .replace("PHASE_LABEL='<phase:N>'", `PHASE_LABEL='${phase}'`)
    .replace("SUB_OWNER_LABEL='<空文字、または owner:human>'", `SUB_OWNER_LABEL='${owner}'`)
    .replace(TITLE_LINE, title)
    .replace(BODY_LINES, body)
  const script = join(dir, 'fence.sh')
  writeFileSync(script, f)
  const home = join(dir, 'home')
  mkdirSync(home)
  const e = {
    PATH: `${bin}:${process.env.PATH}`, HOME: home, GH_CONFIG_DIR: join(dir, 'ghcfg'),
    GH_TOKEN: '', GITHUB_TOKEN: '', FAKE_DIR: dir, TMPDIR: dir, WRITE_INTERVAL_SEC: '0', ...env,
  }
  const probe = spawnSync('/bin/sh', ['-c', 'command -v gh'], { env: e, encoding: 'utf8' })
  assert.equal(probe.stdout.trim(), join(bin, 'gh'), '偽 gh が PATH の先頭に解決されない')
  const r = spawnSync(shell[0], [...shell[1], script], { env: e, encoding: 'utf8', cwd: dir })
  const logPath = join(dir, 'gh.log')
  const raw = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  const calls = raw.split('CALL\n').filter(Boolean).map((c) => c.split('\n').filter(Boolean).map((l) => l.slice(2)))
  return { rc: r.status, stdout: r.stdout, stderr: r.stderr, calls, dir }
}

const posts = (r) => r.calls.filter((c) => c.includes('POST'))
const creates = (r) => r.calls.filter((c) => c[0] === 'issue' && c[1] === 'create')
const ok = (r) => {
  assert.equal(r.rc, 0, r.stderr)
}
const failedBeforeGh = (r, why) => {
  assert.notEqual(r.rc, 0, `${why}: 非ゼロで終わらない`)
  assert.equal(r.calls.length, 0, `${why}: gh が呼ばれた: ${JSON.stringify(r.calls)}`)
}

for (const sh of BASHES) {
  test(`正常系（${sh.name}）: ファイル経由で作成し、番号と id で紐付け、result を 1 行出す`, () => {
    const r = run({ shell: sh.cmd })
    ok(r)
    assert.equal(creates(r).length, 1)
    const c = creates(r)[0]
    assert.ok(c.includes('--body-file'), '本文は --body-file で渡す')
    assert.ok(c.includes('phase:3'))
    assert.ok(!c.includes('--body'), '--body で直に渡さない')
    assert.equal(posts(r).length, 1)
    assert.ok(posts(r)[0].includes('sub_issue_id=777'))
    assert.ok(posts(r)[0].some((a) => a.includes('/issues/12/sub_issues')))
    assert.match(r.stdout, /^result=split-linked parent=12 sub=42 owner=-$/m)
  })

  test(`題名・本文のシェル構文は評価されず、題名は逐語で --title に渡る（${sh.name}）`, () => {
    const title = 'feat: $(touch PWNED) `touch PWNED2` "q" \'s\' ; touch PWNED3\n'
    const body = '## 概要\n\n$(touch PWNED4) `touch PWNED5`\n'
    const r = run({ title, body, shell: sh.cmd })
    ok(r)
    for (const n of ['PWNED', 'PWNED2', 'PWNED3', 'PWNED4', 'PWNED5']) {
      assert.ok(!existsSync(join(r.dir, n)), `${n} が作られた（評価された）`)
      assert.ok(!existsSync(join(process.cwd(), n)))
    }
    const c = creates(r)[0]
    assert.equal(c[c.indexOf('--title') + 1], title.replace(/\n$/, ''))
  })

  test(`題名が空・空白だけ・2 行なら gh を呼ばずに止まる（${sh.name}）`, () => {
    failedBeforeGh(run({ title: '', shell: sh.cmd }), '空')
    failedBeforeGh(run({ title: '   \n', shell: sh.cmd }), '空白だけ')
    failedBeforeGh(run({ title: 'a\nb\n', shell: sh.cmd }), '2 行')
  })

  test(`本文が空なら gh を呼ばずに止まる（${sh.name}）`, () => {
    failedBeforeGh(run({ body: '', shell: sh.cmd }), '本文が空')
  })

  test(`mktemp の失敗・本文を書けない場合は gh を呼ばずに止まる（${sh.name}）`, () => {
    failedBeforeGh(run({ mktemp: FAKE_MKTEMP_FAIL, shell: sh.cmd }), 'mktemp 失敗')
    failedBeforeGh(run({ mktemp: FAKE_MKTEMP_BODYDIR, shell: sh.cmd }), '本文を書けない')
  })

  test(`gh issue create が失敗したら 1 回だけで、ラベル無しで作り直さず POST しない（${sh.name}）`, () => {
    const r = run({ owner: 'owner:human', env: { GH_CREATE_RC: '1', GH_CREATE_OUT: 'boom' }, shell: sh.cmd })
    assert.notEqual(r.rc, 0)
    assert.equal(creates(r).length, 1)
    assert.equal(posts(r).length, 0)
  })

  test(`作成の出力が URL でない・番号が正整数でないなら POST しない（${sh.name}）`, () => {
    for (const out of ['error: nope', 'https://github.com/o/r/issues/0', 'https://github.com/o/r/issues/x1', 'https://github.com/o/r', '']) {
      const r = run({ env: { GH_CREATE_OUT: out }, shell: sh.cmd })
      assert.notEqual(r.rc, 0, out)
      assert.equal(posts(r).length, 0, out)
      assert.ok(!r.calls.some((c) => c[0] === 'api' && c.some((a) => a.includes('/issues/'))), `${out}: id を取りに行った`)
    }
  })

  test(`owner は空か owner:human だけ。それ以外は gh を呼ばずに止まる（${sh.name}）`, () => {
    for (const owner of ['owner:joint', 'owner:human ', 'bug', 'OWNER:human']) failedBeforeGh(run({ owner, shell: sh.cmd }), owner)
  })

  test(`owner:human: 確認も作成もできなければ起票しない（${sh.name}）`, () => {
    const r = run({ owner: 'owner:human', env: { GH_LABEL_GET_RC: '1', GH_LABEL_CREATE_FIXES: '0' }, shell: sh.cmd })
    assert.notEqual(r.rc, 0)
    assert.equal(creates(r).length, 0)
    assert.equal(posts(r).length, 0)
  })

  test(`owner:human: 無ければ作り、--label owner:human 付きで作成する（${sh.name}）`, () => {
    const r = run({ owner: 'owner:human', env: { GH_LABEL_GET_RC: '1' }, shell: sh.cmd })
    ok(r)
    assert.ok(r.calls.some((c) => c[0] === 'label' && c[1] === 'create' && c[2] === 'owner:human' && c.includes('d93f0b')))
    const c = creates(r)[0]
    const labels = c.map((a, i) => (a === '--label' ? c[i + 1] : null)).filter(Boolean)
    assert.deepEqual(labels, ['phase:3', 'owner:human'])
    assert.match(r.stdout, /owner=owner:human/)
  })

  test(`id の取得失敗・非数・POST 失敗は、作成済みの番号を stderr に出して止まる（${sh.name}）`, () => {
    for (const env of [{ GH_ID_RC: '1', GH_ID_OUT: 'Not Found' }, { GH_ID_OUT: 'x' }, { GH_ID_OUT: '' }, { GH_POST_RC: '1' }]) {
      const r = run({ env, shell: sh.cmd })
      assert.notEqual(r.rc, 0, JSON.stringify(env))
      assert.match(r.stderr, /#42/, JSON.stringify(env))
      assert.equal(creates(r).length, 1)
      if (env.GH_POST_RC === undefined) assert.equal(posts(r).length, 0, JSON.stringify(env))
    }
  })

  test(`ISSUE_NUMBER・PHASE_LABEL が不正なら gh を呼ばずに止まる（${sh.name}）`, () => {
    for (const issue of ['', '0', '01', '1; touch X', '$(touch X)', 'a']) failedBeforeGh(run({ issue, shell: sh.cmd }), `issue=${issue}`)
    for (const phase of ['', 'phase:', 'phase:x', 'phase:1 2', 'bug', 'phase:$(touch X)']) failedBeforeGh(run({ phase, shell: sh.cmd }), `phase=${phase}`)
    assert.ok(!existsSync(join(process.cwd(), 'X')))
    ok(run({ phase: 'phase:0', shell: sh.cmd }))
  })
}

test('zsh でも同じ結果になる（正常・評価されない・作成失敗）', { skip: !HAS_ZSH && 'zsh が無い' }, () => {
  const z = ['zsh', ['-f']]
  const a = run({ shell: z })
  ok(a)
  assert.match(a.stdout, /result=split-linked parent=12 sub=42/)
  const b = run({ title: 'feat: $(touch PWNED) `touch PWNED2`\n', shell: z })
  ok(b)
  assert.ok(!existsSync(join(b.dir, 'PWNED')) && !existsSync(join(b.dir, 'PWNED2')))
  const c = run({ env: { GH_CREATE_RC: '1' }, shell: z })
  assert.notEqual(c.rc, 0)
  assert.equal(posts(c).length, 0)
  failedBeforeGh(run({ title: '', shell: z }), 'zsh 空題名')
})

test('フェンスは同梱スクリプトを呼ばず、題名と本文を二重引用符に書かず、gh の最初の呼び出しは検証より後にある', () => {
  const f = fence(MD)
  assert.ok(!f.includes('${SKILL_DIR}') && !f.includes('SKILL_NAME='))
  assert.ok(!/--body\s+"/.test(f), '--body "..." で直に渡している')
  assert.ok(!/--title\s+"[^$]/.test(f), '--title に題名を直に書いている')
  const firstGh = f.search(/^\s*gh /m)
  const lastGuard = f.indexOf('fail "本文が空"')
  assert.ok(lastGuard >= 0 && firstGh > lastGuard, '検証より前に gh を呼んでいる')
})

// ---- 散文の契約 ----

function contract(name, check, mutations) {
  test(name, () => {
    check(MD)
    assert.ok(mutations.length > 0)
    for (const [from, to] of mutations) {
      assert.ok(MD.includes(from), `崩し方の対象が実物に無い: ${from}`)
      assert.throws(() => check(MD.split(from).join(to)), undefined, `崩しても通った: ${from}`)
    }
  })
}
const has = (md, re, msg) => assert.match(step(md, 7), re, msg)

contract('Step 7: owner の基準は Step 2 の owner-criteria 区間を参照し、区間を写さない', (md) => {
  has(md, /Step 2 の `owner-criteria` 区間/)
  assert.ok(!step(md, 7).includes('<!-- owner-criteria:start -->'))
}, [['Step 2 の `owner-criteria` 区間', 'どこか']])

contract('Step 7: sub-issue ごとに判定し、分解元のラベルを複写しない', (md) => {
  has(md, /sub-issue を 1 件ずつ判定する/)
  has(md, /分解元のラベルは複写しない/)
}, [['sub-issue を 1 件ずつ判定する', 'まとめて決める'], ['分解元のラベルは複写しない', '分解元のラベルを複写する']])

contract('Step 7: 判定が揃う分解だけ作り、混ざるときは提案だけで 3 段に分ける', (md) => {
  has(md, /全件が人の行為に当たる分解か、全件が当たらない分解だけ/)
  has(md, /判定が混ざるときは同じ親の sub-issue にせず、分解もしない/)
  has(md, /準備・人の作業・反映の 3 段/)
}, [['全件が人の行為に当たる分解か、全件が当たらない分解だけ', '好きな分解'], ['同じ親の sub-issue にせず、分解もしない', '同じ親へ作る'], ['準備・人の作業・反映の 3 段', '2 段']])

contract('Step 7: owner:joint は分解しない・owner:human の分解元はこの Step で外さない', (md) => {
  has(md, /`owner:joint` のときは、定義上判定が混ざるので分解しない/)
  has(md, /分解元の `owner:human` はこの Step では外さない/)
  has(md, /`owner:joint` は新たに付けない/)
}, [['定義上判定が混ざるので分解しない', '分解する'], ['この Step では外さない', 'この Step で外す'], ['`owner:joint` は新たに付けない', '`owner:joint` を付けてよい']])

contract('Step 7: 前提は確かめられなければ分解を作らず、確認なしでも判定を省かない', (md) => {
  has(md, /確かめられない番号が 1 つでもあれば、その分解は作らず提案だけにする/)
  has(md, /「確認なしで」で分解の確認を省いても、sub-issue ごとの owner の判定は省かない/)
}, [['その分解は作らず提案だけにする', '前提を落として作る'], ['sub-issue ごとの owner の判定は省かない', '判定も省く']])

contract('Step 7: ラベル無しで作り直さず、区切り語を事前に確かめ、作成後の失敗では作り直さない', (md) => {
  has(md, /ラベル無しで作り直さずに止める/)
  has(md, /どの行も区切り語（`SUB_TITLE_EOF` \/ `SUB_BODY_EOF`）と一致しないことを確かめる/)
  has(md, /作成をやり直さず Step 9 の要確認事項へ載せる/)
}, [['ラベル無しで作り直さずに止める', 'ラベル無しで作り直す'], ['と一致しないことを確かめる', 'を気にしない'], ['作成をやり直さず Step 9', '作成をやり直して Step 9']])

contract('Step 9・よくある失敗: 分解の提案のみと紐付け失敗の枠がある', (md) => {
  assert.match(md, /分解の提案のみ（Step 7/)
  assert.match(md, /作成済みで紐付けに失敗した sub-issue（Step 7/)
  assert.match(md, /判定が混ざる sub-issue を同じ親の下に作る/)
}, [['分解の提案のみ（Step 7', '提案（Step 7'], ['作成済みで紐付けに失敗した sub-issue（Step 7', '失敗（Step 7'], ['判定が混ざる sub-issue を同じ親の下に作る', '別の失敗']])

// ---- 書き込みの間隔（Issue #1086）----

const isWrite = (c) => (c[0] === 'label' && c[1] === 'create') || (c[0] === 'issue' && c[1] === 'create') || (c[0] === 'api' && c.includes('POST'))

for (const sh of [...BASHES, ...(HAS_ZSH ? [{ name: 'zsh', cmd: ['zsh', ['-f']] }] : [])]) {
  test(`分解のフェンスは書き込み（ラベル作成・作成・POST）の直前に WRITE_INTERVAL_SEC 秒待ち、読み取りの前には待たない（${sh.name}）`, () => {
    const r = run({ owner: 'owner:human', env: { WRITE_INTERVAL_SEC: '3', GH_LABEL_GET_RC: '1' }, shell: sh.cmd })
    ok(r)
    r.calls.forEach((c, i) => {
      if (isWrite(c)) assert.deepEqual(r.calls[i - 1], ['sleep', '3'], `書き込み ${c.join(' ')} の直前に待ちが無い`)
      if (c[0] === 'sleep') assert.ok(isWrite(r.calls[i + 1] ?? []), '待ちの後が書き込みでない')
    })
    assert.ok(r.calls.filter((c) => c[0] === 'sleep').length >= 4, 'phase ラベル・owner ラベル・作成・POST の 4 回')
  })

  test(`WRITE_INTERVAL_SEC が不正なら gh を呼ばずに止まる。0 は待たない（${sh.name}）`, () => {
    for (const bad of ['abc', '-1', '1.5', '61', '100', '１', '001', '0x1']) {
      failedBeforeGh(run({ env: { WRITE_INTERVAL_SEC: bad }, shell: sh.cmd }), bad)
    }
    const r = run({ env: { WRITE_INTERVAL_SEC: '0' }, shell: sh.cmd })
    ok(r)
    assert.ok(!r.calls.some((c) => c[0] === 'sleep'))
  })
}
