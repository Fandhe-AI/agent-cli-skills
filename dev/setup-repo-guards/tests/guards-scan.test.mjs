// guards-scan.test.mjs: guards-scan.sh を偽 gh で実行する結合テスト。
// 契約: query だけを発行し値は GraphQL 変数で渡す・不正なリポ名は gh 0 回・取得失敗や部分エラーや打ち切りや null は
// ok にも 0 件にも倒れない・バッチ幅 10・rate は待つ秒数 / 0 / unknown。/bin/bash（3.2）と PATH の bash の両方で流す。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BASHES, http, repoData, rows, run } from './lib/fake-gh.mjs'

const okBody = (n) => ({
  data: {
    rateLimit: { cost: 2, remaining: 4000, resetAt: '2030-01-01T00:00:00Z' },
    ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, repoData({ nameWithOwner: `o/r${i}` })])),
  },
})
const okResp = (n) => http(200, okBody(n))
const repos = (n) => Array.from({ length: n }, (_, i) => `o/r${i}`).join('\n') + '\n'

for (const bash of BASHES) {
  describe(`guards-scan.sh scan (${bash})`, () => {
    it('2 リポを 1 回の問い合わせで束ね、手順 A と同じキー・値の sweep を出す', () => {
      const r = run(['scan'], { bash, stdin: repos(2), gql: [okResp(2)] })
      assert.equal(r.status, 0)
      assert.equal(r.calls.length, 1)
      const [a, b] = rows(r.stdout)
      assert.equal(a.status, 'ok')
      assert.deepEqual(a.sweep, [{ name: 'main-protection', enforcement: 'active', bypass: 0, strict: false, total: 2, unbound: ['legacy'] }])
      assert.deepEqual(a.rulesets.map((x) => x.target), ['branch', 'tag'])
      assert.equal(a.classic, 'none')
      assert.deepEqual(a.merge, { allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, delete_branch_on_merge: true, allow_auto_merge: true })
      assert.equal(a.preflight.admin, true)
      assert.equal(b.repo, 'o/r1')
      assert.match(r.stderr, /rateLimit cost=2/)
    })

    it('query だけを発行し、リポ名は -f 変数で渡して問い合わせ本文へ入れない', () => {
      const r = run(['scan'], { bash, stdin: 'Fandhe-AI/secret-name\n', gql: [okResp(1)] })
      assert.equal(r.calls.length, 1)
      assert.ok(r.calls[0].startsWith('api graphql -i -f query=query('))
      assert.ok(!/mutation/i.test(r.calls[0]))
      assert.ok(r.calls[0].includes(' -f o0=Fandhe-AI -f n0=secret-name'))
      assert.equal(r.calls[0].split(' -f o0=')[0].includes('secret-name'), false)
    })

    it('不正なリポ名は gh 0 回で unknown', () => {
      const bad = ['a/b/c', '-x/y', './..', 'a/.', 'a/..', 'a b/c', 'noslash', 'a/b;c', 'a/b$(x)']
      const r = run(['scan'], { bash, stdin: bad.join('\n') + '\n' })
      assert.equal(r.calls.length, 0)
      const out = rows(r.stdout)
      assert.equal(out.length, bad.length)
      assert.ok(out.every((x) => x.status === 'unknown'))
    })

    it('11 リポで問い合わせが 2 回になる（バッチ幅 10）', () => {
      const r = run(['scan'], { bash, stdin: repos(11), gql: [okResp(10), okResp(1)] })
      assert.equal(r.calls.length, 2)
      assert.equal(rows(r.stdout).filter((x) => x.status === 'ok').length, 11)
    })

    for (const code of [502, 403]) {
      it(`HTTP ${code} はバッチ全体が unknown`, () => {
        const r = run(['scan'], { bash, stdin: repos(2), gql: [http(code, { message: 'x' })] })
        assert.ok(rows(r.stdout).every((x) => x.status === 'unknown' && /HTTP/.test(x.reason)))
      })
    }

    it('429 と retry-after は limit と待ち秒数', () => {
      const raw = 'HTTP/2.0 429 Too Many\r\nRetry-After: 42\r\n\r\n{}'
      const r = run(['scan'], { bash, stdin: repos(1), gql: [raw] })
      assert.deepEqual(rows(r.stdout).map((x) => [x.status, x.wait]), [['limit', 42]])
    })

    it('errors の RATE_LIMITED はバッチ全体が limit', () => {
      const r = run(['scan'], { bash, stdin: repos(2), gql: [http(200, { data: null, errors: [{ type: 'RATE_LIMITED', message: 'x' }] })] })
      assert.ok(rows(r.stdout).every((x) => x.status === 'limit'))
    })

    it('path つきの部分エラーはそのリポだけ unknown', () => {
      const body = okBody(2)
      body.data.r1 = null
      body.errors = [{ path: ['r1'], message: 'x' }]
      const r = run(['scan'], { bash, stdin: repos(2), gql: [http(200, body)] })
      assert.deepEqual(rows(r.stdout).map((x) => x.status), ['ok', 'unknown'])
    })

    it('path の無いエラーはバッチ全体が unknown', () => {
      const body = okBody(2)
      body.errors = [{ message: 'x' }]
      const r = run(['scan'], { bash, stdin: repos(2), gql: [http(200, body)] })
      assert.ok(rows(r.stdout).every((x) => x.status === 'unknown'))
    })

    it('data.rN が null は unknown', () => {
      const r = run(['scan'], { bash, stdin: repos(1), gql: [http(200, { data: { r0: null } })] })
      assert.equal(rows(r.stdout)[0].status, 'unknown')
    })

    it('応答が JSON でなければ unknown', () => {
      const r = run(['scan'], { bash, stdin: repos(1), gql: ['HTTP/2.0 200 OK\r\n\r\nnot json'] })
      assert.equal(rows(r.stdout)[0].status, 'unknown')
    })

    it('gh が何も返さなければ unknown（ok や 0 件にならない）', () => {
      const r = run(['scan'], { bash, stdin: repos(1), gql: [''] })
      assert.equal(rows(r.stdout)[0].status, 'unknown')
    })

    it('使い方の誤りは exit 2', () => {
      for (const a of [[], ['x'], ['scan', 'y'], ['rate'], ['rate', 'x', '1'], ['rate', 'core', 'a'], ['rate', 'core']]) {
        assert.equal(run(a, { bash }).status, 2, a.join(' '))
      }
    })
  })

  describe(`guards-scan.sh rate (${bash})`, () => {
    // run の前後で秒を取る。スクリプトの date +%s は両者の間なので、待ち秒数は 600 - 経過秒 以上 600 以下。
    function withReset(args, opts) {
      const t0 = Math.floor(Date.now() / 1000)
      const r = run(args, opts(t0 + 600))
      const t1 = Math.floor(Date.now() / 1000)
      return { r, lo: Math.max(30, 600 - (t1 - t0)), hi: 600 }
    }
    it('core: 残量が閾値以上なら 0（rate_limit だけを読む）', () => {
      const reset = Math.floor(Date.now() / 1000) + 600
      const r = run(['rate', 'core', '600'], { bash, rate: JSON.stringify({ resources: { core: { remaining: 4000, reset } } }) })
      assert.equal(r.stdout.trim(), '0')
      assert.deepEqual(r.calls, ['api rate_limit'])
    })
    it('core: 閾値未満ならリセットまでの秒数（下限 30）', () => {
      const { r, lo, hi } = withReset(['rate', 'core', '600'], (reset) => ({ bash, rate: JSON.stringify({ resources: { core: { remaining: 10, reset } } }) }))
      const n = Number(r.stdout.trim())
      assert.ok(n >= lo && n <= hi, `${r.stdout} (${lo}..${hi})`)
      const r2 = run(['rate', 'core', '600'], { bash, rate: JSON.stringify({ resources: { core: { remaining: 10, reset: 1 } } }) })
      assert.equal(r2.stdout.trim(), '30')
    })
    it('graphql: 残量を問い合わせで読む', () => {
      const { r, lo, hi } = withReset(['rate', 'graphql', '600'], (reset) => {
        const resetAt = new Date(reset * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
        return { bash, gql: [JSON.stringify({ data: { rateLimit: { remaining: 100, resetAt } } })] }
      })
      const n = Number(r.stdout.trim())
      assert.ok(n >= lo && n <= hi, `${r.stdout} (${lo}..${hi})`)
    })
    it('読み取り失敗・数字でない値は unknown', () => {
      assert.equal(run(['rate', 'core', '1'], { bash, rate: '' }).stdout.trim(), 'unknown')
      assert.equal(run(['rate', 'core', '1'], { bash, rate: JSON.stringify({ resources: { core: { remaining: 'x', reset: 1 } } }) }).stdout.trim(), 'unknown')
      assert.equal(run(['rate', 'graphql', '1'], { bash, gql: ['{"message":"x"}'] }).stdout.trim(), 'unknown')
    })
  })
}
