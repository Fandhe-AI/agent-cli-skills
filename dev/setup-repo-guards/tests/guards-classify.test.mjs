// guards-classify.test.mjs: guards-classify.jq の分類・正規化の単体テスト（jq を直接実行）。
// 契約: 判定不能は ok に倒れない・Organization source は GraphQL で写さず rest_fallback に出す・classic BP は ADMIN の有無で none / unknown を分ける。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { JQ, repoData } from './lib/fake-gh.mjs'

function classify(data, { code = '200', errors } = {}) {
  const body = JSON.stringify({ data: { r0: data }, ...(errors ? { errors } : {}) })
  const r = spawnSync('jq', ['-c', '-R', '-s', '-L', dirname(JQ), '--argjson', 'repos', '["o/r"]', '--arg', 'code', code,
    'include "guards-classify"; scan_rows($repos; $code)'], { input: body, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout.trim())
}
const withRuleset = (patch) => { const d = repoData(); Object.assign(d.rulesets.nodes[0], patch); return d }

describe('guards-classify.jq', () => {
  it('正常系は ok で小文字の enum', () => {
    const r = classify(repoData())
    assert.equal(r.status, 'ok')
    assert.equal(r.rulesets[0].enforcement, 'active')
  })
  it('tag target は sweep に入らない', () => {
    assert.equal(classify(repoData()).sweep.length, 1)
  })
  it('required_status_checks が無い ruleset は strict null・total 0', () => {
    const r = classify(withRuleset({ rules: { pageInfo: { hasNextPage: false }, nodes: [] } }))
    assert.deepEqual(r.sweep[0], { name: 'main-protection', enforcement: 'active', bypass: 0, strict: null, total: 0, unbound: [] })
  })
  it('rulesets / rules の hasNextPage は unknown', () => {
    const a = repoData(); a.rulesets.pageInfo.hasNextPage = true
    assert.equal(classify(a).status, 'unknown')
    assert.equal(classify(withRuleset({ rules: { pageInfo: { hasNextPage: true }, nodes: [] } })).status, 'unknown')
  })
  it('rulesets.nodes・pageInfo・要素・rules.nodes の欠落や null は unknown', () => {
    const a = repoData(); a.rulesets.nodes = null
    assert.equal(classify(a).status, 'unknown')
    const b = repoData(); delete b.rulesets.pageInfo
    assert.equal(classify(b).status, 'unknown')
    const c = repoData(); c.rulesets.nodes = [null]
    assert.equal(classify(c).status, 'unknown')
    assert.equal(classify(withRuleset({ rules: { pageInfo: { hasNextPage: false }, nodes: null } })).status, 'unknown')
    assert.equal(classify(withRuleset({ rules: { nodes: [] } })).status, 'unknown')
  })
  it('bypassActors が null は 0 に倒さず unknown', () => {
    assert.equal(classify(withRuleset({ bypassActors: null })).status, 'unknown')
  })
  it('defaultBranchRef が null は unknown', () => {
    assert.equal(classify(repoData({ defaultBranchRef: null })).status, 'unknown')
  })
  it('Organization source は sweep に入れず rest_fallback に出す', () => {
    const r = classify(withRuleset({ source: { __typename: 'Organization' }, bypassActors: null, rules: null }))
    assert.equal(r.status, 'ok')
    assert.deepEqual(r.sweep, [])
    assert.deepEqual(r.rest_fallback, [{ kind: 'org-ruleset', id: 1 }])
  })
  it('その他の source は unknown-source として rest_fallback に出す', () => {
    const r = classify(withRuleset({ source: { __typename: 'Enterprise' } }))
    assert.deepEqual(r.rest_fallback.map((x) => x.kind), ['unknown-source'])
  })
  it('classic: ルールがあれば present、null かつ ADMIN は none、null かつ非 ADMIN は unknown', () => {
    assert.equal(classify(repoData({ defaultBranchRef: { name: 'main', branchProtectionRule: { id: 'x' } } })).classic, 'present')
    assert.equal(classify(repoData()).classic, 'none')
    assert.equal(classify(repoData({ viewerPermission: 'WRITE' })).classic, 'unknown')
  })
  it('admin は viewerPermission の ADMIN 完全一致', () => {
    assert.equal(classify(repoData({ viewerPermission: 'MAINTAIN' })).preflight.admin, false)
  })
  it('viewerPermission が null（App トークン）なら admin は null・classic は unknown', () => {
    const r = classify(repoData({ viewerPermission: null }))
    assert.equal(r.status, 'ok')
    assert.equal(r.preflight.admin, null)
    assert.equal(r.classic, 'unknown')
  })
  it('HTTP 200 以外・RATE_LIMITED・path なしエラーはバッチ全体の失敗', () => {
    assert.equal(classify(repoData(), { code: '500' }).status, 'unknown')
    assert.equal(classify(repoData(), { errors: [{ type: 'RATE_LIMITED' }] }).status, 'limit')
    assert.equal(classify(repoData(), { errors: [{ message: 'x' }] }).status, 'unknown')
  })
})
