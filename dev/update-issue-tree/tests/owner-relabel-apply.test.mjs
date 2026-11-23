// owner-relabel-apply.test.mjs — Issue #907。apply-owner-relabel.sh の順序・fail-closed の回帰テスト。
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
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createIssueStub } from './lib/gh-issue-stub.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-issue-tree', 'scripts', 'apply-owner-relabel.sh')

// --repo は省略時も実行の頭で解決され、gh issue edit には必ず `--repo o/r` が付く
const REMOVE = /^issue edit 5 --repo o\/r --remove-label owner:human$/
const BODY_EDIT = /^issue edit 5 --repo o\/r --body-file /

const sha = (text) => createHash('sha256').update(text).digest('hex')

// 承認時のハッシュは --dry-run が出す body_sha256。テストでは本文から求めて渡す（`expect: false` で省く・文字列で上書き）。
function run(args, fixture, setup, { bash, expect } = {}) {
  const stub = createIssueStub({ target: 5, others: { 20: {}, 21: {} }, ...fixture })
  if (setup) setup(stub)
  const body = fixture?.body ?? ''
  const full = args.includes('--dry-run') || expect === false ? args : [...args, '--expect-body-sha256', expect ?? sha(body)]
  const cmd = bash ? [bash, [SCRIPT, ...full]] : [SCRIPT, full]
  const r = spawnSync(cmd[0], cmd[1], { encoding: 'utf8', env: { ...process.env, ...stub.env } })
  const log = existsSync(stub.logPath) ? readFileSync(stub.logPath, 'utf8').split('\n').filter(Boolean) : []
  const edited = existsSync(join(stub.dir, 'edited.body')) ? readFileSync(join(stub.dir, 'edited.body'), 'utf8') : null
  const labels = readFileSync(join(stub.dir, 'labels'), 'utf8').split('\n').filter(Boolean)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log, edited, labels, stub }
}

const ARGS = ['--issue', '5', '--prereq', '20']
const NOPRE = ['--issue', '5', '--no-prereq-needed']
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

test('追記後の本文が 65,536 文字を超える → exit 3、何も書かない', () => {
  const r = run(ARGS, { body: 'あ'.repeat(65530) })
  assert.equal(r.status, 3)
  assert.equal(count(r.log, BODY_EDIT) + count(r.log, REMOVE), 0)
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

test('--prereq 経路の呼び出し順序は固定（前提の取得 → 本文の取得 → 再取得 → 編集 → 読み直し → 除去 → 確認）', () => {
  const r = run(ARGS, { body: 'x\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(trace(r.log), ['GET5', 'GET20', 'GET5', 'EDIT', 'GET5', 'REMOVE', 'GET5'])
})

test('--prereq 経路は前提の宣言済みなら編集を挟まず、順序は 取得 → 前提 → 読み直し → 除去 → 確認', () => {
  const r = run(ARGS, { body: '## 前提\n\n- #20\n' })
  assert.deepEqual(trace(r.log), ['GET5', 'GET20', 'GET5', 'REMOVE', 'GET5'])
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
  assert.deepEqual(trace(r.log), ['GET5', 'REMOVE', 'GET5'])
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
  // 対象の取得は 1: 初回 2: 除去後の確認
  const readback = run(NOPRE, { body: 'x\n' }, (s) => s.flag('get_2.fail'))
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

// ---- 承認の束縛（--expect-body-sha256）と Issue #897 のレビュー指摘 ----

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

test('ラベルが既に無く本文も目的の状態なら、ハッシュが古くても unchanged（書くものが無い）', () => {
  for (const [args, body] of [
    [ARGS, '## 前提\n\n- #20\n'],
    [NOPRE, 'x\n'],
  ]) {
    const r = run(args, { body, labels: [] }, undefined, { expect: OLD })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /result=unchanged /)
    assert.equal(writes(r), 0)
  }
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

test('labels が配列でない（jq の異常終了）を「ラベル無し」にしない: 初回 → exit 2・読み直し → exit 7・除去後 → exit 9', () => {
  const first = run(ARGS, { body: 'x\n' }, (s) => s.flag('get_1.labelsbad'))
  assert.equal(first.status, 2)
  assert.equal(writes(first), 0)
  const noPre = run(NOPRE, { body: 'x\n' }, (s) => s.flag('get_1.labelsbad'))
  assert.equal(noPre.status, 2)
  assert.equal(writes(noPre), 0)
  // --prereq の取得は 1: 初回 2: 編集直前 3: 読み直し 4: 除去後
  const reread = run(ARGS, { body: 'x\n' }, (s) => s.flag('get_3.labelsbad'))
  assert.equal(reread.status, 7)
  assert.equal(count(reread.log, REMOVE), 0)
  const after = run(ARGS, { body: 'x\n' }, (s) => s.flag('get_4.labelsbad'))
  assert.equal(after.status, 9)
  assert.equal(count(after.log, REMOVE), 1)
  const afterNo = run(NOPRE, { body: 'x\n' }, (s) => s.flag('get_2.labelsbad'))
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
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.flag('get_2.labelsbad'), { bash }).status, 9)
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

test('除去後の取得の失敗・ラベル残りは従来どおり exit 9（付け直しは試みない）', () => {
  for (const [args, flag] of [[ARGS, 'get_4.fail'], [NOPRE, 'get_2.fail']]) {
    const r = run(args, { body: 'x\n' }, (s) => s.flag(flag))
    assert.equal(r.status, 9, flag)
    assert.equal(count(r.log, ADD), 0, flag)
    assert.match(r.stderr, /本文も確認できていない/, flag)
  }
  assert.equal(count(run(NOPRE, { body: 'x\n' }, (s) => s.flag('label.stuck')).log, ADD), 0)
})

test('ラベルが既に無い経路（unchanged）は除去しないので付け直さない', () => {
  const r = run(ARGS, { body: '## 前提\n\n- #20\n', labels: [] })
  assert.equal(r.status, 0)
  assert.equal(count(r.log, ADD), 0)
})

test('bash 3.2 でも、除去後の本文の不一致は付け直して exit 5、付け直しの失敗は exit 10', () => {
  const bash = '/bin/bash'
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => s.set('get_2.body', 'y\n'), { bash }).status, 5)
  assert.equal(run(NOPRE, { body: 'x\n' }, (s) => { s.set('get_2.body', 'y\n'); s.flag('label.addfail') }, { bash }).status, 10)
})

test('冒頭コメントに終了コード 10・除去後の再確認・条件付き更新が無い残余リスクを書く', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -euo')[0]
  assert.match(header, /^# {2}10 除去後の再確認で本文の不一致を検知したが、owner:human を付け直せなかった/m)
  assert.match(header, /ラベルが外れたまま/)
  assert.match(header, /残余リスク（実装では防げない）/)
  assert.match(header, /条件付き更新（ETag・If-Match 等）が無いため/)
  assert.match(header, /上書き後の本文は 4 の読み直しでも書いた本文と一致する/)
  assert.match(header, /除去後の再確認（上の 5・6）が/)
})
