// agent-guard.sh の照合（grep）と分割（tr）の失敗を fail-closed に倒す回帰テスト。
//
// 契約: grep の終了コードは 0（一致）/ 1（不一致）/ 2 以上（構文エラー・入出力エラー）。2 以上を
// 不一致と同じに扱うと、deny の証拠照合が黙って不成立になり許可へ倒れる（fail-open）。ガードは
// 2 以上を見たら `AGENT_GUARD_RESULT deny internal-error`（終了 2）を返す。レビュー承認の検査に使う
// tr の失敗（空の結果で event・-a の検査を飛ばす）も同じく deny にする。
// 偽の grep / tr はテストごとの一時ディレクトリに置き、PATH の先頭に足す。
//   - always: 常に exit 2 する grep（subagent の判定は最初の照合で deny になる）
//   - selective: 引数のどれかが鍵の文字列を含む呼び出しだけ exit 2、それ以外は本物の grep へ渡す
//     （照合の箇所を 1 つずつ壊し、その箇所の deny が出ることを確かめる）
// 入力はいずれも、本物の grep では deny の判定が grep の照合に依存するもの。subagent が true と null
// （判別不能）の両方で、/bin/bash（3.2）と PATH の bash（5 系）で流す。merge-guard-hook.sh 側の同じ
// 判定は implement-issue-tree の tests/merge-guard-grep-failclosed.test.mjs が見る。
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'

const GUARD = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'init-codex', 'assets', 'hooks', 'agent-guard.sh')

const pathBash = execFileSync('/bin/sh', ['-c', 'command -v bash']).toString().trim()
// 回す bash。実体（realpathSync）で重複を除き、先に並べたパスを残す。ubuntu の /bin は /usr/bin へのリンクで PATH の bash と同じ実体なので
// 1 つだけ回し、macOS の /bin/bash（3.2）と PATH の bash（5 系）は別物なので両方回す（イシュー #989）。
// implement-issue-tree の tests/lib/signed-output.mjs の availableBashes と同じ考え方。スキルは個別に配布されるため import せず複製する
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
const which = (c) => execFileSync('/bin/sh', ['-c', `command -v ${c}`]).toString().trim()
const REAL_GREP = which('grep')
const REAL_TR = which('tr')
const REAL_AWK = which('awk')

// git pull の正規化（pull_sp・pull_del）のパイプの途中の段。最後の段が成功しても途中の失敗で deny になることを確かめる
const PULL_TR_STAGES = [
  ['pull_sp・pull_del の区切りの段', '&|()\\n'],
  ['pull_del の空白化の段', '<>{}$\t\r'],
]

function writeExe(path, body) {
  writeFileSync(path, body)
  chmodSync(path, 0o755)
}

function run(bash, command, subagent, { pathPrefix, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bash, [GUARD], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env, PATH: `${pathPrefix}:${process.env.PATH}` },
    })
    let out = ''
    p.stdout.on('data', (d) => { out += d })
    p.on('error', reject)
    p.on('close', (code) => {
      const lines = out.split('\n').filter((l) => l !== '')
      resolve({ code, last: lines[lines.length - 1] ?? '' })
    })
    p.stdin.on('error', () => {})
    p.stdin.end(JSON.stringify({ command, subagent }))
  })
}

function expectAllow(r) {
  assert.equal(r.last, 'AGENT_GUARD_RESULT allow')
  assert.equal(r.code, 0)
}
function expectDeny(r, reason) {
  assert.equal(r.last, `AGENT_GUARD_RESULT deny ${reason}`)
  assert.equal(r.code, 2)
}

const REVIEW_COMMENT_GQL = `gh api graphql -f query='mutation{addPullRequestReview(input:{pullRequestId:"x",event:COMMENT}){clientMutationId}}'`

// [壊す照合の鍵（その grep の引数にだけ含まれる文字列）, 入力]。どれも deny internal-error を期待する
const SITES = [
  ["[$]'", 'gh pr view 5'],
  ['{?IFS', 'gh pr view 5'],
  ['pulls/.*/merge', 'gh api -X PUT repos/o/r/pulls/1/merge'],
  ['[^[:space:]=-][^[:space:]=]*=', 'gh api repos/o/r/rulesets/1 -f name=x'],
  ['(^|[[:space:]])--input(', 'gh api repos/o/r/pulls/5/reviews --input body.json'],
  ['(^|[[:space:]])--input(', 'gh api graphql --input q.json'],
  ['=[[:space:]]*@', REVIEW_COMMENT_GQL],
  ['[Gg][Ee][Tt]([^A-Za-z]|$)', 'gh api -X GET repos/o/r/rulesets/1 -f x=1'],
  ['--approve([[:space:]]|$|=)', 'gh pr review 5 --approve'],
  // 変更前から rc を受けていた 2 箇所（event の取り出し）。回帰の対照
  ['event[[:space:]]*=', 'gh api repos/o/r/pulls/5/reviews -f event=COMMENT'],
  ['event[[:space:]]*:', REVIEW_COMMENT_GQL],
]

// 本物の grep では許可、または grep を使わずに deny が決まらない入力（以前は grep が壊れると許可に倒れた）
const ALWAYS_DENY = [
  'gh pr view 5',
  'ls',
  'gh pr review 5 --approve',
  'gh api -X PUT repos/o/r/pulls/1/merge',
  'gh api repos/o/r/rulesets/1 -f name=x',
  "echo $'\\x67\\x68' pr merge 5",
]

for (const bash of BASHES) {
  describe(`agent-guard.sh の grep / tr の失敗は deny internal-error（${bash}）`, () => {
    let dir
    let alwaysDir
    let selectiveDir
    let trDir
    let trPullDir
    let awkDir
    let awkEmptyDir
    let awkUnknownDir
    before(() => {
      dir = mkdtempSync(join(tmpdir(), 'agent-guard-grepfail-'))
      alwaysDir = join(dir, 'always')
      selectiveDir = join(dir, 'selective')
      trDir = join(dir, 'tr')
      trPullDir = join(dir, 'tr-pull')
      awkDir = join(dir, 'awk')
      awkEmptyDir = join(dir, 'awk-empty')
      awkUnknownDir = join(dir, 'awk-unknown')
      for (const d of [alwaysDir, selectiveDir, trDir, trPullDir, awkDir, awkEmptyDir, awkUnknownDir]) mkdirSync(d)
      writeExe(join(alwaysDir, 'grep'), '#!/bin/sh\nexit 2\n')
      writeExe(join(selectiveDir, 'grep'), [
        '#!/bin/sh',
        'key=${GREP_FAIL_KEY-}',
        'for a in "$@"; do',
        '  case "$a" in *"$key"*) [ -n "$key" ] && exit 2 ;; esac',
        'done',
        `exec '${REAL_GREP}' "$@"`,
        '',
      ].join('\n'))
      // `tr ' ' '\n'`（トークンを 1 行ずつにする分割）だけを失敗させる。他の tr は本物へ渡す
      writeExe(join(trDir, 'tr'), [
        '#!/bin/sh',
        `if [ "$#" -eq 2 ] && [ "$1" = ' ' ] && [ "$2" = '\\n' ]; then exit 2; fi`,
        `exec '${REAL_TR}' "$@"`,
        '',
      ].join('\n'))
      // git pull の正規化のパイプの途中の段だけを失敗させる（第 1 引数が TR_FAIL_ARG に一致する呼び出しだけ exit 2）。他の tr は本物へ渡す
      writeExe(join(trPullDir, 'tr'), [
        '#!/bin/sh',
        'if [ -n "${TR_FAIL_ARG-}" ] && [ "$1" = "$TR_FAIL_ARG" ]; then exit 2; fi',
        `exec '${REAL_TR}' "$@"`,
        '',
      ].join('\n'))
      // 認証情報の判定（GIT_AWK の cred_check）を載せた awk の呼び出しだけを失敗させる。他の awk は本物へ渡す
      writeExe(join(awkDir, 'awk'), [
        '#!/bin/sh',
        'for a in "$@"; do',
        '  case "$a" in *cred_check*) exit 2 ;; esac',
        'done',
        `exec '${REAL_AWK}' "$@"`,
        '',
      ].join('\n'))
      // 判定の awk が exit 0 のまま何も出力しない（結果の語が空）・未知の語を出力する偽 awk。どちらも許可へ倒さず internal-error にする
      for (const [d, word] of [[awkEmptyDir, ''], [awkUnknownDir, 'surely-unknown-verdict']]) {
        writeExe(join(d, 'awk'), [
          '#!/bin/sh',
          'for a in "$@"; do',
          `  case "$a" in *cred_check*) ${word === '' ? ': ; exit 0' : `printf '%s\\n' '${word}'; exit 0`} ;; esac`,
          'done',
          `exec '${REAL_AWK}' "$@"`,
          '',
        ].join('\n'))
      }
    })
    after(() => rmSync(dir, { recursive: true, force: true }))

    for (const subagent of [true, null]) {
      describe(`subagent=${subagent}`, () => {
        describe('常に exit 2 する grep', { concurrency: 8 }, () => {
          for (const cmd of ALWAYS_DENY) {
            it(`deny internal-error: ${cmd}`, async () => {
              expectDeny(await run(bash, cmd, subagent, { pathPrefix: alwaysDir }), 'internal-error')
            })
          }
        })

        describe('照合の箇所を 1 つずつ壊す（その箇所の grep だけ exit 2）', { concurrency: 8 }, () => {
          for (const [key, cmd] of SITES) {
            it(`deny internal-error: 鍵 ${key} / ${cmd}`, async () => {
              const r = await run(bash, cmd, subagent, { pathPrefix: selectiveDir, env: { GREP_FAIL_KEY: key } })
              expectDeny(r, 'internal-error')
            })
          }
          // 偽の grep が本物へ素通しすることの対照（鍵が一致しなければ判定は本物の grep と同じ）
          it('素通しの対照: allow: gh pr view 5', async () => {
            expectAllow(await run(bash, 'gh pr view 5', subagent, { pathPrefix: selectiveDir, env: { GREP_FAIL_KEY: 'ZZ_NEVER_MATCH_ZZ' } }))
          })
          it(`素通しの対照: allow: ${REVIEW_COMMENT_GQL}`, async () => {
            expectAllow(await run(bash, REVIEW_COMMENT_GQL, subagent, { pathPrefix: selectiveDir, env: { GREP_FAIL_KEY: 'ZZ_NEVER_MATCH_ZZ' } }))
          })
          it('素通しの対照: deny merge-guard: gh pr review 5 --approve', async () => {
            expectDeny(await run(bash, 'gh pr review 5 --approve', subagent, { pathPrefix: selectiveDir, env: { GREP_FAIL_KEY: 'ZZ_NEVER_MATCH_ZZ' } }), 'merge-guard')
          })
        })

        describe('認証情報の判定（GIT_AWK の cred_check）を載せた awk の失敗', { concurrency: 8 }, () => {
          // cred_text の awk | tr | sed のパイプは GIT_AWK へ置き換えた。awk の異常終了は結果行の前に deny へ倒れる
          for (const cmd of ['printenv', 'ls', 'git status']) {
            it(`deny internal-error: ${cmd}`, async () => {
              expectDeny(await run(bash, cmd, subagent, { pathPrefix: awkDir }), 'internal-error')
            })
          }
        })

        describe('判定の awk が exit 0 で空出力・未知の語を出力しても許可へ倒れない', { concurrency: 8 }, () => {
          for (const [label, dirOf] of [['空出力', () => awkEmptyDir], ['未知の語', () => awkUnknownDir]]) {
            for (const cmd of ['printenv', 'ls', 'git status']) {
              it(`deny internal-error（${label}）: ${cmd}`, async () => {
                expectDeny(await run(bash, cmd, subagent, { pathPrefix: dirOf() }), 'internal-error')
              })
            }
          }
        })

        describe('レビュー承認の検査に使う tr の失敗', { concurrency: 8 }, () => {
          it('引用符を追えない形の event 検査（norm を分割する tr）が失敗したら deny internal-error', async () => {
            const cmd = "gh api repos/o/r/pulls/5/reviews -f event=APPROVE # it's"
            expectDeny(await run(bash, cmd, subagent, { pathPrefix: trDir }), 'internal-error')
          })
          it('-a の flat 走査（tokenized を分割する tr）が失敗したら deny internal-error', async () => {
            expectDeny(await run(bash, "bash -c 'gh pr review 5 -a'", subagent, { pathPrefix: trDir }), 'internal-error')
          })
          it('分割を使わない入力は本物の tr と同じ判定（許可）', async () => {
            expectAllow(await run(bash, 'gh pr view 5', subagent, { pathPrefix: trDir }))
          })
        })

        describe('git pull の正規化のパイプの途中の tr の失敗', { concurrency: 8 }, () => {
          for (const [name, arg] of PULL_TR_STAGES) {
            it(`${name}が失敗したら deny internal-error`, async () => {
              expectDeny(await run(bash, 'git fetch origin main', subagent, { pathPrefix: trPullDir, env: { TR_FAIL_ARG: arg } }), 'internal-error')
            })
          }
          it('素通しの対照: 鍵が一致しなければ本物の tr と同じ判定', async () => {
            const env = { TR_FAIL_ARG: 'ZZ_NEVER_MATCH_ZZ' }
            expectAllow(await run(bash, 'git fetch origin main', subagent, { pathPrefix: trPullDir, env }))
            expectDeny(await run(bash, 'git pull', subagent, { pathPrefix: trPullDir, env }), 'git-pull')
          })
        })
      })
    }

    it('main セッション（subagent=false）は grep に到達せず許可のまま', async () => {
      expectAllow(await run(bash, 'ls', false, { pathPrefix: alwaysDir }))
    })
  })
}
