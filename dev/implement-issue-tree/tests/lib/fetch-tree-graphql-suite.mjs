// fetch-tree.sh の GraphQL 一括取得（主経路）と REST の予備経路を偽 gh で確かめる回帰テスト一式（Issue #1081）。
// 主経路と予備経路（options.gql = 'off' で REST だけにする）の標準出力が同じ行・同じ封筒になること、主経路の失敗・形の崩れは予備経路へ倒れること、
// 件数の不一致・番号の重複は予備へ倒れず exit 6 になること、失敗時の本文（標準出力へ出る生の JSON）がどこにも出ないことを固定する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeGhTreeStub, issue } from './gh-tree-stub.mjs'
import { run, parseOut } from './fetch-tree-suite.mjs'

const NONCE = 'abc123nonce'
const P = 'repos/o/r'
const ARGS = ['--nonce', NONCE, '--root', '1', '--repo', 'o/r']
const FALLBACK = /GraphQL で取得できなかったため REST/

function smallTree() {
  return {
    [`${P}/issues/1`]: issue(1, { title: 'root', total: 2, body: '<!-- optin-tests: make e2e -->' }),
    [`${P}/issues/1/sub_issues`]: { pages: [[issue(2, { state: 'closed', total: 1, title: '日本語 🎉 title', body: '<!-- optin-tests: make closed -->' }), issue(3, { title: 'tab\there', body: 'a\n<!-- optin-tests: npm run e2e -->' })]] },
    [`${P}/issues/2/sub_issues`]: { pages: [[issue(4, { total: 1 })]] },
    [`${P}/issues/4/sub_issues`]: { pages: [[issue(5)]] },
  }
}
// ルート直下に 45 の親（各 2 件の子）。親の分け方は 20・20・5 の 3 バッチ
function wideTree() {
  const routes = { [`${P}/issues/1`]: issue(1, { total: 45 }) }
  routes[`${P}/issues/1/sub_issues`] = { pages: [Array.from({ length: 45 }, (_, i) => issue(100 + i, { total: 2 }))] }
  for (let i = 0; i < 45; i++) routes[`${P}/issues/${100 + i}/sub_issues`] = { pages: [[issue(1000 + 2 * i, { title: `a${i}` }), issue(1001 + 2 * i, { state: 'closed', title: `b${i}` })]] }
  return routes
}
function pagedTree() {
  const kids = Array.from({ length: 120 }, (_, i) => issue(100 + i, { title: `k${i}` }))
  return { [`${P}/issues/1`]: issue(1, { total: 120 }), [`${P}/issues/1/sub_issues`]: { pages: [kids.slice(0, 100), kids.slice(100)] } }
}

export function registerFetchTreeGraphqlTests(bash) {
  const tag = `[${bash}]`
  const go = (routes, opts) => {
    const stub = makeGhTreeStub(routes, opts)
    return { stub, r: run(bash, stub, ARGS) }
  }

  for (const [name, mk] of [['小さなツリー', smallTree], ['親が 45 個の幅広いツリー', wideTree], ['子が 100 件超（続きのページ）', pagedTree]]) {
    test(`${tag} ${name}: 主経路と予備経路（REST）の標準出力が一致し、主経路は REST を呼ばない`, () => {
      const a = go(mk())
      const b = go(mk(), { gql: 'off' })
      assert.equal(a.r.status, 0, a.r.stderr)
      assert.equal(b.r.status, 0, b.r.stderr)
      assert.equal(a.r.stdout, b.r.stdout)
      assert.equal(a.r.stderr, '')
      assert.match(b.r.stderr, FALLBACK)
      assert.equal(a.stub.restCalls().length, 0, a.stub.restCalls().join('\n'))
      assert.ok(b.stub.restCalls().length >= 2)
    })
  }

  test(`${tag} 親の分け方: エイリアス 20 個ごと。ルート 1 回 + 45 親を 3 回（20・20・5）`, () => {
    const { stub, r } = go(wideTree())
    assert.equal(r.status, 0, r.stderr)
    const gql = stub.gqlCalls()
    assert.equal(gql.length, 4)
    const aliasCount = (c) => (c.match(/p\d+:issue\(number:\d+\)/g) ?? []).length
    assert.deepEqual(gql.map(aliasCount), [1, 20, 20, 5])
  })

  test(`${tag} 続きのページはカーソルを GraphQL 変数 c0 で渡し、クエリへ埋めない`, () => {
    const { stub, r } = go(pagedTree())
    assert.equal(r.status, 0, r.stderr)
    const gql = stub.gqlCalls()
    assert.equal(gql.length, 2)
    assert.match(gql[1], /subIssues\(first:100,after:\$c0\)/)
    assert.match(gql[1], / -f c0=cur100$/)
    assert.ok(!gql[1].includes('cur100{'))
    assert.ok(!/\bmutation\b/.test(gql.join('\n')))
  })

  test(`${tag} GraphQL の body は本文なしでも空文字: REST の null と同じ行になる`, () => {
    const patch = 'for (const p of Object.values(res.data.repository)) { if (p.body === null) p.body = ""; for (const n of p.subIssues.nodes) if (n.body === null) n.body = "" }'
    const a = go(smallTree(), { gql: { patch } })
    const b = go(smallTree(), { gql: 'off' })
    assert.equal(a.r.status, 0, a.r.stderr)
    assert.equal(a.r.stdout, b.r.stdout)
    assert.equal(a.r.stderr, '')
  })

  // 主経路の失敗・形の崩れは、途中結果を捨てて REST で取り直す（健全な REST と同じ出力になる）
  const BAD = {
    'errors キー': 'res.errors = [{ message: "x" }]',
    'data が null': 'res.data = null',
    'null のノード': 'res.data.repository.p0.subIssues.nodes[0] = null',
    'OPEN / CLOSED 以外の state': 'res.data.repository.p0.subIssues.nodes[0].state = "MERGED"',
    '小文字の state（緩めない）': 'res.data.repository.p0.subIssues.nodes[0].state = "open"',
    'subIssuesSummary の欠落': 'delete res.data.repository.p0.subIssues.nodes[0].subIssuesSummary',
    'body キーの欠落': 'delete res.data.repository.p0.subIssues.nodes[0].body',
    'nodes が配列でない': 'res.data.repository.p0.subIssues.nodes = {}',
    'hasNextPage が真でカーソルが null': 'res.data.repository.p0.subIssues.pageInfo = { hasNextPage: true, endCursor: null }',
    '許可文字外のカーソル': 'res.data.repository.p0.subIssues.pageInfo = { hasNextPage: true, endCursor: "x\\" y{" }',
    '番号が文字列': 'res.data.repository.p0.subIssues.nodes[0].number = "2"',
  }
  for (const [name, patch] of Object.entries(BAD)) {
    test(`${tag} 主経路が壊れた応答（${name}）は予備の REST へ倒れ、結果は健全な取得と同じ`, () => {
      const a = go(smallTree(), { gql: { patch } })
      const b = go(smallTree(), { gql: 'off' })
      assert.equal(b.r.status, 0, b.r.stderr)
      assert.equal(a.r.status, 0, a.r.stderr)
      assert.equal(a.r.stdout, b.r.stdout)
      assert.match(a.r.stderr, FALLBACK)
      assert.ok(a.stub.restCalls().length >= 2)
    })
  }

  test(`${tag} 応答が JSON でない・空のオブジェクトでも REST へ倒れる`, () => {
    for (const raw of ['not json', '{}', '']) {
      const a = go(smallTree(), { gql: { raw, exit: 0 } })
      assert.equal(a.r.status, 0, `${raw}: ${a.r.stderr}`)
      assert.match(a.r.stderr, FALLBACK)
    }
  })

  test(`${tag} 主経路も予備経路も失敗すれば exit 5・標準出力なし`, () => {
    const routes = smallTree()
    routes[`${P}/issues/2/sub_issues`] = { raw: '{"message":"boom"}', exit: 1 }
    const { r, stub } = go(routes)
    assert.equal(r.status, 5)
    assert.equal(r.stdout, '')
    assert.ok(stub.restCalls().length >= 1)
  })

  test(`${tag} 失敗時に gh が標準出力へ出す生の JSON（本文を含む）は標準出力にも標準エラーにも出ない`, () => {
    const secret = 'SECRET-BODY-TEXT'
    const raw = JSON.stringify({ data: { repository: { p0: { body: secret } } }, errors: [{ message: secret }] })
    const routes = smallTree()
    routes[`${P}/issues/2/sub_issues`] = { raw: `{"message":"${secret}"}`, exit: 1 }
    const { r } = go(routes, { gql: { raw, exit: 1 } })
    assert.equal(r.status, 5)
    assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), r.stdout + r.stderr)
  })

  test(`${tag} 件数の不一致・番号の重複は予備へ倒れず exit 6（主経路の結果をそのまま判定する）`, () => {
    const routes = smallTree()
    routes[`${P}/issues/1`] = issue(1, { total: 3 })
    const a = go(routes)
    assert.equal(a.r.status, 6)
    assert.equal(a.r.stdout, '')
    assert.doesNotMatch(a.r.stderr, FALLBACK)
    assert.equal(a.stub.restCalls().length, 0)
    const dup = { [`${P}/issues/1`]: issue(1, { total: 2 }), [`${P}/issues/1/sub_issues`]: { pages: [[issue(2), issue(2)]] } }
    const b = go(dup)
    assert.equal(b.r.status, 6)
    assert.match(b.r.stderr, /重複/)
    assert.equal(b.stub.restCalls().length, 0)
  })

  test(`${tag} --repo を省くとルートの nameWithOwner がツリーのリポジトリになる（REST の repository_url と同じ値）`, () => {
    const routes = {}
    for (const [k, v] of Object.entries(smallTree())) routes[k.replace(P, 'repos/{owner}/{repo}')] = v
    const stub = makeGhTreeStub(routes)
    const r = run(bash, stub, ['--nonce', NONCE, '--root', '1'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(parseOut(r.stdout).envelope.payload.repo, 'o/r')
    assert.equal(stub.restCalls().length, 0)
    assert.ok(stub.gqlCalls().every((c) => / -F owner=\{owner\} -F name=\{repo\}$/.test(c)), stub.gqlCalls().join('\n'))
  })

  test(`${tag} --repo なしの予備経路（REST）はルートの repository_url からツリーのリポジトリを決め、主経路と同じ封筒になる`, () => {
    const routes = {}
    for (const [k, v] of Object.entries(smallTree())) routes[k.replace(P, 'repos/{owner}/{repo}')] = v
    const a = makeGhTreeStub(routes)
    const b = makeGhTreeStub(routes, { gql: 'off' })
    const ra = run(bash, a, ['--nonce', NONCE, '--root', '1'])
    const rb = run(bash, b, ['--nonce', NONCE, '--root', '1'])
    assert.equal(rb.status, 0, rb.stderr)
    assert.equal(ra.stdout, rb.stdout)
    assert.equal(parseOut(rb.stdout).envelope.payload.repo, 'o/r')
    assert.ok(b.restCalls().every((c) => c.includes('repos/{owner}/{repo}/issues/')), b.restCalls().join('\n'))
  })

  test(`${tag} ルートの nameWithOwner が不正な形なら REST へ倒れる`, () => {
    const a = go(smallTree(), { gql: { patch: 'res.data.repository.p0.repository.nameWithOwner = "a/b/c"' } })
    assert.equal(a.r.status, 0, a.r.stderr)
    assert.match(a.r.stderr, FALLBACK)
  })
}
