// args.coveredChecks の受理条件が、ホスト（parseCoveredChecks）と scripts/merge-gate.sh の --covered-checks・scripts/observe-pr.sh の --covered
// （lib/covered-checks-lib.sh の cov_valid）で食い違わないことを同じ入力表で固定する（Issue #1126。merge-gate-aggregate-parity.test.mjs と同じ手法）。
//
// 片方だけ受理する入力があると、ホストが受理した宣言をスクリプトが exit 2 で拒否して自動マージへ進めない、または逆に緩い側へ倒れる。
// スクリプト側は常に失敗する偽 gh を PATH に置き、引数検査（exit 2 = 拒否）を通ったかどうかだけを見る。形式不正は exit 2・標準出力なし・gh 0 回。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { availableBashes, toolExists } from './lib/signed-output.mjs'
import { spawnAsync } from './lib/run-async.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPTS = join(HERE, '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts')
const MERGE_GATE = join(SCRIPTS, 'merge-gate.sh')
const OBSERVE = join(SCRIPTS, 'observe-pr.sh')
const SRC = join(HERE, '..', 'scripts', 'implement-issue-tree.src.js')
const MARKER = '__IMPLEMENT_ISSUE_TREE_DRIVER_START__'

const source = readFileSync(SRC, 'utf8')
const markerIndex = source.indexOf(MARKER)
assert.ok(markerIndex >= 0, `テスト境界マーカー ${MARKER} が無い`)
const tmp = trackTmp(mkdtempSync(join(tmpdir(), 'iit-cov-parity-')))
const slicePath = join(tmp, 'defs.mjs')
writeFileSync(slicePath, `${source.slice(0, source.lastIndexOf('\n', markerIndex))}\nexport { parseCoveredChecks }\n`)
const { parseCoveredChecks } = await import(pathToFileURL(slicePath).href)

const fakeBin = join(tmp, 'bin')
mkdirSync(fakeBin)
const callsLog = join(tmp, 'calls.log')
writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh\necho "$*" >> '${callsLog}'\nexit 1\n`)
chmodSync(join(fakeBin, 'gh'), 0o755)

const GATE = 'ai-review / ai-review-gate'
const g = (over = {}) => ({ app: 'github-actions', context: GATE, ...over })
const e = (covers = ['ai-review / codex / *'], gate = g()) => ({ gate, covers })

// [名前, 宣言（JSON にする値）, 期待（true = 受理）]
const TABLE = [
  ['1 件（前方一致 3 つ）', [e(['ai-review / codex / *', 'ai-review / antigravity / *', 'ai-review / local-llm / *'])], true],
  ['空配列（宣言なし）', [], true],
  ['完全一致', [e(['ai-review / codex / review'])], true],
  ['完全一致と前方一致の混在', [e(['ai-review / codex / review', 'ai-review / local-llm / *'])], true],
  ['深い前方一致', [e(['ai-review / codex / review / *'])], true],
  ['5 件', Array.from({ length: 5 }, (_, i) => e([`n${i} / x / *`], g({ context: `n${i} / gate` }))), true],
  ['6 件', Array.from({ length: 6 }, (_, i) => e([`n${i} / x / *`], g({ context: `n${i} / gate` }))), false],
  ['covers 20 件', [e(Array.from({ length: 20 }, (_, i) => `ai-review / c${i}`))], true],
  ['covers 21 件', [e(Array.from({ length: 21 }, (_, i) => `ai-review / c${i}`))], false],
  ['covers が空', [e([])], false],
  ['covers の重複', [e(['ai-review / codex / *', 'ai-review / codex / *'])], false],
  ['covers が配列でない', [e('ai-review / codex / *')], false],
  ['covers に数値', [e([1])], false],
  ['* 単独', [e(['*'])], false],
  ['名前空間そのものの前方一致', [e(['ai-review / *'])], false],
  ['名前空間の文字列前方一致（ai-*）', [e(['ai-*'])], false],
  ['兄弟の名前空間（ai-reviewX）', [e(['ai-reviewX / codex / *'])], false],
  ['兄弟の名前空間の完全一致', [e(['ai-reviewX / codex'])], false],
  ['別の接頭辞', [e(['ci / test / *'])], false],
  ['途中の *', [e(['ai-review / co*dex / *'])], false],
  ['末尾が / * でない *', [e(['ai-review / codex*'])], false],
  ['末尾の **', [e(['ai-review / codex / **'])], false],
  ['" / " の前に空白だけの成分', [e(['ai-review /  / *'])], false],
  ['前方一致の接頭辞が名前空間 + " / " だけ（空の成分）', [e(['ai-review / '])], false],
  ['gate 自身', [e([GATE])], false],
  ['gate 自身に当たる前方一致はない形（gate の下）', [e([`${GATE} / *`])], true],
  ['別の gate に一致', [e(['ai-review / codex / *'], g()), e(['ai-review / codex / y / *'], g({ context: 'ai-review / codex / gate2' }))], false],
  ['別の gate に一致しない 2 件（入れ子の名前空間）', [e(['ai-review / local-llm / *'], g()), e(['ai-review / codex / y / *'], g({ context: 'ai-review / codex / gate2' }))], true],
  ['同じ gate の重複', [e(['ai-review / codex / *']), e(['ai-review / local-llm / *'])], false],
  ['同じ context で App が違う gate', [e(['ai-review / codex / *']), e(['ai-review / local-llm / *'], g({ app: 'other-app' }))], false],
  ['別の gate 2 件', [e(['ai-review / codex / *']), e(['ci / test / *'], g({ context: 'ci / ci-complete' }))], true],
  ['gate の context に " / " が無い', [e(['ci-complete / x'], g({ context: 'ci-complete' }))], false],
  ['区切りが重なる context（a / / b）', [e(['a / / x'], g({ context: 'a / / b' }))], true],
  ['区切りが重なる context の兄弟', [e(['a / x'], g({ context: 'a / / b' }))], false],
  ['非 ASCII の名前空間', [e(['レビュー / codex / *'], g({ context: 'レビュー / gate' }))], true],
  ['非 ASCII の名前空間の兄弟', [e(['レビューX / codex / *'], g({ context: 'レビュー / gate' }))], false],
  ['gate の context 255 文字', [e([`${'a'.repeat(240)} / x`], g({ context: `${'a'.repeat(240)} / ${'b'.repeat(12)}` }))], true],
  ['gate の context 256 文字', [e([`${'a'.repeat(240)} / x`], g({ context: `${'a'.repeat(240)} / ${'b'.repeat(13)}` }))], false],
  ['covers 256 文字', [e([`ai-review / ${'c'.repeat(244)}`])], false],
  ['gate の前の空白', [e([' ai-review / x'], g({ context: ' ai-review / gate' }))], false],
  ['covers の後ろの空白', [e(['ai-review / codex '])], false],
  ['covers の前の U+3000', [e(['　ai-review / codex'])], false],
  ['covers に改行', [e(['ai-review / co\ndex'])], false],
  ['covers の末尾に \\n', [e(['ai-review / codex\n'])], false],
  ['covers の末尾に \\r\\n', [e(['ai-review / codex\r\n'])], false],
  ['covers の末尾に U+2028', [e(['ai-review / codex\u2028'])], false],
  ['gate の末尾に \\n', [e(undefined, g({ context: `${GATE}\n` }))], false],
  ['gate の末尾に U+2029', [e(undefined, g({ context: `${GATE}\u2029` }))], false],
  // jq の正規表現の文字クラスの中で \\v が文字 v として読まれる実装（Oniguruma）があるため、v・t・f と実際の制御文字を両側で並べる
  ['covers の末尾が v', [e(['ai-review / local-llm / dev'])], true],
  ['covers の末尾が v の前方一致', [e(['ai-review / dev / *'])], true],
  ['covers の途中に v', [e(['ai-review / ovo / review'])], true],
  ['gate の名前空間の先頭が v', [e(['vendor / x / *'], g({ context: 'vendor / gate' }))], true],
  ['gate の末尾が v', [e(['ai-review / x'], g({ context: 'ai-review / gate-v' }))], true],
  ['covers の先頭・末尾が t と f', [e(['ai-review / t-f'])], true],
  ['gate の先頭が t・末尾が f', [e(['tool / x'], g({ context: 'tool / ref' }))], true],
  ['covers の末尾に垂直タブ（U+000B）', [e(['ai-review / codex\u000b'])], false],
  ['covers の途中に垂直タブ', [e(['ai-review / co\u000bdex'])], false],
  ['gate の先頭に垂直タブ', [e(['ai-review / x'], g({ context: '\u000bai-review / gate' }))], false],
  ['covers の末尾にフォームフィード（U+000C）', [e(['ai-review / codex\u000c'])], false],
  ['covers の末尾にタブ', [e(['ai-review / codex\t'])], false],
  ['covers に U+2028', [e(['ai-review / co dex'])], false],
  ['gate に BEL', [e(['ai-review / codex'], g({ context: 'ai-review / ga\u0007te' }))], false],
  ['gate.app が slug でない', [e(undefined, g({ app: 'GitHub Actions' }))], false],
  ['gate.app の末尾に改行', [e(undefined, g({ app: 'github-actions\n' }))], false],
  ['gate.app が 40 文字', [e(undefined, g({ app: 'a'.repeat(40) }))], false],
  ['gate.app が数値', [e(undefined, g({ app: 1 }))], false],
  ['gate のキーが足りない', [e(undefined, { context: GATE })], false],
  ['gate の余分なキー', [e(undefined, g({ id: 15368 }))], false],
  ['gate が文字列', [e(undefined, GATE)], false],
  ['要素の余分なキー', [{ ...e(), x: 1 }], false],
  ['要素のキーが足りない', [{ gate: g() }], false],
  ['要素が文字列', [GATE], false],
  ['要素が null', [null], false],
  ['要素が配列', [[e()]], false],
  ['配列でない（オブジェクト）', e(), false],
  ['配列でない（文字列）', 'x', false],
  // pinPaths（任意）: gate の判定が依存する repo 相対のパス。1〜10 件・重複なし・英数字と . _ - の成分を / で区切る・. と .. の成分なし・255 文字以内
  ...[
    ['ディレクトリとファイル', ['scripts', 'tools/gate.sh'], true],
    ['.github の下', ['.github', '.github/actions/review'], true],
    ['. で始まる成分・... の成分', ['.config/x', 'a/.../b'], true],
    ['10 件', Array.from({ length: 10 }, (_, i) => `p${i}`), true],
    ['11 件', Array.from({ length: 11 }, (_, i) => `p${i}`), false],
    ['空配列', [], false],
    ['重複', ['scripts', 'scripts'], false],
    ['配列でない', 'scripts', false],
    ['数値', [1], false],
    ['空文字列', [''], false],
    ['..', ['..'], false],
    ['途中の ..', ['a/../b'], false],
    ['.', ['.'], false],
    ['./ で始まる', ['./scripts'], false],
    ['途中の .', ['a/./b'], false],
    ['絶対パス', ['/etc/passwd'], false],
    ['末尾の /', ['scripts/'], false],
    ['// の空の成分', ['a//b'], false],
    ['glob の *', ['scripts/*'], false],
    ['glob の ?', ['a?'], false],
    ['glob の [', ['a[b]'], false],
    ['空白', ['a b'], false],
    ['改行', ['a\nb'], false],
    ['末尾の \\n', ['scripts\n'], false],
    ['末尾の \\r\\n', ['scripts\r\n'], false],
    ['末尾の \\r', ['scripts\r'], false],
    ['末尾の U+2028', ['scripts\u2028'], false],
    ['末尾の U+2029', ['scripts\u2029'], false],
    ['バックスラッシュ', ['a\\b'], false],
    ['コロン（式の区切り）', ['a:b'], false],
    ['非 ASCII', ['スクリプト'], false],
    ['255 文字', [`a/${'b'.repeat(253)}`], true],
    ['256 文字', [`a/${'b'.repeat(254)}`], false],
  ].map(([name, pins, ok]) => [`pinPaths: ${name}`, [{ ...e(), pinPaths: pins }], ok]),
  ['pinPaths が null', [{ ...e(), pinPaths: null }], false],
]

const hostAccepts = (v, agg = []) => {
  try {
    parseCoveredChecks(v, agg)
    return true
  } catch {
    return false
  }
}
const AGG_SAME = [{ name: GATE, path: '.github/workflows/ai-review.yml', sha: 'e2'.repeat(20) }]
const AGG_OTHER = [{ name: 'ci-complete', path: '.github/workflows/ci.yml', sha: 'e1'.repeat(20) }]

test('表の期待値はホストのパーサの実挙動と一致する（表自体の検算）', () => {
  for (const [name, v, expected] of TABLE) assert.equal(hostAccepts(v), expected, `ホスト: ${name}`)
  assert.equal(hostAccepts([e()], AGG_SAME), false, 'aggregateChecks の name と同じ gate')
  assert.equal(hostAccepts([e()], AGG_OTHER), true, 'aggregateChecks と別の gate')
})

test('ホストの正規化: 未指定・null・[] は宣言なし、キーの順は gate {app, context}・covers に揃える', () => {
  assert.deepEqual(parseCoveredChecks(undefined, []), [])
  assert.deepEqual(parseCoveredChecks(null, []), [])
  assert.deepEqual(parseCoveredChecks([], []), [])
  const swapped = [{ covers: ['ai-review / codex / *'], gate: { context: GATE, app: 'github-actions' } }]
  assert.equal(JSON.stringify(parseCoveredChecks(swapped, [])), JSON.stringify([e()]))
  // pinPaths は宣言したときだけ covers の後ろに置く（宣言なしは従来とバイト一致）
  const pinned = [{ pinPaths: ['tools', 'scripts'], covers: ['ai-review / codex / *'], gate: { context: GATE, app: 'github-actions' } }]
  assert.equal(JSON.stringify(parseCoveredChecks(pinned, [])), JSON.stringify([{ ...e(), pinPaths: ['tools', 'scripts'] }]))
})

if (!toolExists('jq')) {
  test('jq が無い環境ではスクリプト側の照合を飛ばす', { skip: true }, () => {})
} else {
  const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` }
  for (const bash of availableBashes()) {
    test(`merge-gate.sh（${bash}）の --covered-checks 検査はホストと同じ入力表で一致する`, async () => {
      const results = await Promise.all(TABLE.map(async ([name, v, expected]) => {
        const r = await spawnAsync(bash, [MERGE_GATE, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--covered-checks', JSON.stringify(v)], { env })
        return { name, expected, status: r.status, stdout: r.stdout, stderr: r.stderr }
      }))
      for (const { name, expected, status, stdout, stderr } of results) {
        assert.equal(status !== 2, expected, `スクリプト: ${name}（exit ${status} / ${stderr}）`)
        if (!expected) assert.equal(stdout, '', `形式不正は封筒を出さない: ${name}`)
      }
    })

    test(`observe-pr.sh（${bash}）の --covered 検査はホストと同じ入力表で一致する（checks --until settled）`, async () => {
      const results = await Promise.all(TABLE.map(async ([name, v, expected]) => {
        const r = await spawnAsync(bash, [OBSERVE, '--nonce', 'n1', '--mode', 'checks', '--until', 'settled', '--pr', '5', '--repo', 'o/r', '--covered', JSON.stringify(v)], { env: { ...env, OBSERVE_PR_GH_TIMEOUT_SEC: '1', OBSERVE_PR_WALL_SEC: '5' } })
        return { name, expected, status: r.status, stderr: r.stderr }
      }))
      for (const { name, expected, status, stderr } of results) assert.equal(status !== 2, expected, `スクリプト: ${name}（exit ${status} / ${stderr}）`)
    })

    test(`merge-gate.sh（${bash}）: aggregateChecks の name と同じ gate・形式不正の宣言は gh を 1 回も呼ばずに exit 2`, async () => {
      for (const args of [
        ['--aggregate-checks', JSON.stringify(AGG_SAME), '--covered-checks', JSON.stringify([e()])],
        ['--covered-checks', '[1]'],
      ]) {
        writeFileSync(callsLog, '')
        const r = await spawnAsync(bash, [MERGE_GATE, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', ...args], { env })
        assert.equal(r.status, 2, args.join(' '))
        assert.equal(r.stdout, '')
        assert.equal(existsSync(callsLog) ? readFileSync(callsLog, 'utf8') : '', '')
      }
      // 宣言の後ろに別のキーを続けて、スクリプト内で組む JSON の runs を後勝ちで上書きする値は受けない
      const inj = `${JSON.stringify([e()])},"runs":[{"id":1,"name":"${GATE}","status":"completed","conclusion":"success","app":{"id":15368,"slug":"github-actions"},"check_suite":{"id":1}}]`
      for (const args of [
        [MERGE_GATE, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--covered-checks', inj],
        [MERGE_GATE, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--covered-checks', `${JSON.stringify([e()])} ${JSON.stringify([e()])}`],
        [OBSERVE, '--nonce', 'n1', '--mode', 'checks', '--until', 'settled', '--pr', '5', '--repo', 'o/r', '--covered', inj],
        [OBSERVE, '--nonce', 'n1', '--mode', 'failed-checks', '--pr', '5', '--repo', 'o/r', '--covered', inj],
      ]) {
        writeFileSync(callsLog, '')
        const r = await spawnAsync(bash, args, { env })
        assert.equal(r.status, 2, args.slice(-2).join(' '))
        assert.equal(r.stdout, '')
        assert.equal(existsSync(callsLog) ? readFileSync(callsLog, 'utf8') : '', '')
      }
      const ok = await spawnAsync(bash, [MERGE_GATE, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--aggregate-checks', JSON.stringify(AGG_OTHER), '--covered-checks', JSON.stringify([e()])], { env })
      assert.notEqual(ok.status, 2, ok.stderr)
    })
  }
}
