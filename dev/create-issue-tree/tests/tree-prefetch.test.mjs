// tree-prefetch.test.mjs — Issue #1060 の回帰テスト。
//
// tree-lib.sh の tree_prefetch は、起点以下の sub-issues を GraphQL の入れ子の subIssues で一括に読んでキャッシュし、
// list_subs はキャッシュにあるノードだけをそこから返す（無ければ REST）。確かめること:
//   - 4 階層のツリーを GraphQL 1〜2 回・REST 0 回で読み、生成する本文が REST だけの場合と一致する
//   - 100 件を超える子をカーソルで全件・同じ順序で返す。呼び出しの上限（20 回）を超えたら REST で読む
//   - 別リポジトリの要素を除き、別リポジトリの同じ番号の子を対象リポジトリの子として記録しない
//   - GraphQL の失敗・形の崩れ・カーソルの異常は REST へ戻る（REST も失敗すれば非ゼロ）
//   - 最下段で子が残る要素・4 階層より深いツリーを数え漏らさない
//   - 環境から持ち込んだキャッシュ変数を使わない・非信頼の題名を評価しない・書き込み経路は先読みしない
//
// 偽 gh は PATH の先頭に置き、GH_TOKEN は空・GH_CONFIG_DIR と HOME は一時ディレクトリにする（実物の gh へ届かないようにする）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const SCRIPTS = join(REPO, 'skills', 'create-issue-tree', 'scripts')
const LIB = join(SCRIPTS, 'tree-lib.sh')
const GQL_JS = join(HERE, 'lib', 'gql-fixtures.cjs')

const STUB = `#!/usr/bin/env bash
if [ "$1" = "api" ] && { [ "$2" = "graphql" ] || [ "$4" = "graphql" ]; }; then
  GQL_LOG="$GH_GQL_LOG" exec node '${GQL_JS}' "$@"
fi
if [ "$1" = "api" ]; then
  path="$2"; [ "$2" = "--hostname" ] && path="$4"
  echo "$path" >> "$GH_REST_LOG"
  n=$(printf '%s' "$path" | sed -E 's#.*issues/([0-9]+)/sub_issues.*#\\1#')
  p=$(printf '%s' "$path" | sed -E 's#.*page=([0-9]+).*#\\1#')
  f="$FIXTURE_DIR/sub_\${n}_\${p}.json"
  if [ -f "$f" ]; then cat "$f"; exit 0; fi
  exit 1
fi
if [ "$1" = "issue" ] && [ "$2" = "view" ]; then
  while [ $# -gt 0 ]; do case "$1" in --json) kind="$2" ;; --jq) expr="$2" ;; esac; shift; done
  if [ "$kind" = "body" ]; then cat "$FIXTURE_DIR/root_body.md"; exit 0; fi
  jq -n --arg t "feat: 基盤整備" '{title:$t}' | jq -r "$expr"
  exit 0
fi
if [ "$1" = "issue" ] && [ "$2" = "edit" ]; then
  echo "EDIT" >> "$GH_CALL_LOG"
  while [ $# -gt 0 ]; do
    if [ "$1" = "--body-file" ]; then if [ "$2" = "-" ]; then cat > "$GH_BODY_OUT"; else cat "$2" > "$GH_BODY_OUT"; fi; fi
    shift
  done
  exit 0
fi
exit 1
`

const issue = (number, title, state = 'open', labels = [], extra = {}) => ({
  number, title, state, labels: labels.map((name) => ({ name })), ...extra,
})

function setup(tree) {
  const dir = mkdtempSync(join(tmpdir(), 'prefetch-'))
  const bin = join(dir, 'bin')
  const fx = join(dir, 'fx')
  const tmp = join(dir, 'tmp')
  for (const d of [bin, fx, tmp]) mkdirSync(d)
  writeFileSync(join(bin, 'gh'), STUB)
  chmodSync(join(bin, 'gh'), 0o755)
  for (const [num, kids] of Object.entries(tree)) {
    const pages = Math.max(1, Math.ceil(kids.length / 100))
    for (let p = 1; p <= pages; p++) writeFileSync(join(fx, `sub_${num}_${p}.json`), JSON.stringify(kids.slice((p - 1) * 100, p * 100)))
  }
  writeFileSync(join(fx, 'root_body.md'), '')
  const ctx = { dir, bin, fx, tmp }
  ctx.env = (extra = {}) => ({
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    GH_TOKEN: '',
    GH_CONFIG_DIR: dir,
    WRITE_INTERVAL_SEC: '0',
    TMPDIR: tmp,
    FIXTURE_DIR: fx,
    GH_GQL_LOG: join(dir, 'gql.log'),
    GH_REST_LOG: join(dir, 'rest.log'),
    GH_CALL_LOG: join(dir, 'calls.log'),
    GH_BODY_OUT: join(dir, 'body.md'),
    ...extra,
  })
  ctx.lines = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean) : [])
  ctx.gql = () => ctx.lines('gql.log').map((l) => JSON.parse(l))
  ctx.rest = () => ctx.lines('rest.log')
  ctx.body = () => (existsSync(join(dir, 'body.md')) ? readFileSync(join(dir, 'body.md'), 'utf8') : null)
  return ctx
}

function bash(ctx, script, { env = {}, shell = 'bash' } = {}) {
  const which = spawnSync(shell, ['-c', 'command -v gh'], { env: ctx.env(env), encoding: 'utf8' })
  assert.equal(which.stdout.trim(), join(ctx.bin, 'gh'), '偽 gh が先頭にない')
  return spawnSync(shell, ['-c', script], { cwd: ctx.dir, encoding: 'utf8', env: ctx.env(env) })
}

const nums = (ctx, call, opts) => {
  const r = bash(ctx, `source '${LIB}'; ${call}`, opts)
  return { r, out: r.stdout.trim() }
}
const LIST = `out=$(list_subs 101) || exit 7; printf '%s' "$out" | jq -c '[.[].number]'`

const cleanup = (ctx) => rmSync(ctx.dir, { recursive: true, force: true })

// ルート 100 → Phase 親 101・102 → 子 → sub-issue（子なし）の 4 階層
const TREE4 = () => ({
  100: [issue(101, 'feat: 基盤整備', 'open', ['phase:1']), issue(102, 'feat: 機能追加', 'open', ['phase:2'])],
  101: [111, 112, 113, 114, 115].map((n) => issue(n, `feat: 子${n}`)),
  102: [issue(121, 'feat: 画面')],
  111: [issue(1111, 'feat: sub-issue A'), issue(1112, 'feat: sub-issue B', 'closed')],
  1111: [], 1112: [], 112: [], 113: [], 114: [], 115: [], 121: [],
})

function createRoot(ctx, env = {}) {
  const r = spawnSync('bash', [join(SCRIPTS, 'create-root-body.sh'), '--root', '100', '--granularity', '2h'], {
    cwd: ctx.dir, encoding: 'utf8', env: ctx.env(env),
  })
  return { r, body: ctx.body(), edits: ctx.lines('calls.log') }
}

test('(T1) 4 階層・子 5 件のツリーを GraphQL 1 回・REST 0 回で読み、本文は REST だけの場合と一致する [create-root-body]', () => {
  const a = setup(TREE4())
  const b = setup(TREE4())
  try {
    const viaGql = createRoot(a)
    assert.equal(viaGql.r.status, 0, viaGql.r.stderr)
    assert.equal(a.gql().length, 1)
    assert.equal(a.rest().length, 0)
    const viaRest = createRoot(b, { GQL_MODE: 'exit1' })
    assert.equal(viaRest.r.status, 0, viaRest.r.stderr)
    assert.ok(b.rest().length >= 5)
    assert.equal(viaGql.body, viaRest.body)
    assert.match(viaGql.body, /\| Phase 1 \| #101 feat: 基盤整備 \| 5 \| 6 \|/)
    assert.equal(viaGql.edits.length, 1)
  } finally { cleanup(a); cleanup(b) }
})

test('(T1b) 同じツリーを merge-root-body.sh で読んでも GraphQL 1 回・REST 0 回（sub_issues 以外の gh は除く）で本文が一致する', () => {
  const rootBody = '<!-- granularity: 2h -->\n## Phase 別表\n\n| Phase | 親 | 直下 | 総数 |\n|---|---|---|---|\n| Phase 2 | #102 後続 | 1 | 1 |\n'
  const args = ['--root', '100', '--granularity', '2h', '--phase', '1', '--phase-number', '101']
  const run = (ctx, env = {}) => {
    writeFileSync(join(ctx.fx, 'root_body.md'), rootBody)
    const r = spawnSync('bash', [join(SCRIPTS, 'merge-root-body.sh'), ...args], { cwd: ctx.dir, encoding: 'utf8', env: ctx.env(env) })
    return { r, body: ctx.body() }
  }
  const a = setup(TREE4())
  const b = setup(TREE4())
  try {
    const viaGql = run(a)
    assert.equal(viaGql.r.status, 0, viaGql.r.stderr)
    assert.equal(a.gql().length, 1)
    assert.equal(a.rest().length, 0)
    const viaRest = run(b, { GQL_MODE: 'exit1' })
    assert.equal(viaRest.r.status, 0, viaRest.r.stderr)
    assert.ok(b.rest().length >= 5)
    assert.equal(viaGql.body, viaRest.body)
  } finally { cleanup(a); cleanup(b) }
})

for (const shell of ['bash', '/bin/bash']) {
  test(`(T2) 100 件超の子をカーソルで全件・同じ順序で返す。REST は 0 回 [${shell}]`, () => {
    const kids = Array.from({ length: 150 }, (_, i) => issue(1000 + i, `feat: 子${i}`))
    const tree = { 101: kids }
    for (const k of kids) tree[k.number] = []
    const ctx = setup(tree)
    try {
      const { r, out } = nums(ctx, `tree_prefetch 101; ${LIST}`, { shell })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(JSON.parse(out), kids.map((k) => k.number))
      assert.equal(ctx.rest().length, 0)
      assert.deepEqual(ctx.gql().map((c) => c.after), [null, ...Array.from({ length: 14 }, (_, i) => `c${(i + 1) * 10}`)])
    } finally { cleanup(ctx) }
  })
}

test('(T2b) 呼び出しが 20 回の上限に達したら、途切れた起点は記録せず REST で全件読む', () => {
  const kids = Array.from({ length: 250 }, (_, i) => issue(1000 + i, `feat: 子${i}`))
  const ctx = setup({ 101: kids })
  try {
    const { r, out } = nums(ctx, `tree_prefetch 101; ${LIST}`)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(out), kids.map((k) => k.number))
    assert.equal(ctx.gql().length, 20)
    assert.equal(ctx.rest().length, 3)
  } finally { cleanup(ctx) }
})

const FOREIGN = 'https://api.github.com/repos/x/y'
const OWN = { repository_url: 'https://api.github.com/repos/o/r' }
const treeForeign = () => ({
  101: [issue(111, 'feat: 自分', 'open', [], OWN), issue(112, 'feat: 別リポジトリ', 'open', [], { repository_url: FOREIGN }), issue(113, 'feat: 自分 2', 'open', [], OWN)],
  111: [], 113: [],
  112: [issue(1121, 'feat: 対象リポジトリの同じ番号の子', 'open', [], OWN)],
  1121: [],
})

test('(T3) --repo 経路は別リポジトリの要素を除き、その同じ番号の子を対象リポジトリの子として記録しない', () => {
  const a = setup(treeForeign())
  const b = setup(treeForeign())
  try {
    const call = `tree_prefetch 101 github.com o/r; ${LIST.replace('list_subs 101', 'list_subs 101 github.com o/r')}; out=$(list_subs 112 github.com o/r) || echo "112=fail"`
    const viaGql = nums(a, call)
    assert.equal(viaGql.r.status, 0, viaGql.r.stderr)
    assert.equal(viaGql.out.split('\n')[0], '[111,113]')
    const gql = a.gql()
    assert.equal(gql.length, 1)
    assert.equal(gql[0].host, 'github.com')
    assert.equal(gql[0].owner, 'o')
    assert.equal(gql[0].name, 'r')
    // 112 はキャッシュに無いので REST で読む（別リポジトリの 1121 を持ち込まない）
    assert.ok(a.rest().some((p) => p.includes('/issues/112/sub_issues')))
    const viaRest = nums(b, call.replace('tree_prefetch 101 github.com o/r', 'true'))
    assert.equal(viaGql.out, viaRest.out)
  } finally { cleanup(a); cleanup(b) }
})

test('(T3b) --repo なしの経路は全要素を返すが、別リポジトリの要素の下は記録しない', () => {
  const ctx = setup(treeForeign())
  try {
    const { r, out } = nums(ctx, `tree_prefetch 101; ${LIST}; printf '%s' "$TREE_LIB_CACHE" | jq -c 'keys'`)
    assert.equal(r.status, 0, r.stderr)
    const [list, keys] = out.split('\n')
    assert.equal(list, '[111,112,113]')
    assert.ok(!JSON.parse(keys).includes('112'))
  } finally { cleanup(ctx) }
})

test('(T3c) 先読みしたスコープと違う呼び方の list_subs はキャッシュを使わず REST で読む', () => {
  const ctx = setup(treeForeign())
  try {
    const { r } = nums(ctx, `tree_prefetch 101; out=$(list_subs 101 github.com o/r) || exit 7`)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(ctx.rest().length >= 1)
  } finally { cleanup(ctx) }
})

const FAIL_MODES = ['exit1', 'errors', 'errors-with-data', 'nullissue-ok', 'nullnodes', 'badjson', 'labelsmore', 'nostatereason', 'badstatereason']

for (const mode of FAIL_MODES) {
  test(`(T4) GraphQL が ${mode} なら警告を出して REST で読み、結果は同じ`, () => {
    const ctx = setup({ 101: [issue(111, 'feat: a'), issue(112, 'feat: b')], 111: [], 112: [] })
    try {
      const { r, out } = nums(ctx, `tree_prefetch 101; echo "scope=[$TREE_LIB_CACHE_SCOPE]" >&2; ${LIST}`, { env: { GQL_MODE: mode } })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(out, '[111,112]')
      assert.match(r.stderr, /tree_prefetch: .*REST で読みます/)
      assert.match(r.stderr, /scope=\[\]/)
      assert.ok(ctx.rest().length >= 1)
    } finally { cleanup(ctx) }
  })
}

test('(T4b) 同じカーソルを繰り返す応答は無限に読まず REST へ戻る', () => {
  const kids = Array.from({ length: 30 }, (_, i) => issue(1000 + i, `feat: ${i}`))
  const ctx = setup({ 101: kids })
  try {
    const { r, out } = nums(ctx, `tree_prefetch 101; ${LIST}`, { env: { GQL_MODE: 'samecursor' } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(out).length, 30)
    assert.ok(ctx.gql().length <= 3)
    assert.match(r.stderr, /REST で読みます/)
  } finally { cleanup(ctx) }
})

test('(T4b2) hasNextPage=true で endCursor が null の応答は部分ページを確定せず REST へ戻る', () => {
  const kids = Array.from({ length: 30 }, (_, i) => issue(1000 + i, `feat: ${i}`))
  const ctx = setup({ 101: kids })
  try {
    const { r, out } = nums(ctx, `tree_prefetch 101; ${LIST}`, { env: { GQL_MODE: 'nullcursor' } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(out).length, 30)
    assert.ok(ctx.rest().length >= 1)
    assert.match(r.stderr, /REST で読みます/)
  } finally { cleanup(ctx) }
})

test('(T4c) GraphQL も REST も読めない起点は、先読みが止まらず、list_subs が非ゼロで失敗する', () => {
  const ctx = setup({})
  try {
    const { r } = nums(ctx, `tree_prefetch 101; echo "pre=$?" >&2; list_subs 101 >/dev/null; echo "ls=$?"`)
    assert.match(r.stderr, /pre=0/)
    assert.equal(r.stdout.trim(), 'ls=1')
  } finally { cleanup(ctx) }
})

test('(T4d) 不正な引数（番号・ホスト・owner/repo）の先読みは gh を呼ばずに何もしない', () => {
  const ctx = setup(TREE4())
  try {
    const { r } = nums(ctx, `tree_prefetch 'x;y'; tree_prefetch 0; tree_prefetch 101 'bad host' o/r; tree_prefetch 101 github.com 'o r'; echo "rc=$?"`)
    assert.equal(r.stdout.trim(), 'rc=0')
    assert.equal(ctx.gql().length, 0)
  } finally { cleanup(ctx) }
})

for (const shell of ['bash', '/bin/bash']) {
  test(`(T5) 4 階層より深いツリーの open 件数を数え漏らさない。追加の取得で REST 0 回 [${shell}]`, () => {
    const tree = { 100: [issue(201, 'feat: 1')], 201: [issue(202, 'feat: 2')], 202: [issue(203, 'feat: 3')],
      203: [issue(204, 'feat: 4')], 204: [issue(205, 'feat: 5', 'closed')], 205: [issue(206, 'feat: 6')], 206: [] }
    const a = setup(tree)
    const b = setup(tree)
    try {
      const viaGql = nums(a, 'tree_prefetch 100; count_open_desc 100', { shell })
      const viaRest = nums(b, 'count_open_desc 100', { shell })
      assert.equal(viaGql.r.status, 0, viaGql.r.stderr)
      assert.equal(viaRest.out, '5')
      assert.equal(viaGql.out, viaRest.out)
      assert.equal(a.rest().length, 0)
      assert.ok(a.gql().length >= 2)
    } finally { cleanup(a); cleanup(b) }
  })
}

test('(T6) 環境から持ち込んだ TREE_LIB_CACHE・TREE_LIB_CACHE_SCOPE は使わない', () => {
  const ctx = setup({ 101: [issue(111, 'feat: 本物')], 111: [] })
  try {
    const fake = JSON.stringify({ 101: [{ number: 9, state: 'open', title: 'fake', labels: [] }] })
    const { r, out } = nums(ctx, LIST, { env: { TREE_LIB_CACHE: fake, TREE_LIB_CACHE_SCOPE: 'L' } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(out, '[111]')
  } finally { cleanup(ctx) }
})

test('(T7) 非信頼の題名は GraphQL 経路でも REST 経路と同じ文字参照になり、評価されない', () => {
  const title = 'a|b <x> & `touch PWNED` $(touch PWNED2) \\ end'
  const tree = TREE4()
  tree[101][0] = issue(111, title)
  const a = setup(tree)
  const b = setup(JSON.parse(JSON.stringify(tree)))
  try {
    const viaGql = createRoot(a)
    const viaRest = createRoot(b, { GQL_MODE: 'exit1' })
    assert.equal(viaGql.r.status, 0, viaGql.r.stderr)
    assert.equal(a.gql().length, 1)
    assert.equal(viaGql.body, viaRest.body)
    assert.match(viaGql.body, /a&#124;b &lt;x&gt; &amp; &#96;touch PWNED&#96; \$\(touch PWNED2\) &#92; end/)
    assert.ok(!existsSync(join(a.dir, 'PWNED')) && !existsSync(join(a.dir, 'PWNED2')))
  } finally { cleanup(a); cleanup(b) }
})

test('(T8) source しただけでは gh を呼ばずキャッシュは空。書き込み経路（create-phase-issues.sh）は先読みしない', () => {
  const ctx = setup(TREE4())
  try {
    const { r, out } = nums(ctx, `printf '%s|%s' "$TREE_LIB_CACHE" "$TREE_LIB_CACHE_SCOPE"`)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(out, '{}|')
    assert.equal(ctx.gql().length + ctx.rest().length, 0)
  } finally { cleanup(ctx) }
  assert.ok(!readFileSync(join(SCRIPTS, 'create-phase-issues.sh'), 'utf8').includes('tree_prefetch'), 'create-phase-issues.sh は tree_prefetch を呼ばない')
  // 読み取り専用の human-blockers.sh・list-decision-issues.sh は、list_subs の前に親シェルで 1 回だけ先読みする
  for (const f of ['human-blockers.sh', 'list-decision-issues.sh']) {
    const calls = readFileSync(join(SCRIPTS, f), 'utf8').split('\n').filter((l) => /^tree_prefetch /.test(l))
    assert.deepEqual(calls, ['tree_prefetch "${ROOT_NUMBER}" "${HOST}" "${SLUG}"'], `${f} の tree_prefetch の呼び出し`)
  }
})

test('(T9) stateReason は小文字の state_reason として list_subs の要素に入る（--rejected の入力）。欄が無い・型が違う応答は REST へ戻る', () => {
  const tree = { 101: [{ ...issue(111, 'feat: a', 'closed'), state_reason: 'not_planned' }, { ...issue(112, 'feat: b', 'closed'), state_reason: 'duplicate' }, issue(113, 'feat: c')], 111: [], 112: [], 113: [] }
  const ctx = setup(tree)
  try {
    const { r, out } = nums(ctx, `tree_prefetch 101; out=$(list_subs 101) || exit 7; printf '%s' "$out" | jq -c '[.[] | .state_reason]'`)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(out, '["not_planned","duplicate",null]')
    assert.equal(ctx.rest().length, 0)
  } finally { cleanup(ctx) }
})
