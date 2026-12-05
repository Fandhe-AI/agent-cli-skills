// owner-relabel-apply.test.mjs — Issue #907。skills/update-issue-tree/scripts/apply-owner-relabel.sh の回帰テスト。
//
// 守る性質（スクリプト冒頭コメントの終了コード表と保証しないこと）:
//   - dry-run は書き込み系の gh を呼ばず sha256 を出す。適用は --expect-sha256 が必須で、題名・本文が変われば書かずに exit 5
//   - 順序は「本文の書き込み → 読み直し → ラベル除去」。本文の書き込み・読み直しが失敗したらラベルを除去しない
//   - ラベルが外れたのに前提が依存として読めない（exit 9）、除去を確かめられない（exit 8）を区別する
//   - 閉じていないフェンス・## 前提の重複・閉じていない HTML コメントでは何も書かない（exit 3）
//   - 既存の本文の行は 1 行も変えない。題名と本文は stdout / stderr に出さない
// 実物の gh と認証には届かない。偽 gh（lib/fake-gh-relabel.cjs）を PATH の先頭に置き、GH_TOKEN は空、HOME・GH_CONFIG_DIR は一時ディレクトリにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { SCRIPTS_SRC } from './lib/skill-dir.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE = join(HERE, 'lib', 'fake-gh-relabel.cjs')
const SCRIPT = join(SCRIPTS_SRC, 'apply-owner-relabel.sh')
const TITLE_MARK = 'TITLE-MARK-9f3a'
const BODY_MARK = 'BODY-MARK-5c1d'
const HAS_JQ = spawnSync('/bin/sh', ['-c', 'command -v jq']).status === 0
const skip = !HAS_JQ && 'jq が無い'

const human = [{ name: 'owner:human' }]
const bodyOk = `## 概要\n${BODY_MARK}\n\n## 人の作業の結果\n人が足した節\n`
const issue = (n, o = {}) => ({ number: n, title: o.title ?? `t${n}`, body: o.body ?? null, state: o.state ?? 'open', state_reason: o.state_reason ?? null, labels: o.labels ?? [], repository_url: 'https://api.github.com/repos/o/r', ...(o.pr ? { pull_request: {} } : {}) })

// issues: { 番号: issue }。既定は対象 10（owner:human・結果節あり）と前提 20（open）・21（completed で closed）
function setup(over = {}, cfg = {}) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'uit-orl-')))
  for (const d of ['bin', 'home', 'ghconf', 'work', 'fake/issues']) mkdirSync(join(dir, d), { recursive: true })
  const issues = {
    10: issue(10, { title: TITLE_MARK, body: bodyOk, labels: human }),
    20: issue(20, { labels: human }),
    21: issue(21, { state: 'closed', state_reason: 'completed' }),
    ...over,
  }
  for (const [n, v] of Object.entries(issues)) if (v) writeFileSync(join(dir, 'fake', 'issues', `${n}.json`), JSON.stringify(v))
  writeFileSync(join(dir, 'fake', 'cfg.json'), JSON.stringify(cfg))
  const log = join(dir, 'gh.log')
  writeFileSync(join(dir, 'bin', 'gh'), `#!/bin/sh\nexec '${process.execPath}' '${FAKE}' "$@"\n`)
  chmodSync(join(dir, 'bin', 'gh'), 0o755)
  // 書き込みの間隔の sleep。0 でない秒数だけを FAKE_LOG へ ["sleep","<秒>"] と書き、実時間は待たない。
  // <fake>/sleepfail に数字 N があれば、N 回目以降の sleep を失敗させる
  writeFileSync(join(dir, 'bin', 'sleep'), `#!/bin/sh
[ "$1" = 0 ] && exit 0
printf '["sleep","%s"]\\n' "$1" >> "${join(dir, 'gh.log')}"
c="${join(dir, 'fake', 'sleepcount')}"; n=$(cat "$c" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$c"
f="${join(dir, 'fake', 'sleepfail')}"
if [ -e "$f" ] && [ "$n" -ge "$(cat "$f")" ]; then exit 1; fi
exit 0
`)
  chmodSync(join(dir, 'bin', 'sleep'), 0o755)
  const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: join(dir, 'home'), GH_CONFIG_DIR: join(dir, 'ghconf'), GH_TOKEN: '', GITHUB_TOKEN: '', FAKE_DIR: join(dir, 'fake'), FAKE_LOG: log, WRITE_INTERVAL_SEC: '0' }
  const w = spawnSync('bash', ['-c', 'command -v gh'], { encoding: 'utf8', env }).stdout.trim()
  assert.equal(w, join(dir, 'bin', 'gh'), '偽 gh を指していない')
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const writes = () => calls().filter((c) => c[0] === 'issue')
  const cur = (n) => JSON.parse(readFileSync(join(dir, 'fake', 'issues', `${n}.json`), 'utf8'))
  const run = (args, { bash = 'bash', env: extra = {} } = {}) => {
    const r = spawnSync(bash, [SCRIPT, ...args], { cwd: join(dir, 'work'), encoding: 'utf8', env: { ...env, ...extra }, timeout: 60000 })
    if (r.error) throw r.error
    return r
  }
  const dry = (prereq = '20') => {
    const r = run(['--issue', '10', '--prereq', prereq, '--dry-run'])
    assert.equal(r.status, 0, r.stderr)
    return /sha256=([0-9a-f]{64})/.exec(r.stdout)[1]
  }
  return { dir, calls, writes, cur, run, dry, failSleepFrom: (n) => writeFileSync(join(dir, 'fake', 'sleepfail'), String(n)) }
}
const apply = (s, sha, prereq = '20', o = {}) => s.run(['--issue', '10', '--prereq', prereq, '--expect-sha256', sha], o)
const noLeak = (r) => { for (const m of [TITLE_MARK, BODY_MARK]) assert.ok(!r.stdout.includes(m) && !r.stderr.includes(m), '題名か本文が出力に出た') }

test('dry-run は書き込み系の gh を呼ばず、sha256 と追記する前提を出す', { skip }, () => {
  const s = setup()
  const r = s.run(['--issue', '10', '--prereq', '20,21', '--dry-run'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^result=dry-run issue=10 add=#20,#21 declared=- sha256=[0-9a-f]{64}$/m)
  assert.equal(s.writes().length, 0)
  noLeak(r)
})

test('適用: 本文の書き込み → ラベル除去の順に呼ばれ、既存の行は保たれ、題名と本文は出力に出ない', { skip }, () => {
  const s = setup()
  const r = apply(s, s.dry('20,21'), '20,21')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^result=applied issue=10 add=#20,#21 declared=-$/m)
  const w = s.writes()
  assert.deepEqual(w.map((c) => c[3]), ['--body-file', '--remove-label'])
  assert.equal(w[1][4], 'owner:human')
  const after = s.cur(10)
  assert.equal(after.body, `${bodyOk}\n## 前提\n- #20\n- #21\n`)
  assert.ok(after.body.startsWith(bodyOk), '既存の本文がバイト単位で保たれない')
  assert.deepEqual(after.labels, [])
  noLeak(r)
})

test('既存の ## 前提 節へ差し込み、見出しを重複させず、節の外の行を変えない', { skip }, () => {
  const body = `## 前提\n- #30\n\n## 人の作業の結果\nX\n\n## その他\nY\n`
  const s = setup({ 10: issue(10, { title: TITLE_MARK, body, labels: human }), 30: issue(30, { state: 'closed', state_reason: 'completed' }) })
  const r = apply(s, s.dry())
  assert.equal(r.status, 0, r.stderr)
  assert.equal(s.cur(10).body, `## 前提\n- #30\n- #20\n\n## 人の作業の結果\nX\n\n## その他\nY\n`)
  assert.equal((s.cur(10).body.match(/^## 前提$/gm) || []).length, 1)
})

test('宣言済みの前提は足さない。全部宣言済みなら本文を書かずラベルだけ除去する', { skip }, () => {
  const body = `## 前提\n- #20\n\n## 人の作業の結果\nX\n`
  const s = setup({ 10: issue(10, { title: TITLE_MARK, body, labels: human }) })
  const r = s.run(['--issue', '10', '--prereq', '20', '--dry-run'])
  assert.match(r.stdout, /add=- declared=#20 sha256=/)
  const a = apply(s, /sha256=([0-9a-f]{64})/.exec(r.stdout)[1])
  assert.equal(a.status, 0, a.stderr)
  assert.deepEqual(s.writes().map((c) => c[3]), ['--remove-label'])
  assert.equal(s.cur(10).body, body)
})

test('ラベルが既に無く前提が宣言済みなら unchanged（書き込み 0 回）。足りなければ exit 2', { skip }, () => {
  const done = `## 前提\n- #20\n\n## 人の作業の結果\nX\n`
  const s = setup({ 10: issue(10, { body: done }) })
  const r = s.run(['--issue', '10', '--prereq', '20', '--expect-sha256', 'a'.repeat(64)])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^result=unchanged issue=10 add=- declared=#20$/m)
  assert.equal(s.writes().length, 0)
  const t = setup({ 10: issue(10, { body: bodyOk }) })
  assert.equal(t.run(['--issue', '10', '--prereq', '20', '--dry-run']).status, 2)
  assert.equal(t.writes().length, 0)
})

test('sha256 の不一致・題名の変化・書き込み直前の再取得での変化は exit 5 で、何も書かない', { skip }, () => {
  const s = setup()
  assert.equal(apply(s, 'f'.repeat(64)).status, 5)
  assert.equal(s.writes().length, 0)
  const sha = s.dry()
  const t = setup()
  const shaT = t.dry()
  writeFileSync(join(t.dir, 'fake', 'issues', '10.json'), JSON.stringify(issue(10, { title: 'changed', body: bodyOk, labels: human })))
  assert.equal(apply(t, shaT).status, 5)
  assert.equal(t.writes().length, 0)
  assert.match(sha, /^[0-9a-f]{64}$/)
  // 取得の 2 回目（書き込み直前の再取得の前の取得ではなく、対象の 2 回目の GET）で本文が変わる
  const u = setup({}, { mutateOnGet: { n: 10, at: 2, set: { body: `${bodyOk}追記\n` } } })
  const shaU = (() => { const r = u.run(['--issue', '10', '--prereq', '20', '--dry-run']); return /sha256=([0-9a-f]{64})/.exec(r.stdout)[1] })()
  writeFileSync(join(u.dir, 'fake', 'state.json'), JSON.stringify({ gets: {}, removed: false }))
  const r = apply(u, shaU)
  assert.equal(r.status, 5, r.stderr)
  assert.equal(u.writes().length, 0)
})

test('本文の書き込みが失敗したらラベルを除去しない（exit 6）', { skip }, () => {
  const s = setup({}, { failBodyEdit: true })
  const r = apply(s, s.dry())
  assert.equal(r.status, 6)
  assert.ok(!s.writes().some((c) => c[3] === '--remove-label'))
  assert.equal(s.cur(10).labels.length, 1)
})

test('読み直した本文が書いた本文と違えばラベルを除去しない（exit 7）', { skip }, () => {
  const s = setup({}, { storeBodyAs: `${bodyOk}別の内容\n` })
  const r = apply(s, s.dry())
  assert.equal(r.status, 7)
  assert.ok(!s.writes().some((c) => c[3] === '--remove-label'))
  assert.equal(s.cur(10).labels.length, 1)
})

test('除去を確かめられない（残っている・取得に失敗）は exit 8', { skip }, () => {
  const a = setup({}, { removeNoop: true })
  assert.equal(apply(a, a.dry()).status, 8)
  const b = setup({}, { failGetAfterRemove: 10 })
  assert.equal(apply(b, b.dry()).status, 8)
})

test('ラベルは外れたが前提が依存として読めなければ exit 9（付け直しはしない）', { skip }, () => {
  const s = setup({}, { bodyAfterRemove: bodyOk })
  const r = apply(s, s.dry())
  assert.equal(r.status, 9)
  assert.deepEqual(s.cur(10).labels, [])
  assert.ok(!s.writes().some((c) => c.includes('--add-label')))
})

test('閉じていないフェンス・## 前提 の重複・閉じていない HTML コメントは exit 3 で、何も書かない', { skip }, () => {
  const cases = {
    フェンス: `## 概要\n\`\`\`\nx\n\n## 人の作業の結果\nX\n`,
    見出し重複: `## 前提\n- #30\n\n## 前提\n- #31\n\n## 人の作業の結果\nX\n`,
    HTMLコメント: `<!-- 閉じていない\n## 人の作業の結果\nX\n`,
  }
  for (const [name, body] of Object.entries(cases)) {
    const s = setup({ 10: issue(10, { title: TITLE_MARK, body, labels: human }) })
    const r = s.run(['--issue', '10', '--prereq', '20', '--dry-run'])
    assert.equal(r.status, 3, `${name}: ${r.stderr}`)
    assert.equal(s.writes().length, 0, name)
  }
})

test('「人の作業の結果」節が無ければ exit 4（フェンス内の見出しは数えない）', { skip }, () => {
  const none = setup({ 10: issue(10, { body: '## 概要\nx\n', labels: human }) })
  assert.equal(none.run(['--issue', '10', '--prereq', '20', '--dry-run']).status, 4)
  const fenced = setup({ 10: issue(10, { body: '```\n## 人の作業の結果\n```\n', labels: human }) })
  assert.equal(fenced.run(['--issue', '10', '--prereq', '20', '--dry-run']).status, 4)
  assert.equal(none.writes().length + fenced.writes().length, 0)
})

test('owner:joint・PR・closed・前提の state が不適（not_planned）は exit 2', { skip }, () => {
  const cases = [
    setup({ 10: issue(10, { body: bodyOk, labels: [...human, { name: 'Owner:Joint' }] }) }),
    setup({ 10: issue(10, { body: bodyOk, labels: human, pr: true }) }),
    setup({ 10: issue(10, { body: bodyOk, labels: human, state: 'closed' }) }),
    setup({ 20: issue(20, { state: 'closed', state_reason: 'not_planned' }) }),
    setup({ 20: issue(20, { pr: true }) }),
    setup({ 20: null }),
  ]
  for (const s of cases) {
    assert.equal(s.run(['--issue', '10', '--prereq', '20', '--dry-run']).status, 2)
    assert.equal(s.writes().length, 0)
  }
})

test('引数の誤りは exit 1 で、gh を 1 回も呼ばない', { skip }, () => {
  const s = setup()
  const bad = [
    ['--issue', '$(touch x)', '--prereq', '20', '--dry-run'],
    ['--issue', '0', '--prereq', '20', '--dry-run'],
    ['--issue', '10', '--prereq', '20,20', '--dry-run'],
    ['--issue', '10', '--prereq', '10', '--dry-run'],
    ['--issue', '10', '--prereq', '20,x', '--dry-run'],
    ['--issue', '10', '--prereq', '1,2,3,4,5,6,7,8,9,11,12', '--dry-run'],
    ['--issue', '10', '--prereq', '20'],
    ['--issue', '10', '--prereq', '20', '--expect-sha256', 'ABC'],
    ['--issue', '10', '--prereq', '20', '--dry-run', '--bogus'],
  ]
  for (const a of bad) assert.equal(s.run(a).status, 1, a.join(' '))
  assert.equal(s.calls().length, 0)
  assert.ok(!existsSync(join(s.dir, 'work', 'x')))
})

test('/bin/bash（3.2 の環境）と PATH の bash で同じ結果になる', { skip: skip || (!existsSync('/bin/bash') && '/bin/bash が無い') }, () => {
  const outs = ['/bin/bash', 'bash'].map((b) => {
    const s = setup()
    const sha = s.run(['--issue', '10', '--prereq', '20', '--dry-run'], { bash: b })
    const r = s.run(['--issue', '10', '--prereq', '20', '--expect-sha256', /sha256=([0-9a-f]{64})/.exec(sha.stdout)[1]], { bash: b })
    return [sha.status, r.status, r.stdout, s.cur(10).body]
  })
  assert.deepEqual(outs[0], outs[1])
  assert.equal(outs[0][1], 0)
})

// ---- 書き込みの間隔（Issue #1086）----
const T1 = { env: { WRITE_INTERVAL_SEC: '1' } }
const kindsOf = (s) => s.calls().map((c) => {
  if (c[0] === 'sleep') return `sleep ${c[1]}`
  if (c[0] === 'api') return 'GET'
  if (c[3] === '--body-file') return 'BODY'
  return 'LABEL'
})

test('間隔: dry-run と unchanged では待たない', { skip }, () => {
  const s = setup()
  assert.equal(s.run(['--issue', '10', '--prereq', '20', '--dry-run'], T1).status, 0)
  assert.ok(!kindsOf(s).some((k) => k.startsWith('sleep')))
  const done = `## 前提\n- #20\n\n## 人の作業の結果\nX\n`
  const t = setup({ 10: issue(10, { body: done }) })
  assert.equal(t.run(['--issue', '10', '--prereq', '20', '--expect-sha256', 'a'.repeat(64)], T1).status, 0)
  assert.ok(!kindsOf(t).some((k) => k.startsWith('sleep')))
})

test('間隔: 適用では再取得の前と、本文を書いた後のラベル除去の前に待つ', { skip }, () => {
  const s = setup()
  const sha = s.dry()
  const r = apply(s, sha, '20', T1)
  assert.equal(r.status, 0, r.stderr)
  const k = kindsOf(s)
  const b = k.indexOf('BODY')
  assert.deepEqual(k.slice(b - 2, b + 1), ['sleep 1', 'GET', 'BODY'], `本文の書き込みの前: ${k}`)
  const l = k.indexOf('LABEL')
  assert.equal(k[l - 1], 'sleep 1', `ラベル除去の前: ${k}`)
  assert.equal(k.filter((x) => x.startsWith('sleep')).length, 2)
})

test('間隔: 本文を書かない（宣言済み）ときは再取得の前の 1 回だけ待つ', { skip }, () => {
  const body = `## 前提\n- #20\n\n## 人の作業の結果\nX\n`
  const s = setup({ 10: issue(10, { title: TITLE_MARK, body, labels: human }) })
  const r0 = s.run(['--issue', '10', '--prereq', '20', '--dry-run'])
  const r = apply(s, /sha256=([0-9a-f]{64})/.exec(r0.stdout)[1], '20', T1)
  assert.equal(r.status, 0, r.stderr)
  const k = kindsOf(s)
  assert.equal(k.filter((x) => x.startsWith('sleep')).length, 1)
  assert.equal(k[k.indexOf('LABEL') - 1], 'GET')
})

test('間隔: WRITE_INTERVAL_SEC が不正なら exit 1 で gh を 1 回も呼ばない。0 は待たない', { skip }, () => {
  for (const bad of ['abc', '-1', '1.5', '61', '999', '１', '001']) {
    const s = setup()
    const r = s.run(['--issue', '10', '--prereq', '20', '--dry-run'], { env: { WRITE_INTERVAL_SEC: bad } })
    assert.equal(r.status, 1, `${JSON.stringify(bad)}: ${r.stderr}`)
    assert.match(r.stderr, /WRITE_INTERVAL_SEC/)
    assert.deepEqual(s.calls(), [])
  }
  const s = setup()
  assert.equal(apply(s, s.dry(), '20', { env: { WRITE_INTERVAL_SEC: '0' } }).status, 0)
  assert.ok(!kindsOf(s).some((k) => k.startsWith('sleep')))
})

test('間隔: 再取得の前の待ちに失敗したら何も書かず exit 2。ラベル除去の前の待ちに失敗しても除去まで進み、終了コードは変わらない', { skip }, () => {
  const a = setup()
  const sha = a.dry()
  a.failSleepFrom(1)
  const r = apply(a, sha, '20', T1)
  assert.equal(r.status, 2, r.stderr)
  assert.equal(a.writes().length, 0)
  const b = setup()
  const sha2 = b.dry()
  b.failSleepFrom(2)
  const r2 = apply(b, sha2, '20', T1)
  assert.equal(r2.status, 0, r2.stderr)
  assert.deepEqual(b.writes().map((c) => c[3]), ['--body-file', '--remove-label'])
  assert.deepEqual(b.cur(10).labels, [])
})
