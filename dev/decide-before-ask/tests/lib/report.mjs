// CLI が足す operation と elapsedMs の検査。elapsedMs は型だけを確かめ、残りは呼び出し側が完全一致で比べる。
import assert from 'node:assert/strict'

const assertElapsed = (value) => assert.ok(Number.isInteger(value) && value >= 0, `elapsedMs が 0 以上の整数でない: ${value}`)

/** 成功時の標準出力を解析し、2 欄を確かめて除いた結果を返す。 */
export function withoutReport(stdout, operation) {
  const { operation: actual, elapsedMs, ...rest } = JSON.parse(stdout)
  assert.equal(actual, operation)
  assertElapsed(elapsedMs)
  return rest
}

/** 失敗時の標準エラーの最後の行を確かめ、それより前の部分を返す。 */
export function withoutFailureReport(stderr, operation) {
  const lines = stderr.split('\n')
  assert.equal(lines.pop(), '')
  const { elapsedMs, ...rest } = JSON.parse(lines.pop())
  assert.deepEqual(rest, { operation, ok: false })
  assertElapsed(elapsedMs)
  return lines.map((line) => `${line}\n`).join('')
}
