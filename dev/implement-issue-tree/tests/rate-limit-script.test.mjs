// measure-rate-limit.sh の回帰テスト（Issue #1022）。偽 gh を PATH の先頭へ置いて実行し、実際の gh は呼ばない。
//
// 検証する契約:
//   - 正常系は 1 行の封筒で、payload のキーは昇順・sha256 は nonce + 改行 + payload の正規形から再計算した値と一致する
//   - gh の失敗・非数値・桁あふれ・resetAt の形崩れ・列の過不足は err:1 とゼロ値（残量 0 の実測と区別する）
//   - --nonce が無い・形式不正・未知の引数は exit 2
//   - 利用できる全 bash（/bin/bash 3.2 と PATH の bash 5 など）で結果が一致する
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { availableBashes, expectedSha256, inputSha256 } from './lib/signed-output.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'measure-rate-limit.sh')
const NONCE = 'k3x9a0b1c2d4e5f6g7h8i9j0k1l2'
const BASHES = availableBashes()

// 偽 gh: 標準出力に body をそのまま出す（--jq の評価は偽物側では行わず、jq 出力の TSV を直接返す）
function fakeGh(body, code = 0) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-fakegh-')))
  const p = join(dir, 'gh')
  writeFileSync(p, `#!/bin/sh\nif [ "$1" != "api" ] || [ "$2" != "rate_limit" ]; then echo "unexpected: $*" >&2; exit 9; fi\nprintf '%s' '${body}'\nexit ${code}\n`)
  chmodSync(p, 0o755)
  return dir
}

function run(bash, args, bin) {
  return spawnSync(bash, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_TOKEN: '', GH_CONFIG_DIR: bin },
  })
}

function parse(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  assert.match(r.stdout, /^[^\n]+\n$/)
  return JSON.parse(r.stdout)
}

const GOOD = ['5000', '4321', '1796173630', '2026-12-02T01:07:10Z', '679', '59', '5000', '4998', '1796177092', '2026-12-02T02:04:52Z', '2', '3521'].join('\t')

for (const bash of BASHES) {
  const tag = `[${bash}]`

  test(`${tag} rate-limit: 正常系は 1 行の封筒で、キーが昇順・sha256 が再計算と一致する`, () => {
    const bin = fakeGh(GOOD)
    try {
      const env = parse(run(bash, ['--nonce', NONCE], bin))
      assert.deepEqual(env.payload, {
        coreLimit: 5000, coreRemaining: 4321, coreReset: 1796173630, coreResetAt: '2026-12-02T01:07:10Z', coreUsed: 679, coreWait: 59,
        err: 0,
        graphqlLimit: 5000, graphqlRemaining: 4998, graphqlReset: 1796177092, graphqlResetAt: '2026-12-02T02:04:52Z', graphqlUsed: 2, graphqlWait: 3521,
        inputSha256: inputSha256('measure-rate-limit'),
      })
      assert.equal(env.sha256, expectedSha256(NONCE, env.payload))
      const keys = Object.keys(env.payload)
      assert.deepEqual(keys, [...keys].sort())
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  })

  test(`${tag} rate-limit: gh の失敗・非数値・桁あふれ・resetAt の形崩れ・列の過不足は err:1 とゼロ値`, () => {
    const cols = GOOD.split('\t')
    const withCol = (i, v) => cols.map((c, j) => (j === i ? v : c)).join('\t')
    const bad = [
      ['gh 失敗', GOOD, 1],
      ['空出力', '', 0],
      ['非数値', withCol(1, 'abc'), 0],
      ['負数', withCol(1, '-5'), 0],
      ['桁あふれ', withCol(1, '1234567890123456'), 0],
      ['null（空列）', withCol(4, ''), 0],
      ['resetAt の形崩れ', withCol(3, '2026-12-02 01:07:10'), 0],
      ['列が少ない', cols.slice(0, 11).join('\t'), 0],
      ['列が多い', `${GOOD}\t1`, 0],
      ['複数行', `${GOOD}\n${GOOD}`, 0],
    ]
    for (const [name, body, code] of bad) {
      const bin = fakeGh(body, code)
      try {
        const p = parse(run(bash, ['--nonce', NONCE], bin)).payload
        assert.equal(p.err, 1, name)
        assert.equal(p.coreRemaining, 0, name)
        assert.equal(p.coreResetAt, '', name)
        assert.equal(p.graphqlRemaining, 0, name)
      } finally {
        rmSync(bin, { recursive: true, force: true })
      }
    }
  })

  test(`${tag} rate-limit: 先頭ゼロを 8 進と読まない`, () => {
    const cols = GOOD.split('\t')
    cols[1] = '0010'
    const bin = fakeGh(cols.join('\t'))
    try {
      assert.equal(parse(run(bash, ['--nonce', NONCE], bin)).payload.coreRemaining, 10)
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  })

  test(`${tag} rate-limit: --nonce の欠落・形式不正・未知の引数は exit 2（封筒を出さない）`, () => {
    const bin = fakeGh(GOOD)
    try {
      for (const args of [[], ['--nonce'], ['--nonce', 'BAD_NONCE!'], ['--nonce', NONCE, 'x'], ['--foo']]) {
        const r = run(bash, args, bin)
        assert.equal(r.status, 2, args.join(' '))
        assert.equal(r.stdout, '')
      }
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  })
}
