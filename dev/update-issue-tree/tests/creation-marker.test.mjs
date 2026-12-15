// creation-marker.test.mjs — Issue #921 の回帰テスト。
//
// create-issue-tree の起票スクリプトは、作った issue の本文の 1 行目に起票マーカーを置く。起票が途中で止まった孤児を
// update-issue-tree の棚卸しが黙って Phase へ紐付けないよう、reassign-sub-issue.sh は孤児経路でマーカーを見つけたら
// 何も書き込まずに exit 12 で止まる（--allow-creation-marker の明示の承認があるときだけ続行する）。
// ここでは実物の gh・認証設定・トークンに届かない環境（PATH の先頭にスタブ・HOME と GH_CONFIG_DIR は一時ディレクトリ・
// トークン系の環境変数とシェルの起動ファイルは渡さない）でスクリプトを実プロセスとして動かす。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGhStub } from './lib/gh-stub.mjs'
import { trackTmp } from './lib/tmp-track.mjs'
// create-issue-tree が無い配置では、展開の無い素の読み込みに落とす（その配置では該当のテストが skip になる）
const SKILL_DOC_LIB = new URL('../../create-issue-tree/tests/lib/skill-doc.mjs', import.meta.url)
const { readSkillDoc } = existsSync(SKILL_DOC_LIB) ? await import(SKILL_DOC_LIB.href) : { readSkillDoc: (p) => readFileSync(p, 'utf8') }

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const REASSIGN = join(REPO, 'skills', 'update-issue-tree', 'scripts', 'reassign-sub-issue.sh')
const UPDATE_SKILL = join(REPO, 'skills', 'update-issue-tree', 'SKILL.md')
const CREATE_SKILL = join(REPO, 'skills', 'create-issue-tree', 'SKILL.md')
const CREATE_SCRIPT = join(REPO, 'skills', 'create-issue-tree', 'scripts', 'create-phase-issues.sh')
const FAKE_GH = join(REPO, 'dev', 'create-issue-tree', 'tests', 'lib', 'fake-gh.cjs')
const HAS_CREATE = existsSync(CREATE_SCRIPT) && existsSync(FAKE_GH) && existsSync(CREATE_SKILL)

const MARKER = '<!-- create-issue-tree:node root=100 phase=1 key=c0 -->'

// トークン系・シェルの起動ファイルを渡さず、HOME と GH_CONFIG_DIR を一時ディレクトリにした環境
function isolatedEnv(binDir, extra = {}) {
  const home = trackTmp(mkdtempSync(join(tmpdir(), 'cm-home-')))
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GH_|GITHUB_)/.test(k) || /TOKEN/.test(k) || ['BASH_ENV', 'ENV', 'ZDOTDIR', 'CDPATH'].includes(k)) continue
    env[k] = v
  }
  return { ...env, PATH: `${binDir}:${process.env.PATH}`, HOME: home, GH_CONFIG_DIR: join(home, 'ghconf'), TMPDIR: home, RECOVERY_RECHECK_DELAY_SEC: '0', WRITE_INTERVAL_SEC: '0', ...extra }
}

function reassign(args, fixture) {
  const stub = createGhStub(fixture)
  const env = isolatedEnv(stub.dir)
  // 実物の gh に届かないこと（PATH の先頭がスタブ）と、トークンが渡っていないことを毎回確かめる
  const which = spawnSync('bash', ['-c', 'command -v gh'], { env, encoding: 'utf8' }).stdout.trim()
  assert.equal(which, join(stub.dir, 'gh'), 'gh がスタブを指していない')
  assert.ok(!('GH_TOKEN' in env) && !('GITHUB_TOKEN' in env), 'トークンが渡っている')
  assert.ok(env.HOME.startsWith(tmpdir()) && env.GH_CONFIG_DIR.startsWith(tmpdir()), 'HOME・GH_CONFIG_DIR が一時ディレクトリでない')
  const r = spawnSync('bash', [REASSIGN, ...args], { env, encoding: 'utf8' })
  const log = existsSync(stub.logPath) ? readFileSync(stub.logPath, 'utf8').split('\n').filter(Boolean) : []
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lastLine: r.stdout.trimEnd().split('\n').pop(), log }
}

const writes = (log) => log.filter((l) => /--method (POST|DELETE)/.test(l))
const ORPHAN = ['--issue', '12', '--new-parent', '30']

test('(1) 本文に起票マーカーがある孤児は、何も書き込まずに exit 12 で止まる', () => {
  const r = reassign(ORPHAN, { body: `${MARKER}\n\n## 概要\n` })
  assert.equal(r.status, 12, r.stderr)
  assert.equal(r.lastLine, 'result=creation-in-progress issue=12 new_parent=30 old_parent=-')
  assert.match(r.stderr, /^reason=creation-marker$/m)
  assert.deepEqual(writes(r.log), [], '書き込みがある')
  assert.ok(!r.log.some((l) => l.includes('issues/30')), '新親の GET まで進んでいる')
})

test('(2) --allow-creation-marker を付ければ続行して付け替える（posted-only）', () => {
  const r = reassign([...ORPHAN, '--allow-creation-marker'], { body: `${MARKER}\n\n## 概要\n`, parentAfter: '30' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.lastLine, /^result=posted-only /)
  assert.equal(writes(r.log).length, 1)
})

test('(3) マーカーの無い孤児（body が null・通常の本文）は従来どおり付け替える', () => {
  for (const body of [null, '## 概要\n\n普通の本文。\n']) {
    const r = reassign(ORPHAN, { body, parentAfter: '30' })
    assert.equal(r.status, 0, `${JSON.stringify(body)}: ${r.stderr}`)
    assert.match(r.lastLine, /^result=posted-only /)
  }
})

test('(4) body が判定できない形（キー欠落・数値・配列）は exit 2 で書き込みなし', () => {
  for (const bodyRaw of ['omit', 5, ['x']]) {
    const r = reassign(ORPHAN, { bodyRaw })
    assert.equal(r.status, 2, `${JSON.stringify(bodyRaw)}: ${r.stderr}`)
    assert.deepEqual(writes(r.log), [], JSON.stringify(bodyRaw))
  }
})

test('(5) --old-parent を付けた経路（closed 親下の付け替え）はマーカーを検査しない', () => {
  const r = reassign([...ORPHAN, '--old-parent', '20'], { body: `${MARKER}\n\n## 概要\n`, parentBefore: '20', parentAfter: '30' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.lastLine, /^result=reassigned /)
})

test('(6) --allow-creation-marker と --old-parent の同時指定は exit 1 で API を呼ばない', () => {
  const r = reassign([...ORPHAN, '--old-parent', '20', '--allow-creation-marker'], { body: MARKER })
  assert.equal(r.status, 1, r.stderr)
  assert.deepEqual(r.log, [], 'gh を呼んでいる')
})

test('(7) リテラルが本文の途中（2 行目以降）にあっても止まる（緩い検出）', () => {
  const r = reassign(ORPHAN, { body: `## 概要\n\n${MARKER}\n` })
  assert.equal(r.status, 12, r.stderr)
  assert.deepEqual(writes(r.log), [])
})

test('(8) 結合: create-phase-issues.sh が作った child の本文は、そのまま exit 12 で止まる', { skip: !HAS_CREATE && '同梱の create-issue-tree が無い' }, () => {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'cm-int-')))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 })
  const dbPath = join(dir, 'db.json')
  writeFileSync(dbPath, JSON.stringify({
    next: 500,
    issues: { 100: { number: 100, title: 'chore: トラッキング', body: '', labels: [], milestone: null, state: 'open' } },
    links: {}, labels: [], milestones: [], ops: [], fail: {},
  }))
  const logPath = join(dir, 'gh.log')
  writeFileSync(logPath, '')
  const specPath = join(dir, 'spec.json')
  writeFileSync(specPath, JSON.stringify({
    phase: { title: 'feat(phase-1): 基盤', body: '## 概要\n' },
    children: [{ title: 'feat: A', body: '## 概要\n\nA。\n' }],
  }))
  const env = isolatedEnv(bin, { FAKE_DB: dbPath, FAKE_LOG: logPath })
  const c = spawnSync('bash', [CREATE_SCRIPT, '--root', '100', '--phase', '1', '--spec', specPath, '--state', join(dir, 'state.jsonl')], { cwd: dir, env, encoding: 'utf8' })
  assert.equal(c.status, 0, c.stderr)
  const d = JSON.parse(readFileSync(dbPath, 'utf8'))
  const child = Object.values(d.issues).find((i) => i.title === 'feat: A')
  assert.ok(child.body.startsWith('<!-- create-issue-tree:node '), child.body)
  const r = reassign(ORPHAN, { body: child.body })
  assert.equal(r.status, 12, r.stderr)
  assert.deepEqual(writes(r.log), [])
})

// ---- 両スキルの SKILL.md に置く共有の契約区間 ----

const section = (md) => {
  const a = md.split('<!-- creation-marker:start -->')
  const b = md.split('<!-- creation-marker:end -->')
  assert.equal(a.length, 2, 'creation-marker:start がちょうど 1 つでない')
  assert.equal(b.length, 2, 'creation-marker:end がちょうど 1 つでない')
  assert.ok(md.indexOf('<!-- creation-marker:start -->') < md.indexOf('<!-- creation-marker:end -->'), '区間の順序が逆')
  return a[1].split('<!-- creation-marker:end -->')[0]
}

test('(9) 契約区間は両 SKILL.md で逐語一致し、検出文字列とフラグ名を含む', { skip: !HAS_CREATE && '同梱の create-issue-tree が無い' }, () => {
  const u = section(readFileSync(UPDATE_SKILL, 'utf8'))
  const c = section(readSkillDoc(CREATE_SKILL))
  assert.equal(u, c, '契約区間が両 SKILL.md で一致しない')
  assert.ok(u.includes('<!-- create-issue-tree:node'), '区間にマーカーのリテラルが無い')
  assert.ok(readFileSync(REASSIGN, 'utf8').includes('<!-- create-issue-tree:node'), '検出文字列がスクリプトに無い')
  assert.ok(u.includes('--allow-creation-marker') && u.includes('exit 12'))
  // 対照: 片方を崩すと不一致になる（比較が空振りしていない）
  assert.notEqual(u, c.replace('--allow-creation-marker', '--allow-x'))
})

test('(10) update-issue-tree の SKILL.md は上書きの承認を別枠に限り、起動時の「確認なしで」では与えないと書く', () => {
  const md = readFileSync(UPDATE_SKILL, 'utf8')
  assert.ok(md.includes('creation-confirmed'))
  assert.match(md, /確認なしで[^\n]*(承認にならない|承認にしない|付けない)/)
})
