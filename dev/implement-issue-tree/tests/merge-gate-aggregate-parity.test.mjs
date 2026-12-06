// args.aggregateChecks の受理条件が、ホスト（parseAggregateChecks）と scripts/merge-gate.sh（--aggregate-checks の jq 検査）で食い違わないことを
// 同じ入力表で固定する（Issue #1120。merge-gate-orgwf-parity.test.mjs と同じ手法）。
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
const SCRIPT = join(HERE, '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'merge-gate.sh')
const SRC = join(HERE, '..', 'scripts', 'implement-issue-tree.src.js')
const MARKER = '__IMPLEMENT_ISSUE_TREE_DRIVER_START__'

const source = readFileSync(SRC, 'utf8')
const markerIndex = source.indexOf(MARKER)
assert.ok(markerIndex >= 0, `テスト境界マーカー ${MARKER} が無い`)
const tmp = trackTmp(mkdtempSync(join(tmpdir(), 'iit-agg-parity-')))
const slicePath = join(tmp, 'defs.mjs')
writeFileSync(slicePath, `${source.slice(0, source.lastIndexOf('\n', markerIndex))}\nexport { parseAggregateChecks }\n`)
const { parseAggregateChecks } = await import(pathToFileURL(slicePath).href)

const fakeBin = join(tmp, 'bin')
mkdirSync(fakeBin)
const callsLog = join(tmp, 'calls.log')
writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh\necho "$*" >> '${callsLog}'\nexit 1\n`)
chmodSync(join(fakeBin, 'gh'), 0o755)

// [名前, 宣言（JSON にする値）, 期待（true = 受理）]
const TABLE = [
  ['1 件', ['ci-complete'], true],
  ['空配列（宣言なし）', [], true],
  ['スラッシュと空白を含む名前', ['ai-review / ai-review-gate'], true],
  ['2 件', ['ci-complete', 'ai-review / ai-review-gate'], true],
  ['10 件', Array.from({ length: 10 }, (_, i) => `c${i}`), true],
  ['11 件', Array.from({ length: 11 }, (_, i) => `c${i}`), false],
  ['重複（畳む）', ['ci', 'ci'], true],
  ['255 文字', ['a'.repeat(255)], true],
  ['256 文字', ['a'.repeat(256)], false],
  ['日本語の名前', ['集約チェック'], true],
  ['内部の空白', ['a  b'], true],
  ['空文字', [''], false],
  ['前の空白', [' ci'], false],
  ['後ろの空白', ['ci '], false],
  ['前のタブ', ['\tci'], false],
  ['後ろの NBSP', ['ci '], false],
  ['前の U+3000', ['　ci'], false],
  ['前の U+FEFF', ['﻿ci'], false],
  ['改行を含む', ['a\nb'], false],
  ['BEL を含む', ['a\u0007b'], false],
  ['U+2028 を含む', ['a b'], false],
  ['U+2029 を含む', ['a b'], false],
  ['数値の要素', [1], false],
  ['null の要素', [null], false],
  ['オブジェクトの要素', [{ name: 'ci' }], false],
  ['配列でない（文字列）', 'ci', false],
  ['配列でない（オブジェクト）', { ci: 1 }, false],
]

const hostAccepts = (v) => {
  try {
    parseAggregateChecks(v)
    return true
  } catch {
    return false
  }
}

test('表の期待値はホストのパーサの実挙動と一致する（表自体の検算）', () => {
  for (const [name, v, expected] of TABLE) assert.equal(hostAccepts(v), expected, `ホスト: ${name}`)
})

test('ホストの正規化: 未指定・null・[] は宣言なし、重複は畳んで順を保つ', () => {
  assert.deepEqual(parseAggregateChecks(undefined), [])
  assert.deepEqual(parseAggregateChecks(null), [])
  assert.deepEqual(parseAggregateChecks([]), [])
  assert.deepEqual(parseAggregateChecks(['b', 'a', 'b', 'c', 'a']), ['b', 'a', 'c'])
})

if (!toolExists('jq')) {
  test('jq が無い環境ではスクリプト側の照合を飛ばす', { skip: true }, () => {})
} else {
  for (const bash of availableBashes()) {
    test(`merge-gate.sh（${bash}）の --aggregate-checks 検査はホストと同じ入力表で一致する`, async () => {
      const results = await Promise.all(
        TABLE.map(async ([name, v, expected]) => {
          const r = await spawnAsync(
            bash,
            [SCRIPT, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--aggregate-checks', JSON.stringify(v)],
            { env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` } },
          )
          return { name, expected, status: r.status, stdout: r.stdout, stderr: r.stderr }
        }),
      )
      for (const { name, expected, status, stderr } of results) {
        assert.equal(status !== 2, expected, `スクリプト: ${name}（exit ${status} / ${stderr}）`)
      }
      for (const { name, expected, status, stdout } of results) {
        if (!expected) assert.equal(stdout, '', `形式不正は封筒を出さない: ${name}（exit ${status}）`)
      }
    })

    test(`merge-gate.sh（${bash}）: 形式不正の宣言は gh を 1 回も呼ばない`, async () => {
      writeFileSync(callsLog, '')
      const r = await spawnAsync(bash, [SCRIPT, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--aggregate-checks', '[1]'], {
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` },
      })
      assert.equal(r.status, 2)
      assert.equal(existsSync(callsLog) ? readFileSync(callsLog, 'utf8') : '', '')
    })
  }
}
