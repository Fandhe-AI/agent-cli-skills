// tree-fetch.test.mjs — SKILL.md Step 1 の fetch_tree と ## 検証 のツリー読み取りフェンスを偽 gh で実行する。
//
// 段ごとの GraphQL まとめ読み（25 件ずつ）・REST 形への正規化・読み切れない親と失敗時の REST への戻り・
// rest モード・別リポジトリの子を辿らない・深さと循環の上限・題名をシェルが評価しないこと・
// 検証フェンスの GraphQL と REST の戻りを確かめる。偽 gh は PATH の先頭に置き、実物の gh には届かない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const MD = readFileSync(join(ROOT, 'skills', 'update-issue-tree', 'SKILL.md'), 'utf8')
const SLUG = 'Fandhe-AI/sample'

const HAS_JQ = spawnSync('/bin/sh', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0
const bashes = [...new Set(['bash', '/bin/bash'])]
const HAS_ZSH = spawnSync('/bin/sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).status === 0

function fnDef(name) {
  const m = new RegExp(`\\n${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`).exec(MD)
  assert.ok(m, `SKILL.md に ${name} の定義が無い`)
  return m[0]
}

function verifyFence() {
  const i = MD.indexOf('\n## 検証\n')
  assert.ok(i > 0)
  const a = MD.indexOf('```bash\n', i)
  const b = MD.indexOf('\n```\n', a)
  const f = MD.slice(a + 8, b)
  assert.match(f, /rest_rows\(\)/)
  return f
}

const FAKE_GH = `
const fs = require('fs')
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true)
const fx = JSON.parse(fs.readFileSync(process.env.FX, 'utf8'))
const args = process.argv.slice(2)
fs.appendFileSync(process.env.LOG, JSON.stringify(args) + '\\n')
const out = (s) => process.stdout.write(s)
const slug = fx.slug
const mk = (n, c) => ({ number: c.number, state: c.state || 'OPEN', stateReason: c.stateReason ?? null, title: c.title || 't' + c.number,
  databaseId: c.number * 10, repository: { nameWithOwner: c.repo || slug, url: 'https://github.com/' + (c.repo || slug) },
  labels: { pageInfo: { hasNextPage: !!(fx.labelNext || []).includes(c.number) }, nodes: (c.labels || []).map((name) => ({ name })) },
  subIssuesSummary: { total: (fx.tree[c.number] || []).length } })
const rest = (c) => ({ number: c.number, title: c.title || 't' + c.number, state: (c.state || 'OPEN').toLowerCase(), state_reason: null, id: c.number * 10,
  repository_url: 'https://api.github.com/repos/' + (c.repo || slug), labels: (c.labels || []).map((name) => ({ name })),
  sub_issues_summary: { total: (fx.tree[c.number] || []).length } })
if (args[0] === 'api' && args[1] === 'graphql') {
  const q = args.find((a) => a.startsWith('query='))
  fs.appendFileSync(process.env.LOG, 'GQL ' + q + '\\n')
  if (fx.gql === 'fail') { out('{"message":"Server Error"}'); process.exit(1) }
  if (fx.gql === 'nonjson') { out('not json'); process.exit(0) }
  if (fx.gql === 'errors') { out(JSON.stringify({ errors: [{ message: 'x' }], data: null })); process.exit(0) }
  const repo = {}
  if (fx.gql !== 'shape' && q.includes('r:issue(')) {
    const root = Number(args[args.indexOf('-F', args.findIndex((a) => a.startsWith('root='))) ]) || Number((args.find((a) => /^root=/.test(a)) || 'root=1').slice(5))
    const sub = (n) => ({ pageInfo: { hasNextPage: (fx.hasNext || []).includes(n) }, nodes: (fx.tree[n] || []).map((c) => ({ ...mk(n, c), subIssues: { pageInfo: { hasNextPage: false }, nodes: (fx.tree[c.number] || []).map((d) => mk(c.number, d)) } })) })
    repo.nameWithOwner = slug
    repo.r = { subIssues: sub(root) }
  } else if (fx.gql !== 'shape') {
    for (const m of q.matchAll(/i(\\d+):issue\\(number:(\\d+)\\)/g)) {
      const n = Number(m[2])
      const kids = fx.tree[n] || []
      repo['i' + n] = { subIssues: { pageInfo: { hasNextPage: (fx.hasNext || []).includes(n) }, nodes: kids.map((c) => mk(n, c)) } }
    }
  }
  out(JSON.stringify({ data: { repository: repo } }))
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}') {
  if (fx.repoFail) { out('{"message":"nope"}'); process.exit(1) }
  out(slug); process.exit(0)
}
const m = /issues\\/(\\d+)\\/sub_issues\\?per_page=100(?:&page=(\\d+))?/.exec(args.join(' '))
if (args[0] === 'api' && m) {
  const n = Number(m[1])
  const page = m[2] ? Number(m[2]) : 1
  const kids = (fx.tree[n] || []).map(rest)
  const pages = []
  for (let i = 0; i < kids.length; i += 100) pages.push(kids.slice(i, i + 100))
  if (pages.length === 0) pages.push([])
  if (fx.restFailPage === page || (fx.restFailAll && page >= 1 && fx.restFailAll.includes(n))) { out('{"message":"Server Error"}'); process.exit(1) }
  if (args.includes('--paginate')) { for (const p of pages) out(JSON.stringify(p)); process.exit(0) }
  out(JSON.stringify(pages[page - 1] || [])); process.exit(0)
}
out('{"message":"Not Found"}'); process.exit(1)
`

// fixture: tree は { 親番号: [子, ...] }。子は { number, title?, state?, labels?, repo? }。
function run(fx, script, { shell = 'bash' } = {}) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'uit-tree-')))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(dir, 'fake.cjs'), FAKE_GH)
  writeFileSync(join(dir, 'fx.json'), JSON.stringify({ slug: SLUG, ...fx }))
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec node '${join(dir, 'fake.cjs')}' "$@"\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  const env = { PATH: `${bin}:${process.env.PATH ?? ''}`, GH_TOKEN: '', GITHUB_TOKEN: '', HOME: dir, GH_CONFIG_DIR: dir, FX: join(dir, 'fx.json'), LOG: join(dir, 'gh.log'), WORK: dir }
  const which = spawnSync(shell, ['-c', 'command -v gh'], { encoding: 'utf8', env })
  assert.equal(which.stdout.trim(), join(bin, 'gh'), '偽 gh が PATH の先頭に無い')
  const r = spawnSync(shell, ['-c', script], { encoding: 'utf8', env, timeout: 30000 })
  if (r.error) throw r.error
  const log = existsSync(join(dir, 'gh.log')) ? readFileSync(join(dir, 'gh.log'), 'utf8').trim().split('\n') : []
  const gql = log.filter((l) => l.startsWith('GQL ')).length
  const restSub = log.filter((l) => !l.startsWith('GQL ') && /sub_issues/.test(l)).length
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log, gql, restSub, dir }
}

const treeScript = (root, mode = '') => `${fnDef('fetch_sub_issues')}${fnDef('fetch_tree')}\nfetch_tree ${root} ${mode}`
const kid = (number, extra = {}) => ({ number, ...extra })
const lines = (r) => r.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
const byParent = (r) => Object.fromEntries(lines(r).map((l) => [l.parent, l.children]))

// root 1 → Phase 2・3 → 2 の子 4・5（4 は子 6・7 を持つ）
const TREE = {
  1: [kid(2, { labels: ['phase:1'] }), kid(3, { labels: ['phase:2'] })],
  2: [kid(4, { labels: ['owner:human'] }), kid(5)],
  3: [],
  4: [kid(6), kid(7, { state: 'CLOSED' })],
}

const opt = { skip: !HAS_JQ && 'jq が無い' }

for (const sh of bashes) {
  test(`fetch_tree (${sh}): 段ごとに GraphQL 1 回・REST の sub_issues は 0 回で REST 形に正規化する`, opt, () => {
    const r = run({ tree: TREE }, treeScript(1), { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.gql, 3)
    assert.equal(r.restSub, 0)
    const p = byParent(r)
    assert.deepEqual(Object.keys(p).sort(), ['1', '2', '4'])
    const c4 = p[2].find((c) => c.number === 4)
    assert.deepEqual(c4, { number: 4, title: 't4', state: 'open', state_reason: null, id: 40, labels: [{ name: 'owner:human' }],
      sub_issues_summary: { total: 2 }, repository_url: `https://api.github.com/repos/${SLUG}` })
    assert.equal(p[4].find((c) => c.number === 7).state, 'closed')
  })

  test(`fetch_tree (${sh}): rest モードは GraphQL を呼ばず GraphQL 経路と同じ出力になる`, opt, () => {
    const a = run({ tree: TREE }, treeScript(1), { shell: sh })
    const b = run({ tree: TREE }, treeScript(1, 'rest'), { shell: sh })
    assert.equal(b.status, 0, b.stderr)
    assert.equal(b.gql, 0)
    assert.equal(b.restSub, 3)
    assert.deepEqual(byParent(b), byParent(a))
  })

  test(`fetch_tree (${sh}): hasNextPage の親だけ REST の 2 ページを読み、他は GraphQL の値を使う`, opt, () => {
    const big = Array.from({ length: 103 }, (_, i) => kid(100 + i))
    const r = run({ tree: { ...TREE, 2: big }, hasNext: [2] }, treeScript(1), { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    const p = byParent(r)
    assert.equal(p[2].length, 103)
    assert.equal(r.restSub, 2)
    assert.match(r.stderr, /#2 は GraphQL で読み切れない/)
  })

  test(`fetch_tree (${sh}): ラベルが読み切れない子を含む親は REST に戻る`, opt, () => {
    const r = run({ tree: TREE, labelNext: [4] }, treeScript(1), { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.restSub >= 1)
    assert.match(r.stderr, /#2 は GraphQL で読み切れない/)
  })

  for (const gql of ['fail', 'errors', 'shape', 'nonjson']) {
    test(`fetch_tree (${sh}): GraphQL が ${gql} なら全親が REST に戻り、出力は正常時と一致する`, opt, () => {
      const ok = run({ tree: TREE }, treeScript(1), { shell: sh })
      const r = run({ tree: TREE, gql }, treeScript(1), { shell: sh })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(byParent(r), byParent(ok))
    })
  }

  test(`fetch_tree (${sh}): REST の戻り先で 2 ページ目が失敗すると非ゼロで、エラー本文を出さない`, opt, () => {
    const big = Array.from({ length: 103 }, (_, i) => kid(100 + i))
    const r = run({ tree: { 1: big }, hasNext: [1], restFailPage: 2 }, treeScript(1), { shell: sh })
    assert.notEqual(r.status, 0)
    assert.doesNotMatch(r.stdout, /Server Error/)
    assert.equal(r.stdout.trim(), '')
  })

  test(`fetch_tree (${sh}): 別リポジトリの子は出力に含めるが下へは辿らない`, opt, () => {
    const r = run({ tree: { 1: [kid(2, { repo: 'Other/repo' })], 2: [kid(9)] } }, treeScript(1), { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(Object.keys(byParent(r)), ['1'])
    assert.equal(byParent(r)[1][0].repository_url, 'https://api.github.com/repos/Other/repo')
    assert.equal(r.log.filter((l) => l.includes('i2:issue') || l.includes('issues/2/')).length, 0)
  })

  test(`fetch_tree (${sh}): 深さ 9 の鎖は非ゼロ、深さ 8 までは成功`, opt, () => {
    const chain = (len) => Object.fromEntries(Array.from({ length: len }, (_, i) => [i + 1, [kid(i + 2)]]))
    assert.equal(run({ tree: chain(7) }, treeScript(1), { shell: sh }).status, 0)
    const r = run({ tree: chain(9) }, treeScript(1), { shell: sh })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /8 段を超える/)
  })

  test(`fetch_tree (${sh}): 子が祖先を指す循環は非ゼロ`, opt, () => {
    const r = run({ tree: { 1: [kid(2)], 2: [kid(1)] } }, treeScript(1), { shell: sh })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /循環/)
  })

  test(`fetch_tree (${sh}): 同じ段に 30 件の親があれば GraphQL は 25 件と 5 件の 2 回`, opt, () => {
    const phases = Array.from({ length: 30 }, (_, i) => kid(10 + i))
    const tree = { 1: phases }
    for (const p of phases) tree[p.number] = [kid(100 + p.number)]
    const r = run({ tree }, treeScript(1), { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    // 段 1（ルート）= 1 回、段 2（Phase 30 件）= 2 回、段 3（葉）は total 0 なので読まない
    assert.equal(r.gql, 3)
    assert.equal(Object.keys(byParent(r)).length, 31)
  })

  test(`fetch_tree (${sh}): 題名のコマンド置換・バッククォートは評価されない`, opt, () => {
    const mark = '$WORK/pwned'
    const title = `x$(touch ${mark})\`touch ${mark}2\``
    const r = run({ tree: { 1: [kid(2, { title })] } }, `cd "$WORK"\n${treeScript(1)}`, { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(byParent(r)[1][0].title, title)
    assert.equal(existsSync(join(r.dir, 'pwned')), false)
    assert.equal(existsSync(join(r.dir, 'pwned2')), false)
  })

  test(`fetch_tree (${sh}): 対象リポジトリを読めなければ非ゼロで sub-issue を 1 回も読まない`, opt, () => {
    const r = run({ tree: TREE, repoFail: true }, treeScript(1), { shell: sh })
    assert.notEqual(r.status, 0)
    assert.equal(r.gql + r.restSub, 0)
  })

  test(`fetch_tree (${sh}): ルートの番号が不正なら gh を呼ばず非ゼロ`, opt, () => {
    const r = run({ tree: TREE }, treeScript('1x'), { shell: sh })
    assert.notEqual(r.status, 0)
    assert.equal(r.log.filter(Boolean).length, 0)
  })

  test(`検証フェンス (${sh}): GraphQL 1 回で全 Phase 親の行を出す`, opt, () => {
    const r = run({ tree: TREE }, `ROOT_NUMBER=1\n${verifyFence()}`, { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.gql, 1)
    assert.equal(r.restSub, 0)
    const rows = r.stdout.trim().split('\n').map((l) => l.split('\t'))
    assert.deepEqual(rows.map((x) => x.slice(0, 4).join('|')), ['1|2|open|phase:1', '1|3|open|phase:2', '2|4|open|owner:human', '2|5|open|'])
  })

  test(`検証フェンス (${sh}): 別リポジトリの子は行に出すが子孫は出さない`, opt, () => {
    const r = run({ tree: { 1: [kid(2, { repo: 'Other/repo' }), kid(3)], 2: [kid(9)], 3: [kid(5)] } }, `ROOT_NUMBER=1\n${verifyFence()}`, { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    const rows = r.stdout.trim().split('\n').map((l) => l.split('\t').slice(0, 2).join('|'))
    assert.deepEqual(rows, ['1|2', '1|3', '3|5'])
  })

  test(`検証フェンス (${sh}): hasNextPage なら REST に戻り全ページ（per_page=100・--paginate）を読む`, opt, () => {
    const r = run({ tree: TREE, hasNext: [1] }, `ROOT_NUMBER=1\n${verifyFence()}`, { shell: sh })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /REST で全ページ読む/)
    assert.ok(r.log.some((l) => l.includes('--paginate') && l.includes('per_page=100')))
    assert.ok(r.stdout.split('\n').some((l) => l.startsWith('2\t4\t')))
  })

  test(`検証フェンス (${sh}): REST が失敗すると非ゼロ`, opt, () => {
    const r = run({ tree: TREE, gql: 'fail', restFailAll: [1] }, `ROOT_NUMBER=1\n${verifyFence()}`, { shell: sh })
    assert.notEqual(r.status, 0)
    assert.doesNotMatch(r.stdout, /Server Error/)
  })
}

test('fetch_tree (zsh): ツリーを同じ出力で取得する', { skip: (!HAS_JQ && 'jq が無い') || (!HAS_ZSH && 'zsh が無い') }, () => {
  const a = run({ tree: TREE }, treeScript(1), { shell: 'bash' })
  const r = run({ tree: TREE }, treeScript(1), { shell: 'zsh' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(byParent(r), byParent(a))
})

test('SKILL.md: 検証フェンスは per_page=100 と --paginate の REST の戻りを持ち、素の sub_issues 呼び出しを残さない', () => {
  const f = verifyFence()
  assert.match(f, /gh api --paginate "repos\/\{owner\}\/\{repo\}\/issues\/\$\{P\}\/sub_issues\?per_page=100"/)
  assert.doesNotMatch(f, /gh api "repos\/\{owner\}\/\{repo\}\/issues\/\$\{(ROOT|PHASE)_NUMBER\}\/sub_issues"/)
  assert.throws(() => assert.match(f.replace('--paginate ', ''), /gh api --paginate "repos/))
})
