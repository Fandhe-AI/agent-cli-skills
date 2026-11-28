// observe-pr.sh --mode review-history（PR の全レビュースレッドの履歴）の結合テスト。偽 gh（tests/lib/gh-observe-stub.mjs）で実行する。
// 検証する契約:
//   - resolve 済み・AI 指摘（github-actions + 末尾マーカー）・人のスレッドを含め、区切り（nonce 入り）の内側に履歴 JSON 1 行、最終行に封筒
//   - 複数ページを新しい側から読み（2 回目以降に cursor を渡す）、時系列に並べる
//   - スレッド数・文字数・ページ数の上限で切り、新しい側を残し truncated。封筒の includedThreads と履歴が一致する
//   - 取得失敗（非 0 終了・HTTP エラー本文・形の崩れ）は exit 5 で、err:1 の封筒だけを出し区切りのデータを出さない
//   - --wait は取らない（exit 2）
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, expectedSha256, toolExists } from './lib/signed-output.mjs'
import { createObserveStub } from './lib/gh-observe-stub.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'observe-pr.sh')
const NONCE = 'k3x9a0b1c2d4e5f6g7h8i9j0k1l2'
const BASHES = availableBashes()
const FAST = { OBSERVE_PR_POLLS: '1', OBSERVE_PR_SLEEP_SEC: '0' }

const first = (login, body, oid) => ({ nodes: [{ author: { login }, body, originalCommit: { oid } }] })
const node = (id, over = {}) => ({
  id, isResolved: false, isOutdated: false, path: 'a.md', line: 3, originalLine: null, resolvedBy: null,
  comments: { totalCount: 1 }, firstComment: first('alice', `本文 ${id}`, `c-${id}`),
  lastComments: { nodes: [{ author: { login: 'alice' }, body: `本文 ${id}` }] },
  ...over,
})
const gql = (nodes, { total, prev = false, cursor = 'CUR' } = {}) =>
  ({ out: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { totalCount: total ?? nodes.length, pageInfo: { hasPreviousPage: prev, startCursor: cursor }, nodes } } } } }) })

function run(bash, stub, args = [], env = {}) {
  return spawnSync(bash, [SCRIPT, '--nonce', NONCE, '--mode', 'review-history', '--pr', '12', '--repo', 'o/r', ...args], { encoding: 'utf8', env: stub.env({ ...FAST, ...env }) })
}
// 標準出力を { data（区切りの内側の行）, env（最終行の封筒） } に分ける
function parse(r) {
  const lines = r.stdout.trimEnd().split('\n')
  const env = JSON.parse(lines.at(-1))
  assert.equal(env.nonce, NONCE)
  assert.equal(env.sha256, expectedSha256(NONCE, env.payload), '封筒の sha256 が照合に通る')
  const b = lines.findIndex((l) => l.startsWith(`----- BEGIN UNTRUSTED DATA ${NONCE}`))
  const e = lines.findIndex((l) => l === `----- END UNTRUSTED DATA ${NONCE} -----`)
  if (b < 0) return { data: null, env, lines }
  assert.ok(e > b && e === lines.length - 2, '区切りの直後が封筒の最終行')
  return { data: lines.slice(b + 1, e), env, lines }
}

describe('observe-pr.sh --mode review-history', () => {
  for (const bash of BASHES) {
    const t = (name, fn) => test(`[${bash}] ${name}`, { skip: !toolExists('jq') }, fn)

    t('resolve 済み・AI 指摘・人のスレッドを区切りの内側に出し、封筒は最終行で件数が一致する', () => {
      const ai = node('T1', { isResolved: true, resolvedBy: { login: 'bot' }, firstComment: first('github-actions', '指摘\n<!-- ai-review-finding reviewer=codex-x -->', 'c1') })
      const human = node('T2', { path: 'b.md', firstComment: first('carol', '人の指摘', 'c2') })
      const stub = createObserveStub({ graphql: gql([ai, human]) })
      const r = run(bash, stub)
      assert.equal(r.status, 0, r.stderr)
      const { data, env } = parse(r)
      assert.equal(data.length, 1)
      const h = JSON.parse(data[0])
      assert.equal(h.version, 1)
      assert.equal(h.repo, 'o/r')
      assert.deepEqual(h.threads.map((x) => [x.id, x.is_resolved, x.resolved_by, x.is_ai_finding]), [['T1', true, 'bot', true], ['T2', false, null, false]])
      assert.equal(env.payload.mode, 'review-history')
      assert.equal(env.payload.err, 0)
      assert.equal(env.payload.outcome, 'observed')
      assert.deepEqual([env.payload.totalThreads, env.payload.fetchedThreads, env.payload.includedThreads, env.payload.files, env.payload.truncated], [2, 2, 2, 2, 0])
      assert.equal(stub.calls().some((c) => /\bmutation\b|pr comment/.test(c)), false, '読み取りだけ')
    })

    t('複数ページを新しい側から読み、2 回目以降に cursor を渡し、時系列に並べる', () => {
      const stub = createObserveStub({
        graphql: [gql([node('T4'), node('T5')], { total: 5, prev: true, cursor: 'P1' }), gql([node('T2'), node('T3')], { total: 5, prev: true, cursor: 'P2' }), gql([node('T1')], { total: 5 })],
      })
      const r = run(bash, stub)
      assert.equal(r.status, 0, r.stderr)
      const { data, env } = parse(r)
      assert.deepEqual(JSON.parse(data[0]).threads.map((x) => x.id), ['T1', 'T2', 'T3', 'T4', 'T5'])
      assert.equal(env.payload.truncated, 0)
      const calls = stub.calls().filter((c) => c.includes('graphql'))
      assert.equal(calls.length, 3)
      assert.ok(!calls[0].includes('cursor=') && calls[1].includes('cursor=P1') && calls[2].includes('cursor=P2'), calls.join('\n'))
    })

    t('スレッド数・文字数の上限は新しい側を残し truncated。封筒の includedThreads と一致する', () => {
      const ns = Array.from({ length: 6 }, (_, i) => node(`T${i + 1}`))
      const byCount = run(bash, createObserveStub({ graphql: gql(ns) }), [], { OBSERVE_PR_HISTORY_MAX_THREADS: '2' })
      const a = parse(byCount)
      assert.deepEqual(JSON.parse(a.data[0]).threads.map((x) => x.id), ['T5', 'T6'])
      assert.deepEqual([a.env.payload.includedThreads, a.env.payload.fetchedThreads, a.env.payload.truncated], [2, 6, 1])
      const big = Array.from({ length: 6 }, (_, i) => node(`T${i + 1}`, { firstComment: first('alice', 'x'.repeat(400), `c${i}`) }))
      const byChars = run(bash, createObserveStub({ graphql: gql(big) }), [], { OBSERVE_PR_HISTORY_MAX_CHARS: '2000' })
      const b = parse(byChars)
      const h = JSON.parse(b.data[0])
      assert.equal(h.threads.at(-1).id, 'T6')
      assert.equal(b.env.payload.includedThreads, h.threads.length)
      assert.ok(h.threads.length < 6)
      assert.equal(b.env.payload.truncated, 1)
    })

    t('ページ数の上限に達したら取得失敗ではなく truncated（取れた分を出す）', () => {
      const stub = createObserveStub({ graphql: [gql([node('T3')], { total: 3, prev: true, cursor: 'P1' }), gql([node('T2')], { total: 3, prev: true, cursor: 'P2' }), gql([node('T1')], { total: 3 })] })
      const r = run(bash, stub, [], { OBSERVE_PR_HISTORY_PAGES: '2' })
      assert.equal(r.status, 0, r.stderr)
      const { data, env } = parse(r)
      assert.deepEqual(JSON.parse(data[0]).threads.map((x) => x.id), ['T2', 'T3'])
      assert.equal(env.payload.truncated, 1)
      assert.equal(stub.countOf('graphql'), 2)
    })

    const failures = {
      'gh が非 0 終了': { out: '', exit: 1 },
      'HTTP エラー本文': { out: '{"message":"Bad Gateway"}', exit: 1 },
      'reviewThreads が null': { out: '{"data":{"repository":{"pullRequest":{"reviewThreads":null}}}}' },
      'nodes が配列でない': { out: '{"data":{"repository":{"pullRequest":{"reviewThreads":{"totalCount":1,"nodes":{},"pageInfo":{"hasPreviousPage":false}}}}}}' },
      'hasPreviousPage が真偽値でない': { out: '{"data":{"repository":{"pullRequest":{"reviewThreads":{"totalCount":1,"nodes":[],"pageInfo":{"hasPreviousPage":"no"}}}}}}' },
      '続きがあるのに startCursor が無い': { out: '{"data":{"repository":{"pullRequest":{"reviewThreads":{"totalCount":1,"nodes":[],"pageInfo":{"hasPreviousPage":true}}}}}}' },
    }
    for (const [name, spec] of Object.entries(failures)) {
      t(`取得失敗（${name}）は exit 5 で、err:1 の封筒だけを出し区切りのデータを出さない`, () => {
        const r = run(bash, createObserveStub({ graphql: spec }))
        assert.equal(r.status, 5, `exit ${r.status} / stderr: ${r.stderr}`)
        const { data, env, lines } = parse(r)
        assert.equal(data, null)
        assert.equal(lines.length, 1)
        assert.deepEqual([env.payload.err, env.payload.outcome, env.payload.includedThreads], [1, 'error', 0])
      })
    }

    t('2 ページ目の取得失敗は部分結果を出さず取得失敗（exit 5）にする', () => {
      const stub = createObserveStub({ graphql: [gql([node('T2')], { total: 2, prev: true, cursor: 'P1' }), { out: '{"message":"x"}', exit: 1 }] })
      const r = run(bash, stub)
      assert.equal(r.status, 5, r.stderr)
      assert.equal(parse(r).data, null)
    })

    t('--wait は取らない（exit 2）', () => {
      const stub = createObserveStub({ graphql: gql([node('T1')]) })
      assert.equal(run(bash, stub, ['--wait', '--attempt', '1']).status, 2)
      assert.equal(stub.countOf('graphql'), 0)
    })
  }
})
