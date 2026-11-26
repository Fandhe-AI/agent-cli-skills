// reassign-lib.sh は対の reassign-sub-issue.sh が読めないとき、計画ループの前に非ゼロで止まる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const src = resolve(import.meta.dirname, '../../../skills/update-issue-tree/scripts')

function canReadDespiteMode() {
  const d = mkdtempSync(join(tmpdir(), 'rl-probe-'))
  try {
    const f = join(d, 'f')
    copyFileSync(join(src, 'reassign-lib.sh'), f)
    chmodSync(f, 0o000)
    try { readFileSync(f); return true } catch { return false }
  } finally { rmSync(d, { recursive: true, force: true }) }
}

test('reassign-sub-issue.sh が読めなければ source は非ゼロで止まる', { skip: canReadDespiteMode() && '権限で読めてしまう環境（root 等）' }, () => {
  const d = mkdtempSync(join(tmpdir(), 'rl-'))
  try {
    for (const f of ['reassign-lib.sh', 'reassign-sub-issue.sh']) copyFileSync(join(src, f), join(d, f))
    chmodSync(join(d, 'reassign-sub-issue.sh'), 0o000)
    const r = spawnSync('bash', ['-c', 'REASSIGN_LIB="$1/reassign-lib.sh"; source "$REASSIGN_LIB" || exit 1; echo reached', 'bash', d], { encoding: 'utf8' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /を読めない/)
    assert.doesNotMatch(r.stdout, /reached/)
  } finally {
    chmodSync(join(d, 'reassign-sub-issue.sh'), 0o644)
    rmSync(d, { recursive: true, force: true })
  }
})
