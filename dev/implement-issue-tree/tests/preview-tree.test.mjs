// scripts/preview-tree.sh を偽 gh で実行する回帰テスト（Issue #1081）。
// 取得は fetch-tree.sh（GraphQL 一括 + REST 予備）に任せ、表（順序・番号・種別・[状態] タイトル）を post-order DFS で組み立てること、
// 複数ページのときも一時ディレクトリが片づくこと、取得の失敗は終了コードを伝えて表を出さないこと、bash 3.2 でも動くことを確かめる。
// gh は偽物だけを使う（GH_TOKEN を空・GH_CONFIG_DIR を一時ディレクトリにし、command -v gh が偽物を指すことを確かめる）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeGhTreeStub, issue } from './lib/gh-tree-stub.mjs'
import { trackTmp } from './lib/tmp-track.mjs'
import { availableBashes } from './lib/signed-output.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'preview-tree.sh')
const P = 'repos/{owner}/{repo}'

// 1 -> (2 closed, 3) ; 2 -> (4) ; 4 -> (5)。post-order は 5, 4, 2, 3, 1
function smallTree() {
  return {
    [`${P}/issues/1`]: issue(1, { title: 'root', total: 2 }),
    [`${P}/issues/1/sub_issues`]: { pages: [[issue(2, { state: 'closed', total: 1, title: 'two' }), issue(3, { title: 'three' })]] },
    [`${P}/issues/2/sub_issues`]: { pages: [[issue(4, { total: 1, title: 'four' })]] },
    [`${P}/issues/4/sub_issues`]: { pages: [[issue(5, { title: 'five' })]] },
  }
}

function run(bash, stub, args, { tmp } = {}) {
  const home = trackTmp(mkdtempSync(join(tmpdir(), 'iit-pv-home-')))
  const env = { ...stub.env(), GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: home, ...(tmp ? { TMPDIR: tmp } : {}) }
  const which = spawnSync('sh', ['-c', 'command -v gh'], { env, encoding: 'utf8' }).stdout.trim()
  assert.equal(which, join(stub.bin, 'gh'), '偽 gh が PATH の先頭にある（実物の gh を呼ばない）')
  const r = spawnSync(bash, [SCRIPT, ...args], { env, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

const tableRows = (stdout) => stdout.split('\n').filter((l) => /^\d+\s+#\d+\s/.test(l)).map((l) => l.trim().split(/\s+/).slice(0, 3).concat(l.replace(/^\d+\s+#\d+\s+\S+\s+/, '')))

for (const bash of availableBashes()) {
  const tag = `preview-tree.sh [${bash}]`

  test(`${tag}: post-order の順序・種別・[状態] タイトルを表示し、REST を呼ばない`, () => {
    const stub = makeGhTreeStub(smallTree())
    const r = run(bash, stub, ['1'])
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(tableRows(r.stdout), [
      ['1', '#5', 'implement', '[open] five'],
      ['2', '#4', 'verify-close', '[open] four'],
      ['3', '#2', 'verify-close', '[closed] two'],
      ['4', '#3', 'implement', '[open] three'],
      ['5', '#1', 'verify-close', '[open] root'],
    ])
    assert.match(r.stdout, /合計 5 件/)
    assert.equal(stub.restCalls().filter((c) => c.startsWith('api ')).length, 0, stub.restCalls().join('\n'))
  })

  test(`${tag}: GraphQL が使えなくても予備の REST で同じ表になる`, () => {
    const a = run(bash, makeGhTreeStub(smallTree()), ['1'])
    const b = run(bash, makeGhTreeStub(smallTree(), { gql: 'off' }), ['1'])
    assert.equal(b.status, 0, b.stderr)
    assert.equal(a.stdout, b.stdout)
  })

  test(`${tag}: 複数ページのツリーでも全ノードを表示し、一時ディレクトリを片づける`, () => {
    const kids = Array.from({ length: 200 }, (_, i) => issue(100 + i, { title: `${i}-`.padEnd(150, 'x') }))
    const stub = makeGhTreeStub({
      [`${P}/issues/1`]: issue(1, { total: 200 }),
      [`${P}/issues/1/sub_issues`]: { pages: [kids.slice(0, 100), kids.slice(100)] },
    })
    const tmp = trackTmp(mkdtempSync(join(tmpdir(), 'iit-pv-tmp-')))
    const r = run(bash, stub, ['1'], { tmp })
    assert.equal(r.status, 0, r.stderr)
    const rows = tableRows(r.stdout)
    assert.equal(rows.length, 201)
    assert.equal(rows[0][1], '#100')
    assert.equal(rows[200][1], '#1')
    assert.match(r.stdout, /合計 201 件/)
    assert.deepEqual(readdirSync(tmp), [], '一時ディレクトリを片づけた')
  })

  test(`${tag}: 取得の失敗は終了コードを伝え、表を出さない`, () => {
    const routes = smallTree()
    routes[`${P}/issues/2/sub_issues`] = { raw: '{"message":"boom"}', exit: 1 }
    const r = run(bash, makeGhTreeStub(routes), ['1'])
    assert.equal(r.status, 5)
    assert.ok(!/合計|implement|verify-close/.test(r.stdout), r.stdout)
  })

  test(`${tag}: 件数の不一致（不完全な取得）は exit 6 で止まる`, () => {
    const routes = smallTree()
    routes[`${P}/issues/1`] = issue(1, { total: 3 })
    const r = run(bash, makeGhTreeStub(routes), ['1'])
    assert.equal(r.status, 6)
  })

  test(`${tag}: 引数の誤りは exit 1・gh を呼ばない`, () => {
    for (const args of [[], ['x'], ['0'], ['01'], ['-1'], ['1 2']]) {
      const stub = makeGhTreeStub({})
      const r = run(bash, stub, args)
      assert.equal(r.status, 1, JSON.stringify(args))
      assert.equal(stub.calls().length, 0)
    }
  })
}
