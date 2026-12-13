// reviewPrompt のプロンプトファイル化（Issue #1190）の検査。
// 生の reviewPrompt（担当文・COMMON・判定のみの固定文が取得の呼び出し文より前）・モードごとの展開後の文面・
// 読了トークンの照合（通常と専用を別々に。不一致は failed・pr: 0 で fix を起動しない）を確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importDefinitions, runScript, BASE_ARGS, source } from './lib/stub-run.mjs'
import { expandPromptCall, PROMPTS_DIR, promptFileToken, withoutModeSection } from './lib/prompt-expand.mjs'

const H = await importDefinitions(['reviewPrompt', 'PROMPT_FILES', 'COMMON'], 'review-prompt-file')
const md = readFileSync(join(PROMPTS_DIR, 'review.md'), 'utf8')
const item = { number: 42, title: 'サンプル' }
const impl = { branch: 'fix/42-x' }
const keysOf = (raw) => new Set([...raw.matchAll(/^==== \{\{([a-z][a-zA-Z0-9]*)\}\} ====$/gm)].map((m) => m[1]))
const placeholders = new Set([...md.matchAll(/\{\{([a-z][a-zA-Z0-9]*)\}\}/g)].map((m) => m[1]))

test('生の reviewPrompt: 担当文・COMMON・判定のみの固定文が取得の呼び出し文より前にあり、期待トークンと手順本文を持たない', () => {
  for (const sec of [false, true]) {
    const raw = H.reviewPrompt(item, impl, sec)
    const call = raw.indexOf('【プロンプト取得】')
    assert.ok(call > 0)
    for (const part of [H.COMMON, '本エージェントは判定のみを行い、コードの変更・コミット・push は行わない。']) assert.ok(raw.indexOf(part) >= 0 && raw.indexOf(part) < call, part.slice(0, 20))
    assert.match(raw, new RegExp(`^bash '[^']*/scripts/run-verified\\.sh' --prompt ${H.PROMPT_FILES.review.sha256} review$`, 'm'))
    assert.equal(raw.includes(H.PROMPT_FILES.review.token), false, '期待トークンを呼び出し文に書かない')
    assert.equal(raw.includes('git fetch origin'), false, '手順の本文はファイルにある')
  }
})

test('展開後: モードごとに {{ が残らず、置き場所と区画のキーが一致し、もう一方の観点が出ない。トークンが一致する', () => {
  for (const sec of [false, true]) {
    const raw = H.reviewPrompt(item, impl, sec)
    const { text, token } = expandPromptCall(raw)
    assert.equal(text.includes('{{'), false)
    assert.equal(token, promptFileToken('review'))
    const keys = keysOf(raw)
    for (const p of placeholders) assert.ok(keys.has(p), `置き場所 {{${p}}} に値の区画が無い`)
    for (const k of keys) assert.ok(placeholders.has(k) || md.includes(`値 ${k}`), `値の区画 ${k} を本文が読んでいない`)
    const mine = withoutModeSection(withoutModeSection(text, sec ? 'quality' : 'security'), 'none')
    assert.equal(/セキュリティに限る/.test(mine), sec)
    assert.equal(/実装品質（設計・可読性/.test(mine), !sec)
    assert.equal(/implement-review スキルに従い/.test(mine), !sec)
  }
})

test('展開後の手順: origin/<base> の 3 点ドット・blocked で終える条件・push は行わない', () => {
  const text = expandPromptCall(H.reviewPrompt(item, impl)).text
  assert.match(text, /git diff origin\/main\.\.\.HEAD/)
  assert.match(text, /fetch が失敗した場合/)
  assert.match(text, /state: "blocked"/)
  assert.match(text, /コードの変更・コミット・push は行わない/)
  assert.match(text, /ブランチ名は "fix\/42-x"/)
})

test('ドリフト検査: 読了トークン行で終わり、開発側の issue 番号・CR を書かない', () => {
  assert.match(md, /\n読了トークン（promptToken に返す値）: [0-9a-f]{16}\n$/)
  assert.doesNotMatch(md, /#\d+/)
  assert.equal(md.includes('\r'), false)
})

const stageOf = (r) => r.result.done.find((d) => d.issue === 3)
const NF = { state: 'needs-fix', highestSeverity: 'high', summary: '指摘あり', worktreePath: '/repo/wt/r3' }

test('Review の読了トークン: 一致する応答は従来どおり（needs-fix なら fix へ）進む（対照）', async () => {
  let fixes = 0
  const r = await runScript({
    args: BASE_ARGS,
    leaves: [3],
    target: 'dist',
    override: (label) => {
      if (label === 'review:#3' && fixes === 0) return NF
      if (label === 'fix:#3') {
        fixes += 1
        return { pushed: false, summary: 'fix', worktreePath: '/repo/wt/f1' }
      }
      return undefined
    },
  })
  assert.equal(fixes, 1)
  assert.doesNotMatch(JSON.stringify(stageOf(r)), /読了トークン/)
})

for (const [name, v] of [['欠落', undefined], ['不一致', '0'.repeat(16)], ['目印の文字列', '@@PROMPT_TOKEN:review@@']]) {
  for (const side of ['review', 'security-review']) {
    test(`Review の読了トークン: ${side} の${name}は failed・pr: 0 で終端し、fix も PR 作成も起動せず、理由に値を出さない`, async () => {
      const r = await runScript({
        args: { ...BASE_ARGS, securityReview: true },
        leaves: [3],
        target: 'dist',
        override: (label) => {
          if (label === `${side}:#3`) return { ...NF, state: 'ok', highestSeverity: 'none', promptToken: v }
          return undefined
        },
      })
      const d = stageOf(r)
      assert.equal(d.status, 'failed', JSON.stringify(d))
      assert.match(JSON.stringify(d), side === 'review' ? /通常の Review/ : /セキュリティ専用の Review/)
      assert.match(JSON.stringify(d), /読了トークン/)
      assert.equal(JSON.stringify(d).includes('欠落'), name === '欠落', '欠落と不一致で理由が分かれる')
      assert.equal(JSON.stringify(d).includes(promptFileToken('review')), false)
      assert.equal(r.calls.some((c) => /^(fix|pr-create):#3/.test(c.opts.label)), false)
      assert.equal(r.calls.filter((c) => c.opts.label === 'review:#3').length, name === '欠落' ? 2 : 1, '欠落だけ 1 回呼び直し、なお欠落なら failed。不一致は呼び直さない')
    })
  }
}

for (const side of ['review', 'security-review']) {
  test(`Review の読了トークン: ${side} の欠落は同じラウンドを 1 回だけ呼び直し、取り直しで一致すれば従来どおり進む（Review の残り回数を消費しない）`, async () => {
    let n = 0
    const r = await runScript({
      args: { ...BASE_ARGS, securityReview: true },
      leaves: [3],
      target: 'dist',
      override: (label) => {
        if (label === `${side}:#3` && n++ === 0) return { ...NF, state: 'ok', highestSeverity: 'none', promptToken: undefined }
        return undefined
      },
    })
    const d = stageOf(r)
    assert.notEqual(d.status, 'failed', JSON.stringify(d))
    assert.equal(r.calls.filter((c) => c.opts.label === 'review:#3').length, 2)
    assert.equal(r.calls.filter((c) => c.opts.label === 'security-review:#3').length, 2)
    assert.equal(r.calls.some((c) => /^pr-create:#3/.test(c.opts.label)), true)
  })
}

test('欠落の呼び直しは issue 内で 1 回まで: 2 ラウンド目でも欠落なら failed', async () => {
  let reviews = 0
  const r = await runScript({
    args: BASE_ARGS,
    leaves: [3],
    target: 'dist',
    override: (label) => {
      if (label === 'review:#3') {
        reviews += 1
        if (reviews === 1) return { ...NF, promptToken: undefined }
        if (reviews === 2) return NF
        return { ...NF, promptToken: undefined }
      }
      if (label === 'fix:#3') return { pushed: false, summary: 'fix', worktreePath: '/repo/wt/f1' }
      return undefined
    },
  })
  assert.equal(stageOf(r).status, 'failed')
  assert.equal(reviews, 3)
})

test('照合は Review の実呼び出しの後・combineReviews の前（結果の他のフィールドを読む前）の 1 か所にある', () => {
  const needle = "promptTokenOk(PROMPT_FILES, 'review'"
  assert.equal(source.split(needle).length - 1, 2, '通常と専用を別々に照合する（同じ式の中の 2 か所）')
  const at = source.indexOf(needle)
  assert.ok(at > source.indexOf('throw reviewRejection.reason'))
  assert.ok(at < source.indexOf('r = combineReviews(rMain, rSec)'))
  assert.ok(at < source.indexOf("if (r?.state === 'ok')"))
})
