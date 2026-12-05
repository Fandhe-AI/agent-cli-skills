// agent-guard.sh の awk を LC_ALL=C で動かす回帰テスト（Issue #1066）。
// UTF-8 ロケールの macOS awk は、マルチバイト文字の 1 バイトに正規表現を当てると異常終了する。
// `echo $1。` のような無害なコマンドが internal-error になり、握りつぶされた経路では判定が劣化する。
//   (a) ロケールを検査する awk シム: LC_ALL が C / POSIX でない awk の起動を記録し、1 件も無いことを確かめる（ホストの awk に依存しない）
//   (b) 実物の awk と UTF-8 ロケールで、全角文字が続く形が allow になり、危険な形が理由コードまで同じで deny のままであること
// AGENT_GUARD_UNDER_TEST で対象のガードを差し替えられる（修正前の版で RED を確かめるのに使う）。
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

const GUARD = process.env.AGENT_GUARD_UNDER_TEST
  || join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'init-codex', 'assets', 'hooks', 'agent-guard.sh')

const sh = (c) => execFileSync('/bin/sh', ['-c', c]).toString().trim()
const pathBash = sh('command -v bash')
function uniqueBashes(paths) {
  const seen = new Set()
  const out = []
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  if (out.length === 0) out.push('bash')
  return out
}
const BASHES = uniqueBashes(['/bin/bash', pathBash])
const REAL_AWK = sh('command -v awk')

const locales = new Set(sh('locale -a').split('\n'))
const UTF8 = ['en_US.UTF-8', 'C.UTF-8', 'C.utf8', 'en_US.utf8'].find((l) => locales.has(l))

function run(bash, command, subagent, env = {}, pathPrefix = '') {
  return new Promise((resolve, reject) => {
    const p = spawn(bash, [GUARD], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env, PATH: pathPrefix ? `${pathPrefix}:${process.env.PATH}` : process.env.PATH },
    })
    let out = ''
    p.stdout.on('data', (d) => { out += d })
    p.on('error', reject)
    p.on('close', () => {
      const lines = out.split('\n').filter((l) => l !== '')
      resolve(lines[lines.length - 1] ?? '')
    })
    p.stdin.on('error', () => {})
    p.stdin.end(JSON.stringify({ command, subagent }))
  })
}

const ALLOW = [
  'echo $1。',
  'echo $FOO。',
  'echo "${あ}"',
  'echo ${あ}',
  'git commit -m "修正。$1。"',
  'gh pr comment 1 --body "完了。$1。"',
  'x=$1。',
  "bash -c 'echo $1。'",
  'cat <<EOF\n値は $1。\nEOF',
]
const DENY = [
  ['git commit --no-verify -m "修正。$1。"', false, 'no-verify'],
  ['git push --force origin $1。', false, 'force-push'],
  ['bash -c "git push -f $1。"', false, 'force-push'],
  ['gh pr merge $1。', true, 'merge-guard'],
  ['gh pr review $1。 --approve', true, 'merge-guard'],
  ['echo $GH_TOKEN。', true, 'credential-read'],
  ['gh api -X PUT repos/o/r/rulesets/1 -f x=$1。', true, 'repo-settings'],
]

describe('agent-guard の awk は LC_ALL=C で動く（#1066）', () => {
  let dir
  let log
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'ag-locale-'))
    log = join(dir, 'shim.log')
    writeFileSync(log, '')
    const shim = join(dir, 'awk')
    writeFileSync(shim, `#!/bin/sh\ncase "\${LC_ALL:-}" in C|POSIX) ;; *) echo "locale=\${LC_ALL:-unset}" >> "${log}" ;; esac\nexec "${REAL_AWK}" "$@"\n`)
    chmodSync(shim, 0o755)
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('(a) すべての awk 起動が C ロケールである', async () => {
    const corpus = [
      ['echo ok', false],
      ['echo ok', true],
      ['gh pr review 5 -b "x" --comment', true],
      ['gh api repos/o/r/pulls/5/reviews -f event=COMMENT', true],
    ]
    for (const bash of BASHES) {
      for (const [c, s] of corpus) await run(bash, c, s, { LC_ALL: 'en_US.UTF-8' }, dir)
    }
    assert.equal(readFileSync(log, 'utf8'), '')
  })

  describe('(b) UTF-8 ロケールの実物の awk', { skip: UTF8 ? false : 'UTF-8 ロケールが無い' }, () => {
    for (const bash of BASHES) {
      for (const sub of [false, true]) {
        for (const c of ALLOW) {
          it(`allow: ${JSON.stringify(c)} subagent=${sub} (${bash})`, async () => {
            assert.equal(await run(bash, c, sub, { LC_ALL: UTF8 }), 'AGENT_GUARD_RESULT allow')
          })
        }
      }
      it(`allow: subagent=true の gh pr review -b "確認 -a" --comment (${bash})`, async () => {
        assert.equal(await run(bash, 'gh pr review 5 -b "確認 -a" --comment', true, { LC_ALL: UTF8 }), 'AGENT_GUARD_RESULT allow')
      })
      for (const [c, sub, reason] of DENY) {
        it(`deny ${reason}: ${JSON.stringify(c)} (${bash})`, async () => {
          assert.equal(await run(bash, c, sub, { LC_ALL: UTF8 }), `AGENT_GUARD_RESULT deny ${reason}`)
        })
      }
    }
  })
})
