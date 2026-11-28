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
//   gh api --hostname <h> --method POST repos/<slug>/issues/<n>/sub_issues -F sub_issue_id=<id>
//   gh api --hostname <h> repos/<slug>/issues/<n>      issue（id = 番号 + 1000000）
//   gh api … --jq <式>                                 応答を PATH の jq（-c -r）に通して出す。実物の gh は内蔵の gojq を使うので、
//                                                      正規表現の方言の差までは再現しない（jq が失敗すれば gh と同じく非ゼロで終える）
//   gh api --hostname <h> repos/<slug>/milestones?state=open&per_page=100&page=<p>   open な milestone（db.milestones）
//   gh issue create --repo <r> --title <t> --body-file <f> [--label <l>]... [--milestone <m>]
//   gh issue edit <n> --milestone <m> --repo <r>
//
// 環境の記録: FAKE_ENV_LOG があれば、GH_FORCE_TTY・CLICOLOR_FORCE・GH_DEBUG・DEBUG・NO_COLOR の値を呼び出しごとに JSON Lines で
// 書く（human-blockers.sh がこれらを gh へ渡さないことの確認用）。
//
// 失敗の注入（db.fail。数は呼び出しの通し番号で 1 始まり）:
//   create: [k]          k 回目の issue create を作らずに失敗させる
//   createNoUrl: [k]     k 回目の issue create は作るが URL を出さない
//   link: [k]            k 回目の POST を紐付けずに失敗させる
//   linkAfterSave: [k]   k 回目の POST は紐付けたうえで失敗を返す（保存後に応答が途切れた場合）
//   labelCreate: [name]  そのラベルの作成を失敗させる（実在確認も 404 になる）
//   repoView: true       gh repo view を失敗させる
//   milestones: true     milestone の一覧の取得を失敗させる
//   issueGet: [n]        issues/<n> の GET を失敗させる
//   subsGet: [n]         issues/<n>/sub_issues の GET を失敗させる
// db.subsTrailing = {"<n>": 文字列} は、issues/<n>/sub_issues の応答の JSON 配列の後ろへその文字列を続ける（複数の JSON 値・壊れた JSON の再現用）。
//   issueWrongNumber: [n]  issues/<n> の応答の number を 1 ずらす（応答と依頼の食い違いの再現）
//   readonlyAfterCreate: {k, path}   k 回目の issue create の成功後に path（状態ファイル）を 0400 にする（追記の失敗の再現）
// issue に pr: true があれば、issues/<n> の応答に pull_request を付ける（実物は PR も issues API で返す）。
// issue の raw（{欄: 値}）は、issues/<n> と sub_issues の要素の応答でその欄を値のまま置き換え、rawOmit（[欄]）はその欄を
// 応答から消す（labels の null・false・欠落、body の欠落のように、実物から外れた形の応答の再現用。labels の値は
// {name} への変換をせずにそのまま出す）。
// issue の getRaw・getOmit は raw・rawOmit と同じ形で、issues/<n> の GET の応答にだけ効く（sub_issues の要素は変えない。
// 移管のリダイレクトで別リポジトリ・別番号の応答が返る場合など、個別の取得の経路だけの再現用）。
// issue の getRepeat（0 以上の整数）は、issues/<n> の GET の --jq の出力をその回数だけ繰り返す（0 なら空。応答が 1 件の
// オブジェクトでない場合の再現用。--jq の前の応答を変えると --jq 自身が先に失敗し、その後段の照合まで届かないため）。
// db.delayMs があれば gh repo view の応答前にその時間だけ待つ（並行実行のテスト用）。
// db.createDelay = {k, ms, when: 'before' | 'after'} があれば、k 回目の issue create で、作る前（before）か、作って保存した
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
  const fields = opt(rest, '-F')
  const host = opt(rest, '--hostname')
  if (host.length !== 1 || host[0] !== repo.host) fail(`--hostname ${repo.host} が無い・違う: ${JSON.stringify(host)}`)
  const path = rest.find((a, i) => !a.startsWith('-') && !['--method', '-F', '--hostname', '--jq'].includes(rest[i - 1]))
  const jqExpr = opt(rest, '--jq')
  // 応答を出す。--jq があれば PATH の jq に通す（jq の失敗は gh と同じく非ゼロ）
  const out = (text, repeat) => {
    if (jqExpr.length === 0) { process.stdout.write(text); process.exit(0) }
    const r = spawnSync('jq', ['-c', '-r', jqExpr[0]], { input: text, encoding: 'utf8' })
    if (r.status !== 0) fail(`jq: ${r.stderr}`)
    process.stdout.write(repeat === undefined ? r.stdout : r.stdout.repeat(repeat))
    process.exit(0)
  }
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
  if ((m = /^issues\/(\d+)\/sub_issues$/.exec(p)) && method === 'POST') {
    db.count.link++
    const k = db.count.link
    const parent = m[1]
    const f = fields.find((x) => x.startsWith('sub_issue_id='))
    const id = f ? Number(f.slice('sub_issue_id='.length)) : NaN
    const child = id - 1000000
    if (!db.issues[parent] || !db.issues[String(child)]) fail('HTTP 404: Not Found')
    if (has(db.fail.link, k)) fail(`HTTP 502: injected link failure #${k}`)
    const taken = Object.entries(db.links).find(([, kids]) => kids.includes(child))
    if (taken) fail(`HTTP 422: issue #${child} already has a parent #${taken[0]}`)
    db.links[parent] = [...(db.links[parent] || []), child]
    db.ops.push({ op: 'link', parent: Number(parent), child })
    if (has(db.fail.linkAfterSave, k)) fail(`HTTP 502: injected failure after save #${k}`)
    save()
    process.stdout.write(JSON.stringify(view(parent)))
    process.exit(0)
  }
  if ((m = /^milestones\?state=open&per_page=100&page=(\d+)$/.exec(p)) && method === 'GET') {
    if (db.fail.milestones) fail('HTTP 502: injected milestones failure')
    const page = Number(m[1])
    const list = (db.milestones || []).filter((x) => x.state === 'open').slice((page - 1) * 100, page * 100)
    process.stdout.write(JSON.stringify(list.map((x, i) => ({ number: i + 1, title: x.title, state: x.state }))))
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

if (argv[0] === 'issue' && argv[1] === 'create') {
  const rest = argv.slice(2)
  requireRepoFlag(rest)
  db.count.create++
  const k = db.count.create
  if (has(db.fail.create, k)) fail(`injected create failure #${k}`)
  const title = opt(rest, '--title')
  const bodyFile = opt(rest, '--body-file')
  if (title.length !== 1 || bodyFile.length !== 1) fail('issue create needs exactly one --title and --body-file')
  if (rest.includes('--body')) fail('issue create must not use --body')
  const labels = opt(rest, '--label').map((l) => db.labels.find((x) => x.toLowerCase() === l.toLowerCase()) ?? fail(`could not add label: '${l}' not found`))
  const milestone = opt(rest, '--milestone')
  if (milestone.length > 0 && !openMilestone(milestone[0])) fail(`could not add to milestone '${milestone[0]}': not found`)
  const delay = db.createDelay && db.createDelay.k === k ? db.createDelay : null
  if (delay && delay.when === 'before') sleep(delay.ms)
  const number = db.next++
  db.issues[String(number)] = {
    number, title: title[0], body: fs.readFileSync(bodyFile[0], 'utf8'), labels, milestone: milestone[0] ?? null, state: 'open',
  }
  db.ops.push({ op: 'create', number, title: title[0] })
  save()
  if (delay && delay.when === 'after') sleep(delay.ms)
  const ro = db.fail.readonlyAfterCreate
  if (ro && ro.k === k) fs.chmodSync(ro.path, 0o400)
  if (has(db.fail.createNoUrl, k)) {
    process.stdout.write('Creating issue in o/r\n\n')
    process.exit(0)
  }
  process.stdout.write(`\nCreating issue in ${repo.slug}\n\nhttps://${repo.host}/${repo.slug}/issues/${number}\n`)
  process.exit(0)
}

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
