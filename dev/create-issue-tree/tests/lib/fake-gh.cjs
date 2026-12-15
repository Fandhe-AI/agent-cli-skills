// fake-gh.cjs — create-phase-issues.test.mjs と human-blockers.test.mjs が PATH の先頭に置く偽 gh（実物の gh・認証・ネットワークには届かない）。
//
// 状態は FAKE_DB（JSON）に持ち、呼び出しは分岐の前に 1 件ずつ FAKE_LOG（JSON Lines）へ記録する。
// 「gh を 1 回も呼ばない」はこのログが空であることで判定する。未知の呼び出しは非ゼロで終える。
//
// 対象リポジトリは db.repo（{host, slug}。既定は github.com の o/r）。gh repo view 以外の呼び出しは、
// リポジトリを明示していなければ失敗させる（api は --hostname <host> と repos/<slug>/…、label・issue は
// --repo <host>/<slug>）。カレントディレクトリや GH_REPO による解決（{owner}/{repo}・--repo なし）には頼らせない。
//
// 扱う呼び出し（create-phase-issues.sh と human-blockers.sh が使う形だけ）:
//   gh repo view --json nameWithOwner,url              db.repo から {nameWithOwner, url} を返す（db.repoView があればそれを返す）
//   gh label create <name> --color <c> --repo <r>      既存なら "already exists" で exit 1（実物と同じ）
//   gh api --hostname <h> repos/<slug>/labels/<enc>    ラベルの実在確認
//   gh api --hostname <h> repos/<slug>/issues/<n>/sub_issues?per_page=100&page=<p>   GET（100 件ずつ）
//   （REST の POST repos/<slug>/issues/<n>/sub_issues は使わせない。紐付けは GraphQL の addSubIssue）
//   gh api --hostname <h> repos/<slug>/issues/<n>      issue（id = 番号 + 1000000）
//   gh api … --jq <式>                                 応答を PATH の jq（-c -r）に通して出す。実物の gh は内蔵の gojq を使うので、
//                                                      正規表現の方言の差までは再現しない（jq が失敗すれば gh と同じく非ゼロで終える）
//   gh api --hostname <h> repos/<slug>/milestones?state=open&per_page=100&page=<p>   open な milestone（db.milestones）
//   gh api --hostname <h> graphql -f query=<ID の query> -f login=… -f name=… -f phase=… -f human=…   リポジトリと 2 ラベルの node id
//                                                      （db.idRaw があればその応答を返す）。ラベルは大小を区別せず引き、無ければ null
//   gh api --hostname <h> graphql --method POST --input <file>   alias（i<n>）を並べた createIssue の mutation。query が雛形と
//                                                      一致し二重引用符を含まないこと、repositoryId・labelIds・milestoneId の実在を検証する。
//                                                      db.graphql に {query, count} を記録する。REST の gh issue create は使わせない（失敗する）
//   gh api --hostname <h> graphql --method POST --input <file>   照合の走査: 固定の雛形（SCAN_QUERY）と完全一致を要求し、PR を除く
//                                                      issue を番号の降順に 50 件ずつ（カーソルは C<開始位置>）返す。db.scans に after を記録する
//   gh api -i …（作成の mutation だけ）                  応答の前に状態行・ヘッダ・空行を付ける（実物の gh api -i の出力の形を想定。実物は未検証）
//   ID の query は latest（PR を除く最新の issue 番号。照合の floor）も返す
//   gh api --hostname <h> graphql --method POST --input <file>   （query が "query(" で始まるもの）番号 → node id（I_<番号>）と
//                                                      親の sub-issues の読み取り。kN:issue(number:$nN) を並べた固定の雛形と完全一致し、
//                                                      二重引用符を含まないこと。subIssues は先頭 100 件（超えれば hasNextPage: true）
//   gh api --hostname <h> graphql --method POST --input <file>   （query が "mutation($l" で始まるもの）addSubIssue を alias（l<n>）で並べた
//                                                      mutation。雛形と完全一致を要求し、alias を要求の順に 1 件ずつ処理する（失敗した
//                                                      alias の後ろも続ける）。db.linkGql に送った組 [{parent, child}] をリクエストごとに記録する
//   gh api --hostname <h> graphql -f query=<検証フェンスの query> -f login=… -f name=… -F root=… -F phase=…   ルートと Phase 親の subIssues の一括読み取り
//                                                      （query は r:issue(number:$root) を含み、題名・本文を含まず二重引用符も無いこと）。subIssues は
//                                                      先頭 100 件・labels は先頭 20 件で、超えれば hasNextPage: true。db.count.verifyGql に回数を数える
//   gh api --hostname <h> graphql -f query=<tree_prefetch の query（subIssues(first:$f1 を含む）> -f owner=… -f name=… -F n=… -F f1〜f3=… [-f after=c<k>]
//                                                      起点 n の下を 3 段の入れ子の subIssues（state は大文字・stateReason・repository・labels・最下段は subIssuesSummary）で返す。
//                                                      db.count.prefetchGql に回数を数える。REST の注入が範囲内に効くときは errors つきで exit 1（REST へ戻らせる）
//   gh api --hostname <h> graphql -f query=<issueOrPullRequest の alias を並べた雛形> -f owner=… -f name=… -F n<k>=… --jq <式>
//                                                      human-blockers.sh の本文のバッチ。雛形と完全一致を要求し、--jq は PATH の jq で評価する。db.count.bodyGql・db.bodyBatches に記録する
//   gh issue edit <n> --milestone <m> --repo <r>
//
// 環境の記録: FAKE_ENV_LOG があれば、GH_FORCE_TTY・CLICOLOR_FORCE・GH_DEBUG・DEBUG・NO_COLOR の値を呼び出しごとに JSON Lines で
// 書く（human-blockers.sh がこれらを gh へ渡さないことの確認用）。
//
// 失敗の注入（db.fail。数は呼び出しの通し番号で 1 始まり）:
//   create: [k]          k 件目の作成（通し番号。バッチの alias 単位）を作らずに errors にする。後ろの alias は続けて処理する
//   createFrom: k        k 件目以降の作成をすべて errors にする（k 件目の手前までが記録された状態を作る。バッチをまたいでも効く）
//   createNoUrl: [k]     k 件目の作成は作るが issue: null を返す
//   createNullNoCreate: [k]  k 件目の作成は作らずに、alias を null・errors なしで返す（部分的なタイムアウトの形）
//   graphqlLost: [r]     r 回目の作成リクエストは全件を作ったうえで、何も出さずに exit 1（応答の喪失）
//   graphqlLostAfter: {r, k}   r 回目の作成リクエストは先頭 k 件だけ作ったうえで、何も出さずに exit 1
//   badGatewayAfter: {r, k}    r 回目の作成リクエストは先頭 k 件だけ作ったうえで、JSON の本文つきの 502 を返す（data なし）
//   rateLimit: [{r, status, retryAfter?, remaining?, resetIn?, createFirst?}]   r 回目の作成リクエストは先頭 createFirst 件
//                        （既定 0）だけ作ったうえで、403・429 とヘッダ（retry-after・x-ratelimit-remaining・x-ratelimit-reset）で返す
//   rateLimitAlias: {r, from}  r 回目の作成リクエストは alias from 以降を作らず、type: RATE_LIMITED の errors にする
//   reconcileFail: true  照合の走査（issues の一覧）を失敗させる。db.reconcileRaw があればその応答を返す
//   idQuery: true        ID の query を失敗させる
//   link: [k]            k 件目の紐付け（通し番号。alias 単位）を紐付けずに errors にする。後ろの alias は続けて処理する
//   linkAfterSave: [k]   k 件目の紐付けは紐付けたうえで errors にする（保存後に応答が途切れた場合）
//   linkLost: [r]        r 回目の紐付けリクエストは全件を処理したうえで、何も出さずに exit 1（応答の喪失）
//   lookupFail: true     node id・sub-issues の読み取りを失敗させる
//   prefetch: 'exit' | 'errors' | 'shape'   先読みの query を、非ゼロ終了・errors つきの応答・形の崩れた応答（repository が null）にする
//   bodyBatch: 'exit' | 'errors' | 'shape' | 'missingAlias' | 'extraAlias' | 'wrongNumber' | 'foreign'   本文のバッチの失敗の注入
//   verifyQuery: 'exit' | 'errors' | 'shape'   検証フェンスの一括読み取りを、非ゼロ終了・errors つきの応答・形の崩れた応答（r が null）にする
// db.lookupRaw = {"<n>": 値} は、番号 n の読み取りの応答の要素を値で置き換える（null・{number: 違う番号}・{repository: {nameWithOwner: 別}}・
// {id: 形の崩れた文字列} 等。オブジェクトは通常の応答に上書きで足す）。
//   labelCreate: [name]  そのラベルの作成を失敗させる（実在確認も 404 になる）
//   repoView: true       gh repo view を失敗させる
//   milestones: true     milestone の一覧の取得を失敗させる
//   issueGet: [n]        issues/<n> の GET を失敗させる
//   subsGet: [n]         issues/<n>/sub_issues の GET を失敗させる
// db.subsTrailing = {"<n>": 文字列} は、issues/<n>/sub_issues の応答の JSON 配列の後ろへその文字列を続ける（複数の JSON 値・壊れた JSON の再現用）。
//   issueWrongNumber: [n]  issues/<n> の応答の number を 1 ずらす（応答と依頼の食い違いの再現）
//   readonlyAfterCreate: {k, path}   k 件目の作成の後に path（状態ファイル）を 0400 にする（追記の失敗の再現）
// issue に pr: true があれば、issues/<n> の応答に pull_request を付ける（実物は PR も issues API で返す）。
// issue の raw（{欄: 値}）は、issues/<n> と sub_issues の要素の応答でその欄を値のまま置き換え、rawOmit（[欄]）はその欄を
// 応答から消す（labels の null・false・欠落、body の欠落のように、実物から外れた形の応答の再現用。labels の値は
// {name} への変換をせずにそのまま出す）。
// issue の getRaw・getOmit は raw・rawOmit と同じ形で、issues/<n> の GET の応答にだけ効く（sub_issues の要素は変えない。
// 移管のリダイレクトで別リポジトリ・別番号の応答が返る場合など、個別の取得の経路だけの再現用）。
// issue の getRepeat（0 以上の整数）は、issues/<n> の GET の --jq の出力をその回数だけ繰り返す（0 なら空。応答が 1 件の
// オブジェクトでない場合の再現用。--jq の前の応答を変えると --jq 自身が先に失敗し、その後段の照合まで届かないため）。
// db.delayMs があれば gh repo view の応答前にその時間だけ待つ（並行実行のテスト用）。
// db.createDelay = {k, ms, when: 'before' | 'after'} があれば、k 件目の作成で、作る前（before）か、作って保存した
// 後・URL を出す前（after）にその時間だけ待つ（作成の最中にシグナルを送るテスト用）。
//
// 実物に合わせる点:
//   - issue と sub_issues の要素は本文（body。無ければ空文字）を持つ
//   - issue と sub_issues の要素は repository_url（github.com は https://api.github.com/repos/<slug>、GHES は
//     https://<host>/api/v3/repos/<slug>）を持つ。db.foreignSubs[<n>] = [{number, title, state, labels, slug}] は、
//     その issue の sub_issues の先頭に別リポジトリ（同じホストの slug）の要素として返す。要素に repository_url を
//     書けばその値（null を含む）を、noRepositoryUrl: true なら repository_url の無い要素を返す（リポジトリを識別できない
//     応答の再現用）。tail: true の要素は先頭ではなく末尾に置く（2 ページ目に出す用）
//   - issue create の --label は既存ラベルの名前（大小は既存のまま）で付く
//   - issue create・edit の --milestone は db.milestones の open なものだけ受け付ける（[{title, state}]）
'use strict'
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
// パイプへの write は非同期で、process.exit が未送出の分を捨てて出力が途中で切れる（Linux の 8192 B 級のパイプ）。同期書き込みにする
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true)

const dbPath = process.env.FAKE_DB
const logPath = process.env.FAKE_LOG
const argv = process.argv.slice(2)
fs.appendFileSync(logPath, JSON.stringify(argv) + '\n')
// FAKE_ENV_LOG があれば、gh の出力の形を変える環境変数の値（無ければ null）を呼び出しごとに 1 行で記録する（FAKE_LOG の形は変えない）
if (process.env.FAKE_ENV_LOG) {
  const keys = ['GH_FORCE_TTY', 'CLICOLOR_FORCE', 'GH_DEBUG', 'DEBUG', 'NO_COLOR']
  fs.appendFileSync(process.env.FAKE_ENV_LOG, JSON.stringify(Object.fromEntries(keys.map((k) => [k, process.env[k] ?? null]))) + '\n')
}

const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
db.fail = db.fail || {}
db.count = db.count || { create: 0, link: 0 }
db.linkGql = db.linkGql || []
const repo = db.repo || { host: 'github.com', slug: 'o/r' }
const save = () => fs.writeFileSync(dbPath, JSON.stringify(db))
const apiBase = repo.host === 'github.com' ? 'https://api.github.com' : `https://${repo.host}/api/v3`
const repoUrl = (slug) => `${apiBase}/repos/${slug}`
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const openMilestone = (t) => (db.milestones || []).some((m) => m.title === t && m.state === 'open')
const fail = (msg, code = 1) => {
  save()
  process.stderr.write(`fake-gh: ${msg}\n`)
  process.exit(code)
}
const has = (list, v) => Array.isArray(list) && list.includes(v)
const view = (n) => {
  const i = db.issues[String(n)]
  const v = { number: i.number, id: i.number + 1000000, title: i.title, state: i.state, labels: (i.labels || []).map((name) => ({ name })), milestone: i.milestone ? { title: i.milestone } : null, body: i.body ?? '', repository_url: repoUrl(repo.slug), state_reason: i.stateReason ?? null }
  if (i.pr) v.pull_request = { url: `https://api.${repo.host}/repos/${repo.slug}/pulls/${i.number}` }
  Object.assign(v, i.raw || {})
  for (const k of i.rawOmit || []) delete v[k]
  return v
}

function opt(args, name) {
  const out = []
  for (let i = 0; i < args.length; i++) if (args[i] === name) out.push(args[++i])
  return out
}

// label・issue の書き込みは --repo <host>/<slug> を 1 つだけ要求する
function requireRepoFlag(args) {
  const r = opt(args, '--repo')
  if (r.length !== 1 || r[0] !== `${repo.host}/${repo.slug}`) fail(`--repo ${repo.host}/${repo.slug} が無い・違う: ${JSON.stringify(r)}`)
}

const openMilestones = () => (db.milestones || []).filter((m) => m.state === 'open')
const msId = (m) => `MI_${openMilestones().indexOf(m)}`
const labelId = (i) => `LA_${i}`
const repoId = () => `R_${repo.slug.replace(/[^A-Za-z0-9_]/g, '_')}`


const nodeId = (n) => `I_${n}`
const issueView = (n) => {
  const i = db.issues[String(n)]
  return i && !i.pr ? i : null
}

// 番号 → node id と親の sub-issues の読み取り。query は kN ごとの subIssues の有無だけが違う固定の雛形
function lookup(req) {
  if (req.query.includes('"')) fail('query に二重引用符を含む')
  if (Object.keys(req).sort().join() !== 'query,variables') fail('request のキーが query・variables 以外')
  if (db.fail.lookupFail) fail('HTTP 502: injected lookup failure')
  const vars = req.variables || {}
  if (`${vars.login}/${vars.name}` !== repo.slug) fail(`lookup の login/name が対象リポジトリと違う: ${vars.login}/${vars.name}`)
  const n = Object.keys(vars).filter((k) => /^n\d+$/.test(k)).length
  if (Object.keys(vars).length !== n + 2) fail('lookup の variables に余分なキー')
  const subsFlags = [...req.query.matchAll(/k(\d+):issue\(number:\$n\d+\)\{id number repository\{nameWithOwner\}( subIssues\(first:100\)\{pageInfo\{hasNextPage\} nodes\{number repository\{nameWithOwner\}\}\})?\}/g)].map((m) => !!m[2])
  const expected = `query($login:String!,$name:String!${[...Array(n).keys()].map((i) => `,$n${i}:Int!`).join('')}){repository(owner:$login,name:$name){nameWithOwner ${subsFlags.map((f, i) => `k${i}:issue(number:$n${i}){id number repository{nameWithOwner}${f ? ' subIssues(first:100){pageInfo{hasNextPage} nodes{number repository{nameWithOwner}}}' : ''}}`).join(' ')}}}`
  if (n === 0 || subsFlags.length !== n || req.query !== expected) fail(`lookup の query が雛形と違う: ${req.query}`)
  db.count.lookup = (db.count.lookup || 0) + 1
  db.lookups = db.lookups || []
  const repoObj = { nameWithOwner: repo.slug }
  const data = { nameWithOwner: repo.slug }
  const errors = []
  for (let i = 0; i < n; i++) {
    const num = vars[`n${i}`]
    const raw = (db.lookupRaw || {})[String(num)]
    const iss = issueView(num)
    if (raw === null || (!iss && raw === undefined)) { data[`k${i}`] = null; errors.push({ path: ['repository', `k${i}`], message: `Could not resolve to an Issue with the number of ${num}.` }); continue }
    const node = { id: nodeId(num), number: num, repository: repoObj }
    if (subsFlags[i]) {
      const foreign = (db.foreignSubs || {})[String(num)] || []
      const nodes = [
        ...foreign.filter((f) => !f.tail),
        ...(db.links[String(num)] || []).map((c) => ({ number: c, slug: repo.slug })),
        ...foreign.filter((f) => f.tail),
      ].map((x) => ({ number: x.number, repository: x.noRepositoryUrl ? null : { nameWithOwner: x.slug || repo.slug } }))
      node.subIssues = { pageInfo: { hasNextPage: nodes.length > 100 }, nodes: nodes.slice(0, 100) }
    }
    data[`k${i}`] = raw ? { ...node, ...raw } : node
    db.lookups.push(num)
  }
  save()
  if (errors.length > 0) {
    process.stdout.write(JSON.stringify({ data: { repository: data }, errors }))
    process.stderr.write(`gh: ${errors.map((e) => e.message).join('; ')}\n`)
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ data: { repository: data } }))
  process.exit(0)
}

// addSubIssue の mutation。alias を要求の順に 1 件ずつ処理し、失敗した alias の後ろも続ける
function addSubIssues(req) {
  if (req.query.includes('"')) fail('query に二重引用符を含む')
  if (Object.keys(req).sort().join() !== 'query,variables') fail('request のキーが query・variables 以外')
  const vars = req.variables || {}
  const n = Object.keys(vars).length
  const idx = [...Array(n).keys()]
  const expected = `mutation(${idx.map((i) => `$l${i}:AddSubIssueInput!`).join(',')}){${idx.map((i) => `l${i}:addSubIssue(input:$l${i}){issue{number} subIssue{number}}`).join(' ')}}`
  if (n === 0 || req.query !== expected) fail(`addSubIssue の query が雛形と違う: ${req.query}`)
  db.count.linkReq = (db.count.linkReq || 0) + 1
  const sent = []
  db.linkGql.push(sent)
  const data = {}
  const errors = []
  const num = (id) => { const m = /^I_(\d+)$/.exec(String(id)); return m ? Number(m[1]) : NaN }
  for (const i of idx) {
    const v = vars[`l${i}`]
    const alias = `l${i}`
    if (!v || Object.keys(v).sort().join() !== 'issueId,subIssueId') fail(`addSubIssue の input のキーが issueId・subIssueId 以外: ${JSON.stringify(v)}`)
    const parent = num(v.issueId)
    const child = num(v.subIssueId)
    if (!db.issues[String(parent)] || !db.issues[String(child)]) fail(`addSubIssue の node id が不明: ${v.issueId} ${v.subIssueId}`)
    sent.push({ parent, child })
    db.count.link++
    const k = db.count.link
    if (has(db.fail.link, k)) { data[alias] = null; errors.push({ path: [alias], message: `injected link failure #${k}` }); continue }
    const taken = Object.entries(db.links).find(([, kids]) => kids.includes(child))
    if (taken) { data[alias] = null; errors.push({ path: [alias], message: `issue #${child} already has a parent #${taken[0]}` }); continue }
    db.links[String(parent)] = [...(db.links[String(parent)] || []), child]
    db.ops.push({ op: 'link', parent, child })
    if (has(db.fail.linkAfterSave, k)) { data[alias] = null; errors.push({ path: [alias], message: `injected failure after save #${k}` }); continue }
    data[alias] = { issue: { number: parent }, subIssue: { number: child } }
  }
  if (has(db.fail.linkLost, db.count.linkReq)) fail('injected: response lost after linking', 1)
  save()
  if (errors.length > 0) {
    process.stdout.write(JSON.stringify({ data, errors }))
    process.stderr.write(`gh: ${errors.map((e) => e.message).join('; ')}\n`)
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ data }))
  process.exit(0)
}

// 応答の喪失の照合用の issues の走査。固定の雛形と完全一致を要求し、値は variables（login・name・after）だけ。
// 作成の新しい順（番号の降順）に 50 件ずつ返し、PR は含めない。カーソルは C<開始位置>
const SCAN_QUERY = 'query($login:String!,$name:String!,$after:String){repository(owner:$login,name:$name){nameWithOwner issues(first:50,after:$after,states:[OPEN,CLOSED],orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number title body}}}}'
function scan(req) {
  if (req.query !== SCAN_QUERY) fail(`scan の query が雛形と違う: ${req.query}`)
  if (Object.keys(req).sort().join() !== 'query,variables') fail('request のキーが query・variables 以外')
  const vars = req.variables || {}
  if (Object.keys(vars).some((k) => !['login', 'name', 'after'].includes(k))) fail(`scan の variables に余分なキー: ${Object.keys(vars)}`)
  if (`${vars.login}/${vars.name}` !== repo.slug) fail(`scan の login/name が対象リポジトリと違う: ${vars.login}/${vars.name}`)
  db.count.scan = (db.count.scan || 0) + 1
  db.scans = db.scans || []
  db.scans.push({ after: vars.after ?? null })
  save()
  if (db.fail.reconcileFail) fail('HTTP 502: injected scan failure')
  if (db.reconcileRaw !== undefined) { process.stdout.write(typeof db.reconcileRaw === 'string' ? db.reconcileRaw : JSON.stringify(db.reconcileRaw)); process.exit(0) }
  const all = Object.values(db.issues).filter((i) => !i.pr).sort((a, b) => b.number - a.number)
  const m = vars.after === undefined ? [null, '0'] : /^C(\d+)$/.exec(vars.after)
  if (!m) fail(`scan のカーソルが不正: ${vars.after}`)
  const off = Number(m[1])
  const page = all.slice(off, off + 50)
  const hasNextPage = off + 50 < all.length
  process.stdout.write(JSON.stringify({ data: { repository: { nameWithOwner: repo.slug, issues: { pageInfo: { hasNextPage, endCursor: hasNextPage ? `C${off + 50}` : null }, nodes: [...(db.scanNulls ? [null] : []), ...page.map((i) => ({ number: i.number, title: i.title, body: i.body ?? '' }))] } } } }))
  process.exit(0)
}

// 検証フェンスの一括読み取り: ルート（r）と Phase 親（p）の subIssues。値は -f login・name と -F root・phase だけ
function verifyRead(f) {
  const q = f.query || ''
  if (q.includes('"') || /title|body/.test(q)) fail(`検証の query に二重引用符・題名・本文がある: ${q}`)
  if (!q.includes('r:issue(number:$root)') || !q.includes('p:issue(number:$phase)')) fail(`検証の query が r・p を読んでいない: ${q}`)
  if (`${f.login}/${f.name}` !== repo.slug) fail(`検証の login/name が対象リポジトリと違う: ${f.login}/${f.name}`)
  if (!/^[1-9][0-9]*$/.test(f.root || '') || !/^[1-9][0-9]*$/.test(f.phase || '')) fail(`検証の root・phase が整数でない: ${f.root} ${f.phase}`)
  db.count.verifyGql = (db.count.verifyGql || 0) + 1
  save()
  if (db.fail.verifyQuery === 'exit') fail('HTTP 502: injected verify query failure')
  const conn = (nodes, cap) => ({ pageInfo: { hasNextPage: nodes.length > cap }, nodes: nodes.slice(0, cap) })
  const subsOf = (num, withSubs) => {
    const foreign = (db.foreignSubs || {})[String(num)] || []
    const items = [
      ...foreign.filter((x) => !x.tail),
      ...(db.links[String(num)] || []).map((c) => ({ number: c })),
      ...foreign.filter((x) => x.tail),
    ]
    return conn(items.map((x) => {
      const base = db.issues[String(x.number)]
      const labels = x.labels || (base ? base.labels : [])
      const n = { number: x.number, repository: { nameWithOwner: x.slug || repo.slug }, labels: conn(labels.map((name) => ({ name })), 20) }
      if (withSubs) n.subIssues = subsOf(x.number, false)
      return n
    }), 100)
  }
  const issueOf = (num, withSubs) => (db.issues[String(num)] ? { subIssues: subsOf(num, withSubs) } : null)
  const body = { data: { repository: { nameWithOwner: repo.slug, r: issueOf(f.root, false), p: issueOf(f.phase, true) } } }
  if (db.fail.verifyQuery === 'shape') body.data.repository.r = null
  if (db.fail.verifyQuery === 'errors') {
    process.stdout.write(JSON.stringify({ ...body, errors: [{ message: 'injected verify errors' }] }))
    process.stderr.write('gh: injected verify errors\n')
    process.exit(1)
  }
  process.stdout.write(JSON.stringify(body))
  process.exit(0)
}

// tree_prefetch の先読み: 起点 n の下を f1・f2・f3 の件数で 3 段の入れ子の subIssues に組み立てる（カーソルは c<開始位置>）。
// REST の注入（subsGet・subsTrailing・raw 系・別リポジトリの要素の repository_url の異常）が範囲内のノードに効くときは errors つきで
// exit 1 にして、呼び出し側を REST へ戻す（REST が同じ注入で同じ失敗を再現する）。db.fail.prefetch: 'exit' | 'errors' | 'shape'
function prefetchRead(f) {
  const q = f.query
  if (q.includes('"') || /body/.test(q)) fail(`先読みの query に二重引用符・本文がある: ${q}`)
  if (`${f.owner}/${f.name}` !== repo.slug) fail(`先読みの owner/name が対象リポジトリと違う: ${f.owner}/${f.name}`)
  for (const k of ['n', 'f1', 'f2', 'f3']) if (!/^[1-9][0-9]*$/.test(f[k] || '')) fail(`先読みの ${k} が正整数でない: ${f[k]}`)
  if (f.after !== undefined && !/^c[0-9]+$/.test(f.after)) fail(`先読みの after が不正: ${f.after}`)
  db.count.prefetchGql = (db.count.prefetchGql || 0) + 1
  save()
  const bad = (msg) => {
    process.stdout.write(JSON.stringify({ errors: [{ message: msg }] }))
    process.stderr.write(`gh: ${msg}\n`)
    process.exit(1)
  }
  if (db.fail.prefetch === 'exit') fail('HTTP 502: injected prefetch failure')
  if (db.fail.prefetch === 'errors') bad('injected prefetch errors')
  if (db.fail.prefetch === 'shape') { process.stdout.write(JSON.stringify({ data: { repository: null } })); process.exit(0) }
  const size = [Number(f.f1), Number(f.f2), Number(f.f3)]
  const kids = (num) => {
    const foreign = (db.foreignSubs || {})[String(num)] || []
    return [
      ...foreign.filter((x) => !x.tail).map((x) => ({ foreign: x })),
      ...(db.links[String(num)] || []).map((c) => ({ number: c })),
      ...foreign.filter((x) => x.tail).map((x) => ({ foreign: x })),
    ]
  }
  const elem = (x) => {
    if (x.foreign) {
      const fo = x.foreign
      if (fo.noRepositoryUrl || 'repository_url' in fo) bad('injected foreign repository_url anomaly')
      return { number: fo.number, state: String(fo.state).toUpperCase(), stateReason: fo.state_reason ? String(fo.state_reason).toUpperCase() : null, title: fo.title, databaseId: 9000000 + fo.number, repository: { nameWithOwner: fo.slug, url: `https://${repo.host}/${fo.slug}` }, labels: { pageInfo: { hasNextPage: false }, nodes: (fo.labels || []).map((name) => ({ name })) }, subIssues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
    }
    const i = db.issues[String(x.number)]
    if (!i) bad(`#${x.number} not found`)
    if ((i.raw && Object.keys(i.raw).length > 0) || (i.rawOmit && i.rawOmit.length > 0)) bad('injected raw anomaly')
    const v = view(x.number)
    return { number: v.number, state: String(v.state).toUpperCase(), stateReason: v.state_reason ? String(v.state_reason).toUpperCase() : null, title: v.title, databaseId: v.id, repository: { nameWithOwner: repo.slug, url: `https://${repo.host}/${repo.slug}` }, labels: { pageInfo: { hasNextPage: v.labels.length > 20 }, nodes: v.labels.slice(0, 20) } }
  }
  const conn = (num, depth, offset) => {
    if (has(db.fail.subsGet, num) || (db.subsTrailing || {})[String(num)] !== undefined) bad(`injected sub_issues failure #${num}`)
    const all = kids(num)
    const hasNext = offset + size[depth] < all.length
    const nodes = all.slice(offset, offset + size[depth]).map((x) => {
      const e = elem(x)
      if (x.foreign) return e
      if (depth < 2) e.subIssues = conn(x.number, depth + 1, 0)
      else e.subIssuesSummary = { total: kids(x.number).length }
      return e
    })
    return { pageInfo: { hasNextPage: hasNext, endCursor: hasNext ? `c${offset + size[depth]}` : null }, nodes }
  }
  const n = Number(f.n)
  if (!db.issues[String(n)]) bad('issue not found')
  const top = conn(n, 0, f.after === undefined ? 0 : Number(f.after.slice(1)))
  process.stdout.write(JSON.stringify({ data: { repository: { nameWithOwner: repo.slug, url: `https://${repo.host}/${repo.slug}`, issue: { subIssues: top } } } }))
  process.exit(0)
}

// human-blockers.sh の本文の一括取得: issueOrPullRequest の alias を並べた固定の雛形と完全一致を要求する。--jq は PATH の jq で評価する。
// REST の個別の注入（issueGet・getRaw・getOmit・getRepeat・issueWrongNumber・raw・rawOmit）が掛かった番号は alias を null にして
// errors つきで exit 1 にし、REST へ戻させる。db.fail.bodyBatch: 'exit' | 'errors' | 'shape' | 'missingAlias' | 'extraAlias' | 'wrongNumber' | 'foreign'
function bodyBatch(f, jqExpr) {
  const q = f.query
  if (q.includes('"')) fail(`本文のバッチの query に二重引用符がある: ${q}`)
  if (`${f.owner}/${f.name}` !== repo.slug) fail(`本文のバッチの owner/name が対象リポジトリと違う: ${f.owner}/${f.name}`)
  const ks = Object.keys(f).filter((k) => /^n\d+$/.test(k))
  const idx = [...Array(ks.length).keys()]
  if (ks.length === 0 || ks.length > 50 || Object.keys(f).length !== ks.length + 3) fail(`本文のバッチの変数が想定外: ${Object.keys(f)}`)
  for (const i of idx) if (!/^[1-9][0-9]*$/.test(f[`n${i}`] || '')) fail(`本文のバッチの n${i} が正整数でない: ${f[`n${i}`]}`)
  const expected = `query($owner:String!,$name:String!${idx.map((i) => `,$n${i}:Int!`).join('')}){repository(owner:$owner,name:$name){${idx.map((i) => ` i${i}:issueOrPullRequest(number:$n${i}){__typename ... on Issue{number body repository{nameWithOwner url}} ... on PullRequest{number body repository{nameWithOwner url}}}`).join('')}}}`
  if (q !== expected) fail(`本文のバッチの query が雛形と違う: ${q}`)
  if (jqExpr.length !== 1) fail('本文のバッチは --jq が 1 つ必要')
  db.count.bodyGql = (db.count.bodyGql || 0) + 1
  db.bodyBatches = db.bodyBatches || []
  db.bodyBatches.push(idx.map((i) => Number(f[`n${i}`])))
  save()
  if (db.fail.bodyBatch === 'exit') fail('HTTP 502: injected body batch failure')
  const data = {}
  const errors = []
  for (const i of idx) {
    const num = Number(f[`n${i}`])
    const iss = db.issues[String(num)]
    const injected = iss && (has(db.fail.issueGet, num) || has(db.fail.issueWrongNumber, num) || iss.getRaw || iss.getOmit || iss.getRepeat !== undefined || iss.raw || iss.rawOmit)
    if (!iss || injected) { data[`i${i}`] = null; errors.push({ path: ['repository', `i${i}`], message: `Could not resolve #${num}` }); continue }
    data[`i${i}`] = { __typename: iss.pr ? 'PullRequest' : 'Issue', number: num, body: iss.body ?? '', repository: { nameWithOwner: repo.slug, url: `https://${repo.host}/${repo.slug}` } }
  }
  if (db.fail.bodyBatch === 'wrongNumber') data.i0.number += 1
  if (db.fail.bodyBatch === 'foreign') data.i0.repository.nameWithOwner = 'other/elsewhere'
  if (db.fail.bodyBatch === 'missingAlias') delete data[`i${idx.length - 1}`]
  if (db.fail.bodyBatch === 'extraAlias') data.i99 = data.i0
  let body = { data: { repository: data } }
  if (db.fail.bodyBatch === 'shape') body = { data: { repository: null } }
  if (db.fail.bodyBatch === 'errors' || errors.length > 0) {
    process.stdout.write(JSON.stringify({ ...body, errors: errors.length > 0 ? errors : [{ message: 'injected body batch errors' }] }))
    process.stderr.write('gh: body batch errors\n')
    process.exit(1)
  }
  const r = spawnSync('jq', ['-c', '-r', jqExpr[0]], { input: JSON.stringify(body), encoding: 'utf8' })
  if (r.status !== 0) fail(`jq: ${r.stderr}`)
  process.stdout.write(r.stdout)
  process.exit(0)
}

// gh api graphql。ID の query（-f query=…）と、作成の mutation（--method POST --input <file>）だけを扱う
function graphql(rest, method) {
  const input = opt(rest, '--input')
  if (input.length === 0) {
    const f = Object.fromEntries([...opt(rest, '-f'), ...opt(rest, '-F')].map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]))
    if ((f.query || '').includes('subIssues(first:$f1')) return prefetchRead(f)
    if ((f.query || '').includes('issueOrPullRequest(number:')) return bodyBatch(f, opt(rest, '--jq'))
    if ((f.query || '').includes('r:issue(number:$root)')) return verifyRead(f)
    if (!/repository\(owner:\$login,name:\$name\)/.test(f.query || '')) fail(`unexpected graphql query: ${f.query}`)
    if (!(f.query || '').includes('latest:issues(first:5,states:[OPEN,CLOSED],')) fail(`latest の query が states に OPEN と CLOSED を含まない: ${f.query}`)
    if (db.fail.idQuery) fail('HTTP 502: injected id query failure')
    if (`${f.login}/${f.name}` !== repo.slug) fail(`graphql login/name が対象リポジトリと違う: ${f.login}/${f.name}`)
    if (db.idRaw !== undefined) { process.stdout.write(typeof db.idRaw === 'string' ? db.idRaw : JSON.stringify(db.idRaw)); process.exit(0) }
    const lab = (name) => {
      const i = db.labels.findIndex((l) => l.toLowerCase() === String(name).toLowerCase())
      return i < 0 ? null : { id: labelId(i), name: db.labels[i] }
    }
    const nums = Object.values(db.issues).filter((i) => !i.pr).map((i) => i.number)
    const latest = { nodes: nums.length > 0 ? [{ number: Math.max(...nums) }] : [] }
    process.stdout.write(JSON.stringify({ data: { repository: { id: repoId(), nameWithOwner: repo.slug, phase: lab(f.phase), human: lab(f.human), latest } } }))
    process.exit(0)
  }
  if (method !== 'POST' || input.length !== 1) fail('graphql の作成は --method POST --input <file> が 1 つ必要')
  const req = JSON.parse(fs.readFileSync(input[0], 'utf8'))
  if (req.query === SCAN_QUERY) return scan(req)
  if (typeof req.query === 'string' && req.query.startsWith('query(')) return lookup(req)
  if (typeof req.query === 'string' && req.query.startsWith('mutation($l')) return addSubIssues(req)
  const vars = req.variables || {}
  const n = Object.keys(vars).length
  const idx = [...Array(n).keys()]
  const expected = `mutation(${idx.map((i) => `$in${i}:CreateIssueInput!`).join(',')}){${idx.map((i) => `i${i}:createIssue(input:$in${i}){issue{number}}`).join(' ')}}`
  if (n === 0 || req.query !== expected || req.query.includes('"')) fail(`mutation の query が雛形と違う: ${req.query}`)
  if (Object.keys(req).sort().join() !== 'query,variables') fail('request のキーが query・variables 以外')
  for (const i of idx) if (!(`in${i}` in vars)) fail(`variables に in${i} が無い`)
  db.graphql = db.graphql || []
  db.graphql.push({ query: req.query, count: n })
  db.count.gql = (db.count.gql || 0) + 1
  const withHeaders = rest.includes('-i')
  const rl = [].concat(db.fail.rateLimit || []).find((x) => x.r === db.count.gql) || null
  const rlAlias = [].concat(db.fail.rateLimitAlias || []).find((x) => x.r === db.count.gql) || null
  const lostAfter = db.fail.graphqlLostAfter && db.fail.graphqlLostAfter.r === db.count.gql ? db.fail.graphqlLostAfter : null
  const bad = db.fail.badGatewayAfter && db.fail.badGatewayAfter.r === db.count.gql ? db.fail.badGatewayAfter : null
  let made = 0
  const data = {}
  const errors = []
  for (const i of idx) {
    const v = vars[`in${i}`]
    const alias = `i${i}`
    if (rl && made >= (rl.createFirst || 0)) break
    if (lostAfter && made >= lostAfter.k) break
    if (bad && made >= bad.k) break
    if (rlAlias && i >= rlAlias.from) { data[alias] = null; errors.push({ type: 'RATE_LIMITED', path: [alias], message: 'API rate limit exceeded (injected)' }); continue }
    made++
    db.count.create++
    const k = db.count.create
    if (has(db.fail.create, k) || (db.fail.createFrom !== undefined && k >= db.fail.createFrom)) { data[alias] = null; errors.push({ path: [alias], message: `injected create failure #${k}` }); continue }
    if (has(db.fail.createNullNoCreate, k)) { data[alias] = null; continue }
    if (v.repositoryId !== repoId()) fail(`repositoryId が違う: ${v.repositoryId}`)
    if (typeof v.title !== 'string' || typeof v.body !== 'string') fail('title・body が文字列でない')
    const allowed = ['repositoryId', 'title', 'body', 'labelIds', 'milestoneId']
    if (Object.keys(v).some((x) => !allowed.includes(x)) || Object.keys(v).includes('parentIssueId')) fail(`createIssue の input に未知のキー: ${Object.keys(v)}`)
    const labels = (v.labelIds || []).map((id) => {
      const li = db.labels.findIndex((_, j) => labelId(j) === id)
      if (li < 0) fail(`labelId が不明: ${id}`)
      return db.labels[li]
    })
    let milestone = null
    if (v.milestoneId !== undefined) {
      const m = openMilestones().find((x) => msId(x) === v.milestoneId)
      if (!m) fail(`milestoneId が open な milestone に無い: ${v.milestoneId}`)
      milestone = m.title
    }
    const delay = db.createDelay && db.createDelay.k === k ? db.createDelay : null
    if (delay && delay.when === 'before') sleep(delay.ms)
    const number = db.next++
    db.issues[String(number)] = { number, title: v.title, body: v.body, labels, milestone, state: 'open' }
    db.ops.push({ op: 'create', number, title: v.title })
    data[alias] = has(db.fail.createNoUrl, k) ? { issue: null } : { issue: { number } }
    save()
    if (delay && delay.when === 'after') sleep(delay.ms)
    const ro = db.fail.readonlyAfterCreate
    if (ro && ro.k === k) fs.chmodSync(ro.path, 0o400)
  }
  // 応答の喪失: 全件（graphqlLostAfter は先頭 k 件）を作ったうえで、何も出さずに失敗する
  if (has(db.fail.graphqlLost, db.count.gql) || lostAfter) fail('injected: response lost after creating', 1)
  save()
  // 先頭 k 件を作ったうえで、JSON のオブジェクトの本文つきの 502 を返す（data が無い失敗の応答）
  if (bad) {
    process.stdout.write(`HTTP/2.0 502 Bad Gateway\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({ message: 'Server Error' })}`)
    process.stderr.write('gh: Server Error (HTTP 502)\n')
    process.exit(1)
  }
  // 要求全体の rate limit: createFirst 件だけ作ったうえで、403・429 とヘッダを返す（gh api -i の出力の形）
  if (rl) {
    const hdr = [`HTTP/2.0 ${rl.status} ${rl.status === 429 ? 'Too Many Requests' : 'Forbidden'}`, 'Content-Type: application/json']
    if (rl.retryAfter !== undefined) hdr.push(`Retry-After: ${rl.retryAfter}`)
    if (rl.remaining !== undefined) hdr.push(`X-Ratelimit-Remaining: ${rl.remaining}`)
    if (rl.resetIn !== undefined) hdr.push(`X-Ratelimit-Reset: ${Math.floor(Date.now() / 1000) + rl.resetIn}`)
    process.stdout.write(`${hdr.join('\r\n')}\r\n\r\n${JSON.stringify({ message: 'You have exceeded a secondary rate limit. (injected)' })}`)
    process.stderr.write('gh: You have exceeded a secondary rate limit (HTTP 403)\n')
    process.exit(1)
  }
  const head = withHeaders ? 'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n' : ''
  if (errors.length > 0) {
    process.stdout.write(head + JSON.stringify({ data, errors }))
    process.stderr.write(`gh: ${errors.map((e) => e.message).join('; ')}\n`)
    process.exit(1)
  }
  process.stdout.write(head + JSON.stringify({ data }))
  process.exit(0)
}

if (argv[0] === 'repo' && argv[1] === 'view') {
  if (argv.includes('--repo') || argv.length !== 4 || argv[2] !== '--json' || argv[3] !== 'nameWithOwner,url') fail(`unexpected repo view: ${argv.join(' ')}`)
  if (db.delayMs) sleep(db.delayMs)
  if (db.fail.repoView) fail('HTTP 502: injected repo view failure')
  process.stdout.write(db.repoView ?? JSON.stringify({ nameWithOwner: repo.slug, url: `https://${repo.host}/${repo.slug}` }))
  process.exit(0)
}

if (argv[0] === 'label' && argv[1] === 'create') {
  requireRepoFlag(argv.slice(3))
  const name = argv[2]
  if (has(db.fail.labelCreate, name)) fail(`label create failed: ${name}`)
  if (db.labels.some((l) => l.toLowerCase() === name.toLowerCase())) fail(`label "${name}" already exists`)
  db.labels.push(name)
  save()
  process.exit(0)
}

if (argv[0] === 'api') {
  const rest = argv.slice(1)
  const method = (opt(rest, '--method')[0] || 'GET').toUpperCase()
  const host = opt(rest, '--hostname')
  if (host.length !== 1 || host[0] !== repo.host) fail(`--hostname ${repo.host} が無い・違う: ${JSON.stringify(host)}`)
  const path = rest.find((a, i) => !a.startsWith('-') && !['--method', '-F', '-f', '--input', '--hostname', '--jq'].includes(rest[i - 1]))
  const jqExpr = opt(rest, '--jq')
  // 応答を出す。--jq があれば PATH の jq に通す（jq の失敗は gh と同じく非ゼロ）
  const out = (text, repeat) => {
    if (jqExpr.length === 0) { process.stdout.write(text); process.exit(0) }
    const r = spawnSync('jq', ['-c', '-r', jqExpr[0]], { input: text, encoding: 'utf8' })
    if (r.status !== 0) fail(`jq: ${r.stderr}`)
    process.stdout.write(repeat === undefined ? r.stdout : r.stdout.repeat(repeat))
    process.exit(0)
  }
  if (path === 'graphql') graphql(rest, method)
  const prefix = `repos/${repo.slug}/`
  if (!path || !path.startsWith(prefix)) fail(`unexpected api path: ${path}`)
  const p = path.slice(prefix.length)
  let m
  if ((m = /^labels\/(.+)$/.exec(p)) && method === 'GET') {
    const name = decodeURIComponent(m[1])
    const hit = db.labels.find((l) => l.toLowerCase() === name.toLowerCase())
    if (!hit || has(db.fail.labelCreate, name)) fail('HTTP 404: Not Found')
    process.stdout.write(JSON.stringify({ name: hit }))
    process.exit(0)
  }
  if ((m = /^issues\/(\d+)\/sub_issues\?per_page=100&page=(\d+)$/.exec(p)) && method === 'GET') {
    const n = m[1]
    if (!db.issues[n]) fail('HTTP 404: Not Found')
    if (has(db.fail.subsGet, Number(n))) fail(`HTTP 502: injected sub_issues failure #${n}`)
    const page = Number(m[2])
    const foreignView = (f) => {
      const v = { number: f.number, id: 9000000 + f.number, title: f.title, state: f.state, labels: (f.labels || []).map((name) => ({ name })), milestone: null, body: f.body ?? '', repository_url: 'repository_url' in f ? f.repository_url : repoUrl(f.slug) }
      if (f.noRepositoryUrl) delete v.repository_url
      return v
    }
    const foreign = ((db.foreignSubs || {})[n] || [])
    const list = [
      ...foreign.filter((f) => !f.tail).map(foreignView),
      ...(db.links[n] || []).map(view),
      ...foreign.filter((f) => f.tail).map(foreignView),
    ].slice((page - 1) * 100, page * 100)
    // db.subsTrailing[<n>]: その issue の sub_issues の応答の JSON 配列の後ろに続ける文字列（1 ページに複数の JSON 値や
    // 壊れた JSON が来る場合の再現用）。page > 5 は無限ループの検出として exit 94 で断る
    const trailing = (db.subsTrailing || {})[n]
    if (trailing !== undefined) {
      if (page > 5) { process.stderr.write('fake-gh: sub_issues paged beyond 5 (loop)\n'); process.exit(94) }
      out(JSON.stringify(list) + '\n' + trailing)
    }
    out(JSON.stringify(list))
  }
  if (/^issues\/\d+\/sub_issues$/.test(p) && method === 'POST') fail('REST の sub_issues POST は使わない（GraphQL の addSubIssue を使う）')
  if ((m = /^milestones\?state=open&per_page=100&page=(\d+)$/.exec(p)) && method === 'GET') {
    if (db.fail.milestones) fail('HTTP 502: injected milestones failure')
    const page = Number(m[1])
    const list = openMilestones().slice((page - 1) * 100, page * 100)
    process.stdout.write(JSON.stringify(list.map((x, i) => ({ number: (page - 1) * 100 + i + 1, node_id: msId(x), title: x.title, state: x.state }))))
    process.exit(0)
  }
  if ((m = /^issues\/(\d+)$/.exec(p)) && method === 'GET') {
    if (!db.issues[m[1]]) fail('HTTP 404: Not Found')
    if (has(db.fail.issueGet, Number(m[1]))) fail(`HTTP 502: injected issue failure #${m[1]}`)
    const v = view(m[1])
    if (has(db.fail.issueWrongNumber, Number(m[1]))) v.number += 1
    const i = db.issues[m[1]]
    Object.assign(v, i.getRaw || {})
    for (const k of i.getOmit || []) delete v[k]
    out(JSON.stringify(v), i.getRepeat)
  }
  fail(`unexpected api call: ${method} ${p}`)
}

// issue の作成は GraphQL の createIssue だけ（REST の issue create へは切り替えない）
if (argv[0] === 'issue' && argv[1] === 'create') fail('REST の issue create は使わない（GraphQL の createIssue を使う）')

if (argv[0] === 'issue' && argv[1] === 'edit') {
  const n = argv[2]
  requireRepoFlag(argv.slice(3))
  const ms = opt(argv.slice(3), '--milestone')
  if (!db.issues[n] || ms.length !== 1) fail('unexpected issue edit')
  if (!openMilestone(ms[0])) fail(`could not add to milestone '${ms[0]}': not found`)
  db.issues[n].milestone = ms[0]
  db.ops.push({ op: 'edit', number: Number(n), milestone: ms[0] })
  save()
  process.exit(0)
}

fail(`unexpected call: ${argv.join(' ')}`)
