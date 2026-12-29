// lib/read-pid.mjs（pid ファイルの読み取り）の回帰テスト。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTmp } from './lib/tmp-track.mjs'
import { readPid } from './lib/read-pid.mjs'

const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-read-pid-')))

test('readPid: 空のファイルが後から書かれると、その pid を返す', async () => {
  const file = join(dir, 'late.pid')
  writeFileSync(file, '')
  const timer = setTimeout(() => writeFileSync(file, ' 4242\n'), 40)
  try {
    assert.equal(await readPid(file, 40, 10), 4242)
  } finally {
    clearTimeout(timer)
  }
})

test('readPid: 正の整数にならない中身と、ファイル無しは null', async () => {
  const cases = { empty: '', blank: ' \n', zero: '0', word: 'abc', negative: '-5', exponent: '1e3' }
  await Promise.all(Object.entries(cases).map(async ([name, text]) => {
    const file = join(dir, `${name}.pid`)
    writeFileSync(file, text)
    assert.equal(await readPid(file, 3, 10), null, name)
  }))
  assert.equal(await readPid(join(dir, 'missing.pid'), 3, 10), null, 'missing')
})
