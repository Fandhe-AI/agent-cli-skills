// fake-gh.cjs — create-phase-issues.test.mjs が PATH の先頭に置く偽 gh（実物の gh・認証・ネットワークには届かない）。
//
// 状態は FAKE_DB（JSON）に持ち、呼び出しは分岐の前に 1 件ずつ FAKE_LOG（JSON Lines）へ記録する。
// 「gh を 1 回も呼ばない」はこのログが空であることで判定する。未知の呼び出しは非ゼロで終える。
//
// 対象リポジトリは db.repo（{host, slug}。既定は github.com の o/r）。gh repo view 以外の呼び出しは、
// リポジトリを明示していなければ失敗させる（api は --hostname <host> と repos/<slug>/…、label・issue は
// --repo <host>/<slug>）。カレントディレクトリや GH_REPO による解決（{owner}/{repo}・--repo なし）には頼らせない。
//
// 扱う呼び出し（create-phase-issues.sh が使う形だけ）:
//   gh repo view --json nameWithOwner,url              db.repo から {nameWithOwner, url} を返す（db.repoView があればそれを返す）
//   gh label create <name> --color <c> --repo <r>      既存なら "already exists" で exit 1（実物と同じ）
//   gh api --hostname <h> repos/<slug>/labels/<enc>    ラベルの実在確認
//   gh api --hostname <h> repos/<slug>/issues/<n>/sub_issues?per_page=100&page=<p>   GET（100 件ずつ）
//   gh api --hostname <h> --method POST repos/<slug>/issues/<n>/sub_issues -F sub_issue_id=<id>
//   gh api --hostname <h> repos/<slug>/issues/<n>      issue（id = 番号 + 1000000）
//   gh issue create --repo <r> --title <t> --body-file <f> [--label <l>]... [--milestone <m>]
//   gh issue edit <n> --milestone <m> --repo <r>
//
// 失敗の注入（db.fail。数は呼び出しの通し番号で 1 始まり）:
//   create: [k]          k 回目の issue create を作らずに失敗させる
//   createNoUrl: [k]     k 回目の issue create は作るが URL を出さない
//   link: [k]            k 回目の POST を紐付けずに失敗させる
//   linkAfterSave: [k]   k 回目の POST は紐付けたうえで失敗を返す（保存後に応答が途切れた場合）
//   labelCreate: [name]  そのラベルの作成を失敗させる（実在確認も 404 になる）
//   repoView: true       gh repo view を失敗させる
// db.delayMs があれば gh repo view の応答前にその時間だけ待つ（並行実行のテスト用）。
'use strict'
const fs = require('node:fs')

const dbPath = process.env.FAKE_DB
const logPath = process.env.FAKE_LOG
const argv = process.argv.slice(2)
fs.appendFileSync(logPath, JSON.stringify(argv) + '\n')

const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
db.fail = db.fail || {}
db.count = db.count || { create: 0, link: 0 }
const repo = db.repo || { host: 'github.com', slug: 'o/r' }
const save = () => fs.writeFileSync(dbPath, JSON.stringify(db))
const fail = (msg, code = 1) => {
  save()
  process.stderr.write(`fake-gh: ${msg}\n`)
  process.exit(code)
}
const has = (list, v) => Array.isArray(list) && list.includes(v)
const view = (n) => {
  const i = db.issues[String(n)]
  return { number: i.number, id: i.number + 1000000, title: i.title, state: i.state, labels: i.labels.map((name) => ({ name })), milestone: i.milestone ? { title: i.milestone } : null }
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
  if (db.delayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, db.delayMs)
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
  const path = rest.find((a, i) => !a.startsWith('-') && !['--method', '-F', '--hostname'].includes(rest[i - 1]))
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
    const page = Number(m[2])
    const list = (db.links[n] || []).slice((page - 1) * 100, page * 100).map(view)
    process.stdout.write(JSON.stringify(list))
    process.exit(0)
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
  if ((m = /^issues\/(\d+)$/.exec(p)) && method === 'GET') {
    if (!db.issues[m[1]]) fail('HTTP 404: Not Found')
    process.stdout.write(JSON.stringify(view(m[1])))
    process.exit(0)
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
  const labels = opt(rest, '--label')
  for (const l of labels) if (!db.labels.some((x) => x.toLowerCase() === l.toLowerCase())) fail(`could not add label: '${l}' not found`)
  const milestone = opt(rest, '--milestone')
  const number = db.next++
  db.issues[String(number)] = {
    number, title: title[0], body: fs.readFileSync(bodyFile[0], 'utf8'), labels, milestone: milestone[0] ?? null, state: 'open',
  }
  db.ops.push({ op: 'create', number, title: title[0] })
  save()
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
  db.issues[n].milestone = ms[0]
  db.ops.push({ op: 'edit', number: Number(n), milestone: ms[0] })
  save()
  process.exit(0)
}

fail(`unexpected call: ${argv.join(' ')}`)
