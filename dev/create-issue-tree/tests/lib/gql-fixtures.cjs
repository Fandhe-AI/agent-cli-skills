#!/usr/bin/env node
// gql-fixtures.cjs — 偽 gh の `api graphql`（tree-lib.sh の tree_prefetch の問い合わせ）に答える生成器。
//
// REST 用の fixture（FIXTURE_DIR の sub_<n>_<p>.json。要素は {number,title,state,labels:[{name}]}・任意で repository_url）を
// 連結し、変数 n・f1〜f3・after に従って入れ子の subIssues（state は大文字・repository・labels の connection・
// 最下段の subIssuesSummary）に組み立てる。カーソルは "c<offset>"。呼び出しは GQL_LOG へ 1 行（JSON）記録する。
//
// 環境変数:
//   GQL_DEFAULT_REPO  repository_url の無い要素の所属（既定 o/r）
//   GQL_MODE          失敗の注入。exit1 / errors / errors-with-data / nullissue / nullnodes / badjson / samecursor / nullcursor / labelsmore / nostatereason / badstatereason
//   GQL_MODE_N        GQL_MODE を効かせる起点の番号（省略時はすべての呼び出し）
// 起点の fixture（sub_<n>_1.json）が無いときは NOT_FOUND 相当の errors で exit 1（REST 経路で元の失敗を再現させるため）。
// 途中のノードの fixture が無いときは、そのノードの subIssues を null にする（読み切れないノードとして扱われる）。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
// パイプへの write は非同期で、process.exit が未送出の分を捨てて出力が途中で切れる（Linux の 8192 B 級のパイプ）。同期書き込みにする
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true)

const argv = process.argv.slice(2)
const flags = {}
let host = ''
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--hostname') host = argv[++i]
  else if (a === '-f' || a === '-F') {
    const kv = argv[++i]
    const eq = kv.indexOf('=')
    flags[kv.slice(0, eq)] = kv.slice(eq + 1)
  }
}
const n = Number(flags.n)
const f = [Number(flags.f1), Number(flags.f2), Number(flags.f3)]
const after = flags.after
const DEFAULT_REPO = process.env.GQL_DEFAULT_REPO || 'o/r'
const MODE = process.env.GQL_MODE && (!process.env.GQL_MODE_N || Number(process.env.GQL_MODE_N) === n) ? process.env.GQL_MODE : ''
const FX = process.env.FIXTURE_DIR

if (process.env.GQL_LOG) {
  fs.appendFileSync(process.env.GQL_LOG, JSON.stringify({ n, host, owner: flags.owner, name: flags.name, f, after: after ?? null }) + '\n')
}

function children(num) {
  const all = []
  for (let p = 1; ; p++) {
    const file = path.join(FX, `sub_${num}_${p}.json`)
    if (!fs.existsSync(file)) return p === 1 ? null : all
    all.push(...JSON.parse(fs.readFileSync(file, 'utf8')))
  }
}
function repoOf(e) {
  if (e.repository_url) return e.repository_url.split('/').slice(-2).join('/')
  return DEFAULT_REPO
}
function conn(num, size, depth, offset = 0) {
  const all = children(num)
  if (all === null) return null
  const slice = all.slice(offset, offset + size)
  const hasNext = offset + size < all.length
  const nodes = slice.map((e) => node(e, depth))
  const out = { pageInfo: { hasNextPage: hasNext, endCursor: hasNext ? `c${offset + size}` : null }, nodes }
  if (MODE === 'samecursor' && depth === 0) out.pageInfo = { hasNextPage: true, endCursor: 'cSAME' }
  if (MODE === 'nullcursor' && depth === 0) out.pageInfo = { hasNextPage: true, endCursor: null }
  return out
}
function node(e, depth) {
  const repo = repoOf(e)
  const o = {
    number: e.number,
    state: String(e.state).toUpperCase(),
    stateReason: e.state_reason ? String(e.state_reason).toUpperCase() : null,
    title: e.title,
    databaseId: e.number + 1000000,
    repository: { nameWithOwner: repo, url: `https://${host || 'github.com'}/${repo}` },
    labels: { pageInfo: { hasNextPage: MODE === 'labelsmore' && depth === 0 }, nodes: (e.labels || []).map((l) => ({ name: l.name })) },
  }
  if (MODE === 'nostatereason') delete o.stateReason
  if (MODE === 'badstatereason') o.stateReason = 7
  if (depth < 2) o.subIssues = conn(e.number, f[depth + 1], depth + 1)
  else {
    const c = children(e.number)
    o.subIssuesSummary = { total: c === null ? 0 : c.length }
  }
  return o
}

const offset = after ? Number(after.slice(1)) : 0
const top = conn(n, f[0], 0, offset)
const nameWithOwner = flags.owner && flags.owner !== '{owner}' ? `${flags.owner}/${flags.name}` : DEFAULT_REPO
const repository = { nameWithOwner, url: `https://${host || 'github.com'}/${nameWithOwner}`, issue: top === null ? null : { subIssues: top } }
const emit = (o) => process.stdout.write(JSON.stringify(o))

if (top === null || MODE === 'nullissue') {
  emit({ data: { repository: { ...repository, issue: null } }, errors: [{ type: 'NOT_FOUND', message: 'issue not found' }] })
  process.exit(1)
}
if (MODE === 'exit1') process.exit(1)
if (MODE === 'badjson') { process.stdout.write('{"data":'); process.exit(0) }
if (MODE === 'errors') { emit({ errors: [{ message: 'boom' }] }); process.exit(0) }
if (MODE === 'errors-with-data') { emit({ data: { repository }, errors: [{ message: 'partial' }] }); process.exit(0) }
if (MODE === 'nullissue-ok') { emit({ data: { repository: { ...repository, issue: null } } }); process.exit(0) }
if (MODE === 'nullnodes') repository.issue.subIssues.nodes.push(null)
emit({ data: { repository } })
