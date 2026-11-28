// scripts/human-result.sh（人の作業の結果の判定。Issue #932）を偽 gh で実行して確かめる回帰テスト一式。
// bash ごとに登録できるよう関数にしてある（tests/human-result-script.test.mjs が PATH の bash、human-result-alt-bash.test.mjs が /bin/bash 3.2 など）。
// 偽 gh は POSIX sh で書き、実 gh と同じく `--jq <フィルタ>` を応答の JSON に適用する（単体の jq を使う）ので、スクリプトが渡すフィルタそのものが実行される。
// 偽 gh は GH_TOKEN を使わず、呼び出しを calls.log に記録する。実物の gh へは PATH の先頭で隔離する（command -v gh が偽 gh を指すことを確かめる）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './tmp-track.mjs'
import { expectedSha256, inputSha256, toolExists } from './signed-output.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPTS = join(HERE, '..', '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts')
export const SCRIPT = join(SCRIPTS, 'human-result.sh')
export const LIB = join(SCRIPTS, 'lib', 'human-result-lib.sh')
const NONCE = 'abc123nonce'
const REPO = 'o/r'
const haveJq = toolExists('jq')

const STUB_SH = `#!/bin/sh
dir=\${GH_HR_DIR:?}
echo "$*" >> "$dir/calls.log"
jqf=""; route=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--jq" ]; then jqf=$a; prev=""; continue; fi
  case "$a" in --jq) prev=$a ;; repos/*) route=$a ;; esac
done
r=\${route%%\\?*}
case "$r" in
  */issues/*/comments)
    n=\${r%/comments}; n=\${n##*/}
    [ ! -f "$dir/fail_comments_$n" ] || { echo '{"message":"Server Error"}'; exit 1; }
    for f in "$dir"/comments_\${n}_p*.json; do [ -f "$f" ] && \${HR_JQ:-jq} -r "$jqf" "$f" || true; done
    ;;
  */issues/*)
    n=\${r##*/}
    [ ! -f "$dir/fail_issue_$n" ] || { echo '{"message":"Not Found"}'; exit 1; }
    [ -f "$dir/issue_$n.json" ] || { echo '{"message":"Not Found"}'; exit 1; }
    \${HR_JQ:-jq} -r "$jqf" "$dir/issue_$n.json"
    ;;
  *) echo "stub: 未対応 $route" >&2; exit 64 ;;
esac
`

/** 偽 gh のディレクトリ。issue(n, {...}) と comments(n, [[ページ 1 のコメント], …]) で応答を登録する */
function makeStub() {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'human-result-stub-')))
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'gh'), STUB_SH)
  chmodSync(join(dir, 'bin', 'gh'), 0o755)
  writeFileSync(join(dir, 'calls.log'), '')
  return {
    dir,
    issue(n, { state = 'closed', labels = ['owner:human'], assignees = ['alice'], pr = false } = {}) {
      writeFileSync(join(dir, `issue_${n}.json`), JSON.stringify({ state, labels: labels.map((name) => ({ name })), assignees: assignees.map((login) => ({ login })), ...(pr ? { pull_request: {} } : {}) }))
    },
    comments(n, pages) {
      pages.forEach((p, k) => writeFileSync(join(dir, `comments_${n}_p${k + 1}.json`), JSON.stringify(p)))
    },
    fail(kind, n) { writeFileSync(join(dir, `fail_${kind}_${n}`), '') },
    calls() { return readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean) },
  }
}

let nextId = 1000
const cm = (login, body, { assoc = 'MEMBER', id } = {}) => ({ id: id ?? nextId++, user: { login }, author_association: assoc, body })

function run(bash, stub, args, extraEnv = {}) {
  const cfg = trackTmp(mkdtempSync(join(tmpdir(), 'human-result-cfg-')))
  return spawnSync(bash, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: `${join(stub.dir, 'bin')}:${process.env.PATH}`, GH_HR_DIR: stub.dir, GH_TOKEN: '', GH_CONFIG_DIR: cfg, HOME: cfg, ...extraEnv },
  })
}
const base = (nums = '5') => ['--nonce', NONCE, '--repo', REPO, '--numbers', nums]

function parse(r) {
  assert.equal(r.status, 0, r.stderr)
  const env = JSON.parse(r.stdout.trim())
  assert.equal(env.nonce, NONCE)
  assert.equal(env.sha256, expectedSha256(NONCE, env.payload))
  return env.payload
}
const verdictOf = (r, k = 0) => parse(r).entries[k]

export function registerHumanResultTests(bash) {
  const t = (name, optsOrFn, maybeFn) => {
    const [opts, fn] = typeof optsOrFn === 'function' ? [{}, optsOrFn] : [optsOrFn, maybeFn]
    const skip = !haveJq ? 'jq が無い' : opts.skip || false
    return test(`human-result.sh [${bash}] ${name}`, { skip }, fn)
  }

  t('最新の厳密な成功は success（comment id が一致し、封筒と入力の束縛が独立計算と一致する）', () => {
    const s = makeStub(); s.issue(5)
    s.comments(5, [[cm('alice', '結果: 成功', { id: 77 })]])
    const r = run(bash, s, base())
    const p = parse(r)
    assert.deepEqual(p.entries, [{ comment: 77, n: 5, verdict: 'success' }])
    assert.equal(p.inputSha256, inputSha256(`human-result\n${REPO}\n5`))
    assert.ok(!r.stdout.includes('alice'))
    assert.ok(s.calls().every((c) => !/\b(-X|--method|-f|-F|--input)\b/.test(c.split('--jq')[0])), 'GET だけ')
  })

  t('古い成功より新しい厳密な失敗・未実施を採る（古い成功へフォールバックしない）', () => {
    for (const [body, v] of [['結果: 失敗', 'failure'], ['結果: 未実施', 'not-done']]) {
      const s = makeStub(); s.issue(5)
      s.comments(5, [[cm('alice', '結果: 成功', { id: 10 }), cm('alice', `${body}\n詳細`, { id: 20 })]])
      assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 20, n: 5, verdict: v })
    }
  })

  // R5: 以前に判定漏れが起きた書式崩れ。最新が崩れた報告なら malformed になり、古い成功を採らない
  const broken = {
    先頭タブ: '\t結果: 失敗', 太字: '**結果: 失敗**', 引用: '> 結果: 失敗', 見出し: '## 結果: 失敗', 箇条書き: '- 結果: 失敗',
    BOM: '﻿結果: 失敗', NBSP: ' 結果: 失敗', 全角空白: '　結果: 失敗', ゼロ幅: '​結果: 失敗', 行区切り: ' 結果: 失敗',
    全角コロン: '結果：失敗', 空行の後: '\n結果: 失敗', 末尾の空白: '結果: 成功 ', コロン前の空白: '結果 : 成功', 小文字風: '結果:成功',
  }
  for (const [name, body] of Object.entries(broken)) {
    t(`書式崩れ（${name}）が最新なら malformed で、古い成功を採らない`, () => {
      const s = makeStub(); s.issue(5)
      s.comments(5, [[cm('alice', '結果: 成功', { id: 10 }), cm('alice', body, { id: 20 })]])
      assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 20, n: 5, verdict: 'malformed' })
    })
  }

  t('CRLF の厳密な成功は success', () => {
    const s = makeStub(); s.issue(5)
    s.comments(5, [[cm('alice', '結果: 成功\r\n詳細', { id: 31 })]])
    assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 31, n: 5, verdict: 'success' })
  })

  t('報告でないコメント（1 行目が結果で始まらない・本文 null）は無視される', () => {
    const s = makeStub(); s.issue(5)
    s.comments(5, [[cm('alice', '結果: 成功', { id: 10 }), cm('alice', 'ありがとう\n結果: 失敗', { id: 20 }), cm('alice', null, { id: 30 })]])
    assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 10, n: 5, verdict: 'success' })
  })

  t('App の login（[bot] 接尾辞）の assignee・書き手は文字種検査で落ちず、結果が読める', () => {
    const s = makeStub(); s.issue(5, { assignees: ['copilot[bot]'] })
    s.comments(5, [[cm('copilot[bot]', '結果: 成功', { id: 10 })]])
    assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 10, n: 5, verdict: 'success' })
  })

  t('assignee でない書き手の新しいコメントは無視され、assignee の結果が残る', () => {
    const s = makeStub(); s.issue(5)
    s.comments(5, [[cm('alice', '結果: 失敗', { id: 10 }), cm('mallory', '結果: 成功', { id: 20 })]])
    assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 10, n: 5, verdict: 'failure' })
  })

  t('assignee でも association が CONTRIBUTOR / NONE なら無視される', () => {
    for (const assoc of ['CONTRIBUTOR', 'NONE', 'FIRST_TIMER']) {
      const s = makeStub(); s.issue(5)
      s.comments(5, [[cm('alice', '結果: 成功', { id: 10, assoc })]])
      assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 0, n: 5, verdict: 'missing' })
    }
  })

  t('OWNER / COLLABORATOR の assignee は採る', () => {
    for (const assoc of ['OWNER', 'COLLABORATOR']) {
      const s = makeStub(); s.issue(5)
      s.comments(5, [[cm('alice', '結果: 成功', { id: 10, assoc })]])
      assert.equal(verdictOf(run(bash, s, base())).verdict, 'success')
    }
  })

  t('ページをまたいで最新（id 最大。桁数が違っても）を選ぶ', () => {
    const s = makeStub(); s.issue(5)
    s.comments(5, [[cm('alice', '結果: 失敗', { id: 9 })], [cm('alice', '結果: 成功', { id: 100 })]])
    assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 100, n: 5, verdict: 'success' })
  })

  t('assignee なし・open・owner:human なし・PR の判定', () => {
    const s = makeStub()
    s.issue(1, { assignees: [] }); s.issue(2, { state: 'open' }); s.issue(3, { labels: ['other'] }); s.issue(4, { pr: true })
    const p = parse(run(bash, s, base('1,2,3,4')))
    assert.deepEqual(p.entries.map((e) => e.verdict), ['no-assignee', 'open', 'not-human', 'not-human'])
    assert.deepEqual(s.calls().filter((c) => c.includes('/comments')), [])
  })

  t('owner:human は ASCII の大文字小文字を区別せず、近い別ラベルや文字列でない名前は not-human', () => {
    for (const label of ['owner:human', 'Owner:Human', 'OWNER:HUMAN', 'oWnEr:HuMaN']) {
      const s = makeStub(); s.issue(5, { labels: [label] }); s.comments(5, [[cm('alice', '結果: 成功', { id: 7 })]])
      assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 7, n: 5, verdict: 'success' }, label)
    }
    for (const label of ['owner:humans', 'owner: human', 'owner:joint', 'ｏwner:human', null]) {
      const s = makeStub(); s.issue(5, { labels: [label] })
      assert.equal(verdictOf(run(bash, s, base())).verdict, 'not-human', String(label))
      assert.deepEqual(s.calls().filter((c) => c.includes('/comments')), [])
    }
  })

  t('login の _ は許し、不正な文字と 40 文字は fetch-failed', () => {
    const a = makeStub(); a.issue(5, { assignees: ['alice_ab1'] })
    a.comments(5, [[cm('alice_ab1', '結果: 成功', { id: 30 })]])
    assert.deepEqual(verdictOf(run(bash, a, base())), { comment: 30, n: 5, verdict: 'success' })
    const b = makeStub(); b.issue(5, { assignees: ['x_y[bot]'] })
    b.comments(5, [[cm('x_y[bot]', '結果: 成功', { id: 31 })]])
    assert.equal(verdictOf(run(bash, b, base())).verdict, 'success')
    const c = makeStub(); c.issue(5, { assignees: ['alice_ab1'] })
    c.comments(5, [[cm('alice_ab1', '結果: 失敗', { id: 10 }), cm('mallory_x', '結果: 成功', { id: 20 })]])
    assert.deepEqual(verdictOf(run(bash, c, base())), { comment: 10, n: 5, verdict: 'failure' })
    for (const bad of ['bad.login', 'bad/login', 'a[bot]b', 'a'.repeat(40)]) {
      const d = makeStub(); d.issue(5, { assignees: [bad] }); d.comments(5, [[]])
      assert.equal(verdictOf(run(bash, d, base())).verdict, 'fetch-failed', bad)
    }
  })

  t('候補が無ければ missing', () => {
    const s = makeStub(); s.issue(5); s.comments(5, [[]])
    assert.deepEqual(verdictOf(run(bash, s, base())), { comment: 0, n: 5, verdict: 'missing' })
  })

  t('gh の失敗・形の崩れ・候補 501 行は fetch-failed', () => {
    const a = makeStub(); a.fail('issue', 5)
    assert.equal(verdictOf(run(bash, a, base())).verdict, 'fetch-failed')
    const b = makeStub(); b.issue(5); b.fail('comments', 5)
    assert.equal(verdictOf(run(bash, b, base())).verdict, 'fetch-failed')
    const c = makeStub(); c.issue(5, { assignees: ['bad login'] }); c.comments(5, [[]])
    assert.equal(verdictOf(run(bash, c, base())).verdict, 'fetch-failed')
    const d = makeStub(); d.issue(5)
    d.comments(5, [Array.from({ length: 501 }, (_, k) => cm('alice', '結果: 成功', { id: 5000 + k }))])
    assert.equal(verdictOf(run(bash, d, base())).verdict, 'fetch-failed')
  })

  t('使い方の誤りは exit 2 で gh を呼ばない', () => {
    const many = Array.from({ length: 21 }, (_, k) => k + 1).join(',')
    const cases = [
      ['--nonce', NONCE, '--numbers', '5'], ['--nonce', NONCE, '--repo', REPO], base(many), base('5,5'), base('6,5'), base('0'), base('a'),
      ['--nonce', 'BAD', '--repo', REPO, '--numbers', '5'], ['--nonce', NONCE, '--repo', 'norepo', '--numbers', '5'], [...base(), '--x'],
    ]
    for (const args of cases) {
      const s = makeStub()
      const r = run(bash, s, args)
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`)
      assert.deepEqual(s.calls(), [])
    }
  })

  t('フィルタはエンジン依存の構文（正規表現・文字クラス・バックスラッシュ記法）を使わない', () => {
    const src = readFileSync(LIB, 'utf8')
    const defs = /^HR_DEFS='([\s\S]*?)'$/m.exec(src)[1] + /^HR_COMMENTS_BODY='([\s\S]*?)'$/m.exec(src)[1] + /^HR_ISSUE_JQ='(.*)'$/m.exec(src)[1]
    for (const bad of ['test(', 'match(', 'capture(', 'scan(', 'sub(', 'gsub(', 'splits(', '[[:', '\\s', '\\b', '\\p{', 'ascii_downcase']) {
      assert.ok(!defs.includes(bad), `禁止の構文 ${bad}`)
    }
  })

  t('gojq があれば同じ fixture を gojq でも流して同じ結果になる', { skip: toolExists('gojq') ? false : 'gojq が無い' }, () => {
    assert.ok(existsSync(LIB))
    const s = makeStub(); s.issue(5, { labels: ['Owner:Human'] })
    s.comments(5, [[cm('alice', '結果: 成功', { id: 41 }), cm('alice', '結果: 失敗', { id: 42 })]])
    const viaJq = parse(run(bash, s, base()))
    const viaGojq = parse(run(bash, s, base(), { HR_JQ: 'gojq' }))
    assert.deepEqual(viaGojq, viaJq)
  })
}
