// gh-tree-stub.mjs — fetch-tree.sh を実 API なしで走らせるための偽 `gh`（Issue #668）。
// ファイル名が `*.test.mjs` に一致しないため node --test の glob には拾われない。
//
// 偽 `gh` は POSIX sh だけで書く。`gh api [--paginate] <パス>` の <パス>（クエリ文字列を除く）を英数字以外を `_` にした
// キーへ変換し、routes に登録した応答を返す。gh-observe-stub.mjs の「経路キー」方式とは違い、パスそのものが鍵なので、
// 任意の深さ・件数のツリーを組める。
//   応答の種類:
//     オブジェクト / 配列    JSON.stringify した 1 つの応答
//     { pages: [[...], ...] }  --paginate が返す『配列の連結』（ページごとに 1 つの JSON 配列を改行区切りで並べる）
//     { raw, exit }           そのままの標準出力と終了コード（HTTP エラーは本文を標準出力へ出して非 0 で終わる実 gh の挙動）
//   登録の無いパスは HTTP 404 相当（本文を標準出力へ出して exit 1）。
// `gh api graphql` は、登録済みの REST の経路（issues/<n> と issues/<n>/sub_issues）から GraphQL の応答を合成する（node のヘルパー gql.mjs）。
//   実 API と同じく、エイリアス pK の issue(number:N) ごとに subIssues を 100 件ずつのページで返し、登録の無い・失敗する経路の番号は errors 付き・終了コード 1 で本文を標準出力へ出す。
//   options.gql: 'off'（GraphQL を常に失敗させ REST の予備経路だけを通す）/ { raw, exit }（応答を丸ごと差し替える）/ { patch: '関数本体の JS' }（合成した応答 res を変更する。引数 (res, info)）
// 呼び出しの記録: callsPath の各行が 1 回分の argv（空白区切り）。callsTo(部分文字列) で数える。
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTmp } from './tmp-track.mjs'

const STUB_SH = `#!/bin/sh
# 生成スタブ（テスト専用）
dir=\${GH_TREE_STUB_DIR:?}
echo "$*" >> "$dir/calls.log"
[ "$1" = "auth" ] && [ "$2" = "status" ] && exit 0
[ "$1" = "api" ] || { echo "stub: api 以外は未対応" >&2; exit 64; }
if [ "$2" = "graphql" ]; then
  exec \$GH_TREE_STUB_NODE "$dir/gql.mjs" "$@"
fi
shift
path=""
for a in "$@"; do
  case "$a" in
    --*) ;;
    *) path=$a ;;
  esac
done
path=\${path%%\\?*}
key=$(printf '%s' "$path" | tr -c 'A-Za-z0-9' '_')
if [ -f "$dir/r/$key.out" ]; then
  cat "$dir/r/$key.out"
  rc=0
  [ -f "$dir/r/$key.rc" ] && rc=$(cat "$dir/r/$key.rc")
  exit "$rc"
fi
printf '%s' '{"message":"Not Found","status":"404"}'
exit 1
`


const GQL_MJS = `import { existsSync, readFileSync } from 'node:fs'
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true)
const dir = process.env.GH_TREE_STUB_DIR
const args = process.argv.slice(3)
const vars = {}
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-f' || args[i] === '-F') { const kv = args[++i]; const k = kv.indexOf('='); vars[kv.slice(0, k)] = kv.slice(k + 1) }
}
const fail = (res) => { process.stdout.write(JSON.stringify(res)); process.exit(1) }
const cfg = existsSync(dir + '/gql.json') ? JSON.parse(readFileSync(dir + '/gql.json', 'utf8')) : {}
if (cfg.mode === 'off') fail({ errors: [{ message: 'stub: graphql off' }] })
if (cfg.mode === 'raw') { process.stdout.write(cfg.raw); process.exit(cfg.exit ?? 0) }
const key = (p) => p.replace(/[^A-Za-z0-9]/g, '_')
const load = (path) => {
  const f = dir + '/r/' + key(path) + '.out'
  if (!existsSync(f) || existsSync(dir + '/r/' + key(path) + '.rc')) return null
  const txt = readFileSync(f, 'utf8')
  try { return JSON.parse(txt) } catch { /* 改行区切りのページ */ }
  try { return txt.split('\\n').filter((l) => l !== '').flatMap((l) => JSON.parse(l)) } catch { return null }
}
const base = 'repos/' + vars.owner + '/' + vars.name
const q = vars.query
const node = (it) => ({ number: it.number, state: typeof it.state === 'string' ? it.state.toUpperCase() : it.state, title: it.title, body: it.body, subIssuesSummary: it.sub_issues_summary === undefined ? undefined : { total: it.sub_issues_summary.total } })
const repository = {}
const errors = []
const info = { calls: [] }
for (const m of q.matchAll(/(p\\d+):issue\\(number:(\\d+)\\)\\{/g)) {
  const [, alias, num] = m
  const n = Number(num)
  const isRoot = q.includes('repository{nameWithOwner}')
  const self = isRoot ? load(base + '/issues/' + n) : { sub_issues_summary: { total: 1 } }
  const subs = load(base + '/issues/' + n + '/sub_issues')
  if (self === null || Array.isArray(self)) { repository[alias] = null; errors.push({ message: 'not found ' + n }); continue }
  const out = {}
  if (isRoot) {
    Object.assign(out, node(self))
    out.repository = { nameWithOwner: self.repository_url.split('/').slice(-2).join('/') }
  }
  if ((subs !== null && !Array.isArray(subs)) || (subs === null && self.sub_issues_summary && self.sub_issues_summary.total !== 0)) { repository[alias] = null; errors.push({ message: 'sub_issues ' + n }); continue }
  const all = Array.isArray(subs) ? subs : []
  let start = 0
  if (vars.c0 !== undefined) start = Number(vars.c0.replace(/^cur/, ''))
  const page = all.slice(start, start + 100)
  const next = start + 100
  out.subIssues = { pageInfo: { hasNextPage: next < all.length, endCursor: 'cur' + next }, nodes: page.map(node) }
  repository[alias] = out
}
const res = errors.length ? { data: { repository }, errors } : { data: { repository } }
if (cfg.mode === 'patch') {
  new Function('res', 'info', cfg.patch)(res, info)
}
process.stdout.write(JSON.stringify(res))
process.exit(errors.length ? 1 : (cfg.exit ?? 0))
`

const keyOf = (path) => path.replace(/[^A-Za-z0-9]/g, '_')

/** @param {Record<string, any>} routes パス（クエリ無し）→ 応答 */
export function makeGhTreeStub(routes, { gql = null } = {}) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-gh-tree-')))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  mkdirSync(join(dir, 'r'))
  writeFileSync(join(bin, 'gh'), STUB_SH)
  chmodSync(join(bin, 'gh'), 0o755)
  writeFileSync(join(dir, 'calls.log'), '')
  writeFileSync(join(dir, 'gql.mjs'), GQL_MJS)
  if (gql === 'off') writeFileSync(join(dir, 'gql.json'), JSON.stringify({ mode: 'off' }))
  else if (gql && 'raw' in gql) writeFileSync(join(dir, 'gql.json'), JSON.stringify({ mode: 'raw', raw: gql.raw, exit: gql.exit ?? 0 }))
  else if (gql && 'patch' in gql) writeFileSync(join(dir, 'gql.json'), JSON.stringify({ mode: 'patch', patch: gql.patch }))
  for (const [path, resp] of Object.entries(routes)) {
    let out
    let exit = 0
    if (resp && typeof resp === 'object' && 'raw' in resp) {
      out = resp.raw
      exit = resp.exit ?? 0
    } else if (resp && typeof resp === 'object' && Array.isArray(resp.pages)) {
      out = resp.pages.map((p) => JSON.stringify(p)).join('\n')
    } else {
      out = JSON.stringify(resp)
    }
    writeFileSync(join(dir, 'r', `${keyOf(path)}.out`), out)
    if (exit !== 0) writeFileSync(join(dir, 'r', `${keyOf(path)}.rc`), String(exit))
  }
  return {
    dir,
    bin,
    env: (base = process.env) => ({ ...base, PATH: `${bin}:${base.PATH}`, GH_TREE_STUB_DIR: dir, GH_TREE_STUB_NODE: process.execPath }),
    calls: () => readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter((l) => l !== ''),
    gqlCalls: () => readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('api graphql')),
    restCalls: () => readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('api graphql')),
    callsTo: (needle) => readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter((l) => l.includes(needle)).length,
  }
}

/** API の issue オブジェクト（テスト用の最小形）。body は本文（opt-in テスト宣言の抽出元。issues/<n> と sub_issues の応答に入る。既定は null = 本文なし）。
 *  repositoryUrl は実 API の repository_url（--repo を省いた取得でツリーのリポジトリを決める。Issue #808。既定は o/r） */
export function issue(number, { title = `issue ${number}`, state = 'open', total = 0, body = null, repositoryUrl = 'https://api.github.com/repos/o/r' } = {}) {
  return { number, title, state, body, repository_url: repositoryUrl, sub_issues_summary: { total, completed: 0, percent_completed: 0 } }
}
