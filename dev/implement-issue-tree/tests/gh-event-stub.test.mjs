// 偽 gh（tests/lib/gh-observe-stub.mjs）の `gh event listen` の経路の回帰テスト。挙動と環境変数は
// skills/implement-issue-tree/references/testing/observation-tests.md を参照。
// 実 gh は呼ばず、スタブのパスを直接起動する。shebang の /bin/sh と、あれば dash（CI の /bin/sh）で同じ表を回す。
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate, setTimeout as sleep } from 'node:timers/promises'
import { createObserveStub } from './lib/gh-observe-stub.mjs'
import { spawnAsync } from './lib/run-async.mjs'

const PR_URL = 'https://github.com/o/r/pull/7'
const TYPE = 'com.github.pull_request.check_suite.status.changed.v1'
const STATE = 'com.github.pull_request.state.changed.v1'
const CONNECTED = 'Listening for events.\nChanges made before this point are not reported; read the current state now.\n'
const TIMED_OUT = 'Timed out waiting for events.\n'

const listenArgs = ({ resource = PR_URL, event = TYPE, timeout = '540s' } = {}) => [
  'event', 'listen', '--resource', resource, '--event', event, '--follow', '--timeout', timeout,
]
// 既定は --timeout 540s のまま、待ちは GH_STUB_EVENT_TIMEOUT_MS で縮める
const envOf = (stub, extra = {}) =>
  stub.env({ GH_STUB_EVENT: 'on', GH_STUB_EVENTS: '', GH_STUB_EVENT_TIMEOUT_MS: '300', ...extra })

const SHELLS = [
  { name: 'shebang', command: (gh, args) => [gh, args], skip: false },
  { name: 'dash', command: (gh, args) => ['/bin/dash', [gh, ...args]], skip: !existsSync('/bin/dash') },
]

for (const shell of SHELLS) {
  describe(`[${shell.name}] 偽 gh の event listen`, { concurrency: 8, skip: shell.skip }, () => {
    const run = async (extra = {}, args = listenArgs()) => {
      const stub = createObserveStub()
      const [cmd, argv] = shell.command(join(stub.dir, 'gh'), args)
      const r = await spawnAsync(cmd, argv, { env: envOf(stub, extra) })
      return { ...r, stub }
    }
    // 出力を受け取った順に見るケース用。detached でプロセスグループを分ける
    const start = (extra = {}) => {
      const stub = createObserveStub()
      const [cmd, argv] = shell.command(join(stub.dir, 'gh'), listenArgs())
      const child = spawn(cmd, argv, { env: envOf(stub, extra), stdio: ['ignore', 'pipe', 'pipe'], detached: true })
      const out = { stdout: '', stderr: '' }
      for (const k of ['stdout', 'stderr']) {
        child[k].setEncoding('utf8')
        child[k].on('data', (d) => (out[k] += d))
      }
      const closed = new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (status, signal) => resolve({ status, signal }))
      })
      return { stub, child, out, closed }
    }
    // 接続前に終わる失敗: 終了コードと stderr を見て、stdout と接続表示が無いことを確かめる
    const assertRefused = (r, status, stderr) => {
      assert.equal(r.status, status, r.stderr)
      assert.equal(r.stdout, '')
      assert.equal(r.stderr, `${stderr}\n`)
    }

    test('接続表示は stderr、イベントは stdout に 1 行の JSON、時間切れは exit 8', async () => {
      const r = await run({ GH_STUB_EVENTS: '0:101:success 20:102:failure' })
      assert.equal(r.status, 8, r.stderr)
      assert.equal(r.stderr, CONNECTED + TIMED_OUT)
      assert.match(r.stdout, /^[^\n]+\n[^\n]+\n$/)
      const events = r.stdout.trimEnd().split('\n').map((l) => JSON.parse(l))
      assert.deepEqual(
        events.map((e) => [e.type, typeof e.time, e.data.api_url, e.data.conclusion]),
        [
          [TYPE, 'string', 'https://api.github.com/repos/o/r/check-suites/101', 'success'],
          [TYPE, 'string', 'https://api.github.com/repos/o/r/check-suites/102', 'failure'],
        ],
      )
      assert.equal(r.stub.eventPids().length, 1)
    })

    test('PR の URL の owner と repo が api_url に入る', async () => {
      const r = await run({ GH_STUB_EVENTS: '0:101:success' }, listenArgs({ resource: 'https://github.com/my-org_x/.a_b-c.js/pull/120' }))
      assert.equal(r.status, 8, r.stderr)
      assert.equal(JSON.parse(r.stdout).data.api_url, 'https://api.github.com/repos/my-org_x/.a_b-c.js/check-suites/101')
    })

    test('イベントが無ければ stdout は空で exit 8', async () => {
      const r = await run()
      assert.equal(r.status, 8, r.stderr)
      assert.equal(r.stdout, '')
      assert.equal(r.stderr, CONNECTED + TIMED_OUT)
    })

    test('GH_STUB_EVENT_TIMEOUT_MS が空なら --timeout の秒数だけ待つ', async () => {
      const r = await run({ GH_STUB_EVENT_TIMEOUT_MS: '', GH_STUB_EVENTS: '999:101:success' }, listenArgs({ timeout: '1s' }))
      assert.equal(r.status, 8, r.stderr)
      assert.equal(r.stderr, CONNECTED + TIMED_OUT)
      assert.equal(JSON.parse(r.stdout).data.conclusion, 'success')
    })

    test('未認証は exit 4', async () => {
      assertRefused(await run({ GH_STUB_EVENT: 'unauth' }), 4, 'To get started with GitHub CLI, please run:  gh auth login')
    })

    test('実行中の TERM は exit 143 で、プロセスが残らない', async () => {
      const { stub, child, out, closed } = start({ GH_STUB_EVENT_TIMEOUT_MS: '60000' })
      const groupAlive = () => {
        try {
          process.kill(-child.pid, 0)
          return true
        } catch {
          return false
        }
      }
      try {
        const until = Date.now() + 30000
        while (out.stderr !== CONNECTED && Date.now() < until) await sleep(10)
        assert.equal(out.stderr, CONNECTED)
        assert.deepEqual(stub.eventPids({ live: true }), [child.pid])
        child.kill('SIGTERM')
        assert.deepEqual(await closed, { status: 143, signal: null })
        assert.deepEqual(stub.eventPids({ live: true }), [])
        const gone = Date.now() + 10000
        while (groupAlive() && Date.now() < gone) await sleep(10)
        assert.equal(groupAlive(), false, 'プロセスグループに sleep が残っている')
      } finally {
        if (groupAlive()) process.kill(-child.pid, 'SIGKILL')
      }
    })

    // PID の出現だけを同期点にする。隙間は短いので、間を置かずに読み続けて繰り返す
    test('PID の記録の直後の TERM も exit 143', async () => {
      for (const mode of ['on', 'noconnect']) {
        for (let i = 0; i < 20; i++) {
          const { stub, child, closed } = start({ GH_STUB_EVENT: mode, GH_STUB_EVENT_TIMEOUT_MS: '5000' })
          const until = Date.now() + 30000
          while (stub.eventPids().length === 0 && Date.now() < until) await setImmediate()
          child.kill('SIGTERM')
          assert.deepEqual(await closed, { status: 143, signal: null }, `${mode} の ${i + 1} 回目`)
        }
      }
    })

    test('GHES の URL は exit 1', async () => {
      const r = await run({}, listenArgs({ resource: 'https://ghe.example.com/o/r/pull/7' }))
      assertRefused(r, 1, 'event subscriptions are only available on github.com')
    })

    test('存在しない PR は exit 1', async () => {
      const r = await run({ GH_STUB_EVENT: 'notfound' })
      assertRefused(r, 1, `could not subscribe to ${PR_URL}; the pull request was not found, or you cannot access it: resource not found: HTTP 404: Not Found (https://api.github.com/event-subscriptions)`)
    })

    test('未対応の種別は exit 1', async () => {
      const r = await run({}, listenArgs({ event: 'com.example.unknown.v1' }))
      assertRefused(r, 1, 'invalid subscription request: HTTP 422: Unsupported event types: com.example.unknown.v1 (https://api.github.com/event-subscriptions)')
    })

    test('不正なトークンは exit 1', async () => {
      assertRefused(await run({ GH_STUB_EVENT: 'badtoken' }), 1, 'HTTP 401: Bad credentials (https://api.github.com/event-subscriptions)\nTry authenticating with:  gh auth login -h github.com')
    })

    test('購読が無効なアカウント（403）は exit 1', async () => {
      assertRefused(await run({ GH_STUB_EVENT: 'forbidden' }), 1, 'event subscriptions are in preview and not enabled for this account: HTTP 403: Event subscriptions are not enabled for this account (https://api.github.com/event-subscriptions)')
    })

    test('event を知らない古い gh は unknown command で exit 1', async () => {
      assertRefused(await run({ GH_STUB_EVENT: 'old' }), 1, 'unknown command "event" for "gh"')
    })

    test('遅れて届くイベントは指定の時間より後に stdout へ出る', async () => {
      const began = Date.now()
      const { child, out, closed } = start({ GH_STUB_EVENTS: '600:101:success', GH_STUB_EVENT_TIMEOUT_MS: '900' })
      let arrived
      child.stdout.once('data', () => (arrived = Date.now() - began))
      assert.deepEqual(await closed, { status: 8, signal: null })
      assert.match(out.stdout, /check-suites\/101/)
      // sleep と時計の丸めの差を見込んで下限を少し緩める
      assert.ok(arrived >= 590, `${arrived} ms で届いた`)
    })

    test('時間切れより後のイベントは届かない', async () => {
      const r = await run({ GH_STUB_EVENTS: '5000:101:success' })
      assert.equal(r.status, 8, r.stderr)
      assert.equal(r.stdout, '')
    })

    test('同じイベントを 2 回指定すると同一の行が 2 つ出る', async () => {
      const r = await run({ GH_STUB_EVENTS: '0:101:success 10:101:success' })
      const lines = r.stdout.trimEnd().split('\n')
      assert.equal(lines.length, 2)
      assert.equal(lines[0], lines[1])
    })

    test('状態変化の購読は PR の api_url だけを持つ同一の行を出す', async () => {
      const r = await run({ GH_STUB_EVENTS: '0:state 10:state' }, listenArgs({ event: STATE }))
      assert.equal(r.status, 8, r.stderr)
      assert.equal(r.stderr, CONNECTED + TIMED_OUT)
      const lines = r.stdout.trimEnd().split('\n')
      assert.equal(lines.length, 2)
      assert.equal(lines[0], lines[1])
      assert.deepEqual(JSON.parse(lines[0]), {
        type: STATE,
        time: '2026-01-01T00:00:00Z',
        data: { api_url: 'https://api.github.com/repos/o/r/pulls/7' },
      })
    })

    test('状態変化の購読の途中切断は exit 1', async () => {
      const r = await run({ GH_STUB_EVENTS: '0:state 10:drop', GH_STUB_EVENT_TIMEOUT_MS: '60000' }, listenArgs({ event: STATE }))
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stdout, /^[^\n]*pulls\/7[^\n]*\n$/)
      assert.equal(r.stderr, `${CONNECTED}the subscription ended because access to the resource was revoked\n`)
    })

    test('状態変化の購読の時間切れは exit 8', async () => {
      const r = await run({ GH_STUB_EVENTS: '5000:state' }, listenArgs({ event: STATE }))
      assert.equal(r.status, 8, r.stderr)
      assert.equal(r.stdout, '')
      assert.equal(r.stderr, CONNECTED + TIMED_OUT)
    })

    test('接続表示が出ないまま時間切れになる', async () => {
      const r = await run({ GH_STUB_EVENT: 'noconnect', GH_STUB_EVENTS: '0:101:success' })
      assertRefused(r, 8, TIMED_OUT.trimEnd())
    })

    test('途中切断は接続表示とイベントの後に exit 1', async () => {
      const r = await run({ GH_STUB_EVENTS: '0:101:success 10:drop', GH_STUB_EVENT_TIMEOUT_MS: '60000' })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stdout, /^[^\n]*check-suites\/101[^\n]*\n$/)
      assert.equal(r.stderr, `${CONNECTED}the subscription ended because access to the resource was revoked\n`)
    })

    test('未定義の呼び出しは exit 99', async () => {
      // フラグと値をまとめて除く（値だけ残ると、未知の引数として 99 になってしまう）
      const without = (flag) => {
        const args = listenArgs()
        args.splice(args.indexOf(flag), 2)
        return args
      }
      const cases = [
        [{ GH_STUB_EVENT: '' }, listenArgs()],
        [{ GH_STUB_EVENT: 'bogus' }, listenArgs()],
        [{}, ['event', 'subscription', 'list']],
        [{}, ['foo']],
        [{}, [...listenArgs(), '--jq', '.type']],
        [{}, listenArgs().filter((a) => a !== '--follow')],
        ...['--resource', '--event', '--timeout'].map((flag) => [{}, without(flag)]),
        ...['10m', '0', '0s', '010', '0900'].map((v) => [{}, listenArgs().map((a) => (a === '540s' ? v : a))]),
        ...['abc', '010'].map((v) => [{ GH_STUB_EVENT_TIMEOUT_MS: v }, listenArgs()]),
        ...[
          '', '/', '/o/r', '/o/r/issues/7', '/o/r/pull', '/o/r/pull/', '/o/r/pull/x', '/o/r/pull/0', '/o/r/pull/7/', '/o/r/pull/7/files',
          '/o/r/pull/7?a=1', '/o/r/x/pull/7', '/o/pull/7', '//r/pull/7', '/o//pull/7', '/o/../pull/7', '/o.x/r/pull/7', '/o/a"b/pull/7', '/o/a\\d/pull/7',
        ].map((path) => [{}, listenArgs({ resource: `https://github.com${path}` })]),
        [{}, listenArgs({ resource: 'http://github.com/o/r/pull/7' })],
        [{ GH_STUB_EVENT: 'notfound' }, listenArgs({ resource: 'https://github.com/o/r' })],
        [{}, [...listenArgs({ event: 'bogus' }), '--event', TYPE]],
        [{}, listenArgs({ event: `${TYPE},${STATE}` })],
        ...['review.submitted', 'head.changed', 'merge_conflict'].map((t) => [
          {},
          listenArgs({ event: `com.github.pull_request.${t}.v1` }),
        ]),
        [{ GH_STUB_EVENTS: '0:101:success' }, listenArgs({ event: STATE })],
        [{ GH_STUB_EVENTS: '0:state' }, listenArgs()],
        ...['10', 'abc:1:success', '010:1:success', '0::success', '0:x:success', '0:1:', '0:1:a:b', '0:101:success 10'].map(
          (events) => [{ GH_STUB_EVENTS: events }, listenArgs()],
        ),
      ]
      await Promise.all(
        cases.map(async ([extra, args]) => {
          const r = await run(extra, args)
          assert.equal(r.status, 99, `${args.join(' ')} ${JSON.stringify(extra)}: ${r.stderr}`)
          assert.equal(r.stdout, '')
          assert.equal(r.stderr, `gh stub: 未定義の呼び出し: ${args.join(' ')}\n`)
          assert.deepEqual(r.stub.eventPids(), [])
        }),
      )
    })

    test('ほかの経路の遅延・呼び出し回数に混ざらない', async () => {
      const r = await run({ GH_STUB_DELAYS: '60' })
      assert.equal(r.status, 8, r.stderr)
      assert.equal(existsSync(join(r.stub.dir, 'all.count')), false)
    })
  })
}
