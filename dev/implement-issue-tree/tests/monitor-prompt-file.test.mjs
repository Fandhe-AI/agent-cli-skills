// monitorPrompt のプロンプトファイル化（Issue #1188）の検査。
// 生の monitorPrompt（取得の呼び出し文）・展開後の文面・値の区画と本文の置き場所の一致・nonce の差し替え・読了トークンの照合（fail-closed）を確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importDefinitions, runScript, BASE_ARGS, source } from './lib/stub-run.mjs'
import { expandPromptCall, PROMPTS_DIR, promptFileToken } from './lib/prompt-expand.mjs'

const H = await importDefinitions(
  ['monitorPrompt', 'PROMPT_FILES', 'COMMON', 'MONITOR_NO_REBUTTAL_POLICY', 'BLOCK_Q', 'OBSERVE_MAX_ATTEMPTS', 'OBSERVE_CHECKS_SETTLE_MAX_ATTEMPTS'],
  'monitor-prompt-file',
)
const monitorMd = readFileSync(join(PROMPTS_DIR, 'monitor.md'), 'utf8')
const item = { number: 42, title: 'サンプル' }
const NONCE = 'zq9x1'
const PREV = 'abcdef0123456789abcdef0123456789abcdef01'
const mp = (impl, apps, conf, cma, fr = false, prev = '', nonce = NONCE) => H.monitorPrompt(item, impl, apps, conf, cma, fr, prev, nonce, 'o/r')
const good = { prNumber: 7, branch: 'feat/42-x' }
const bad = { prNumber: 7, branch: 'bad branch;' }
const placeholders = new Set([...monitorMd.matchAll(/\{\{([a-z][a-zA-Z0-9]*)\}\}/g)].map((m) => m[1]))
const keysOf = (raw) => new Set([...raw.matchAll(/^==== \{\{([a-z][a-zA-Z0-9]*)\}\} ====$/gm)].map((m) => m[1]))
const cmdsOf = (text) => text.split('\n').filter((l) => l.includes('observe-pr.sh --nonce'))
const nonceIn = (l) => /--nonce ([0-9a-z]+)/.exec(l)[1]

const combos = []
for (const apps of [[], ['a'], ['a', 'b']])
  for (const conf of [false, true])
    for (const cma of [false, true])
      for (const fr of [false, true])
        for (const prev of ['', PREV])
          for (const impl of [good, bad]) combos.push({ apps, conf, cma, fr, prev, impl })

test('生の monitorPrompt: 取得の呼び出し・COMMON・権限境界・反論禁止を持ち、期待トークンの値と手順本文を持たない', () => {
  const raw = mp(good, [], true, true)
  assert.match(raw, /^【プロンプト取得】/m)
  assert.match(raw, new RegExp(`^bash '[^']*/scripts/run-verified\\.sh' --prompt ${H.PROMPT_FILES.monitor.sha256} monitor$`, 'm'))
  assert.ok(raw.includes(H.COMMON))
  const b = raw.indexOf('resolve mutation は理由を問わず実行しない')
  assert.ok(b >= 0, '権限境界の行がインラインにある')
  assert.ok(raw.indexOf(H.MONITOR_NO_REBUTTAL_POLICY) > b, '反論禁止は権限境界の直後')
  assert.equal(raw.includes(H.PROMPT_FILES.monitor.token), false, '期待トークンを呼び出し文に書かない')
  assert.equal(raw.includes('1c. state が OPEN'), false, '手順の本文はファイルにある')
})

test('展開後: どの条件の組み合わせでも {{ が残らず、ファイルの置き場所と値の区画のキーが一致し、観測コマンドの nonce は待機なし NONCE・待機つき NONCE + w', () => {
  for (const c of combos) {
    const raw = mp(c.impl, c.apps, c.conf, c.cma, c.fr, c.prev)
    const { text, token } = expandPromptCall(raw)
    const label = JSON.stringify({ ...c, impl: c.impl.branch })
    assert.equal(text.includes('{{'), false, label)
    assert.equal(token, promptFileToken('monitor'))
    const keys = keysOf(raw)
    for (const p of placeholders) assert.ok(keys.has(p), `置き場所 {{${p}}} に値の区画が無い: ${label}`)
    for (const k of keys) assert.ok(placeholders.has(k) || monitorMd.includes(`値 ${k}`), `値の区画 ${k} を本文が読んでいない: ${label}`)
    for (const l of cmdsOf(text)) assert.equal(nonceIn(l), l.includes(' --wait') ? `${NONCE}w` : NONCE, l)
    if (c.impl === good) assert.ok(cmdsOf(text).length >= 6, label)
  }
})

test('値の区画: 条件ごとの値（branchOk・autoMerge・externalMode・各コマンド）がホストの決めた形で入る', () => {
  const val = (raw, k) => new RegExp(`^==== \\{\\{${k}\\}\\} ====\\n([\\s\\S]*?)\\n==== \\{\\{/${k}\\}\\} ====$`, 'm').exec(raw)[1]
  const r1 = mp(good, ['a', 'b'], true, true, true, PREV)
  assert.equal(val(r1, 'branchOk'), 'はい')
  assert.equal(val(r1, 'branch'), 'feat/42-x')
  assert.equal(val(r1, 'autoMerge'), 'はい')
  assert.equal(val(r1, 'externalMode'), 'あり')
  assert.equal(val(r1, 'apps'), 'a, b')
  assert.equal(val(r1, 'appBot'), '当該 App の [bot]')
  assert.match(val(r1, 'requiredCmd'), /--mode required .*--attempt 1/)
  assert.equal(val(r1, 'appCommands').split('\n').length, 2)
  assert.ok(val(r1, 'compareStep').includes(`compare/${PREV}...`))
  assert.ok(val(r1, 'rescanNote').startsWith('注意: 直前のマージ実行エージェントが'))
  const r2 = mp(bad, [], false, false)
  assert.equal(val(r2, 'branchOk'), 'いいえ')
  assert.equal(val(r2, 'branch'), '')
  assert.equal(val(r2, 'prCmd'), '（想定ブランチ名が不正のため実行しない）')
  assert.equal(val(r2, 'autoMerge'), 'いいえ')
  assert.equal(val(r2, 'externalMode'), '未確定')
  assert.equal(val(r2, 'requiredCmd'), '（autoMerge ランではないため実行しない）')
  assert.equal(val(r2, 'appCommands'), '（なし）')
  assert.equal(val(r2, 'compareStep'), '1b. （前回の HEAD sha が無いため実行しない）')
  assert.equal(val(mp(good, [], true, false), 'externalMode'), 'なし')
  assert.equal(val(mp(good, ['a'], true, false), 'appBot'), 'a[bot]')
  assert.equal(r2.includes('bad branch'), false, '不正なブランチ名は値の区画へ入れない')
})

test('再試行の nonce の書き換え（生の文字列の split / join）: 展開後のすべての観測コマンドが新しい nonce になり、手順の本文は変わらない', () => {
  for (const c of combos.filter((_, i) => i % 7 === 0)) {
    const raw = mp(c.impl, c.apps, c.conf, c.cma, c.fr, c.prev)
    const rewritten = raw.split(NONCE).join('k3m7p')
    const a = expandPromptCall(raw).text
    const b = expandPromptCall(rewritten).text
    for (const l of cmdsOf(b)) assert.equal(nonceIn(l), l.includes(' --wait') ? 'k3m7pw' : 'k3m7p', l)
    assert.equal(b, a.split(NONCE).join('k3m7p'))
  }
})

test('ドリフト検査: ファイルに直書きした定数が JS 側と一致する', () => {
  assert.ok(monitorMd.includes(H.BLOCK_Q))
  assert.ok(monitorMd.includes(`最大 ${H.OBSERVE_MAX_ATTEMPTS} 回 = およそ 10 分`))
  assert.ok(monitorMd.includes(`最大 ${H.OBSERVE_CHECKS_SETTLE_MAX_ATTEMPTS} 回 = およそ 40 分`))
  const notOpen = 'state が OPEN でなければ待機せず手順 1 の該当分岐に従う（MERGED → 即 state: ready、CLOSED → state: blocked / blockedReason: "unrecoverable"。mergeable は MERGED / CLOSED では判定に使わない）。state が OPEN かつ mergeable が "CONFLICTING" '
  assert.equal(monitorMd.split(notOpen).length - 1, 2, '3e の冒頭と待機後の 2 か所')
})

test('prompts/monitor.md: 末尾はトークン行 1 行で終わり、CR を含まない', () => {
  assert.match(monitorMd, /\n読了トークン（promptToken に返す値）: [0-9a-f]{16}\n$/)
  assert.equal(monitorMd.includes('\r'), false)
})

const stageOf = (r) => r.result.done.find((d) => d.issue === 2)
const READY = { state: 'ready', summary: 'マージ条件充足', headSha: 'a'.repeat(40) }

test('読了トークン: 一致する応答は agent-output-missing にならない（対照）', async () => {
  const r = await runScript({ args: BASE_ARGS, target: 'dist', override: (label) => (label === 'merge:#2' ? READY : undefined) })
  assert.doesNotMatch(JSON.stringify(stageOf(r)), /読了トークン/)
})

for (const [name, v] of [['欠落', undefined], ['不一致', '0'.repeat(16)], ['目印の文字列', '@@PROMPT_TOKEN:monitor@@']]) {
  test(`読了トークン: ${name}は blocked（agent-output-missing）で終端し、マージへ進まず、理由に値を出さない`, async () => {
    const r = await runScript({ args: BASE_ARGS, target: 'dist', override: (label) => (label === 'merge:#2' ? { ...READY, promptToken: v } : undefined) })
    const d = stageOf(r)
    assert.equal(d.status, 'blocked', JSON.stringify(d))
    assert.match(JSON.stringify(d), /読了トークン/)
    assert.equal(JSON.stringify(d).includes(promptFileToken('monitor')), false)
    assert.equal(r.calls.some((c) => /^(merge-exec|close):#/.test(c.opts.label)), false)
  })
}

test('照合は監視の実呼び出しの後の 1 か所だけで、合成の conflicting ラウンドの分岐の外にある', () => {
  const needle = "promptTokenOk(PROMPT_FILES, 'monitor'"
  assert.equal(source.split(needle).length - 1, 1)
  const at = source.indexOf(needle)
  assert.ok(at > source.indexOf('m = await agentRetryOnce(monitorPrompt('))
  assert.ok(at < source.indexOf('const checksApplied = applyChecksObservation('))
})
