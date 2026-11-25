// owner-relabel-apply.test.mjs — apply-owner-relabel.sh の順序・fail-closed の回帰テスト。
//
// 契約: --prereq 経路は「`## 前提` を追記 → 本文を読み直して確認 → ラベルを除去」の順で、途中のどれかが
// 失敗したらラベルを外さずに非ゼロで止める。--no-prereq-needed 経路は本文に一切触れず、ラベル除去と
// 読み直しだけを行う。2 経路は排他で、どちらも無い呼び出しは API 前に止まる。実 API は叩かず、gh を
// lib/gh-issue-stub.mjs の差し替えに置き、呼び出しログ（書き込みの有無と順序）へ直接アサートする。
// 「ラベル除去が起きない」の検査は、成功経路で同じ照合パターンが 1 件ログに出ることを先に確かめる
// （パターンの書き間違いで失敗系が素通りしないための陽性対照）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createIssueStub } from './lib/gh-issue-stub.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-issue-tree', 'scripts', 'apply-owner-relabel.sh')

// --repo は省略時も実行の頭で解決され、gh issue edit には必ず `--repo o/r` が付く
const REMOVE = /^issue edit 5 --repo o\/r --remove-label owner:human$/
const BODY_EDIT = /^issue edit 5 --repo o\/r --body-file /

const sha = (text) => createHash('sha256').update(text).digest('hex')

// 承認時のハッシュは --dry-run が出す body_sha256。テストでは本文から求めて渡す（`expect: false` で省く・文字列で上書き）。
// 除去後の確認の再試行の待ちは、既定で OWNER_RELABEL_RETRY_WAIT=0 にし（`retryWait: null` で未設定）、偽の sleep が呼び出しを記録する。
// --root は必須なので、args に無ければ既定のツリーのルート（番号 1）を先頭に足す（`root: null` で足さない）。
function run(args, fixture, setup, { bash, expect, retryWait = '0', root = '1' } = {}) {
  const stub = createIssueStub({ target: 5, others: { 20: {}, 21: {} }, ...fixture })
  if (setup) setup(stub)
  const body = fixture?.body ?? ''
  const rooted = root === null || args.includes('--root') ? args : ['--root', root, ...args]
  const full = rooted.includes('--dry-run') || expect === false ? rooted : [...rooted, '--expect-body-sha256', expect ?? sha(body)]
  const cmd = bash ? [bash, [SCRIPT, ...full]] : [SCRIPT, full]
  const env = { ...process.env, ...stub.env, OWNER_RELABEL_RETRY_WAIT: retryWait ?? '' }
  if (retryWait === null) delete env.OWNER_RELABEL_RETRY_WAIT
  const r = spawnSync(cmd[0], cmd[1], { encoding: 'utf8', env })
  const sleeps = existsSync(stub.sleepLogPath) ? readFileSync(stub.sleepLogPath, 'utf8').split('\n').filter(Boolean) : []
  const log = existsSync(stub.logPath) ? readFileSync(stub.logPath, 'utf8').split('\n').filter(Boolean) : []
  const edited = existsSync(join(stub.dir, 'edited.body')) ? readFileSync(join(stub.dir, 'edited.body'), 'utf8') : null
  const labels = readFileSync(join(stub.dir, 'labels'), 'utf8').split('\n').filter(Boolean)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log, edited, labels, stub, sleeps }
}

const ARGS = ['--issue', '5', '--prereq', '20', '--root', '1']
const NOPRE = ['--issue', '5', '--no-prereq-needed', '--root', '1']
// 呼び出しログを書き込みと対象の取得だけの記号列にする（順序の固定に使う）
const trace = (log) =>
  log
    .filter((l) => !/^(auth|repo) /.test(l))
    .map((l) => (BODY_EDIT.test(l) ? 'EDIT' : REMOVE.test(l) ? 'REMOVE' : /^api .*\/issues\/5$/.test(l) ? 'GET5' : /^api .*\/issues\/20$/.test(l) ? 'GET20' : l))
const idx = (log, re) => log.findIndex((l) => re.test(l))
const count = (log, re) => log.filter((l) => re.test(l)).length

test('成功: 前提を追記し、読み直して確認してからラベルを外す（順序と陽性対照）', () => {
  const r = run(ARGS, { body: '## 概要\n\n手順書を作る\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), 'result=applied issue=5 prereqs=20 body=edited label=removed')
  assert.equal(r.edited, '## 概要\n\n手順書を作る\n\n## 前提\n\n- #20\n')
  assert.deepEqual(r.labels, [])
  const edit = idx(r.log, BODY_EDIT)
  const remove = idx(r.log, REMOVE)
  assert.ok(edit >= 0, '本文の編集がある')
  assert.ok(remove > edit, 'ラベル除去は本文の編集より後')
  // 本文の編集と除去の間に、対象の読み直し（api GET）が少なくとも 1 回ある
  const between = r.log.slice(edit + 1, remove).filter((l) => /^api .*\/issues\/5$/.test(l))
  assert.ok(between.length >= 1, '編集と除去の間に読み直しがある')
  // 編集の直前にも再取得がある（並行編集の検知）
  const before = r.log.slice(0, edit).filter((l) => /^api .*\/issues\/5$/.test(l))
  assert.ok(before.length >= 2)
  assert.equal(count(r.log, REMOVE), 1)
})

test('前提の追記に失敗（gh issue edit が失敗）→ exit 6、ラベル除去の呼び出しは 0 件', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.flag('edit.fail'))
  assert.equal(r.status, 6)
  assert.equal(count(r.log, BODY_EDIT), 1, '編集は試みた')
  assert.equal(count(r.log, REMOVE), 0)
  assert.deepEqual(r.labels, ['owner:human'])
})

test('読み直しで前提を確認できない → exit 7、ラベル除去の呼び出しは 0 件', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.set('readback.body', 'x\n（前提が消えた本文）\n'))
  assert.equal(r.status, 7)
  assert.equal(count(r.log, BODY_EDIT), 1)
  assert.equal(count(r.log, REMOVE), 0)
  assert.deepEqual(r.labels, ['owner:human'])
})

test('読み直しの取得自体が失敗 → exit 7、ラベル除去の呼び出しは 0 件', () => {
  // 対象の取得は 1: 初回 2: 編集直前の再取得 3: 読み直し
  const r = run(ARGS, { body: 'x\n' }, (s) => s.flag('get_3.fail'))
  assert.equal(r.status, 7)
  assert.equal(count(r.log, BODY_EDIT), 1)
  assert.equal(count(r.log, REMOVE), 0)
})

test('並行編集（編集直前の再取得で本文が変わっている）→ exit 5、本文もラベルも書かない', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.set('get_2.body', 'x\n第三者が追記した\n'))
  assert.equal(r.status, 5)
  assert.equal(count(r.log, BODY_EDIT), 0)
  assert.equal(count(r.log, REMOVE), 0)
  assert.equal(r.edited, null)
})

test('並行編集は末尾改行 1 個の差も検知する（厳密一致）', () => {
  const r = run(ARGS, { body: 'x' }, (s) => s.set('get_2.body', 'x\n'))
  assert.equal(r.status, 5)
  assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
})

test('ラベル除去だけが失敗 → exit 8（本文は編集済み・前提は確認済み）、再実行で収束する', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.flag('label.fail'))
  assert.equal(r.status, 8)
  assert.equal(count(r.log, REMOVE), 1)
  assert.match(r.edited, /- #20/)
  assert.deepEqual(r.labels, ['owner:human'])
})

test('除去が成功扱いなのにラベルが残っている → exit 9', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.flag('label.stuck'))
  assert.equal(r.status, 9)
})

test('冪等: 前提が宣言済みなら本文は書かず、ラベルだけ外す', () => {
  const r = run(ARGS, { body: '## 前提\n\n- #20\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), 'result=applied issue=5 prereqs=20 body=unchanged label=removed')
  assert.equal(count(r.log, BODY_EDIT), 0)
  assert.equal(count(r.log, REMOVE), 1)
})

test('冪等: 前提もラベルも目的の状態なら何も書かない（result=unchanged）', () => {
  const r = run(ARGS, { body: '## 前提\n\n- #20\n', labels: [] })
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), 'result=unchanged issue=5 prereqs=20 body=unchanged label=absent')
  assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
})

test('再実行の経路でも、宣言済みと見えるだけの本文（読み直しで消えた）ではラベルを外さない', () => {
  // 1 回目の取得では宣言済み、読み直し（2 回目の取得）では消えている = 確認できない
  const r = run(ARGS, { body: '## 前提\n\n- #20\n' }, (s) => s.set('get_2.body', '本文だけ\n'))
  assert.equal(r.status, 7)
  assert.equal(count(r.log, REMOVE), 0)
})

test('owner:human が無く前提も未宣言 → exit 2。owner:joint は付け外ししない', () => {
  const r = run(ARGS, { body: 'x\n', labels: ['owner:joint'] })
  assert.equal(r.status, 2)
  assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
  assert.deepEqual(r.labels, ['owner:joint'])
})

test('owner:human と owner:joint の両方があれば owner:human だけを外す', () => {
  const r = run(ARGS, { body: 'x\n', labels: ['owner:human', 'owner:joint', 'phase:2'] })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.labels, ['owner:joint', 'phase:2'])
  assert.equal(r.log.filter((l) => /--remove-label/.test(l)).length, 1)
})

test('複数の前提を追記し、重複した指定は 1 件にまとめる', () => {
  const r = run(['--issue', '5', '--prereq', '20,21,20'], { body: '## 前提\n\n- #20\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.edited, '## 前提\n\n- #20\n- #21\n')
  assert.match(r.stdout, /prereqs=20,21 /)
})

test('既存本文は保持される（節の外の行・コードフェンス内の見出しを変えない）', () => {
  const body = '# 題\n\n```md\n## 前提\n```\n\n## 変更内容\n\n- 手順書\n'
  const r = run(ARGS, { body })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.edited, `${body}\n## 前提\n\n- #20\n`)
})

test('本文の構造が不整合（フェンス閉じ忘れ・`## 前提` の重複）→ exit 4、何も書かない', () => {
  for (const body of ['## 前提\n\n```\n- #1\n', '## 前提\n\n- #1\n\n## 前提\n\n- #2\n']) {
    const r = run(ARGS, { body })
    assert.equal(r.status, 4)
    assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
  }
})

test('本文に NUL がある（BSD awk が行を切り捨てる）→ exit 4、--dry-run でも書き込みでも何も書かない', () => {
  for (const body of ['## 前提\n- #20\0 related\n', '## 前提\0junk\n- #20\n']) {
    for (const args of [ARGS, [...ARGS, '--dry-run']]) {
      const r = run(args, { body })
      assert.equal(r.status, 4, `${JSON.stringify(body)} ${args.join(' ')}: ${r.stderr}`)
      assert.match(r.stderr, /NUL/)
      assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
      assert.deepEqual(r.labels, ['owner:human'])
    }
  }
})

// implement-issue-tree は祖先への dependsOn を無視し、循環を作る dependsOn の辺を外す。そうなる前提は書いても効かないので、
// 適用せず exit 11 で止める（提案のみにする）。祖先は対象の parent_issue_url を辿って求める。
const PARENT = (n, repo = 'o/r') => ({ parent_issue_url: `https://api.github.com/repos/${repo}/issues/${n}` })
const nothingWritten = (r) => {
  assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0, '書き込みをした')
  assert.deepEqual(r.labels, ['owner:human'])
}

test('前提が対象の祖先（親・その上）→ exit 11、--dry-run でも書き込みでも何も書かない', () => {
  const fx = { body: 'x\n', targetExtra: PARENT(30), others: { 20: {}, 30: PARENT(40), 40: {} } }
  for (const pre of ['30', '40', '20,40']) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run(['--issue', '5', '--prereq', pre, ...extra], fx)
      assert.equal(r.status, 11, `${pre} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /祖先/)
      nothingWritten(r)
    }
  }
  // 陽性対照: 祖先でない前提（親の兄弟）は親を辿ったうえで適用する
  const ok = run(['--issue', '5', '--prereq', '20'], fx)
  assert.equal(ok.status, 0, ok.stderr)
  assert.ok(ok.log.some((l) => /^api .*\/issues\/30$/.test(l)) && ok.log.some((l) => /^api .*\/issues\/40$/.test(l)), '親を辿っていない')
})

test('祖先を確定できない（別リポジトリの親・解析できない URL・親の取得失敗・親の循環・深すぎる）→ exit 2、何も書かない', () => {
  const cases = [
    ['別リポジトリの親', { targetExtra: PARENT(30, 'x/y') }],
    ['解析できない URL', { targetExtra: { parent_issue_url: 'https://api.github.com/repos/o/r/issues/30?x' } }],
    ['番号でない', { targetExtra: { parent_issue_url: 'https://api.github.com/repos/o/r/issues/abc' } }],
    ['文字列でない', { targetExtra: { parent_issue_url: 30 } }],
    ['親の取得失敗', { targetExtra: PARENT(31) }],
    ['親の循環', { targetExtra: PARENT(30), others: { 20: {}, 30: PARENT(40), 40: PARENT(30) } }],
  ]
  for (const [name, fx] of cases) {
    const r = run(ARGS, { body: 'x\n', others: { 20: {}, 30: {} }, ...fx })
    assert.equal(r.status, 2, `${name}: ${r.stderr}`)
    assert.match(r.stderr, /祖先/, name)
    nothingWritten(r)
  }
  // 深さの上限（親を 40 段まで辿る）。41 段の連なりで止まる
  const others = { 20: {} }
  for (let i = 100; i < 141; i++) others[i] = PARENT(i + 1)
  others[141] = {}
  const deep = run(ARGS, { body: 'x\n', targetExtra: PARENT(100), others })
  assert.equal(deep.status, 2, deep.stderr)
  nothingWritten(deep)
  // 陽性対照: 40 段ちょうどなら辿り切って適用する（番号 139 をルートにし、前提はその直下の前の Phase）
  const o40 = { 20: PARENT(139) }
  for (let i = 100; i < 139; i++) o40[i] = PARENT(i + 1)
  o40[139] = { parent_issue_url: null }
  const ok = run([...ARGS.slice(0, 4), '--root', '139'], { body: 'x\n', targetExtra: PARENT(100), others: o40 })
  assert.equal(ok.status, 0, ok.stderr)
})

test('前提の本文が対象を参照している（直接の循環になりうる）→ exit 11、何も書かない（lib の宣言判定より広く拾う）', () => {
  for (const body of ['## 前提\n\n- #5\n', 'Blocked by #5\n', '- [ ] #5\n', '- #5, #6\n', 'depends on #005 だけ\n', '#5', '関連: #5\n', '```\n#5\n```\n', '<!-- #5 -->\n', '結果は #5 で使う\n']) {
    const r = run(ARGS, { body: 'x\n', others: { 20: { body } } })
    assert.equal(r.status, 11, `${JSON.stringify(body)}: ${r.stderr}`)
    assert.match(r.stderr, /#20 の本文が対象 #5 を参照/)
    assert.ok(!r.stderr.includes(body.trim()) || body.trim() === '#5', '本文を出した')
    nothingWritten(r)
  }
  // 陽性対照: 別の番号（#50・#15・#6）だけなら適用する
  for (const body of ['- #50\n', '- #15\n', 'Blocked by #6\n', '']) {
    const r = run(ARGS, { body: 'x\n', others: { 20: { body } } })
    assert.equal(r.status, 0, `${JSON.stringify(body)}: ${r.stderr}`)
  }
  // 本文が文字列でない応答は判定できないので exit 2
  const bad = run(ARGS, { body: 'x\n', others: { 20: { body: 123 } } })
  assert.equal(bad.status, 2, bad.stderr)
  nothingWritten(bad)
})

test('前提の本文が対象のタスク ID・前の工程で対象を指しうる → exit 11（題名と本文は出さない）', () => {
  const idCase = run(ARGS, { body: 'x\n', targetExtra: { title: 'feat: AB-1 手順書を作る' }, others: { 20: { body: 'AB-1 の完了後に行う\n' } } })
  assert.equal(idCase.status, 11, idCase.stderr)
  assert.match(idCase.stderr, /タスク ID/)
  assert.ok(!idCase.stderr.includes('AB-1') && !idCase.stderr.includes('手順書'), '題名や本文を出した')
  nothingWritten(idCase)
  const sib = { targetExtra: PARENT(30), others: { 20: { ...PARENT(30), body: '前の工程の結果を使う\n' }, 30: {} } }
  const prev = run(ARGS, { body: 'x\n', ...sib })
  assert.equal(prev.status, 11, prev.stderr)
  assert.match(prev.stderr, /前の工程/)
  nothingWritten(prev)
  // 陽性対照: 親が違えば前の工程は対象を指さない・題名にタスク ID が無ければ ID の照合をしない
  const other = run(ARGS, { body: 'x\n', targetExtra: PARENT(30), others: { 20: { ...PARENT(31), body: '前の工程の結果を使う\n' }, 30: {}, 31: {} } })
  assert.equal(other.status, 0, other.stderr)
  const noId = run(ARGS, { body: 'x\n', targetExtra: { title: '手順書を作る' }, others: { 20: { body: 'AB-1 の完了後に行う\n' } } })
  assert.equal(noId.status, 0, noId.stderr)
})

test('対象が PR・closed・取得失敗 → exit 2、何も書かない', () => {
  for (const fixture of [{ isPr: true }, { state: 'closed' }]) {
    const r = run(ARGS, { body: 'x\n', ...fixture })
    assert.equal(r.status, 2)
    assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
  }
  const r = run(ARGS, { body: 'x\n' }, (s) => s.flag('fetch_5.fail'))
  assert.equal(r.status, 2)
  assert.equal(r.log.filter((l) => /issue edit/.test(l)).length, 0)
})

test('前提にする issue が存在しない・PR → exit 2、何も書かない', () => {
  const missing = run(['--issue', '5', '--prereq', '99'], { body: 'x\n' })
  assert.equal(missing.status, 2)
  assert.equal(count(missing.log, BODY_EDIT) + count(missing.log, REMOVE), 0)
  const pr = run(ARGS, { body: 'x\n', others: { 20: { pull_request: { url: 'x' } } } })
  assert.equal(pr.status, 2)
  assert.equal(count(pr.log, BODY_EDIT) + count(pr.log, REMOVE), 0)
})

// 前提は、人の結果を待っている issue（open で owner:human か owner:joint）に限る。closed・ラベルなしの前提を書いてラベルを外すと、
// 待つ相手が居ないまま着手される。
const L = (...names) => ({ labels: names.map((name) => ({ name })) })
test('前提が待機対象でない（closed・owner ラベルなし）→ exit 11、--dry-run でも書き込みでも何も書かない。全件を確かめる', () => {
  const bad = [
    ['closed', { 20: { state: 'closed' } }, '20'],
    ['ラベルなし', { 20: L() }, '20'],
    ['別のラベルだけ', { 20: L('phase:1', 'owner:humans') }, '20'],
    ['2 件目が closed', { 20: {}, 21: { state: 'closed' } }, '20,21'],
    ['2 件目がラベルなし', { 20: {}, 21: L('phase:1') }, '20,21'],
  ]
  for (const [i, [name, others, pre]] of bad.entries()) {
    // 追記が要る本文のほか、宣言済みの本文（ラベルの除去だけ）と --dry-run も最初の 2 件で流す（実行時間を抑える）
    for (const [body, extra] of [['x\n', []], ...(i < 2 ? [['x\n', ['--dry-run']], ['## 前提\n\n- #20\n', []]] : [])]) {
      const r = run(['--issue', '5', '--prereq', pre, ...extra], { body, others })
      assert.equal(r.status, 11, `${name} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, new RegExp(`#${pre.split(',').at(-1)} `), name)
      assert.match(r.stderr, /適用せず提案のみにする/, name)
      nothingWritten(r)
    }
  }
  // 陽性対照: owner:joint だけ・両方・ほかのラベルつきの open の前提は適用する
  for (const labels of [['owner:joint'], ['owner:human', 'owner:joint'], ['phase:1', 'owner:human']]) {
    const r = run(ARGS, { body: 'x\n', others: { 20: L(...labels) } })
    assert.equal(r.status, 0, `${labels}: ${r.stderr}`)
  }
  const b = { bash: '/bin/bash' }
  assert.equal(run(ARGS, { body: 'x\n', others: { 20: { state: 'closed' } } }, null, b).status, 11)
  assert.equal(run(ARGS, { body: 'x\n', others: { 20: L() } }, null, b).status, 11)
})

test('前提のラベルの形式が異常（配列でない・無い）→ exit 2、何も書かない', () => {
  for (const [labels, extra] of [['owner:human', []], ['owner:human', ['--dry-run']], [null, []], [undefined, []], [{ a: { name: 'owner:human' } }, []]]) {
    const r = run([...ARGS, ...extra], { body: 'x\n', others: { 20: { labels } } })
    assert.equal(r.status, 2, `${JSON.stringify(labels)} ${extra}: ${r.stderr}`)
    assert.match(r.stderr, /#20 のラベルを判定できない/)
    nothingWritten(r)
  }
})

test('追記後の本文が 65,536 文字を超える → exit 3、何も書かない', () => {
  const r = run(ARGS, { body: 'あ'.repeat(65530) })
  assert.equal(r.status, 3)
  assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
})

// implement-issue-tree は 1 issue の依存宣言が 100 件を超えるとツリー全体のランを止めるので、超えうる本文には追記しない。
const DEPS_MAX = 100
const depsBody = (n) => `## 前提\n\n${Array.from({ length: n }, (_, i) => `- #${1000 + i}\n`).join('')}`
test('追記後の本文の依存宣言が 100 件を超えうる → exit 3、何も書かない（追記が要らない本文も・--dry-run も）', () => {
  const over = [
    ['追記で 101 件になる', depsBody(100)],
    ['追記が要らず 101 件', `${depsBody(100)}- #20\n`],
    ['タスク ID で 101 件になる', `${depsBody(99)}\n## 概要\n\nAB-1 の結果を踏まえる\n`],
    ['前の工程で 101 件になる', `${depsBody(99)}\n## 概要\n\n前の工程を受ける\n`],
  ]
  for (const [i, [name, body]] of over.entries()) {
    for (const extra of i < 2 ? [[], ['--dry-run']] : [[]]) {
      const r = run([...ARGS, ...extra], { body })
      assert.equal(r.status, 3, `${name} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /依存宣言/, name)
      assert.ok(!/#1000|AB-1/.test(r.stderr), '本文を出した')
      nothingWritten(r)
    }
  }
  // 陽性対照: 100 件ちょうどなら適用する（追記で 100 件・追記が要らず 100 件）
  for (const body of [depsBody(99), `${depsBody(99)}- #20\n`]) {
    const r = run(ARGS, { body })
    assert.equal(r.status, 0, r.stderr)
  }
  const b = { bash: '/bin/bash' }
  assert.equal(run(ARGS, { body: depsBody(100) }, null, b).status, 3)
  assert.equal(run(ARGS, { body: depsBody(99) }, null, b).status, 0)
  // 件数を数えられなければ止める（awk の異常終了を 0 件と読まない）
  const awk = spawnSync('/bin/sh', ['-c', 'command -v awk'], { encoding: 'utf8' }).stdout.trim()
  const broken = run(ARGS, { body: 'x\n' }, (s) => writeFileSync(join(s.dir, 'awk'), `#!/bin/sh\ncase "$*" in *程*) exit 2 ;; esac\nexec "${awk}" "$@"\n`, { mode: 0o755 }))
  assert.equal(broken.status, 3, broken.stderr)
  nothingWritten(broken)
})

// 上限の値は、implement-issue-tree の実物（開発ファイル）と同じ（配布先に無ければ検査しない）
const IIT_SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'dev', 'implement-issue-tree', 'scripts', 'implement-issue-tree.src.js')
test('依存宣言の上限は implement-issue-tree の DECLARED_DEPS_MAX_PER_NODE と同じ', { skip: existsSync(IIT_SRC) ? false : 'implement-issue-tree が無い' }, () => {
  const iit = /^const DECLARED_DEPS_MAX_PER_NODE = (\d+)$/m.exec(readFileSync(IIT_SRC, 'utf8'))[1]
  assert.equal(Number(iit), DEPS_MAX)
  assert.equal(/^MAX_DEPS=(\d+)$/m.exec(readFileSync(SCRIPT, 'utf8'))[1], iit)
})

test('--dry-run は取得と検証だけで、書き込みを一切しない', () => {
  const r = run([...ARGS, '--dry-run'], { body: 'x\n' })
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), `result=dry-run issue=5 prereqs=20 body=would-edit label=would-remove\nbody_sha256=${sha('x\n')}`)
  assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
})

test('引数の誤り（前提なし・自己参照・非数値・インジェクション・不正な repo）→ exit 1、gh を呼ばない', () => {
  const bad = [
    ['--issue', '5'],
    ['--issue', '5', '--prereq', '20', '--no-prereq-needed'],
    ['--no-prereq-needed', '--issue', '5', '--prereq', '20'],
    ['--issue', '5', '--prereq', '', '--no-prereq-needed'],
    ['--no-prereq-needed'],
    ['--issue', '5', '--no-prereq-needed', '--prereq'],
    ['--issue', '5', '--no-prereq-needed', '--repo', 'a/b;c'],
    ['--issue', '5', '--no-prereq-needed', 'x'],
    ['--issue', '5', '--prereq', ''],
    ['--issue', '5', '--prereq', '5'],
    ['--issue', '5', '--prereq', '20,5'],
    ['--issue', '0', '--prereq', '20'],
    ['--issue', '05', '--prereq', '20'],
    ['--issue', '5; touch pwned', '--prereq', '20'],
    ['--issue', '5', '--prereq', '20;id'],
    ['--issue', '5', '--prereq', '$(id)'],
    ['--issue', '5', '--prereq', '20,,21'],
    ['--issue', '5', '--prereq', '20', '--repo', 'not a repo'],
    ['--issue', '5', '--prereq', '20', '--repo', 'a/b;c'],
    ['--issue', '5', '--prereq', '20', '--unknown'],
    ['--prereq', '20'],
    ['--issue'],
  ]
  for (const args of bad) {
    const r = run(args, { body: 'x\n' })
    assert.equal(r.status, 1, JSON.stringify(args))
    assert.deepEqual(r.log, [], JSON.stringify(args))
  }
})

test('--repo は API パスと gh issue edit の両方へ渡る', () => {
  const stub = createIssueStub({ target: 5, body: 'x\n', others: { 20: {} } })
  const r = spawnSync(SCRIPT, [...ARGS, '--repo', 'o/r', '--expect-body-sha256', sha('x\n')], { encoding: 'utf8', env: { ...process.env, ...stub.env } })
  assert.equal(r.status, 0, r.stderr)
  const log = readFileSync(stub.logPath, 'utf8').split('\n').filter(Boolean)
  assert.ok(log.some((l) => l === 'api repos/o/r/issues/5'))
  assert.ok(log.some((l) => l === 'issue edit 5 --repo o/r --body-file ' + log.find((x) => /--body-file/.test(x)).split('--body-file ')[1]))
  assert.ok(log.some((l) => l === 'issue edit 5 --repo o/r --remove-label owner:human'))
})

test('非信頼データ: 本文の特殊文字はシェルで展開されず、出力にも出ない', () => {
  const body = '$(touch pwned) `touch pwned2` "; touch pwned3; "\n'
  const stub = createIssueStub({ target: 5, body, others: { 20: {} } })
  const r = spawnSync(SCRIPT, [...ARGS, '--expect-body-sha256', sha(body)], { encoding: 'utf8', env: { ...process.env, ...stub.env }, cwd: stub.dir })
  assert.equal(r.status, 0, r.stderr)
  for (const f of ['pwned', 'pwned2', 'pwned3']) assert.ok(!existsSync(join(stub.dir, f)), f)
  assert.ok(readFileSync(join(stub.dir, 'edited.body'), 'utf8').startsWith(body))
  assert.ok(!r.stdout.includes('touch') && !r.stderr.includes('touch'))
})

test('/bin/bash（3.2）でも同じ結果になる', () => {
  const stub = createIssueStub({ target: 5, body: 'x\n', others: { 20: {} } })
  const r = spawnSync('/bin/bash', [SCRIPT, ...ARGS, '--expect-body-sha256', sha('x\n')], { encoding: 'utf8', env: { ...process.env, ...stub.env } })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /result=applied/)
})

// 既定のツリー（ルートは番号 1、Phase は番号 2、その下に対象・前提）で、Phase の順を確かめるための取得。祖先は --root のルートで
// 止めるのでルート自身は取得しない。前提の祖先は対象の祖先と同じなので取り直さない
const PHASE_GETS = ['api repos/o/r/issues/2', 'api repos/o/r/issues/1/sub_issues?per_page=100&page=1']

test('--prereq 経路の呼び出し順序は固定（前提の取得 → 本文の取得 → 再取得 → 編集 → 読み直し → 除去 → 確認）', () => {
  const r = run(ARGS, { body: 'x\n' })
  assert.equal(r.status, 0, r.stderr)
  // 前提の取得の後に、対象の祖先（Phase の番号 2・ルートの番号 1）とルートの sub_issues を取得して Phase の順を確かめる
  assert.deepEqual(trace(r.log), ['GET5', 'GET20', ...PHASE_GETS, 'GET5', 'EDIT', 'GET5', 'REMOVE', 'GET5'])
})

test('--prereq 経路は前提の宣言済みなら編集を挟まず、順序は 取得 → 前提 → 読み直し → 除去 → 確認', () => {
  const r = run(ARGS, { body: '## 前提\n\n- #20\n' })
  assert.deepEqual(trace(r.log), ['GET5', 'GET20', ...PHASE_GETS, 'GET5', 'REMOVE', 'GET5'])
})

// ---- --no-prereq-needed ----

test('--no-prereq-needed 成功: 本文に触れず、ラベル除去のあと読み直して確認する（本文編集 0 件・前提の取得 0 件）', () => {
  const r = run(NOPRE, { body: '## 概要\n\n手順書を作る\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), 'result=applied issue=5 prereqs=none body=unchanged label=removed')
  assert.equal(count(r.log, BODY_EDIT), 0)
  assert.equal(r.log.filter((l) => /--body-file|--body\b/.test(l)).length, 0)
  assert.equal(r.edited, null)
  assert.equal(count(r.log, REMOVE), 1)
  assert.deepEqual(r.labels, [])
  // 除去の前に、対象の親（番号 2）を辿ってルート（番号 1）の配下であることを確かめる
  assert.deepEqual(trace(r.log), ['GET5', 'api repos/o/r/issues/2', 'REMOVE', 'GET5'])
  assert.ok(!r.log.some((l) => /issues\/(20|21)$/.test(l)), '前提の issue を取得しない')
})

test('--no-prereq-needed: owner:joint など他のラベルは外さない', () => {
  const r = run(NOPRE, { body: 'x\n', labels: ['owner:human', 'owner:joint', 'phase:2'] })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.labels, ['owner:joint', 'phase:2'])
  assert.equal(r.log.filter((l) => /--remove-label/.test(l)).length, 1)
})

test('--no-prereq-needed: 本文の構造が不整合でも（本文を読まないので）外せる', () => {
  const r = run(NOPRE, { body: '## 前提\n\n```\n- #1\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.labels, [])
})

test('--no-prereq-needed: ラベルが既に無ければ unchanged で何も書かない', () => {
  const r = run(NOPRE, { body: 'x\n', labels: [] })
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), 'result=unchanged issue=5 prereqs=none body=unchanged label=absent')
  assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
  const other = run(NOPRE, { body: 'x\n', labels: ['phase:2'] })
  assert.equal(other.status, 0)
  assert.match(other.stdout, /result=unchanged/)
})

test('--no-prereq-needed: owner:joint だけの issue は exit 2、何も書かない', () => {
  const r = run(NOPRE, { body: 'x\n', labels: ['owner:joint'] })
  assert.equal(r.status, 2)
  assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
  assert.deepEqual(r.labels, ['owner:joint'])
})

test('--no-prereq-needed: closed・PR・取得失敗は exit 2、何も書かない', () => {
  for (const fixture of [{ isPr: true }, { state: 'closed' }]) {
    const r = run(NOPRE, { body: 'x\n', ...fixture })
    assert.equal(r.status, 2)
    assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
    assert.deepEqual(r.labels, ['owner:human'])
  }
  const r = run(NOPRE, { body: 'x\n' }, (s) => s.flag('fetch_5.fail'))
  assert.equal(r.status, 2)
  assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
})

test('--no-prereq-needed: 除去の失敗は exit 8、除去後もラベルが残れば exit 9、確認の取得失敗も exit 9', () => {
  const fail = run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.fail'))
  assert.equal(fail.status, 8)
  assert.equal(count(fail.log, BODY_EDIT), 0)
  assert.deepEqual(fail.labels, ['owner:human'])
  const stuck = run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.stuck'))
  assert.equal(stuck.status, 9)
  // 対象の取得は 1: 初回 2: 除去後の確認 3: その再試行（2 回続けて失敗すると付け直して exit 9）
  const readback = run(NOPRE, { body: 'x\n' }, (s) => { s.flag('get_2.fail'); s.flag('get_3.fail') })
  assert.equal(readback.status, 9)
  assert.equal(count(readback.log, REMOVE), 1)
})

test('--no-prereq-needed --dry-run: 書き込みを一切しない', () => {
  const r = run([...NOPRE, '--dry-run'], { body: 'x\n' })
  assert.equal(r.status, 0)
  assert.equal(r.stdout.trim(), `result=dry-run issue=5 prereqs=none body=unchanged label=would-remove\nbody_sha256=${sha('x\n')}`)
  assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
  assert.deepEqual(r.labels, ['owner:human'])
  const none = run([...NOPRE, '--dry-run'], { body: 'x\n', labels: [] })
  assert.equal(none.status, 0)
  assert.match(none.stdout, /label=absent/)
})

test('--no-prereq-needed: --repo は API パスと gh issue edit の両方へ渡る', () => {
  const stub = createIssueStub({ target: 5, body: 'x\n', others: {} })
  const r = spawnSync(SCRIPT, [...NOPRE, '--repo', 'o/r', '--expect-body-sha256', sha('x\n')], { encoding: 'utf8', env: { ...process.env, ...stub.env } })
  assert.equal(r.status, 0, r.stderr)
  const log = readFileSync(stub.logPath, 'utf8').split('\n').filter(Boolean)
  assert.ok(log.includes('api repos/o/r/issues/5'))
  assert.ok(log.includes('issue edit 5 --repo o/r --remove-label owner:human'))
})

test('--no-prereq-needed: /bin/bash（3.2）でも同じ結果になる', () => {
  const stub = createIssueStub({ target: 5, body: 'x\n', others: {} })
  const r = spawnSync('/bin/bash', [SCRIPT, ...NOPRE, '--expect-body-sha256', sha('x\n')], { encoding: 'utf8', env: { ...process.env, ...stub.env } })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /result=applied issue=5 prereqs=none/)
})

// ---- 承認の束縛（--expect-body-sha256）・除去後の再確認・適用先の固定 ----

const OLD = sha('承認時の本文\n')
const writes = (r) => count(r.log, BODY_EDIT) + count(r.log, REMOVE)

test('--dry-run の最終行は body_sha256 で、取得した本文の SHA-256 と一致する（両経路）', () => {
  for (const args of [[...ARGS, '--dry-run'], [...NOPRE, '--dry-run']]) {
    const body = '## 概要\n\n日本語の本文 $(x)\n'
    const r = run(args, { body })
    assert.equal(r.status, 0, r.stderr)
    const lines = r.stdout.trim().split('\n')
    assert.equal(lines[lines.length - 1], `body_sha256=${sha(body)}`)
    assert.match(lines[0], /^result=dry-run /)
  }
})

// Step 2 は判定に使った本文のハッシュを --dry-run にも渡し、不一致（exit 5）なら本文の取得と再判定からやり直す。
test('--dry-run に --expect-body-sha256 を渡すと照合する（不一致は exit 5・書き込みなし。ラベルが無い経路も照合する）', () => {
  const body = '判定に使った本文\n'
  const cases = [
    ['--prereq', ARGS, { body }],
    ['--no-prereq-needed', NOPRE, { body }],
    ['--prereq（前提が宣言済みでラベルが無い）', ARGS, { body: '## 前提\n\n- #20\n', labels: [] }],
    ['--no-prereq-needed（ラベルが無い）', NOPRE, { body, labels: [] }],
  ]
  for (const [name, args, fixture] of cases) {
    const ok = run([...args, '--dry-run', '--expect-body-sha256', sha(fixture.body)], fixture)
    assert.equal(ok.status, 0, `${name}: ${ok.stderr}`)
    assert.match(ok.stdout, new RegExp(`\\nbody_sha256=${sha(fixture.body)}\\n$`), `${name}: 一致なら最終行に body_sha256`)
    const bad = run([...args, '--dry-run', '--expect-body-sha256', OLD], fixture)
    assert.equal(bad.status, 5, `${name}: ${bad.stderr}`)
    assert.equal(writes(bad), 0, name)
    assert.ok(!/body_sha256=/.test(bad.stdout), `${name}: 不一致では提案を出さない`)
    // 期待値を渡さない --dry-run は従来どおり照合しない
    assert.equal(run([...args, '--dry-run'], fixture).status, 0, name)
  }
})

test('--expect-body-sha256 の欠落（--dry-run 以外）・形式不正は API 呼び出し前に exit 1', () => {
  for (const [args, opts] of [
    [ARGS, { expect: false }],
    [NOPRE, { expect: false }],
    [[...ARGS, '--expect-body-sha256', 'abc'], { expect: false }],
    [[...ARGS, '--expect-body-sha256', sha('x').toUpperCase()], { expect: false }],
    [[...NOPRE, '--expect-body-sha256', `${sha('x')}0`], { expect: false }],
    [[...NOPRE, '--expect-body-sha256'], { expect: false }],
    [[...NOPRE, '--expect-body-sha256', ''], { expect: false }],
  ]) {
    const r = run(args, { body: 'x\n' }, undefined, opts)
    assert.equal(r.status, 1, JSON.stringify(args))
    assert.deepEqual(r.log, [], JSON.stringify(args))
  }
})

test('ハッシュ不一致: --prereq の編集あり・編集なし・--no-prereq-needed のどれでも exit 5 で書き込み 0 件', () => {
  for (const [args, body] of [
    [ARGS, 'x\n'],
    [ARGS, '## 前提\n\n- #20\n'],
    [NOPRE, 'x\n'],
  ]) {
    const r = run(args, { body }, undefined, { expect: OLD })
    assert.equal(r.status, 5, JSON.stringify(args))
    assert.equal(writes(r), 0, JSON.stringify(args))
    assert.deepEqual(r.labels, ['owner:human'])
    assert.equal(r.edited, null)
    // 陽性対照: 同じ呼び出しで正しいハッシュなら書き込みが起きる
    const ok = run(args, { body })
    assert.equal(ok.status, 0, ok.stderr)
    assert.ok(count(ok.log, REMOVE) === 1)
  }
})

test('--dry-run に --expect-body-sha256 を併せると照合し、不一致は exit 5', () => {
  const r = run([...ARGS, '--dry-run', '--expect-body-sha256', OLD], { body: 'x\n' }, undefined, { expect: false })
  assert.equal(r.status, 5)
  const ok = run([...ARGS, '--dry-run', '--expect-body-sha256', sha('x\n')], { body: 'x\n' }, undefined, { expect: false })
  assert.equal(ok.status, 0, ok.stderr)
})

// --prereq だけ。前提の追記に成功した後の本文は承認時と違うのが正常なので、ここで照合すると再実行が止まる。
// --no-prereq-needed は本文を変えないので照合する（下の「ラベルが既に無く本文が承認時と違えば exit 5」）。
test('--prereq でラベルが既に無く前提も宣言済みなら、ハッシュが古くても unchanged（書くものが無い）', () => {
  for (const [args, body] of [
    [ARGS, '## 前提\n\n- #20\n'],
  ]) {
    const r = run(args, { body, labels: [] }, undefined, { expect: OLD })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /result=unchanged /)
    assert.equal(writes(r), 0)
  }
})

// 前提が待機対象かの検査は、ラベルを外すとき（対象に owner:human があるとき）だけ行う。既に外れていて前提も宣言済みの
// 再実行は、前提が既に closed になっていても unchanged で終える（書くものが無い）。前提が未宣言なら従来どおり exit 2。
test('--prereq でラベルが既に無く前提も宣言済みなら、前提が closed・ラベルなしでも unchanged（待機の検査はラベルを外すときだけ）', () => {
  for (const [name, others] of [['closed', { 20: { state: 'closed' } }], ['ラベルなし', { 20: L() }]]) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...ARGS, ...extra], { body: '## 前提\n\n- #20\n', labels: [], others })
      assert.equal(r.status, 0, `${name} ${extra}: ${r.stderr}`)
      assert.match(r.stdout, /result=(unchanged|dry-run) .* label=absent/, name)
      assert.equal(writes(r), 0, name)
    }
    // ラベルも前提の宣言も無ければ、前提が待機対象でなくても exit 2（変わらない）
    const undeclared = run(ARGS, { body: 'x\n', labels: [], others })
    assert.equal(undeclared.status, 2, `${name}: ${undeclared.stderr}`)
    assert.equal(writes(undeclared), 0, name)
    // 陽性対照: ラベルがあれば待機の検査が効いて exit 11
    assert.equal(run(ARGS, { body: '## 前提\n\n- #20\n', others }).status, 11, name)
  }
})

// 承認後に本文が変わっていれば、本文由来の判定（依存宣言の上界・前提の待機）より前にハッシュで exit 5 にする。
test('--prereq で本文が承認時から変わっていれば、依存宣言が上限超えでも前提が待機対象でなくても exit 5', () => {
  const stale = { expect: sha('old\n') }
  const cases = [
    ['上界超え', { body: depsBody(100) }],
    ['前提が closed', { body: 'x\n', others: { 20: { state: 'closed' } } }],
  ]
  for (const [name, fx] of cases) {
    for (const extra of [[], ['--dry-run', '--expect-body-sha256', sha('old\n')]]) {
      const r = run([...ARGS, ...extra], fx, undefined, extra.length ? { expect: false } : stale)
      assert.equal(r.status, 5, `${name} ${extra}: ${r.stderr}`)
      assert.equal(writes(r), 0, name)
    }
  }
  // 陽性対照: 本文が承認時のままなら、それぞれ exit 3 / 11
  assert.equal(run(ARGS, cases[0][1]).status, 3)
  assert.equal(run(ARGS, cases[1][1]).status, 11)
})

test('exit 8 の後に本文が変わっている再実行は、古いハッシュでは exit 5（提案と承認からやり直す）', () => {
  const first = run(ARGS, { body: 'x\n' }, (s) => s.flag('label.fail'))
  assert.equal(first.status, 8)
  // 本文は編集済み。承認時（x\n）のハッシュのまま再実行する
  const again = run(ARGS, { body: first.edited }, undefined, { expect: sha('x\n') })
  assert.equal(again.status, 5)
  assert.equal(writes(again), 0)
  // やり直し: 新しい本文の --dry-run のハッシュで実行すれば、本文は書かずラベルだけ外れる
  const fresh = run(ARGS, { body: first.edited })
  assert.equal(fresh.status, 0, fresh.stderr)
  assert.match(fresh.stdout, /body=unchanged label=removed/)
})

test('読み直した本文が書いた本文と一致しない（他の変更が混ざった）→ exit 7、ラベルは外さない', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.flag('edit_body.mutate'))
  assert.equal(r.status, 7)
  assert.equal(count(r.log, BODY_EDIT), 1)
  assert.equal(count(r.log, REMOVE), 0)
  assert.deepEqual(r.labels, ['owner:human'])
})

// 書いた本文との照合は、同じ API を読み直す update-root-body.sh の正規化（CR の除去と末尾 LF の除去）に揃える。
// 承認時のハッシュの照合（編集なしの経路）と、API 読み取り同士の並行編集の検知は厳密一致のまま。
test('読み直しは CRLF の正規化と末尾の改行の差だけを許す（前提は宣言済みのまま）', () => {
  const before = '## 概要\n\n手順書\n'
  const written = '## 概要\n\n手順書\n\n## 前提\n\n- #20\n'
  const readback = (text) => run(ARGS, { body: before }, (s) => s.set('readback.body', text))
  for (const [name, text] of [
    ['末尾の改行なし', written.slice(0, -1)],
    ['末尾の改行が 2 個', `${written}\n`],
    ['末尾の改行が 3 個', `${written}\n\n`],
    ['CRLF', written.replaceAll('\n', '\r\n')],
    ['CRLF で末尾の改行なし', written.replaceAll('\n', '\r\n').slice(0, -2)],
  ]) {
    const r = readback(text)
    assert.equal(r.status, 0, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, REMOVE), 1, name)
  }
  // それ以外の差は exit 7 でラベルを外さない（陽性対照は上の 5 件）
  for (const [name, text] of [
    ['先頭の改行', `\n${written}`],
    ['本文の文字の差', written.replace('手順書', '手順')],
    ['末尾の空白', `${written.trimEnd()} \n`],
    ['内部の空行の差', written.replace('\n\n## 前提', '\n## 前提')],
    ['末尾の追記', `${written}追記\n`],
  ]) {
    const r = readback(text)
    assert.equal(r.status, 7, name)
    assert.equal(count(r.log, REMOVE), 0, name)
    assert.deepEqual(r.labels, ['owner:human'], name)
  }
})

test('編集なしの経路でも、読み直した本文が承認時から変わっていれば exit 5 でラベルは外さない', () => {
  const body = '## 前提\n\n- #20\n'
  const r = run(ARGS, { body }, (s) => s.set('get_2.body', `${body}\n別の追記\n`))
  assert.equal(r.status, 5)
  assert.equal(count(r.log, REMOVE), 0)
})

test('repo は省略時も gh repo view で 1 度だけ解決し、API パスと gh issue edit の --repo に同じ値を使う', () => {
  const r = run(ARGS, { body: 'x\n' }, (s) => s.set('repo.name', 'acme/widgets\n'), undefined)
  // スタブの issue は o/r のもの。解決した repo と一致しないので exit 2
  assert.equal(r.status, 2)
  assert.equal(writes(r), 0)
  const ok = run(ARGS, { body: 'x\n' })
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(count(ok.log, /^repo view /), 1)
  assert.ok(ok.log.filter((l) => /^api /.test(l)).every((l) => l.startsWith('api repos/o/r/issues/')), ok.log.join('\n'))
  assert.ok(ok.log.filter((l) => /^issue edit /.test(l)).every((l) => l.startsWith('issue edit 5 --repo o/r ')))
  const explicit = run([...ARGS, '--repo', 'o/r'], { body: 'x\n' })
  assert.equal(count(explicit.log, /^repo view /), 0, '--repo を渡したら解決しない')
})

test('repo の解決に失敗・形式が不正 → exit 2、何も書かない', () => {
  const fail = run(ARGS, { body: 'x\n' }, (s) => s.flag('repo.fail'))
  assert.equal(fail.status, 2)
  assert.equal(writes(fail), 0)
  const bad = run(ARGS, { body: 'x\n' }, (s) => s.set('repo.name', 'a/b;c\n'))
  assert.equal(bad.status, 2)
  assert.equal(count(bad.log, /^api /), 0)
})

test('応答の number・repository_url が対象と一致しなければ exit 2、何も書かない（両経路）', () => {
  for (const targetExtra of [{ number: 6 }, { repository_url: 'https://api.github.com/repos/other/repo' }, { repository_url: undefined }]) {
    for (const args of [ARGS, NOPRE]) {
      const r = run(args, { body: 'x\n', targetExtra })
      assert.equal(r.status, 2, JSON.stringify(targetExtra))
      assert.equal(writes(r), 0)
    }
  }
  // 大文字小文字の違いだけなら一致とみなす（GitHub の owner / name は大文字小文字を区別しない）
  const ci = run(ARGS, { body: 'x\n', targetExtra: { repository_url: 'https://api.github.com/repos/O/R' } })
  assert.equal(ci.status, 0, ci.stderr)
})

test('前提にする issue の repo が違えば exit 2', () => {
  const r = run(ARGS, { body: 'x\n', others: { 20: { repository_url: 'https://api.github.com/repos/other/repo' } } })
  assert.equal(r.status, 2)
  assert.equal(writes(r), 0)
})

test('labels が配列でない（jq の異常終了）を「ラベル無し」にしない: 初回 → exit 2・読み直し → exit 7・除去後は再試行しても続けば exit 9', () => {
  const first = run(ARGS, { body: 'x\n' }, (s) => s.flag('get_1.labelsbad'))
  assert.equal(first.status, 2)
  assert.equal(writes(first), 0)
  const noPre = run(NOPRE, { body: 'x\n' }, (s) => s.flag('get_1.labelsbad'))
  assert.equal(noPre.status, 2)
  assert.equal(writes(noPre), 0)
  // --prereq の取得は 1: 初回 2: 編集直前 3: 読み直し 4: 除去後 5: その再試行
  const reread = run(ARGS, { body: 'x\n' }, (s) => s.flag('get_3.labelsbad'))
  assert.equal(reread.status, 7)
  assert.equal(count(reread.log, REMOVE), 0)
  const after = run(ARGS, { body: 'x\n' }, (s) => { s.flag('get_4.labelsbad'); s.flag('get_5.labelsbad') })
  assert.equal(after.status, 9)
  assert.equal(count(after.log, REMOVE), 1)
  const afterNo = run(NOPRE, { body: 'x\n' }, (s) => { s.flag('get_2.labelsbad'); s.flag('get_3.labelsbad') })
  assert.equal(afterNo.status, 9)
  // 陽性対照: 異常が無ければ同じ呼び出しは exit 0
  assert.equal(run(NOPRE, { body: 'x\n' }).status, 0)
})

test('--repo の要素が . や .. だけなら exit 1、gh を呼ばない', () => {
  for (const repo of ['./r', 'o/.', '../r', 'o/..', './.', '../..']) {
    const r = run([...ARGS, '--repo', repo], { body: 'x\n' })
    assert.equal(r.status, 1, repo)
    assert.deepEqual(r.log, [], repo)
  }
  assert.equal(run([...ARGS, '--repo', 'o/r.x'], { body: 'x\n' }).status, 2, '要素に . を含むだけなら形式は通る（repo 不一致で 2）')
})

test('CDPATH が設定されていても、相対パスで起動したスクリプトが兄弟のライブラリを解決できる', () => {
  const stub = createIssueStub({ target: 5, body: 'x\n', others: { 20: {} } })
  const skillDir = dirname(dirname(SCRIPT))
  const r = spawnSync('bash', ['scripts/apply-owner-relabel.sh', ...ARGS, '--expect-body-sha256', sha('x\n')], {
    cwd: skillDir,
    encoding: 'utf8',
    env: { ...process.env, ...stub.env, CDPATH: skillDir },
  })
  assert.equal(r.status, 0, r.stderr)
})

test('bash 3.2 でも、ハッシュ不一致・読み直しの不一致・jq 異常は同じ終了コードになる', () => {
  const bash = '/bin/bash'
  assert.equal(run(ARGS, { body: 'x\n' }, undefined, { bash, expect: OLD }).status, 5)
  assert.equal(run(ARGS, { body: 'x\n' }, (s) => s.flag('edit_body.mutate'), { bash }).status, 7)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => { s.flag('get_2.labelsbad'); s.flag('get_3.labelsbad') }, { bash }).status, 9)
  assert.equal(run(NOPRE, { body: 'x\n' }, undefined, { bash }).status, 0)
})

// ---- 除去後に本文も再確認し、違えば owner:human を付け直す ----
// 対象の取得の番号（スタブの get_<k>）は経路で違う。除去後の確認は、編集ありの --prereq が 4 回目、宣言済みの --prereq が 3 回目、
// --no-prereq-needed が 2 回目。付け直し後の確認はその次の取得。本文は stderr・stdout に出さない。
const ADD = /^issue edit 5 --repo o\/r --add-label owner:human$/
const SECRET = 'SECRET_BODY_MARKER'
const WRITTEN = (before) => `${before}\n## 前提\n\n- #20\n`

// changed は、除去後の取得が返す「確認済みの本文の先頭に別の行が混ざった」本文（前提の宣言には影響しない位置。宣言の判定
// だけでは見逃すので、確認済みの本文との照合が働いていることの検査になる）
const AFTER = [
  { name: '--prereq（編集あり）', args: ARGS, body: '手順書\n', k: 4, changed: `${SECRET}\n${WRITTEN('手順書\n')}` },
  { name: '--prereq（宣言済み）', args: ARGS, body: '## 前提\n\n- #20\n', k: 3, changed: `${SECRET}\n## 前提\n\n- #20\n` },
  { name: '--no-prereq-needed', args: NOPRE, body: '手順書\n', k: 2, changed: `${SECRET}\n手順書\n` },
]

test('除去後の再確認の陽性対照: 本文が確認済みのままなら付け直さず exit 0（3 経路）', () => {
  for (const { name, args, body } of AFTER) {
    const r = run(args, { body })
    assert.equal(r.status, 0, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, REMOVE), 1, name)
    assert.equal(count(r.log, ADD), 0, name)
    assert.deepEqual(r.labels, [], name)
  }
})

test('除去後に本文が変わっていたら owner:human を付け直し、付いたことを確認して exit 5（3 経路・本文は出さない）', () => {
  for (const { name, args, body, k, changed } of AFTER) {
    const r = run(args, { body }, (s) => s.set(`get_${k}.body`, changed))
    assert.equal(r.status, 5, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, REMOVE), 1, `${name}: 除去は済んでいる`)
    assert.equal(count(r.log, ADD), 1, `${name}: 付け直した`)
    assert.ok(idx(r.log, ADD) > idx(r.log, REMOVE), `${name}: 付け直しは除去より後`)
    assert.deepEqual(r.labels, ['owner:human'], `${name}: ラベルは元の状態`)
    assert.match(r.stderr, /付け直し/, name)
    assert.ok(!r.stderr.includes(SECRET) && !r.stdout.includes(SECRET), `${name}: 本文を出力しない`)
    assert.ok(!/result=applied/.test(r.stdout), `${name}: 成功扱いにしない`)
    // 付け直した後の確認の取得がある（除去後の取得の次）
    const gets = r.log.map((l, i) => [l, i]).filter(([l]) => /^api .*\/issues\/5$/.test(l))
    assert.ok(gets[gets.length - 1][1] > idx(r.log, ADD), `${name}: 付け直し後に読み直す`)
  }
})

test('除去後の本文の不一致: --prereq で前提の宣言が消えていれば付け直す。CR・末尾の改行の差だけなら付け直さない', () => {
  const before = '手順書\n'
  const written = WRITTEN(before)
  const lost = run(ARGS, { body: before }, (s) => s.set('get_4.body', before))
  assert.equal(lost.status, 5)
  assert.equal(count(lost.log, ADD), 1)
  for (const text of [written.slice(0, -1), `${written}\n`, written.replaceAll('\n', '\r\n')]) {
    const ok = run(ARGS, { body: before }, (s) => s.set('get_4.body', text))
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(count(ok.log, ADD), 0)
  }
  // 宣言が残っていても、本文が確認済みの本文と違えば付け直す（他の変更が混ざった）
  const extra = run(ARGS, { body: before }, (s) => s.set('get_4.body', `別の追記\n${written}`))
  assert.equal(extra.status, 5)
  assert.equal(count(extra.log, ADD), 1)
  // 宣言の項目の続きに行が混ざった場合も付け直す（継続行を伴う項目は宣言に数えない）
  const cont = run(ARGS, { body: before }, (s) => s.set('get_4.body', `${written}別の追記\n`))
  assert.equal(cont.status, 5)
  assert.equal(count(cont.log, ADD), 1)
})

test('除去後の本文に LF を伴わない CR が混ざると、CR を落とす照合は一致しても前提を確認できず、付け直す（--prereq）', () => {
  // same_normalized は CR を全部落とすので一致する。前提の宣言の確認（orl_declared）だけが exit 4 で止める
  const before = '手順書\n'
  const r = run(ARGS, { body: before }, (s) => s.set('get_4.body', `${WRITTEN(before).slice(0, -1)}\r\r\n`))
  assert.equal(r.status, 5, r.stderr)
  assert.equal(count(r.log, ADD), 1)
  assert.deepEqual(r.labels, ['owner:human'])
})

test('--no-prereq-needed の除去後の本文は、末尾の改行 1 つの差も承認時のハッシュと違えば付け直す（厳密一致）', () => {
  const r = run(NOPRE, { body: 'x\n' }, (s) => s.set('get_2.body', 'x'))
  assert.equal(r.status, 5)
  assert.equal(count(r.log, ADD), 1)
  assert.deepEqual(r.labels, ['owner:human'])
})

test('付け直しに失敗 → exit 10（ラベルが外れたまま）、メッセージにそのことを書き、本文を出さない（3 経路）', () => {
  for (const { name, args, body, k, changed } of AFTER) {
    const r = run(args, { body }, (s) => {
      s.set(`get_${k}.body`, changed)
      s.flag('label.addfail')
    })
    assert.equal(r.status, 10, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, ADD), 1, name)
    assert.deepEqual(r.labels, [], `${name}: ラベルは外れたまま`)
    assert.match(r.stderr, /ラベルが外れたまま/, name)
    assert.ok(!r.stderr.includes(SECRET) && !r.stdout.includes(SECRET), `${name}: 本文を出力しない`)
  }
})

test('付け直しが成功扱いなのに付いていない・付け直し後の確認を取得できない・判定できない → exit 10', () => {
  const stuck = run(NOPRE, { body: 'x\n' }, (s) => {
    s.set('get_2.body', 'y\n')
    s.flag('label.addstuck')
  })
  assert.equal(stuck.status, 10)
  assert.match(stuck.stderr, /ラベルが外れたまま/)
  // 付け直し後の取得は --no-prereq-needed で 3 回目
  const fetchFail = run(NOPRE, { body: 'x\n' }, (s) => {
    s.set('get_2.body', 'y\n')
    s.flag('get_3.fail')
  })
  assert.equal(fetchFail.status, 10)
  assert.match(fetchFail.stderr, /ラベルが外れたまま/)
  const bad = run(NOPRE, { body: 'x\n' }, (s) => {
    s.set('get_2.body', 'y\n')
    s.flag('get_3.labelsbad')
  })
  assert.equal(bad.status, 10)
  // 編集ありの --prereq は付け直し後の取得が 5 回目
  const edited = run(ARGS, { body: 'x\n' }, (s) => {
    s.set('get_4.body', 'z\n')
    s.flag('get_5.fail')
  })
  assert.equal(edited.status, 10)
})

// 除去後の確認の取得とラベル解析は、一時的な失敗なら短い間隔で 1 回だけ再試行し、それでも確認できなければ付け直す。
// 取得の番号は経路で違う（編集ありの --prereq は 4・5、宣言済みの --prereq は 3・4、--no-prereq-needed は 2・3）。
const RETRY = [
  { name: '--prereq（編集あり）', args: ARGS, body: 'x\n', k: 4 },
  { name: '--prereq（宣言済み）', args: ARGS, body: '## 前提\n\n- #20\n', k: 3 },
  { name: '--no-prereq-needed', args: NOPRE, body: 'x\n', k: 2 },
]

// ---- 除去が 0 で終わったのに、取り直すとラベルが残って見えるとき ----
// 反映の遅れで残って見えるだけのことがあるので、非ゼロの経路と同じく短い間隔をあけてもう 1 回だけ取り直してから判定する。
// 外れていれば成功時と同じ確認へ進み、2 回とも残っていれば exit 9（付け直さない）。
test('除去が 0 で 1 回目の取り直しにラベルが残っていても、2 回目で外れていれば成功時と同じ確認へ進み exit 0（3 経路・待ちは 1 回）', () => {
  for (const { name, args, body, k } of RETRY) {
    const r = run(args, { body }, (s) => { s.flag('label.stuck'); s.set(`get_${k + 1}.unlabel`, 'owner:human') })
    assert.equal(r.status, 0, `${name}: ${r.stderr}`)
    assert.match(r.stdout, /result=applied .* label=removed/, name)
    assert.equal(count(r.log, REMOVE), 1, name)
    assert.equal(count(r.log, ADD), 0, `${name}: 付け直さない`)
    assert.deepEqual(r.labels, [], name)
    assert.deepEqual(r.sleeps, ['0'], `${name}: 待ちはちょうど 1 回`)
    // 2 回目の取り直しで本文が変わっていれば、成功時と同じく付け直して exit 5
    const changed = run(args, { body }, (s) => { s.flag('label.stuck'); s.set(`get_${k + 1}.unlabel`, 'owner:human'); s.set(`get_${k + 1}.body`, `${SECRET}\n`) })
    assert.equal(changed.status, 5, `${name}: ${changed.stderr}`)
    assert.equal(count(changed.log, ADD), 1, `${name}: 付け直した`)
    assert.ok(!changed.stderr.includes(SECRET) && !changed.stdout.includes(SECRET), `${name}: 本文を出力しない`)
  }
})

test('除去が 0 で 2 回取り直してもラベルが残る → exit 9（付け直さない・待ちは 1 回・再実行の前に実際のラベルを確かめる）', () => {
  for (const { name, args, body } of RETRY) {
    const r = run(args, { body }, (s) => s.flag('label.stuck'))
    assert.equal(r.status, 9, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, ADD), 0, `${name}: 付け直さない`)
    assert.deepEqual(r.labels, ['owner:human'], name)
    assert.deepEqual(r.sleeps, ['0'], `${name}: 待ちはちょうど 1 回`)
    assert.match(r.stderr, /実際のラベルを確かめる/, name)
    assert.ok(!/result=/.test(r.stdout), `${name}: 成功扱いにしない`)
    const after = r.log.slice(idx(r.log, REMOVE) + 1).filter((l) => /^api .*\/issues\/5$/.test(l))
    assert.equal(after.length, 2, `${name}: 除去の後の取り直しが 2 回でない`)
  }
})

test('除去が 0 でラベルが残って見え、2 回目の取り直しが失敗 → 付け直して exit 9（非ゼロの経路と同じ・3 経路）', () => {
  for (const { name, args, body, k } of RETRY) {
    for (const flag of [`get_${k + 1}.fail`, `get_${k + 1}.labelsbad`]) {
      const r = run(args, { body }, (s) => { s.flag('label.stuck'); s.flag(flag) })
      assert.equal(r.status, 9, `${name} ${flag}: ${r.stderr}`)
      assert.equal(count(r.log, ADD), 1, `${name} ${flag}: 付け直しを試みる`)
      assert.deepEqual(r.labels, ['owner:human'], name)
    }
  }
})

test('除去が 0 のとき、確認の再試行と残って見えたときの取り直しを合わせても待ちは最大 2 回', () => {
  for (const { name, args, body, k } of RETRY) {
    const r = run(args, { body }, (s) => { s.flag('label.stuck'); s.flag(`get_${k}.fail`) })
    assert.equal(r.status, 9, `${name}: ${r.stderr}`)
    assert.deepEqual(r.sleeps, ['0', '0'], `${name}: 待ちは 2 回`)
    assert.equal(count(r.log, ADD), 0, name)
  }
})

test('/bin/bash（3.2）でも、除去が 0 で 2 回目に外れていれば exit 0、残れば exit 9', () => {
  const bash = '/bin/bash'
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => { s.flag('label.stuck'); s.set('get_3.unlabel', 'owner:human') }, { bash }).status, 0)
  assert.equal(run(ARGS, { body: 'x\n' }, (s) => { s.flag('label.stuck'); s.set('get_5.unlabel', 'owner:human') }, { bash }).status, 0)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.stuck'), { bash }).status, 9)
})

test('除去後の確認の取得・ラベル解析が 1 回だけ失敗しても再試行で成功し、付け直さず exit 0（3 経路・待ちは 1 回）', () => {
  for (const { name, args, body, k } of RETRY) {
    for (const flag of [`get_${k}.fail`, `get_${k}.labelsbad`]) {
      const r = run(args, { body }, (s) => s.flag(flag))
      assert.equal(r.status, 0, `${name} ${flag}: ${r.stderr}`)
      assert.equal(count(r.log, REMOVE), 1, name)
      assert.equal(count(r.log, ADD), 0, `${name} ${flag}: 付け直さない`)
      assert.deepEqual(r.labels, [], name)
      assert.deepEqual(r.sleeps, ['0'], `${name} ${flag}: 待ちはちょうど 1 回（環境変数の秒数）`)
    }
    // 陽性対照: 失敗が無ければ待たない
    assert.deepEqual(run(args, { body }).sleeps, [], name)
  }
})

test('除去後の確認が再試行でも失敗 → owner:human を付け直し、付いたことを確認して exit 9（3 経路・待ちは 1 回・本文は出さない）', () => {
  for (const { name, args, body, k } of RETRY) {
    for (const [a, b] of [['fail', 'fail'], ['labelsbad', 'labelsbad'], ['fail', 'labelsbad']]) {
      const r = run(args, { body }, (s) => { s.flag(`get_${k}.${a}`); s.flag(`get_${k + 1}.${b}`) })
      assert.equal(r.status, 9, `${name} ${a}/${b}: ${r.stderr}`)
      assert.equal(count(r.log, REMOVE), 1, name)
      assert.equal(count(r.log, ADD), 1, `${name}: 付け直した`)
      assert.ok(idx(r.log, ADD) > idx(r.log, REMOVE), name)
      assert.deepEqual(r.labels, ['owner:human'], `${name}: ラベルは元の状態`)
      assert.deepEqual(r.sleeps, ['0'], name)
      assert.match(r.stderr, /付け直し/, name)
      assert.ok(!/result=applied/.test(r.stdout), name)
      // 付け直し後に読み直している（再試行の次の取得）
      const gets = r.log.map((l, i) => [l, i]).filter(([l]) => /^api .*\/issues\/5$/.test(l))
      assert.ok(gets[gets.length - 1][1] > idx(r.log, ADD), `${name}: 付け直し後に読み直す`)
    }
  }
})

test('除去後の確認が再試行でも失敗し、付け直せない・付いたことを確認できない → exit 10（ラベルが外れたまま）', () => {
  for (const { name, args, body, k } of RETRY) {
    const base = (s) => { s.flag(`get_${k}.fail`); s.flag(`get_${k + 1}.fail`) }
    const addFail = run(args, { body }, (s) => { base(s); s.flag('label.addfail') })
    assert.equal(addFail.status, 10, `${name}: ${addFail.stderr}`)
    assert.deepEqual(addFail.labels, [], name)
    assert.match(addFail.stderr, /ラベルが外れたまま/, name)
    const addStuck = run(args, { body }, (s) => { base(s); s.flag('label.addstuck') })
    assert.equal(addStuck.status, 10, name)
    // 付け直し後の確認の取得も失敗（付け直しの確認には再試行を使わない）
    const confirmFail = run(args, { body }, (s) => { base(s); s.flag(`get_${k + 2}.fail`) })
    assert.equal(confirmFail.status, 10, name)
    assert.deepEqual(confirmFail.sleeps, ['0'], `${name}: 付け直しの確認では待たない`)
  }
})

test('再試行の待ちは OWNER_RELABEL_RETRY_WAIT の秒数（未設定は 1）で、整数以外は API 呼び出し前に exit 1', () => {
  const fail = (s) => s.flag('get_2.fail')
  assert.deepEqual(run(NOPRE, { body: 'x\n' }, fail, { retryWait: '3' }).sleeps, ['3'])
  assert.deepEqual(run(NOPRE, { body: 'x\n' }, fail, { retryWait: null }).sleeps, ['1'])
  for (const bad of ['x', '-1', '1.5', '100', '1;touch pwned']) {
    const r = run(NOPRE, { body: 'x\n' }, undefined, { retryWait: bad })
    assert.equal(r.status, 1, JSON.stringify(bad))
    assert.deepEqual(r.log, [], JSON.stringify(bad))
  }
})

test('ラベルが既に無い経路（unchanged）は除去しないので付け直さない', () => {
  const r = run(ARGS, { body: '## 前提\n\n- #20\n', labels: [] })
  assert.equal(r.status, 0)
  assert.equal(count(r.log, ADD), 0)
})

test('bash 3.2 でも、除去後の本文の不一致は付け直して exit 5、付け直しの失敗は exit 10', () => {
  const bash = '/bin/bash'
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => { s.flag('get_2.fail'); s.flag('get_3.fail') }, { bash }).status, 9)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.flag('get_2.fail'), { bash }).status, 0)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.set('get_2.body', 'y\n'), { bash }).status, 5)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => { s.set('get_2.body', 'y\n'); s.flag('label.addfail') }, { bash }).status, 10)
})

test('冒頭コメントに終了コード 10・除去後の再確認・条件付き更新が無い残余リスクを書く', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -euo')[0]
  assert.match(header, /^# {2}10 除去後の再確認で本文の不一致を検知した、または除去後の確認ができなかったが、owner:human を付け直せなかった/m)
  assert.match(header, /OWNER_RELABEL_RETRY_WAIT 秒/)
  // 実行中のランとの競合は検知できない残余リストとして書き、防ぎ方（SKILL.md Step 7.5 の実行条件）を指す
  assert.match(header, /同じツリーで implement-issue-tree が動いていると、依存の抽出のあとに skipLabels を取得する間に/)
  assert.match(header, /実行中のランは\n# +このスクリプトから検知できない/)
  assert.match(header, /--dry-run に --expect-body-sha256 を併せて渡すと、同じ照合を/)
  assert.match(header, /ラベルが外れたまま/)
  assert.match(header, /残余リスク（実装では防げない）/)
  assert.match(header, /条件付き更新（ETag・If-Match 等）が無いため/)
  assert.match(header, /上書き後の本文は 4 の読み直しでも書いた本文と一致する/)
  assert.match(header, /除去後の再確認（上の 5・6）が/)
  // 前提が依存として効かない（祖先・対象への参照）は exit 11、祖先を確定できないのは exit 2、NUL は exit 4
  assert.match(header, /^# {2}11 前提が依存として効かない。前提が対象の祖先/m)
  assert.match(header, /参照は依存かどうかを問わず止める/)
  assert.match(header, /対象の祖先を確定できない〔親が別リポジトリ/)
  assert.match(header, /`## 前提` が複数・LF を伴わない CR・NUL）/)
  assert.match(header, /推移的な循環（前提 → 別の issue → 対象、前提の子孫が\n# +対象を指す等）は辿らない/)
  // phaseGate の待機を含む推移的な循環（T → Q → X → T）も辿らず、SKILL.md Step 2 の判定に任せる
  assert.match(header, /phaseGate の待機を含む形も辿らない: 対象 T の前提 Q が、Q の Phase より前の Phase にある X を\n# +phaseGate で待ち、X の本文が T を依存に挙げていると、T → Q → X → T の循環になり/)
})

// ---- Phase ゲートで外れる前提（後ろの Phase の前提）・Phase の順を確定できない前提 ----
// implement-issue-tree の phaseGate: true は、ルート直下の後ろの単位の部分木から前の単位の子孫へ待機の辺を足し、
// 循環を解くときはその辺を保護して本文由来の dependsOn を外す。対象（前の Phase）→ 前提（後ろの Phase）の前提は
// 外されるので、適用せず提案のみ（exit 11）。phaseGate を使わない実行でも同じに扱う。
// 既定のツリーはルート 1 → Phase 2 → 対象 5・前提 20/21（スタブの createIssueStub を参照）。
const PH = (n) => ({ parent_issue_url: `https://api.github.com/repos/o/r/issues/${n}` })

test('前提が対象より後ろの Phase にある → exit 11、--dry-run でも書き込みでも何も書かない（ルートの sub_issues の順で比べる）', () => {
  // 対象は Phase 2、前提は Phase 3。ルートの並びは 2 → 3
  const later = { body: 'x\n', targetExtra: PH(2), others: { 3: PH(1), 20: PH(3) }, subs: { 1: [2, 3] } }
  for (const extra of [[], ['--dry-run']]) {
    const r = run([...ARGS, ...extra], later)
    assert.equal(r.status, 11, `${extra}: ${r.stderr}`)
    assert.match(r.stderr, /後ろの Phase/)
    nothingWritten(r)
  }
  // 前提がルート直下の単位（子を持たない Phase）そのものでも、後ろなら同じ
  const leaf = run(ARGS, { body: 'x\n', others: { 20: PH(1) }, subs: { 1: [2, 20] } })
  assert.equal(leaf.status, 11, leaf.stderr)
  nothingWritten(leaf)
  // 陽性対照: 並びを逆にすれば（前提が前の Phase）適用する
  const earlier = run(ARGS, { ...later, subs: { 1: [3, 2] } })
  assert.equal(earlier.status, 0, earlier.stderr)
  assert.ok(earlier.log.some((l) => /^api repos\/o\/r\/issues\/1\/sub_issues\?per_page=100&page=1$/.test(l)), 'ルートの sub_issues を取得していない')
  const leafEarlier = run(ARGS, { body: 'x\n', others: { 20: PH(1) }, subs: { 1: [20, 2] } })
  assert.equal(leafEarlier.status, 0, leafEarlier.stderr)
  // 陽性対照: 同じ Phase（既定のツリー）なら適用する。対象がルート直下の単位そのものでも、前提が前なら適用する
  assert.equal(run(ARGS, { body: 'x\n' }).status, 0)
  const unit = run(ARGS, { body: 'x\n', targetExtra: PH(1), others: { 20: PH(1) }, subs: { 1: [20, 5] } })
  assert.equal(unit.status, 0, unit.stderr)
  const unitLater = run(ARGS, { body: 'x\n', targetExtra: PH(1), others: { 20: PH(1) }, subs: { 1: [5, 20] } })
  assert.equal(unitLater.status, 11, unitLater.stderr)
})

test('複数の前提のうち 1 件でも後ろの Phase なら exit 11（全件を確かめる）', () => {
  const r = run(['--issue', '5', '--prereq', '20,21'], { body: 'x\n', targetExtra: PH(2), others: { 3: PH(1), 20: PH(2), 21: PH(3) }, subs: { 1: [2, 3] } })
  assert.equal(r.status, 11, r.stderr)
  assert.match(r.stderr, /#21/)
  nothingWritten(r)
})

test('Phase の順を確定できない（対象に親が無い・前提が別のルート・Phase がルートの一覧に無い・別リポジトリの同番号）→ exit 11、何も書かない', () => {
  const cases = [
    ['対象に親が無い（対象がルート）', { targetExtra: { parent_issue_url: null } }],
    ['前提に親が無い（ツリー外）', { others: { 20: { parent_issue_url: null } } }],
    ['前提が別のルートの下', { others: { 20: PH(9), 9: { parent_issue_url: null } } }],
    ['対象の Phase がルートの一覧に無い', { subs: { 1: [] } }],
    ['前提の Phase がルートの一覧に無い', { others: { 3: PH(1), 20: PH(3) }, subs: { 1: [2] } }],
    ['前提の祖先の連なりが循環', { others: { 20: PH(30), 30: PH(31), 31: PH(30) } }],
    ['前提の親が別リポジトリ', { others: { 20: { parent_issue_url: 'https://api.github.com/repos/x/y/issues/2' } } }],
  ]
  for (const [name, fx] of cases) {
    const r = run(ARGS, { body: 'x\n', ...fx })
    assert.equal(r.status, 11, `${name}: ${r.stderr}`)
    assert.match(r.stderr, /Phase/, name)
    nothingWritten(r)
  }
  // 別リポジトリの同じ番号の sub-issue は、ルートの一覧の要素として数えない
  const cross = run(ARGS, { body: 'x\n' }, (s) => s.set('subs_1.json', JSON.stringify([{ number: 2, repository_url: 'https://api.github.com/repos/x/y' }])))
  assert.equal(cross.status, 11, cross.stderr)
  nothingWritten(cross)
})

test('前提の祖先・ルートの sub_issues を取得できない・応答の形式が違う → exit 2、何も書かない', () => {
  const cases = [
    ['前提の親の取得失敗', { others: { 20: PH(31) } }, null],
    ['sub_issues の取得失敗', {}, (s) => s.flag('subs_1.fail')],
    ['sub_issues が配列でない', {}, (s) => s.set('subs_1.json', '{"message":"x"}')],
    ['sub_issues が複数の JSON 文書', {}, (s) => s.set('subs_1.json', '[{"number":2,"repository_url":"https://api.github.com/repos/o/r"}]\n[]')],
    ['sub_issues の応答が空', {}, (s) => s.set('subs_1.json', '')],
    ['sub_issues の要素の番号が数でない', {}, (s) => s.set('subs_1.json', '[{"number":"2","repository_url":"https://api.github.com/repos/o/r"}]')],
  ]
  for (const [name, fx, setup] of cases) {
    const r = run(ARGS, { body: 'x\n', ...fx }, setup)
    assert.equal(r.status, 2, `${name}: ${r.stderr}`)
    nothingWritten(r)
  }
})

test('ルートの sub_issues はページを送って全件から探す（100 件の次のページにある Phase）', () => {
  const page1 = JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: 1000 + i, repository_url: 'https://api.github.com/repos/o/r' })))
  const r = run(ARGS, { body: 'x\n' }, (s) => { s.set('subs_1.json', page1); s.set('subs_1.p2.json', JSON.stringify([{ number: 2, repository_url: 'https://api.github.com/repos/o/r' }])) })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(r.log.some((l) => /sub_issues\?per_page=100&page=2$/.test(l)), '2 ページ目を取得していない')
  // 陽性対照: 2 ページ目が無ければ Phase が見つからず exit 11
  const none = run(ARGS, { body: 'x\n' }, (s) => s.set('subs_1.json', page1))
  assert.equal(none.status, 11, none.stderr)
})

test('/bin/bash（3.2）でも、後ろの Phase の前提は exit 11、前の Phase なら適用する', () => {
  const bash = '/bin/bash'
  const fx = { body: 'x\n', targetExtra: PH(2), others: { 3: PH(1), 20: PH(3) } }
  assert.equal(run(ARGS, { ...fx, subs: { 1: [2, 3] } }, null, { bash }).status, 11)
  assert.equal(run(ARGS, { ...fx, subs: { 1: [3, 2] } }, null, { bash }).status, 0)
})

// ---- ラベル除去の gh issue edit が非ゼロでも、実状態を取り直して照合する ----
// GitHub 側で除去が反映された後に通信が切れると、非ゼロでもラベルは外れている。取り直してラベルの有無を見る。
const REMOVE_FAIL = [
  { name: '--prereq（編集あり）', args: ARGS, body: '手順書\n', k: 4, changed: `${SECRET}\n${WRITTEN('手順書\n')}` },
  { name: '--prereq（宣言済み）', args: ARGS, body: '## 前提\n\n- #20\n', k: 3, changed: `${SECRET}\n## 前提\n\n- #20\n` },
  { name: '--no-prereq-needed', args: NOPRE, body: '手順書\n', k: 2, changed: `${SECRET}\n手順書\n` },
]

test('除去が非ゼロでもラベルが外れていれば、成功時と同じ確認へ進み exit 0（3 経路）', () => {
  for (const { name, args, body } of REMOVE_FAIL) {
    const r = run(args, { body }, (s) => s.flag('label.failafter'))
    assert.equal(r.status, 0, `${name}: ${r.stderr}`)
    assert.match(r.stdout, /result=applied .* label=removed/, name)
    assert.equal(count(r.log, REMOVE), 1, name)
    assert.equal(count(r.log, ADD), 0, `${name}: 付け直さない`)
    assert.deepEqual(r.labels, [], name)
  }
})

test('除去が非ゼロでラベルが外れ、本文が変わっていれば付け直して exit 5（3 経路・本文は出さない）', () => {
  for (const { name, args, body, k, changed } of REMOVE_FAIL) {
    const r = run(args, { body }, (s) => { s.flag('label.failafter'); s.set(`get_${k}.body`, changed) })
    assert.equal(r.status, 5, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, ADD), 1, `${name}: 付け直した`)
    assert.deepEqual(r.labels, ['owner:human'], name)
    assert.ok(!r.stderr.includes(SECRET) && !r.stdout.includes(SECRET), `${name}: 本文を出力しない`)
  }
})

test('除去が非ゼロで取り直しも失敗 → 付け直して exit 9、付け直せなければ exit 10（3 経路）', () => {
  for (const { name, args, body, k } of REMOVE_FAIL) {
    const base = (s) => { s.flag('label.failafter'); s.flag(`get_${k}.fail`); s.flag(`get_${k + 1}.fail`) }
    const r = run(args, { body }, base)
    assert.equal(r.status, 9, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, ADD), 1, `${name}: 付け直した`)
    assert.deepEqual(r.labels, ['owner:human'], name)
    const addFail = run(args, { body }, (s) => { base(s); s.flag('label.addfail') })
    assert.equal(addFail.status, 10, `${name}: ${addFail.stderr}`)
    assert.deepEqual(addFail.labels, [], name)
    assert.match(addFail.stderr, /ラベルが外れたまま/, name)
    // 除去が反映されずに非ゼロで、取り直しも失敗した場合も同じく付け直しを試みる（ラベルが残っていれば付いたと確認できる）
    const stillOn = run(args, { body }, (s) => { s.flag('label.fail'); s.flag(`get_${k}.fail`); s.flag(`get_${k + 1}.fail`) })
    assert.equal(stillOn.status, 9, `${name}: ${stillOn.stderr}`)
    assert.deepEqual(stillOn.labels, ['owner:human'], name)
  }
})

test('除去が非ゼロでラベルが残っている → 取り直して確かめたうえで exit 8（付け直さない・3 経路）', () => {
  for (const { name, args, body } of REMOVE_FAIL) {
    const r = run(args, { body }, (s) => s.flag('label.fail'))
    assert.equal(r.status, 8, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, ADD), 0, name)
    assert.deepEqual(r.labels, ['owner:human'], name)
    // 除去の後に対象を取り直している
    const gets = r.log.map((l, i) => [l, i]).filter(([l]) => /^api .*\/issues\/5$/.test(l))
    assert.ok(gets[gets.length - 1][1] > idx(r.log, REMOVE), `${name}: 除去の後に取り直していない`)
  }
})

test('/bin/bash（3.2）でも、除去が非ゼロで外れていれば exit 0、残っていれば exit 8', () => {
  const bash = '/bin/bash'
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.failafter'), { bash }).status, 0)
  assert.equal(run(ARGS, { body: 'x\n' }, (s) => s.flag('label.failafter'), { bash }).status, 0)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.fail'), { bash }).status, 8)
})

// ---- 空の --repo ----

test('明示された空の --repo・値の無い --repo は API 呼び出し前に exit 1（カレントのリポジトリへ倒さない）', () => {
  for (const args of [
    ['--issue', '5', '--no-prereq-needed', '--repo', ''],
    ['--issue', '5', '--prereq', '20', '--repo', ''],
    ['--issue', '5', '--no-prereq-needed', '--repo', '', '--dry-run'],
    ['--issue', '5', '--no-prereq-needed', '--dry-run', '--repo'],
    ['--issue', '5', '--prereq', '20', '--dry-run', '--repo'],
  ]) {
    const r = run(args, { body: 'x\n' })
    assert.equal(r.status, 1, `${JSON.stringify(args)}: ${r.stderr}`)
    assert.deepEqual(r.log, [], `${JSON.stringify(args)}: gh を呼んだ`)
  }
  // 陽性対照: --repo を省略すればカレントで解決する（gh repo view を呼ぶ）
  const omitted = run(['--issue', '5', '--no-prereq-needed', '--dry-run'], { body: 'x\n' })
  assert.equal(omitted.status, 0, omitted.stderr)
  assert.ok(omitted.log.some((l) => l.startsWith('repo view')))
})

test('冒頭コメントに、待機対象でない前提とルートの外の対象の exit 11・依存宣言の上限の exit 3・フェンスの exit 12 を書く', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -euo')[0].replace(/\n# */g, '')
  assert.match(header, /前提が待機対象でも完了済みでもない（open で owner:human も owner:joint も付いていない、または closed で state_reason が completed でない。not_planned・duplicate・理由なしで閉じた前提は人の結果が出たと言えないので、ラベルを維持する）/)
  assert.doesNotMatch(header, /closed の前提は人の結果が既に出ているので外し/)
  assert.match(header, /コードスパンを取り除くとつながる形〔`#` と番号の間・ID や語の途中にコードスパンがある〕も含む/)
  assert.match(header, /--no-prereq-needed では、対象が --root のルート自身でもその配下でもない/)
  assert.match(header, /--no-prereq-needed では、ラベルを外す前（--dry-run でも。本文のハッシュの照合の後）に parent_issue_url を辿り（同じリポジトリの親だけ）、対象がルート自身かその配下であることだけを確かめる（Phase は判定しない。ラベルが既に無い呼び出しは確かめない）/)
  assert.doesNotMatch(header, /形式だけを検証し、木は辿らない/)
  assert.match(header, /3 追記後の本文が上限を超える。65,536 文字を超える、または追記後の本文（編集が要らなければ現在の本文。--no-prereq-neededでは現在の本文）の依存宣言が 100 件を超えうる/)
  assert.match(header, /見つからない、または前提の番号が同じ計画の対象に入っている）。何も起動していない/)
})

test('冒頭コメントに後ろの Phase の exit 11・除去が非ゼロのときの取り直し・明示した空の --repo を書く', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -euo')[0]
  assert.match(header, /前提の Phase が対象の\n# +Phase より後ろ（phaseGate: true のランは後ろの Phase から前の Phase へ待機の辺を足して保護し/)
  assert.match(header, /phaseGate を使わないランでも同じに扱う/)
  assert.match(header, /Phase の順を確定できない（対象か前提の祖先の\n# +連なりに --root のルートが無い〔ツリー外の前提を含む〕/)
  assert.match(header, /^# {3}8 ラベルの除去に失敗し、取り直して owner:human が残っていることを確かめた（残って見えたら OWNER_RELABEL_RETRY_WAIT 秒\n# +あけてもう 1 回だけ取り直し、2 回とも残っていた/m)
  assert.match(header, /再実行の前に実際の\n# +ラベルを確かめ/)
  assert.match(header, /除去が非ゼロでも外れていれば（2 回目の取り直しで外れた場合を含む）\n# +成功時と同じ確認へ進み/)
  assert.match(header, /--repo を明示した場合は空の値も検証する/)
  // ルートは --root で受け取り、最上位の祖先をルートとみなさない。残るのは --root とランの parent の一致を検査できないこと
  assert.doesNotMatch(header, /対象の最上位の祖先をルートとみなして求める/)
  assert.doesNotMatch(header, /一致しないことがある/)
  assert.match(header, /--root のルートが、implement-issue-tree を実際に起動するときの parent と同じかは、このスクリプトから検査できない/)
  assert.match(header, /--root はツリーのルート（SKILL\.md Step 1 で確定したルート）の番号で、両経路・--dry-run でも必須/)
  // ツリー外の前提を exit 11 にする理由
  assert.match(header, /同じランの Phase の順で効くかをこのスクリプトで確かめられないためで、人の作業はツリー内に置く\n# +運用である。ツリー外の前提が要るときは、前提の issue をツリーに入れてから再判定する/)
  // --no-prereq-needed のラベルが既に無い経路も照合し、--prereq の unchanged は照合しない理由を書く
  assert.match(header, /ラベルが既に無ければ本文のハッシュだけを承認時と照合し、一致すれば何も書かず unchanged、\n# +違えば付け直さずに exit 5/)
  assert.match(header, /前提の追記に\n# +成功した後の本文は承認時と違うのが正常で、ここで照合すると承認済みの計画の再実行が止まるため/)
  // 配布されない開発ファイルを指さない
  assert.doesNotMatch(readFileSync(SCRIPT, 'utf8'), /dev\/implement-issue-tree/)
  assert.match(readFileSync(SCRIPT, 'utf8'), /skills\/implement-issue-tree\/SKILL\.md の「引数」表の phaseGate の行/)
  assert.doesNotMatch(readFileSync(SCRIPT, 'utf8'), /GH_REPO\[/)
})

// ---- ルートは --root で受け取る（対象の最上位の祖先をルートとみなさない） ----
// ルート R がさらに S の sub-issue だと、最上位の祖先 S をルートとみなすと Phase を R と判定し、R の下の P1 と P2 が同じ Phase に
// 見える。implement-issue-tree を R から起動すると P1 → P2 の順に直列化されるので、P1 の対象が P2 の前提を待つと前提の辺が外れる。
// ツリー: S（番号 9）→ R（番号 1）→ P1（番号 2）・P2（番号 3）。対象 5 は P1 の下、前提 20 は P2 の下。
const NESTED = { body: 'x\n', targetExtra: PH(2), others: { 9: { parent_issue_url: null }, 1: PH(9), 3: PH(1), 20: PH(3) }, subs: { 9: [1], 1: [2, 3] } }

test('ルートがさらに上の issue の sub-issue でも、--root のルートの直下で Phase を求める（後ろの Phase の前提は exit 11）', () => {
  for (const extra of [[], ['--dry-run']]) {
    const r = run([...ARGS, ...extra], NESTED)
    assert.equal(r.status, 11, `${extra}: ${r.stderr}`)
    assert.match(r.stderr, /後ろの Phase/)
    nothingWritten(r)
  }
  // 陽性対照: 並びを逆にすれば（前提が前の Phase）適用する
  const earlier = run(ARGS, { ...NESTED, subs: { 9: [1], 1: [3, 2] } })
  assert.equal(earlier.status, 0, earlier.stderr)
  // ルートより上（S）は辿らない
  assert.ok(!earlier.log.some((l) => /^api repos\/o\/r\/issues\/9(\/|$)/.test(l)), 'ルートより上の祖先を取得した')
  // ルートより上の祖先が取得できない・別リポジトリでも、ルートまでで止まるので判定に影響しない
  const aboveBroken = run(ARGS, { ...NESTED, subs: { 9: [1], 1: [3, 2] }, others: { ...NESTED.others, 1: { parent_issue_url: 'https://api.github.com/repos/x/y/issues/9' } } })
  assert.equal(aboveBroken.status, 0, aboveBroken.stderr)
})

test('対象・前提の祖先の連なりに --root のルートが無い → exit 11、何も書かない（ツリー外の前提も止める）', () => {
  const cases = [
    ['対象が別のルートの下', ['--root', '7'], {}],
    ['対象がルートそのもの', ['--root', '5'], {}],
    ['前提がルートより上の issue', [], { ...NESTED, others: { ...NESTED.others, 20: { parent_issue_url: null } } }],
    ['前提がルートの外の兄弟', [], { body: 'x\n', others: { 9: { parent_issue_url: null }, 1: PH(9), 8: PH(9), 20: PH(8) }, subs: { 9: [1, 8] } }],
  ]
  for (const [name, root, fx] of cases) {
    const r = run([...ARGS.slice(0, 4), ...(root.length ? root : ['--root', '1'])], { body: 'x\n', ...fx })
    assert.equal(r.status, 11, `${name}: ${r.stderr}`)
    assert.match(r.stderr, /ルート #/, name)
    nothingWritten(r)
  }
})

test('--root の欠落・空・値の無い指定・正整数でない値は API 呼び出し前に exit 1（両経路・--dry-run を含む）', () => {
  for (const base of [['--issue', '5', '--prereq', '20'], ['--issue', '5', '--no-prereq-needed']]) {
    for (const tail of [[], ['--root', ''], ['--root'], ['--root', '0'], ['--root', '01'], ['--root', 'x'], ['--root', '1;id'], ['--root', '$(id)'], ['--root', '1 2']]) {
      for (const dry of [[], ['--dry-run']]) {
        const args = [...base, ...dry, ...tail]
        const r = run(args, { body: 'x\n' }, undefined, { root: null })
        assert.equal(r.status, 1, `${JSON.stringify(args)}: ${r.stderr}`)
        assert.deepEqual(r.log, [], `${JSON.stringify(args)}: gh を呼んだ`)
      }
    }
  }
})

// --no-prereq-needed は、外す前に対象がルート自身かその配下（同じリポジトリの親だけを辿る）であることを確かめる。別のツリーの
// 対象を、承認したツリーの計画として外さないため。
test('--no-prereq-needed: 対象が --root のルート自身でもその配下でもない → exit 11、何も書かない（--dry-run も同じ）', () => {
  const bad = [
    ['対象に親が無い', { targetExtra: { parent_issue_url: null } }, []],
    ['別のルートの下', {}, ['--root', '7']],
    ['ルートの外の兄弟', { targetExtra: PH(8), others: { 9: { parent_issue_url: null }, 1: PH(9), 8: PH(9) } }, []],
    ['ルートが対象の子', { others: { 7: PH(5) } }, ['--root', '7']],
  ]
  for (const [name, fx, root] of bad) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...NOPRE.slice(0, 3), ...(root.length ? root : ['--root', '1']), ...extra], { body: 'x\n', ...fx })
      assert.equal(r.status, 11, `${name} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /ルート #/, name)
      nothingWritten(r)
    }
  }
  // 子を持つ issue（--children）も同じ
  const parent = run([...NOPRE.slice(0, 3), '--root', '7', '--children', '30'], { body: 'x\n' }, (s) => s.set('sub_total', '1'))
  assert.equal(parent.status, 11, parent.stderr)
  nothingWritten(parent)
  // 陽性対照: ルート自身・ルートの直下・深い配下は外せる。ルートより上は辿らない（取得できなくても影響しない）
  const ok = [
    ['ルート自身', { targetExtra: PARENT(9) }, ['--root', '5']],
    ['ルートの直下', { targetExtra: PH(1), others: { 1: PARENT(9) } }, ['--root', '1']],
    ['深い配下', { targetExtra: PARENT(30), others: { 30: PARENT(31), 31: PARENT(2), 1: PARENT(9) } }, ['--root', '1']],
  ]
  for (const [name, fx, root] of ok) {
    const r = run([...NOPRE.slice(0, 3), ...root], { body: 'x\n', ...fx })
    assert.equal(r.status, 0, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, REMOVE), 1, name)
    assert.ok(!r.log.some((l) => /^api .*\/issues\/9$/.test(l)), `${name}: ルートより上を取得した`)
  }
  const b = { bash: '/bin/bash' }
  assert.equal(run([...NOPRE.slice(0, 3), '--root', '7'], { body: 'x\n' }, null, b).status, 11)
  assert.equal(run(NOPRE, { body: 'x\n' }, null, b).status, 0)
})

test('--no-prereq-needed: 祖先を確定できない（親の取得失敗・別リポジトリの親・形式の違い・循環）→ exit 2、何も書かない（--dry-run も同じ）', () => {
  const bad = [
    ['親の取得失敗', { targetExtra: PARENT(31) }],
    ['別リポジトリの親', { targetExtra: PARENT(2, 'x/y') }],
    ['解析できない URL', { targetExtra: { parent_issue_url: 'https://api.github.com/repos/o/r/issues/2?x' } }],
    ['文字列でない', { targetExtra: { parent_issue_url: 2 } }],
    ['親の循環', { targetExtra: PARENT(30), others: { 30: PARENT(40), 40: PARENT(30) } }],
  ]
  for (const [i, [name, fx]] of bad.entries()) {
    for (const extra of i === 0 ? [[], ['--dry-run']] : [[]]) {
      const r = run([...NOPRE, ...extra], { body: 'x\n', ...fx })
      assert.equal(r.status, 2, `${name} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /祖先/, name)
      nothingWritten(r)
    }
  }
})

test('--no-prereq-needed: ルート配下の確認は本文のハッシュの照合の後・子の取得の前。ラベルが既に無ければ確かめない', () => {
  // ルートの外でも、ハッシュの不一致が先（祖先を取得しない）
  const stale = run([...NOPRE.slice(0, 3), '--root', '7'], { body: 'x\n' }, undefined, { expect: OLD })
  assert.equal(stale.status, 5, stale.stderr)
  assert.ok(!stale.log.some((l) => /^api .*\/issues\/2$/.test(l)))
  const outside = run([...NOPRE.slice(0, 3), '--root', '7', '--children', '30'], { body: 'x\n' }, (s) => s.set('sub_total', '1'))
  assert.equal(outside.status, 11, outside.stderr)
  assert.ok(!outside.log.some((l) => /issues\/5\/sub_issues/.test(l)))
  const absent = run([...NOPRE.slice(0, 3), '--root', '7'], { body: 'x\n', labels: [] })
  assert.equal(absent.status, 0, absent.stderr)
  assert.match(absent.stdout, /result=unchanged/)
  assert.deepEqual(trace(absent.log), ['GET5'])
})

test('/bin/bash（3.2）でも、--root のルートの直下で Phase を求める', () => {
  const bash = '/bin/bash'
  assert.equal(run(ARGS, NESTED, null, { bash }).status, 11)
  assert.equal(run(ARGS, { ...NESTED, subs: { 9: [1], 1: [3, 2] } }, null, { bash }).status, 0)
  assert.equal(run([...ARGS.slice(0, 4), '--root', '7'], { body: 'x\n' }, null, { bash }).status, 11)
})

// ---- 除去が非ゼロで、取り直してもラベルが残って見えるとき ----
// 反映の遅れで残って見えるだけのことがあるので、短い間隔をあけてもう 1 回だけ取り直してから exit 8 にする。
test('除去が非ゼロで 1 回目の取り直しにラベルが残っていても、2 回目で外れていれば成功時と同じ確認へ進み exit 0（3 経路・待ちは 1 回）', () => {
  for (const { name, args, body, k } of REMOVE_FAIL) {
    const r = run(args, { body }, (s) => { s.flag('label.fail'); s.set(`get_${k + 1}.unlabel`, 'owner:human') })
    assert.equal(r.status, 0, `${name}: ${r.stderr}`)
    assert.match(r.stdout, /result=applied .* label=removed/, name)
    assert.equal(count(r.log, ADD), 0, `${name}: 付け直さない`)
    assert.deepEqual(r.labels, [], name)
    assert.deepEqual(r.sleeps, ['0'], `${name}: 待ちはちょうど 1 回`)
  }
})

test('除去が非ゼロで 2 回取り直してもラベルが残る → exit 8（付け直さない）。2 回目の取り直しで本文が変わっていれば付け直して exit 5', () => {
  for (const { name, args, body, k, changed } of REMOVE_FAIL) {
    const r = run(args, { body }, (s) => s.flag('label.fail'))
    assert.equal(r.status, 8, `${name}: ${r.stderr}`)
    assert.equal(count(r.log, ADD), 0, name)
    assert.deepEqual(r.sleeps, ['0'], name)
    assert.match(r.stderr, /実際のラベルを確かめる/, name)
    // 除去の後に 2 回取り直している
    const after = r.log.slice(idx(r.log, REMOVE) + 1).filter((l) => /^api .*\/issues\/5$/.test(l))
    assert.equal(after.length, 2, `${name}: 除去の後の取り直しが 2 回でない`)
    const changedLate = run(args, { body }, (s) => { s.flag('label.fail'); s.set(`get_${k + 1}.unlabel`, 'owner:human'); s.set(`get_${k + 1}.body`, changed) })
    assert.equal(changedLate.status, 5, `${name}: ${changedLate.stderr}`)
    assert.equal(count(changedLate.log, ADD), 1, `${name}: 付け直した`)
    assert.ok(!changedLate.stderr.includes(SECRET), `${name}: 本文を出力しない`)
  }
})

test('除去が非ゼロでラベルが残って見え、2 回目の取り直しが失敗 → 付け直して exit 9（3 経路）', () => {
  for (const { name, args, body, k } of REMOVE_FAIL) {
    for (const flag of [`get_${k + 1}.fail`, `get_${k + 1}.labelsbad`]) {
      const r = run(args, { body }, (s) => { s.flag('label.fail'); s.flag(flag) })
      assert.equal(r.status, 9, `${name} ${flag}: ${r.stderr}`)
      assert.equal(count(r.log, ADD), 1, `${name} ${flag}: 付け直しを試みる`)
      assert.deepEqual(r.labels, ['owner:human'], name)
    }
  }
})

test('/bin/bash（3.2）でも、除去が非ゼロで 2 回目に外れていれば exit 0、残れば exit 8', () => {
  const bash = '/bin/bash'
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => { s.flag('label.fail'); s.set('get_3.unlabel', 'owner:human') }, { bash }).status, 0)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.fail'), { bash }).status, 8)
})

// ---- --no-prereq-needed でラベルが既に無い再実行も、本文のハッシュを照合する ----
// exit 8 の後にラベルが遅れて外れた等で、再実行の時点でラベルが無いことがある。本文が承認時と違うのに unchanged で
// 終えると、承認していない本文の issue が自動実装の対象のまま見過ごされる。付け直しはせず exit 5 で止めて報告する。
test('--no-prereq-needed: ラベルが既に無く本文が承認時と違えば exit 5（付け直さない・何も書かない）、一致すれば unchanged', () => {
  for (const labels of [[], ['phase:2']]) {
    const r = run(NOPRE, { body: 'x\n', labels }, undefined, { expect: OLD })
    assert.equal(r.status, 5, `${labels}: ${r.stderr}`)
    assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0, `${labels}: 書き込みをした`)
    assert.match(r.stderr, /付け直さない/)
    assert.ok(!/result=/.test(r.stdout), '成功扱いにしない')
    const ok = run(NOPRE, { body: 'x\n', labels })
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(ok.stdout.trim(), 'result=unchanged issue=5 prereqs=none body=unchanged label=absent')
  }
  assert.equal(run(NOPRE, { body: 'x\n', labels: [] }, undefined, { expect: OLD, bash: '/bin/bash' }).status, 5)
})

// ---- 対象がルート自身（--prereq） ----
// ルートは子孫の完了を待つので、ルート自身に前提を足しても依存として効くかを Phase の順で確かめられない。祖先を辿る前に止める
// （ルートの親の取得失敗や別リポジトリの親で exit 2 にせず、ルートより上も取得しない）。
const ROOT_SELF = ['--issue', '5', '--prereq', '20', '--root', '5']

test('--prereq で対象が --root のルート自身 → 祖先を辿る前に exit 11、何も書かない（--dry-run も同じ）', () => {
  const parents = [
    ['親の取得に失敗する', { parent_issue_url: 'https://api.github.com/repos/o/r/issues/9' }],
    ['親が別リポジトリ', { parent_issue_url: 'https://api.github.com/repos/o/other/issues/9' }],
    ['親なし', { parent_issue_url: null }],
  ]
  for (const [why, targetExtra] of parents) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...ROOT_SELF, ...extra], { body: 'x\n', targetExtra })
      assert.equal(r.status, 11, `${why} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /ルート自身/, why)
      assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0, `${why}: 書き込みをした`)
      assert.ok(!r.log.some((l) => /^api .*\/issues\/9$/.test(l)), `${why}: ルートより上を取得した`)
      assert.ok(!r.log.some((l) => /sub_issues/.test(l)), `${why}: Phase の判定へ進んだ`)
    }
  }
  // 陽性対照: --no-prereq-needed は、対象がルート自身でも外せる（Phase を判定しない）
  const ok = run(['--issue', '5', '--no-prereq-needed', '--root', '5'], { body: 'x\n', targetExtra: { parent_issue_url: null } })
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(count(ok.log, REMOVE), 1)
  assert.equal(run([...ROOT_SELF], { body: 'x\n', targetExtra: { parent_issue_url: null } }, null, { bash: '/bin/bash' }).status, 11)
})

// ---- 対象の題名が文字列でない（--prereq） ----
// 題名はタスク ID の照合に使う。文字列でない応答を空の題名として飛ばすと、照合しないまま前提を書いてしまう。
test('--prereq で対象の題名が文字列でない → exit 2（応答の形の不正）、何も書かない（題名は出さない）', () => {
  for (const title of [123, null, false, ['T-1'], { s: 'T-1' }]) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...ARGS, ...extra], { body: 'x\n', targetExtra: { title } })
      assert.equal(r.status, 2, `${JSON.stringify(title)} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /題名/, JSON.stringify(title))
      assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0, `${JSON.stringify(title)}: 書き込みをした`)
      assert.ok(!r.stderr.includes('T-1'), '題名を出力した')
    }
  }
  // 陽性対照: 文字列の題名なら適用する。--no-prereq-needed は題名を使わないので判定しない
  assert.equal(run(ARGS, { body: 'x\n', targetExtra: { title: '手順書' } }).status, 0)
  assert.equal(run(NOPRE, { body: 'x\n', targetExtra: { title: 123 } }).status, 0)
  assert.equal(run(ARGS, { body: 'x\n', targetExtra: { title: 123 } }, null, { bash: '/bin/bash' }).status, 2)
})

// ---- 子を持つ issue（--children）: ラベルを外す直前に子の全件を取り直す ----
// 承認時の子（--children。番号と、owner:human を持っていた子の印 `:human`）と、適用時に取り直した子の全件（全ページ・closed を
// 含む）が、番号の集合でも owner:human を持つ子の集合でも一致することを確かめてから外す。取得できない・応答の形が違う・件数が
// 対象の sub_issues_summary.total と違えば exit 13、集合の違い・別リポジトリの子は exit 14 で、どれもラベルも本文も変えない。
// --children を渡さない呼び出し（--prereq を含む）は子を取得せず、対象の sub_issues_summary.total だけを見る。
const SUBS5 = /^api repos\/o\/r\/issues\/5\/sub_issues\?per_page=100&page=[0-9]+$/
const kid = (number, labels = ['owner:human'], extra = {}) => ({ number, state: 'open', repository_url: 'https://api.github.com/repos/o/r', labels: labels.map((name) => ({ name })), ...extra })
// 応答の文字列のまま置く（total は対象の sub_issues_summary.total）
const kidsRaw = (text, total) => (s) => {
  s.set('subs_5.json', text)
  s.set('sub_total', String(total))
}
const kids = (list, total = list.length) => kidsRaw(JSON.stringify(list), total)
const withChildren = (v) => [...NOPRE, '--children', v]
const CHILDREN = withChildren('30:human,31:human')
const issueCalls = (r) => r.log.filter((l) => /^issue /.test(l)).length
// --dry-run の経路は同じ関数を通るので、3 件に 1 件だけ両方流す（実行時間を抑える）
const dryToo = (i) => (i % 3 === 0 ? [[], ['--dry-run']] : [[]])
// 何も書かずに止まったこと
const untouched = (r, status, name) => {
  assert.equal(r.status, status, `${name}: ${r.stderr}`)
  assert.equal(issueCalls(r), 0, name)
  assert.deepEqual(r.labels, ['owner:human'], name)
}

test('--children: 子の集合と owner:human を持つ子の集合が承認時と一致すれば、取り直してから外す（並びの順は問わない・closed の子も数える・混在と全部エージェントの子も通る）', () => {
  const human = [kid(30), kid(31, ['owner:human', 'phase:2'], { state: 'closed' })]
  const mixed = [kid(30), kid(31, ['owner:joint'])]
  const agent = [kid(30, ['phase:2']), kid(31, [], { state: 'closed' })]
  for (const [approved, list] of [['30:human,31:human', human], ['31:human,30:human', human], ['30:human,31:joint', mixed], ['31:joint,30:human', mixed], ['30,31', agent]]) {
    const r = run(withChildren(approved), { body: 'x\n' }, kids(list))
    assert.equal(r.status, 0, `${approved}: ${r.stderr}`)
    assert.equal(r.stdout.trim(), 'result=applied issue=5 prereqs=none body=unchanged label=removed')
    assert.deepEqual(r.labels, [])
    const fetched = idx(r.log, SUBS5)
    assert.ok(fetched >= 0, '子を取得していない')
    assert.ok(fetched < idx(r.log, REMOVE), '子の取得はラベル除去より前')
    assert.equal(count(r.log, BODY_EDIT), 0)
  }
})

test('--children: 子の取得に失敗・応答の形が違う → exit 13、ラベルも本文も変えない（--dry-run も同じ）', () => {
  const two = (t) => kidsRaw(t, 2)
  const bad = [
    ['取得の失敗', (s) => s.flag('subs_5.fail')],
    ['配列でない', two('{"number":30}')],
    ['JSON でない', two('x')],
    ['応答が空', two('')],
    ['labels が配列でない', kids([kid(30), { ...kid(31), labels: 'owner:human' }])],
    ['labels がオブジェクト', kids([kid(30), { ...kid(31), labels: { a: { name: 'owner:human' } } }])],
    ['番号が数値でない', kids([kid(30), { ...kid(31), number: '31' }])],
    ['repository_url が無い', kids([kid(30), { number: 31, labels: [{ name: 'owner:human' }] }])],
    // 文書が 2 つの応答を 1 ページ目の終わりと読むと、続きの子を見ずに外してしまう
    ['複数の JSON 文書（配列 2 つ）', two(`${JSON.stringify([kid(30)])}\n${JSON.stringify([kid(31)])}`)],
    ['複数の JSON 文書（配列と空配列）', two(`${JSON.stringify([kid(30), kid(31)])}\n[]`)],
  ]
  for (const [i, [name, setup]] of bad.entries()) {
    for (const extra of dryToo(i)) {
      const r = run([...CHILDREN, ...extra], { body: 'x\n' }, setup)
      untouched(r, 13, `${name} ${extra}`)
      assert.match(r.stderr, /子/, name)
    }
  }
})

test('--children: 取得した子の件数が sub_issues_summary.total と違う → exit 13、ラベルも本文も変えない（--dry-run も同じ）', () => {
  const both = [kid(30), kid(31)]
  const bad = [
    ['取得が足りない', kids(both, 3)],
    ['取得が多い', kids(both, 1)],
    ['同じ番号が 2 回（ページ送りの間の並び替えで 1 件を取りこぼした）', kids([...both, kid(31)])],
  ]
  for (const [name, setup] of bad) {
    for (const extra of [[], ['--dry-run']]) untouched(run([...CHILDREN, ...extra], { body: 'x\n' }, setup), 13, `${name} ${extra}`)
  }
})

test('--children: 子の集合か owner:human を持つ子の集合が承認時と違う・別リポジトリの子 → exit 14、ラベルも本文も変えない（--dry-run も同じ）', () => {
  const both = '30:human,31:human'
  const bad = [
    ['子が増えた', both, [kid(30), kid(31), kid(32)]],
    ['子が減った', both, [kid(30)]],
    ['子が入れ替わった', both, [kid(30), kid(33)]],
    ['子が 0 件', both, []],
    ['owner:human が外れた子', both, [kid(30), kid(31, ['phase:2'])]],
    ['owner:joint に替わった子', both, [kid(30), kid(31, ['owner:joint'])]],
    ['owner:human が外れた closed の子', both, [kid(30), kid(31, [], { state: 'closed' })]],
    ['owner:human が付いた子', '30:human,31', [kid(30), kid(31)]],
    ['owner:human を持つ子が入れ替わった', '30:human,31', [kid(30, []), kid(31)]],
    ['全部エージェントの子に owner:human が付いた', '30,31', [kid(30, []), kid(31)]],
    ['別リポジトリの子', both, [kid(30), kid(31, ['owner:human'], { repository_url: 'https://api.github.com/repos/o/other' })]],
  ]
  for (const [i, [name, approved, list]] of bad.entries()) {
    for (const extra of dryToo(i)) untouched(run([...withChildren(approved), ...extra], { body: 'x\n' }, kids(list)), 14, `${name} ${extra}`)
  }
})

test('--children: 子はページを送って全件を取り直す（100 件の次のページの子も数える）', () => {
  const first = Array.from({ length: 100 }, (_, i) => kid(100 + i))
  const approved = [...first.map((k) => `${k.number}:human`), '300:human'].join(',')
  const setup = (labels) => (s) => {
    kids(first, 101)(s)
    s.set('subs_5.p2.json', JSON.stringify([kid(300, labels)]))
  }
  const ok = run(withChildren(approved), { body: 'x\n' }, setup(['owner:human']))
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(count(ok.log, SUBS5), 2, '2 ページ目まで取得する')
  // 2 ページ目の子の owner:human が承認時と違えば止まる（1 ページ目だけで判定しない）
  untouched(run(withChildren(approved), { body: 'x\n' }, setup([])), 14, '2 ページ目')
})

test('--children: awk の異常終了は exit 13（別リポジトリの子があると言い切らない）', () => {
  // リポジトリの判定の awk（"other" を探す）だけ落とす。毎回落とすと、判定の失敗を見逃しても後の件数の awk が同じ exit 13 で隠し、
  // 子の取得より前の依存宣言の上界の awk が先に exit 3 で止める
  const awk = spawnSync('/bin/sh', ['-c', 'command -v awk'], { encoding: 'utf8' }).stdout.trim()
  const r = run(CHILDREN, { body: 'x\n' }, (s) => {
    kids([kid(30), kid(31)])(s)
    writeFileSync(join(s.dir, 'awk'), `#!/bin/sh\ncase "$*" in *'"other"'*) exit 2 ;; esac\nexec "${awk}" "$@"\n`, { mode: 0o755 })
  })
  untouched(r, 13, 'awk')
  assert.match(r.stderr, /子のリポジトリを判定できない/)
})

test('--children: --dry-run は子を確かめても書き込まず、本文のハッシュの不一致は子の取得より先に exit 5', () => {
  const dry = run([...CHILDREN, '--dry-run'], { body: 'x\n' }, kids([kid(30), kid(31)]))
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(dry.stdout.trim(), `result=dry-run issue=5 prereqs=none body=unchanged label=would-remove\nbody_sha256=${sha('x\n')}`)
  assert.equal(count(dry.log, SUBS5), 1)
  assert.equal(issueCalls(dry), 0)
  // 子も承認時と違う組にする（子を先に確かめると exit 14 になる）
  const stale = run(CHILDREN, { body: 'x\n' }, kids([kid(30), kid(31, [])]), { expect: OLD })
  untouched(stale, 5, 'ハッシュの不一致')
  assert.equal(count(stale.log, SUBS5), 0)
})

test('--children を渡さない呼び出し・ラベルが既に無い呼び出しは子を取得しない（子を持たない issue の経路は変えない）', () => {
  const leaf = run(NOPRE, { body: 'x\n' }, kids([kid(30, [])], 0))
  assert.equal(leaf.status, 0, leaf.stderr)
  assert.equal(count(leaf.log, SUBS5), 0)
  const absent = run(CHILDREN, { body: 'x\n', labels: [] }, kids([kid(30, [])]))
  assert.equal(absent.status, 0, absent.stderr)
  assert.match(absent.stdout, /result=unchanged/)
  assert.equal(count(absent.log, SUBS5), 0)
})

test('sub_issues_summary が無い・null・形が違う → 両経路とも exit 13（子の有無を確かめられない。--children つき・--dry-run も同じ）', () => {
  const bad = [null, 'x', [], {}, { total: null }, { total: '1' }, { total: -1 }, { total: 1.5 }, { total: true }].map((v) => [v, NOPRE])
  for (const args of [NOPRE, CHILDREN, ARGS]) bad.push([undefined, args], [undefined, [...args, '--dry-run']])
  for (const [sub_issues_summary, args] of bad) {
    const r = run(args, { body: 'x\n', targetExtra: { sub_issues_summary } }, (s) => s.set('subs_5.json', JSON.stringify([kid(30), kid(31)])))
    untouched(r, 13, `${JSON.stringify(sub_issues_summary)} ${args}`)
    assert.equal(count(r.log, SUBS5), 0)
  }
})

test('--children なしで対象の子が 1 件以上 → 両経路とも exit 14（子も前提も取得しない・何も書かない・経路に合う文言）', () => {
  const targetExtra = { sub_issues_summary: { total: 1, completed: 1 } }
  for (const extra of [[], ['--dry-run']]) {
    const nopre = run([...NOPRE, ...extra], { body: 'x\n', targetExtra })
    untouched(nopre, 14, `NOPRE ${extra}`)
    assert.match(nopre.stderr, /--children/)
    const pre = run([...ARGS, ...extra], { body: 'x\n', targetExtra })
    untouched(pre, 14, `ARGS ${extra}`)
    assert.match(pre.stderr, /--prereq/)
    assert.doesNotMatch(pre.stderr, /--children/, '--prereq と併用できない引数を促さない')
    assert.equal(count(pre.log, /\/issues\/20$/), 0, '前提の取得より前に止まる')
    for (const r of [nopre, pre]) assert.equal(count(r.log, SUBS5), 0)
  }
  // 外すラベルが無ければ、子を持つ issue でも確かめない（書くものが無い）
  const absent = run(ARGS, { body: `## 前提\n\n- #${20}\n`, labels: [], targetExtra })
  assert.equal(absent.status, 0, absent.stderr)
  assert.match(absent.stdout, /result=unchanged/)
})

test('--children の誤り（--prereq との併用・形式不正・対象自身・番号の重複・空）は API 呼び出し前に exit 1', () => {
  for (const args of [
    [...ARGS, '--children', '30'],
    ...['', '30,,31', '0', '30;id', '$(id)', '30,5', '30,5:human', '5:human,30', ':human', '30:', '30:Human', '30:humans', '30:human:human', '30 :human', '30:human,', '30:joint:human',
      '30,30', '30:human,30', '30,31,30:human', '30:human,30:human,31:human'].map(withChildren),
    [...NOPRE, '--children'],
  ]) {
    const r = run(args, { body: 'x\n' }, kids([kid(30)]))
    assert.equal(r.status, 1, `${JSON.stringify(args)}: ${r.stderr}`)
    assert.deepEqual(r.log, [], JSON.stringify(args))
  }
})

test('/bin/bash（3.2）でも、子の一致は exit 0、集合の違いは exit 14、取得失敗と件数の違いは exit 13、--prereq で子を持つ対象は exit 14、番号の重複は exit 1', () => {
  const b = { bash: '/bin/bash' }
  assert.equal(run(CHILDREN, { body: 'x\n' }, kids([kid(31), kid(30)]), b).status, 0)
  assert.equal(run(withChildren('30:human,31'), { body: 'x\n' }, kids([kid(31, []), kid(30)]), b).status, 0)
  assert.equal(run(CHILDREN, { body: 'x\n' }, kids([kid(30), kid(31), kid(32)]), b).status, 14)
  assert.equal(run(CHILDREN, { body: 'x\n' }, kids([kid(30), kid(31, [])]), b).status, 14)
  assert.equal(run(CHILDREN, { body: 'x\n' }, (s) => s.flag('subs_5.fail'), b).status, 13)
  assert.equal(run(CHILDREN, { body: 'x\n' }, kids([kid(30), kid(31)], 3), b).status, 13)
  assert.equal(run(ARGS, { body: 'x\n' }, kids([kid(30)]), b).status, 14)
  assert.equal(run(withChildren('30:human,30'), { body: 'x\n' }, kids([kid(30)]), b).status, 1)
})

test('冒頭コメントに終了コード 13・14 と、--children を渡さない呼び出しは子を取得しない残余リスクを書く', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -euo')[0]
  assert.match(header, /^# {2}13 子の全件を確かめられない（両経路）/m)
  assert.match(header, /^# {2}14 子が承認時と違う/m)
  assert.match(header, /--children を渡さない呼び出し（--prereq を含む）は子を取得せず/)
})

// ---- 本文の末尾の単独 CR（--prereq）: CRLF と同じに扱って LF を補わない ----
test('--prereq で本文の末尾が単独 CR → exit 4、何も書かない（--dry-run も同じ）', () => {
  for (const extra of [[], ['--dry-run']]) {
    const r = run([...ARGS, ...extra], { body: '## 概要\r\n\r\n手順書を作る\r' })
    assert.equal(r.status, 4, `${extra}: ${r.stderr}`)
    assert.equal(r.log.filter((l) => /^issue /.test(l)).length, 0)
    assert.deepEqual(r.labels, ['owner:human'])
  }
  // 陽性対照: CRLF で終わる本文は追記する
  assert.equal(run(ARGS, { body: '## 概要\r\n\r\n手順書を作る\r\n' }).status, 0)
})

// ---- 4 巡目: 前提の state_reason・子の owner:joint・--no-prereq-needed の依存宣言の上界 ----
// closed の前提は、state_reason が completed のときだけ人の結果が出たとみなして通す（宣言は書く。再び開かれれば待つ）。
// not_planned・duplicate・null・無い・reopened は成果物が無いことがあるので exit 11 でラベルを維持する。
test('前提が closed: state_reason が completed なら前提として宣言して外し、それ以外は exit 11（--dry-run も同じ・何も書かない）', () => {
  for (const extra of [[], ['--dry-run']]) {
    const ok = run([...ARGS, ...extra], { body: 'x\n', others: { 20: { state: 'closed', state_reason: 'completed', ...L() } } })
    assert.equal(ok.status, 0, `${extra}: ${ok.stderr}`)
  }
  const ok = run(ARGS, { body: 'x\n', others: { 20: { state: 'closed', state_reason: 'completed' } } })
  assert.match(ok.edited, /- #20/)
  assert.deepEqual(ok.labels, [])
  for (const reason of ['not_planned', 'duplicate', null, undefined, 'reopened', 'COMPLETED', '']) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...ARGS, ...extra], { body: 'x\n', others: { 20: { state: 'closed', state_reason: reason } } })
      assert.equal(r.status, 11, `${reason} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /completed/, String(reason))
      assert.match(r.stderr, /ラベルを維持/, String(reason))
      nothingWritten(r)
    }
  }
  // 複数の前提のうち 1 件でも completed でなければ止める（全件を確かめる）
  const mixed = run(['--issue', '5', '--prereq', '20,21'], { body: 'x\n', others: { 20: { state: 'closed', state_reason: 'completed' }, 21: { state: 'closed', state_reason: 'not_planned' } } })
  assert.equal(mixed.status, 11, mixed.stderr)
  nothingWritten(mixed)
  const b = { bash: '/bin/bash' }
  assert.equal(run(ARGS, { body: 'x\n', others: { 20: { state: 'closed', state_reason: 'completed' } } }, null, b).status, 0)
  assert.equal(run(ARGS, { body: 'x\n', others: { 20: { state: 'closed', state_reason: 'not_planned' } } }, null, b).status, 11)
})

// Step 2 は owner:joint だけの子を owner:human の確認から外すので、承認の印に owner:joint の有無も含める（:human・:joint・:human:joint）。
test('--children: 子の owner:joint も承認時の印と照合する（付いた・外れた子は exit 14、一致すれば外す）', () => {
  const mixed = [kid(30), kid(31, ['owner:joint'])]
  for (const [approved, list] of [['30:human,31:joint', mixed], ['31:joint,30:human', mixed], ['30:human:joint,31', [kid(30, ['owner:human', 'owner:joint']), kid(31, [])]]]) {
    const r = run(withChildren(approved), { body: 'x\n' }, kids(list))
    assert.equal(r.status, 0, `${approved}: ${r.stderr}`)
    assert.deepEqual(r.labels, [])
  }
  const bad = [
    ['owner:joint が外れた子', '30:human,31:joint', [kid(30), kid(31, [])]],
    ['owner:joint が付いた子', '30:human,31', [kid(30), kid(31, ['owner:joint'])]],
    ['owner:joint が付いた human の子', '30:human,31', [kid(30, ['owner:human', 'owner:joint']), kid(31, [])]],
    ['owner:joint が外れた human の子', '30:human:joint,31', [kid(30), kid(31, [])]],
    ['owner:joint が owner:human に替わった子', '30:human,31:joint', [kid(30), kid(31)]],
  ]
  for (const [i, [name, approved, list]] of bad.entries()) {
    for (const extra of dryToo(i)) untouched(run([...withChildren(approved), ...extra], { body: 'x\n' }, kids(list)), 14, `${name} ${extra}`)
  }
  // 印の誤り（順序違い・重複・対象自身・印を落とすと重複する番号）は API 呼び出し前に exit 1
  for (const v of ['30:joint:human', '30:joint:joint', '30:human:human:joint', '5:joint', '5:human:joint', '30:joint,30', '30,30:human:joint', '30:Joint']) {
    const r = run(withChildren(v), { body: 'x\n' }, kids([kid(30)]))
    assert.equal(r.status, 1, `${v}: ${r.stderr}`)
    assert.deepEqual(r.log, [], v)
  }
  // 使い方の表示と冒頭コメントの使い方も同じ印の形
  assert.equal(readFileSync(SCRIPT, 'utf8').split('--children <n>[:human][:joint][,<n>[:human][:joint]…]').length - 1, 2)
  const b = { bash: '/bin/bash' }
  assert.equal(run(withChildren('30:human,31:joint'), { body: 'x\n' }, kids(mixed), b).status, 0)
  assert.equal(run(withChildren('30:human,31:joint'), { body: 'x\n' }, kids([kid(30), kid(31, [])]), b).status, 14)
  assert.equal(run(withChildren('30:joint,30'), { body: 'x\n' }, kids([kid(30)]), b).status, 1)
})

// --no-prereq-needed もラベルを外して対象を着手可能にするので、依存宣言の件数の上界を --prereq と同じく確かめる（本文は編集しない）
test('--no-prereq-needed: 本文の依存宣言が 100 件を超えうる → exit 3、何も書かない（--children つき・--dry-run も同じ。ハッシュの照合が先）', () => {
  for (const [name, body] of [['101 件', depsBody(101)], ['タスク ID で 101 件', `${depsBody(100)}\n## 概要\n\nAB-1 の結果を踏まえる\n`]]) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...NOPRE, ...extra], { body })
      assert.equal(r.status, 3, `${name} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, /依存宣言/, name)
      assert.ok(!/#1000|AB-1/.test(r.stderr), '本文を出した')
      nothingWritten(r)
      assert.deepEqual(r.labels, ['owner:human'])
    }
  }
  const parent = run(withChildren('30:human'), { body: depsBody(101) }, kids([kid(30)]))
  assert.equal(parent.status, 3, parent.stderr)
  assert.equal(count(parent.log, SUBS5), 0, '上界で止まる前に子を取得した')
  assert.equal(issueCalls(parent), 0)
  // 本文が承認時と違えば、上界より先に exit 5
  assert.equal(run(NOPRE, { body: depsBody(101) }, null, { expect: sha('x\n') }).status, 5)
  // 陽性対照: 100 件ちょうどなら外す。ラベルが既に無ければ数えずに unchanged
  assert.equal(run(NOPRE, { body: depsBody(100) }).status, 0)
  const absent = run(NOPRE, { body: depsBody(101), labels: [] })
  assert.equal(absent.status, 0, absent.stderr)
  assert.match(absent.stdout, /result=unchanged/)
  // NUL を含む本文は BSD awk が行を切り捨てて少なく数えるので、数えられないとして止める
  const nul = run(NOPRE, { body: `x\0${depsBody(101)}` })
  assert.equal(nul.status, 3, nul.stderr)
  nothingWritten(nul)
  const b = { bash: '/bin/bash' }
  assert.equal(run(NOPRE, { body: depsBody(101) }, null, b).status, 3)
  assert.equal(run(NOPRE, { body: depsBody(100) }, null, b).status, 0)
})

// 依存抽出はコードスパンを取り除いて前後をつなぐので、生の本文に対象の番号・ID・前の工程が無くても、取り除くと対象を指す本文は止める
test('前提の本文がコードスパンを取り除くと対象を指す（#`x`5・AB`x`-1・前`x`の工程）→ exit 11、何も書かない（--dry-run も同じ）', () => {
  const BT = '\x60'
  const sib = { targetExtra: { ...PARENT(30), title: 'feat: AB-1 手順書を作る' } }
  for (const [body, why] of [[`## 前提\n- #${BT}x${BT}5\n`, /対象 #5 を参照/], [`depends on #0${BT}x${BT}5\n`, /対象 #5 を参照/], [`AB${BT}x${BT}-1 の後\n`, /タスク ID/], [`前${BT}x${BT}の工程の結果を使う\n`, /前の工程/]]) {
    for (const extra of [[], ['--dry-run']]) {
      const r = run([...ARGS, ...extra], { body: 'x\n', ...sib, others: { 20: { ...PARENT(30), body }, 30: {} } })
      assert.equal(r.status, 11, `${JSON.stringify(body)} ${extra}: ${r.stderr}`)
      assert.match(r.stderr, why)
      assert.ok(!r.stderr.includes(BT), '本文を出した')
      nothingWritten(r)
    }
  }
  // 陽性対照: コードスパンが番号や ID に接しなければ適用する
  const ok = run(ARGS, { body: 'x\n', ...sib, others: { 20: { ...PARENT(30), body: `${BT}x${BT} と #50、${BT}AB${BT} の手順\n` }, 30: {} } })
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(run(ARGS, { body: 'x\n', others: { 20: { body: `- #${BT}x${BT}5\n` } } }, null, { bash: '/bin/bash' }).status, 11)
})
