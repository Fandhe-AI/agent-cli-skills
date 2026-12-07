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

const SHA = 'e1'.repeat(20)
const P = '.github/workflows/ci.yml'
const e = (over = {}) => ({ name: 'ci-complete', path: P, sha: SHA, ...over })

// [名前, 宣言（JSON にする値）, 期待（true = 受理）]
const TABLE = [
  ['1 件', [e()], true],
  ['空配列（宣言なし）', [], true],
  ['スラッシュと空白を含む名前', [e({ name: 'ai-review / ai-review-gate' })], true],
  ['2 件', [e(), e({ name: 'ai-review / ai-review-gate', path: '.github/workflows/ai-review.yml' })], true],
  ['10 件', Array.from({ length: 10 }, (_, i) => e({ name: `c${i}` })), true],
  ['11 件', Array.from({ length: 11 }, (_, i) => e({ name: `c${i}` })), false],
  ['完全に同じ要素の重複（畳む）', [e(), e()], true],
  ['同じ name に別の sha', [e(), e({ sha: 'f0'.repeat(20) })], false],
  ['同じ name に別の path', [e(), e({ path: '.github/workflows/other.yml' })], false],
  ['別の name が同じ path・sha', [e(), e({ name: 'other' })], true],
  ['name 255 文字', [e({ name: 'a'.repeat(255) })], true],
  ['name 256 文字', [e({ name: 'a'.repeat(256) })], false],
  ['日本語の name', [e({ name: '集約チェック' })], true],
  ['name の内部の空白', [e({ name: 'a  b' })], true],
  ['name が空文字', [e({ name: '' })], false],
  ['name の前の空白', [e({ name: ' ci' })], false],
  ['name の後ろの空白', [e({ name: 'ci ' })], false],
  ['name の末尾が v（jq の \\v を文字 v と読む実装への回帰）', [e({ name: 'ci / dev' })], true],
  ['name の先頭が v', [e({ name: 'vet' })], true],
  ['name の末尾の垂直タブ（U+000B）', [e({ name: 'ci\u000b' })], false],
  ['name の前のタブ', [e({ name: '\tci' })], false],
  ['name の後ろの NBSP', [e({ name: 'ci\u00a0' })], false],
  ['name の前の U+3000', [e({ name: '\u3000ci' })], false],
  ['name の前の U+FEFF', [e({ name: '\ufeffci' })], false],
  ['name に改行', [e({ name: 'a\nb' })], false],
  ['name に BEL', [e({ name: 'a\u0007b' })], false],
  ['name に U+2028', [e({ name: 'a\u2028b' })], false],
  ['name に U+2029', [e({ name: 'a\u2029b' })], false],
  ['name が数値', [e({ name: 1 })], false],
  ['name が null', [e({ name: null })], false],
  ['文字列の要素（旧形式）', ['ci-complete'], false],
  ['数値の要素', [1], false],
  ['null の要素', [null], false],
  ['配列の要素', [[e()]], false],
  ['sha が無い', [{ name: 'ci', path: P }], false],
  ['path が無い', [{ name: 'ci', sha: SHA }], false],
  ['name が無い', [{ path: P, sha: SHA }], false],
  ['余分なキー', [{ ...e(), x: 1 }], false],
  ['path が .yaml', [e({ path: '.github/workflows/ci.yaml' })], true],
  ['path のサブディレクトリ', [e({ path: '.github/workflows/sub/ci.yml' })], true],
  ['path が .github/workflows の外', [e({ path: 'ci.yml' })], false],
  ['path が .github/workflow（綴り違い）', [e({ path: '.github/workflow/ci.yml' })], false],
  ['path の拡張子が .txt', [e({ path: '.github/workflows/ci.txt' })], false],
  ['path に ..', [e({ path: '.github/workflows/../ci.yml' })], false],
  ['path に .', [e({ path: '.github/workflows/./ci.yml' })], false],
  ['path に空白', [e({ path: '.github/workflows/c i.yml' })], false],
  ['path に改行', [e({ path: '.github/workflows/ci.yml\n' })], false],
  ['path が 200 文字', [e({ path: `.github/workflows/${'a'.repeat(200 - 18 - 4)}.yml` })], true],
  ['path が 201 文字', [e({ path: `.github/workflows/${'a'.repeat(201 - 18 - 4)}.yml` })], false],
  ['path が数値', [e({ path: 1 })], false],
  ['sha が 39 桁', [e({ sha: 'a'.repeat(39) })], false],
  ['sha が 41 桁', [e({ sha: 'a'.repeat(41) })], false],
  ['sha が大文字', [e({ sha: 'A'.repeat(40) })], false],
  ['sha が 16 進でない', [e({ sha: 'g'.repeat(40) })], false],
  ['sha が ref 名', [e({ sha: 'main' })], false],
  ['sha の末尾に改行', [e({ sha: `${SHA}\n` })], false],
  ['sha の末尾に \\r\\n', [e({ sha: `${SHA}\r\n` })], false],
  ['name の末尾に \\n', [e({ name: 'ci-complete\n' })], false],
  ['name の末尾に \\r\\n', [e({ name: 'ci-complete\r\n' })], false],
  ['name の末尾に U+2028', [e({ name: 'ci-complete\u2028' })], false],
  ['path の末尾に \\n', [e({ path: `${P}\n` })], false],
  ['path の末尾に U+2029', [e({ path: `${P}\u2029` })], false],
  ['sha が数値', [e({ sha: 1 })], false],
  ['pinPaths 1 件', [e({ pinPaths: ['scripts/check.sh'] })], true],
  ['pinPaths 10 件', [e({ pinPaths: Array.from({ length: 10 }, (_, i) => `scripts/s${i}.sh`) })], true],
  ['pinPaths が .github/workflows の外の composite action', [e({ pinPaths: ['.github/actions/x/action.yml'] })], true],
  ['pinPaths が 255 文字', [e({ pinPaths: ['a'.repeat(255)] })], true],
  ['pinPaths が 256 文字', [e({ pinPaths: ['a'.repeat(256)] })], false],
  ['pinPaths が空配列', [e({ pinPaths: [] })], false],
  ['pinPaths が null', [e({ pinPaths: null })], false],
  ['pinPaths が配列でない', [e({ pinPaths: 'a' })], false],
  ['pinPaths に ..', [e({ pinPaths: ['a/../b'] })], false],
  ['pinPaths に .', [e({ pinPaths: ['a/./b'] })], false],
  ['pinPaths が絶対パス', [e({ pinPaths: ['/etc/x'] })], false],
  ['pinPaths が glob', [e({ pinPaths: ['scripts/*.sh'] })], false],
  ['pinPaths に空白', [e({ pinPaths: ['a b'] })], false],
  ['pinPaths が空文字', [e({ pinPaths: [''] })], false],
  ['pinPaths が重複', [e({ pinPaths: ['a', 'a'] })], false],
  ['pinPaths が 11 件', [e({ pinPaths: Array.from({ length: 11 }, (_, i) => `s${i}`) })], false],
  ['pinPaths の要素が数値', [e({ pinPaths: [1] })], false],
  ['pins まで完全に同じ要素の重複（畳む）', [e({ pinPaths: ['a'] }), e({ pinPaths: ['a'] })], true],
  ['同じ name に別の pinPaths', [e({ pinPaths: ['a'] }), e({ pinPaths: ['b'] })], false],
  ['同じ name で pinPaths あり・なし', [e({ pinPaths: ['a'] }), e()], false],
  ['同じ name で pinPaths の順序違い', [e({ pinPaths: ['a', 'b'] }), e({ pinPaths: ['b', 'a'] })], false],
  ['別 name で別 pins', [e({ pinPaths: ['a'] }), e({ name: 'o', pinPaths: ['b'] })], true],
  ['pinPaths 以外の余分なキー', [e({ pinPaths: ['a'], x: 1 })], false],
  ['配列でない（文字列）', 'ci', false],
  ['配列でない（オブジェクト）', e(), false],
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
  assert.deepEqual(parseAggregateChecks([e({ name: 'b' }), e({ name: 'a' }), e({ name: 'b' }), e({ name: 'c' }), e({ name: 'a' })]), [e({ name: 'b' }), e({ name: 'a' }), e({ name: 'c' })])
  // キーの順は name・path・sha に揃える（封筒の入力の束縛を JSON の書き方に依存させない）
  assert.equal(JSON.stringify(parseAggregateChecks([{ sha: SHA, path: P, name: 'x' }])), JSON.stringify([{ name: 'x', path: P, sha: SHA }]))
  // pinPaths は宣言したときだけ置き、キー順は name・path・sha・pinPaths・配列の順序は宣言のまま
  assert.equal(JSON.stringify(parseAggregateChecks([{ pinPaths: ['b', 'a'], sha: SHA, path: P, name: 'x' }])), JSON.stringify([{ name: 'x', path: P, sha: SHA, pinPaths: ['b', 'a'] }]))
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
