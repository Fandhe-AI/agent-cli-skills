// args.orgWorkflows の受理条件が、ホスト（parseOrgWorkflows）と scripts/merge-gate.sh（--org-workflows の jq 検査）で食い違わないことを
// 同じ入力表で固定する（Issue #1015。merge-gate-context-parity.test.mjs と同じ手法）。
//
// 片方だけ受理する入力があると、ホストが受理した宣言をスクリプトが exit 2 で拒否して自動マージへ進めない、または逆に緩い側へ倒れる。
// スクリプト側は常に失敗する偽 gh を PATH に置き、引数検査（exit 2 = 拒否）を通ったかどうかだけを見る。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
const tmp = trackTmp(mkdtempSync(join(tmpdir(), 'iit-orgwf-parity-')))
const slicePath = join(tmp, 'defs.mjs')
writeFileSync(slicePath, `${source.slice(0, source.lastIndexOf('\n', markerIndex))}\nexport { parseOrgWorkflows }\n`)
const { parseOrgWorkflows } = await import(pathToFileURL(slicePath).href)

const fakeBin = join(tmp, 'bin')
mkdirSync(fakeBin)
writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\nexit 1\n')
chmodSync(join(fakeBin, 'gh'), 0o755)

const SHA = 'a'.repeat(40)
const P = '.github/workflows/validate.yml'
const w = (path = P, sha = SHA, extra = {}) => ({ path, sha, ...extra })
// [名前, 宣言（JSON にする値）, 期待（true = 受理）]
const TABLE = [
  ['1 件', [w()], true],
  ['空配列（宣言なし）', [], true],
  ['.yaml', [w('.github/workflows/a.yaml')], true],
  ['サブディレクトリ', [w('.github/workflows/sub/a.yml')], true],
  ['10 件', Array.from({ length: 10 }, (_, i) => w(`.github/workflows/w${i}.yml`)), true],
  ['11 件', Array.from({ length: 11 }, (_, i) => w(`.github/workflows/w${i}.yml`)), false],
  ['重複（畳む）', [w(), w()], true],
  ['未知のキー', [w(P, SHA, { ref: 'x' })], false],
  ['sha の欠落', [{ path: P }], false],
  ['path の欠落', [{ sha: SHA }], false],
  ['sha が 39 桁', [w(P, 'a'.repeat(39))], false],
  ['sha が 41 桁', [w(P, 'a'.repeat(41))], false],
  ['sha が大文字', [w(P, 'A'.repeat(40))], false],
  ['sha が 16 進でない', [w(P, 'g'.repeat(40))], false],
  ['sha が文字列でない', [w(P, 1)], false],
  ['path が workflows 外', [w('x/a.yml')], false],
  ['path が .github/workflows 直下で拡張子なし', [w('.github/workflows/a')], false],
  ['path が .txt', [w('.github/workflows/a.txt')], false],
  ['path に ..', [w('.github/workflows/../a.yml')], false],
  ['path に .', [w('.github/workflows/./a.yml')], false],
  ['path に空白', [w('.github/workflows/a b.yml')], false],
  ['path の末尾に改行', [w('.github/workflows/a.yml\n')], false],
  ['path の末尾に \\r\\n', [w('.github/workflows/a.yml\r\n')], false],
  ['path の末尾に U+2028', [w('.github/workflows/a.yml\u2028')], false],
  ['sha の末尾に \\n', [w(undefined, `${SHA}\n`)], false],
  ['path の先頭に改行', [w('\n.github/workflows/a.yml')], false],
  ['path が先頭スラッシュ', [w('/.github/workflows/a.yml')], false],
  ['path が二重スラッシュ', [w('.github/workflows//a.yml')], false],
  ['path が 200 文字', [w(`.github/workflows/${'a'.repeat(200 - 18 - 4)}.yml`)], true],
  ['path が 201 文字', [w(`.github/workflows/${'a'.repeat(201 - 18 - 4)}.yml`)], false],
  ['要素がオブジェクトでない', ['x'], false],
  ['配列でない', { path: P, sha: SHA }, false],
]

const hostAccepts = (v) => {
  try {
    parseOrgWorkflows(v)
    return true
  } catch {
    return false
  }
}

test('表の期待値はホストのパーサの実挙動と一致する（表自体の検算）', () => {
  for (const [name, v, expected] of TABLE) assert.equal(hostAccepts(v), expected, `ホスト: ${name}`)
})

test('ホストの正規化: 未指定・null・[] は宣言なし、重複は畳み、2 キーだけに揃える', () => {
  assert.deepEqual(parseOrgWorkflows(undefined), [])
  assert.deepEqual(parseOrgWorkflows(null), [])
  assert.deepEqual(parseOrgWorkflows([]), [])
  assert.deepEqual(parseOrgWorkflows([w(), w(), w('.github/workflows/b.yml')]), [w(), w('.github/workflows/b.yml')])
})

if (!toolExists('jq')) {
  test('jq が無い環境ではスクリプト側の照合を飛ばす', { skip: true }, () => {})
} else {
  for (const bash of availableBashes()) {
    test(`merge-gate.sh（${bash}）の --org-workflows 検査はホストと同じ入力表で一致する`, async () => {
      const results = await Promise.all(
        TABLE.map(async ([name, v, expected]) => {
          const r = await spawnAsync(
            bash,
            [SCRIPT, '--nonce', 'n1', '--pr', '5', '--base', 'main', '--repo', 'o/r', '--org-workflows', JSON.stringify(v)],
            { env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` } },
          )
          return { name, expected, status: r.status, stderr: r.stderr }
        }),
      )
      for (const { name, expected, status, stderr } of results) {
        assert.equal(status !== 2, expected, `スクリプト: ${name}（exit ${status} / ${stderr}）`)
      }
    })
  }
}
