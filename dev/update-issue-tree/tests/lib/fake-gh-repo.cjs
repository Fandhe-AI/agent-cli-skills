// fake-gh-repo.cjs — human-queue.test.mjs が PATH の先頭に置く偽 gh（実物の gh・認証・ネットワークには届かない）。
//
// update-issue-tree の Step 9 のフェンスは、Step 1〜8 と同じ `gh api "repos/{owner}/{repo}"`（gh の {owner}/{repo} の解決と
// gh api の既定のホスト）で対象リポジトリを決める。create-issue-tree の偽 gh（dev/create-issue-tree/tests/lib/fake-gh.cjs）は
// リポジトリを明示しない api 呼び出しを拒否するので、その形（引数がちょうど `api repos/{owner}/{repo}`）だけをここで答え、
// ほかの呼び出しはすべて fake-gh.cjs へそのまま渡す（create-issue-tree 側の契約は変えない）。
//
// 応答は FAKE_DB の db.repo（{host, slug}。既定は github.com の o/r）から作る実物の形の一部（full_name・html_url ほか）。
// db.repoApi（文字列）があればそれをそのまま返し、db.fail.repoApi が真なら失敗させる。fake-gh.cjs の `gh repo view` は
// db.repoView で別の値を返せるので、両者を食い違わせてフェンスがどちらを使うかを確かめられる。
// 呼び出しは fake-gh.cjs と同じく FAKE_LOG（JSON Lines）へ記録する。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
// パイプへの write は非同期で、process.exit が未送出の分を捨てて出力が途中で切れる（Linux の 8192 B 級のパイプ）。同期書き込みにする
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true)

const argv = process.argv.slice(2)
if (argv.length === 2 && argv[0] === 'api' && argv[1] === 'repos/{owner}/{repo}') {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(argv) + '\n')
  const db = JSON.parse(fs.readFileSync(process.env.FAKE_DB, 'utf8'))
  const repo = db.repo || { host: 'github.com', slug: 'o/r' }
  if (db.fail && db.fail.repoApi) {
    process.stderr.write('fake-gh-repo: HTTP 502: injected repos/{owner}/{repo} failure\n')
    process.exit(1)
  }
  const [owner, name] = repo.slug.split('/')
  const apiBase = repo.host === 'github.com' ? 'https://api.github.com' : `https://${repo.host}/api/v3`
  process.stdout.write(db.repoApi ?? JSON.stringify({
    id: 4242,
    name,
    full_name: repo.slug,
    owner: { login: owner },
    html_url: `https://${repo.host}/${repo.slug}`,
    url: `${apiBase}/repos/${repo.slug}`,
    private: false,
  }))
  process.exit(0)
}
require(path.join(__dirname, '..', '..', '..', 'create-issue-tree', 'tests', 'lib', 'fake-gh.cjs'))
