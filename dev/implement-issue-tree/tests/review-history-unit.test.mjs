// lib/review-history-lib.sh（review-history の整形。純関数）の表のテスト。
// 検証する契約: AI 指摘の判定（投稿者 + 末尾のマーカーだけ）・抜粋の切り詰め（コードポイント）・line の代替・返信の件数・
// files[] の巡の数と並び・古い側から落とす切り詰め（新しい側を残す・最新 1 件は必ず残す）・打ち切り（complete=0）で truncated。
// 1 回の bash 起動で全ケースを流し、/bin/bash 3.2 と PATH の bash の両方で同じ結果になることを見る。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, toolExists } from './lib/signed-output.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'lib', 'review-history-lib.sh')
const BASHES = availableBashes()

const first = (login, body, oid = 'c1') => ({ nodes: [{ author: { login }, body, originalCommit: { oid } }] })
const node = (id, over = {}) => ({
  id, isResolved: false, isOutdated: false, path: 'a.md', line: 3, originalLine: 9, resolvedBy: null,
  comments: { totalCount: 1 },
  firstComment: first('alice', '本文', `c-${id}`),
  lastComments: { nodes: [{ author: { login: 'alice' }, body: '本文' }] },
  ...over,
})
const page = (...nodes) => ({ nodes })

// cases の各要素 { pages, complete, maxt, maxc, repo, pr, total } から結果（履歴 JSON）の配列を返す
function build(bash, cases) {
  const script = [
    `. '${LIB}'`,
    'while IFS= read -r line; do',
    '  g() { printf "%s" "$line" | jq -r "$1"; }',
    '  printf "%s" "$line" | jq -c ".pages" | review_history_build "$(g .complete)" "$(g .maxt)" "$(g .maxc)" "$(g .repo)" "$(g .pr)" "$(g .total)" || echo FAIL',
    'done',
  ].join('\n')
  const input = cases.map((c) => JSON.stringify({ complete: 1, maxt: 100, maxc: 30000, repo: 'o/r', pr: 7, total: 1, ...c })).join('\n') + '\n'
  const r = spawnSync(bash, ['-c', script], { encoding: 'utf8', input })
  assert.equal(r.status, 0, r.stderr)
  const outs = r.stdout.trim().split('\n')
  assert.equal(outs.length, cases.length, r.stdout)
  return outs.map((l) => JSON.parse(l))
}

const skip = !toolExists('jq')
for (const bash of BASHES) {
  test(`[${bash}] AI 指摘の判定は投稿者 + 末尾のマーカーだけ。途中・別の投稿者は数えず、codex は reviewer が codex`, { skip }, () => {
    const mk = (id, login, body) => node(id, { firstComment: first(login, body) })
    const ns = [
      mk('T1', 'github-actions', '指摘\n<!-- ai-review-finding reviewer=codex-x -->'),
      mk('T2', 'github-actions[bot]', '指摘 <!-- ai-review-finding reviewer=gpt-5 -->  \n \n'),
      mk('T3', 'github-actions', '指摘 <!-- codex-review-finding -->'),
      mk('T4', 'github-actions', '<!-- ai-review-finding reviewer=x --> のあとに本文'),
      mk('T5', 'alice', '指摘 <!-- ai-review-finding reviewer=x -->'),
      mk('T6', 'github-actions', 'マーカー無し'),
    ]
    const [o] = build(bash, [{ pages: [page(...ns)], total: 6 }])
    const by = Object.fromEntries(o.threads.map((t) => [t.id, t]))
    assert.deepEqual([by.T1.is_ai_finding, by.T1.ai_reviewer, by.T1.comment], [true, 'codex-x', '指摘'])
    assert.deepEqual([by.T2.is_ai_finding, by.T2.ai_reviewer], [true, 'gpt-5'])
    assert.deepEqual([by.T3.is_ai_finding, by.T3.ai_reviewer], [true, 'codex'])
    for (const id of ['T4', 'T5', 'T6']) assert.deepEqual([by[id].is_ai_finding, by[id].ai_reviewer], [false, null], id)
    assert.equal(o.files[0].ai_findings, 3)
  })

  test(`[${bash}] 抜粋はコードポイントで切り省略文字数を示す。line が null なら originalLine。返信は最新 3 件まで`, { skip }, () => {
    const long = node('T1', { line: null, originalLine: 12, firstComment: first('alice', 'あ'.repeat(1600)) })
    const replies = node('T2', {
      comments: { totalCount: 6 },
      lastComments: { nodes: ['r4', 'r5', 'r6'].map((b) => ({ author: { login: 'bob' }, body: b })) },
    })
    const two = node('T3', {
      comments: { totalCount: 2 },
      lastComments: { nodes: [{ author: { login: 'alice' }, body: '先頭' }, { author: { login: 'bob' }, body: '返信' }] },
    })
    const [o] = build(bash, [{ pages: [page(long, replies, two)], total: 3 }])
    const by = Object.fromEntries(o.threads.map((t) => [t.id, t]))
    assert.equal(by.T1.line, 12)
    assert.equal(by.T1.comment, `${'あ'.repeat(1500)}…（100 文字省略）`)
    assert.equal(by.T2.reply_count, 5)
    assert.deepEqual(by.T2.replies.map((r) => r.comment), ['r4', 'r5', 'r6'])
    assert.equal(by.T3.reply_count, 1)
    assert.deepEqual(by.T3.replies.map((r) => r.comment), ['返信'])
    assert.equal(by.T1.replies.length, 0)
  })

  test(`[${bash}] ページは新しい側から渡され時系列に並ぶ。files[] は巡の数（同じ commit は 1 回）の降順`, { skip }, () => {
    const t = (id, path, oid, over = {}) => node(id, { path, firstComment: first('alice', 'x', oid), ...over })
    const newest = page(t('T4', 'b.md', 'c3'), t('T5', 'b.md', 'c3', { isResolved: true, resolvedBy: { login: 'carol' } }))
    const older = page(t('T1', 'a.md', 'c1'), t('T2', 'a.md', 'c1'), t('T3', 'b.md', 'c2'))
    const [o] = build(bash, [{ pages: [newest, older], total: 5 }])
    assert.deepEqual(o.threads.map((x) => x.id), ['T1', 'T2', 'T3', 'T4', 'T5'])
    assert.deepEqual(o.files.map((f) => [f.path, f.review_rounds, f.threads, f.resolved]), [['b.md', 2, 3, 1], ['a.md', 1, 2, 0]])
    assert.equal(o.threads[4].is_resolved, true)
    assert.equal(o.threads[4].resolved_by, 'carol')
    assert.equal(o.truncated, false)
    assert.equal(o.version, 1)
  })

  test(`[${bash}] スレッド数の上限は新しい側を残し truncated。文字数の上限は古い側から落とし最新 1 件は必ず残す`, { skip }, () => {
    const ns = Array.from({ length: 6 }, (_, i) => node(`T${i + 1}`, { firstComment: first('alice', 'x'.repeat(300), `c${i}`) }))
    const [byCount, byChars, tiny, partial, repoless] = build(bash, [
      { pages: [page(...ns)], total: 6, maxt: 2 },
      { pages: [page(...ns)], total: 6, maxc: 1500 },
      { pages: [page(...ns)], total: 6, maxc: 1 },
      { pages: [page(...ns)], total: 6, complete: 0 },
      { pages: [page(...ns)], total: 6, repo: '' },
    ])
    assert.deepEqual(byCount.threads.map((x) => x.id), ['T5', 'T6'])
    assert.equal(byCount.truncated, true)
    assert.equal(byCount.included_threads, 2)
    assert.equal(byCount.fetched_threads, 6)
    assert.ok(byChars.threads.length >= 1 && byChars.threads.length < 6)
    assert.equal(byChars.threads.at(-1).id, 'T6')
    assert.equal(byChars.truncated, true)
    assert.deepEqual(tiny.threads.map((x) => x.id), ['T6'])
    assert.equal(partial.truncated, true)
    assert.equal(partial.included_threads, 6)
    assert.equal(repoless.repo, null)
  })

  test(`[${bash}] files[] は 100 件で切り files_truncated を示す`, { skip }, () => {
    const ns = Array.from({ length: 120 }, (_, i) => node(`T${i}`, { path: `f${String(i).padStart(3, '0')}.md`, firstComment: first('alice', 'い') }))
    const [o] = build(bash, [{ pages: [page(...ns)], total: 120, maxt: 100, maxc: 60000 }])
    assert.equal(o.files.length, 100)
    assert.equal(o.files_truncated, true)
    assert.equal(o.truncated, true)
  })

  test(`[${bash}] 長いパス 100 件でも整形後の JSON は文字数の上限以内で、files[] を縮めて files_truncated を示す`, { skip }, () => {
    const long = 'd'.repeat(240)
    const ns = Array.from({ length: 100 }, (_, i) => node(`T${i}`, { path: `${long}/f${String(i).padStart(3, '0')}.md`, firstComment: first('alice', 'い') }))
    const [o] = build(bash, [{ pages: [page(...ns)], total: 100, maxt: 100, maxc: 30000 }])
    assert.ok(JSON.stringify(o).length <= 30000, String(JSON.stringify(o).length))
    assert.ok(o.files.length < 100 && o.files.length >= 1)
    assert.equal(o.files_truncated, true)
    assert.equal(o.truncated, true)
    assert.equal(o.included_threads >= 1, true)
  })
}
