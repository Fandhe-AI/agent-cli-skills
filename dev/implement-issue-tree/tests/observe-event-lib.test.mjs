// イベント待ちのライブラリ scripts/lib/observe-event-lib.sh の回帰テスト（Issue #1425）。
// lib を source する使い捨てのドライバを、偽 gh（tests/lib/gh-observe-stub.mjs）で bash ごとに走らせる。実 gh は呼ばない。
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { bundleSha256 } from '../scripts/build-workflow.mjs'
import { createObserveStub } from './lib/gh-observe-stub.mjs'
import { SHIPPED_SCRIPTS } from './lib/paths.mjs'
import { spawnAsync } from './lib/run-async.mjs'
import { availableBashes } from './lib/signed-output.mjs'
import { trackTmp } from './lib/tmp-track.mjs'

const LIB = join(SHIPPED_SCRIPTS, 'lib')
const TYPE = 'com.github.pull_request.check_suite.status.changed.v1'
const STATE_TYPE = 'com.github.pull_request.state.changed.v1'
const START = 'run event_start o/r 7 540'
// event_start の第 5 引数ごとの、差し替える起動と偽 gh のイベント要素
const KINDS = [
  { kind: 'checks', start: `${START} 10 checks`, ev: '1:success' },
  { kind: 'state', start: `${START} 10 state`, ev: 'state' },
]

const scratch = (prefix) => trackTmp(mkdtempSync(join(tmpdir(), prefix)))

// trap は呼び出し側が持つ契約なので、ドライバが EXIT と信号の trap から event_stop を呼ぶ。
// run は呼び出し 1 回ごとに「関数名 戻り値 状態 PID」を 1 行で出す
const driver = (body, lib) => `set -u
. '${lib}/base-merge-lib.sh'
. '${lib}/observe-event-lib.sh'
trap event_stop EXIT
trap 'echo "bg=$!"; event_stop; exit 143' TERM INT HUP
run() { local rc=0; "$@" || rc=$?; printf '%s rc=%s state=%s pid=%s\\n' "$1" "$rc" "$EVENT_STATE" "\${EVENT_PID:--}"; }
${body}
`

function setup(body, { env = {}, lib = LIB } = {}) {
  const stub = createObserveStub()
  const tmp = scratch('iit-event-tmp-')
  const home = scratch('iit-event-home-')
  const file = join(home, 'driver.sh')
  writeFileSync(file, driver(body, lib))
  // GH_TOKEN と GH_CONFIG_DIR は、偽 gh を外れても実アカウントに購読を作らないための備え
  const fullEnv = stub.env({
    TMPDIR: tmp, GH_HOST: '', GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: home,
    GH_STUB_EVENT: 'on', GH_STUB_EVENTS: '', GH_STUB_EVENT_TIMEOUT_MS: '60000', ...env,
  })
  return { stub, tmp, home, file, env: fullEnv }
}

// 出力の run の行を { fn, rc, state, pid } に読む
const rows = (stdout) =>
  [...stdout.matchAll(/^(\S+) rc=(\d+) state=(\S+) pid=(\S+)$/gm)].map(([, fn, rc, state, pid]) => ({ fn, rc: Number(rc), state, pid }))
const brief = (stdout) => rows(stdout).map((r) => `${r.fn} ${r.rc} ${r.state}`)

const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}
// listen のグループ（偽 gh の子の sleep を含む）が空になるのを待つ。残っていれば止めてから落とす
async function assertGroupGone(pgid) {
  const until = Date.now() + 10000
  while (groupAlive(pgid) && Date.now() < until) await sleep(10)
  const alive = groupAlive(pgid)
  if (alive) process.kill(-pgid, 'SIGKILL')
  assert.equal(alive, false, `プロセスグループ ${pgid} が残っている`)
}

for (const bash of availableBashes()) {
  describe(`[${bash}] observe-event-lib.sh`, { concurrency: 8 }, () => {
    async function run(body, opts) {
      const c = setup(body, opts)
      const r = await spawnAsync(bash, [c.file], { env: c.env })
      return { ...r, ...c }
    }
    // 実行後に一時ファイルと listen が残っていないことまで確かめる
    async function assertClean(r) {
      assert.deepEqual(readdirSync(r.tmp), [], '一時ファイルが残っている')
      assert.deepEqual(r.stub.eventPids({ live: true }), [])
    }

    test('listen の引数は PR の URL・第 5 引数の種別 1 つ・--follow・残り秒の --timeout', async () => {
      const cases = [[START, TYPE], [`${START} 10 checks`, TYPE], [`${START} 10 state`, STATE_TYPE]]
      await Promise.all(
        cases.map(async ([start, type]) => {
          const r = await run(start)
          assert.deepEqual(brief(r.stdout), ['event_start 0 event'], `${start}: ${r.stderr}`)
          assert.deepEqual(r.stub.calls(), [`event listen --resource https://github.com/o/r/pull/7 --event ${type} --follow --timeout 540s`], start)
        }),
      )
    })

    test('GH_HOST が github.com なら接続する', async () => {
      const r = await run(START, { env: { GH_HOST: 'github.com' } })
      assert.deepEqual(brief(r.stdout), ['event_start 0 event'], r.stderr)
    })

    for (const { kind, start, ev } of KINDS) {
      test(`接続して、重複を含むイベントを 1 件ずつ拾い、秒数が過ぎたら event のまま返る（${kind}）`, async () => {
        const r = await run(`${start}\nrun event_wait 30\nrun event_wait 30\nrun event_wait 1`, {
          env: { GH_STUB_EVENTS: `100:${ev} 6000:${ev}` },
        })
        assert.equal(r.status, 0, r.stderr)
        assert.deepEqual(brief(r.stdout), ['event_start 0 event', 'event_wait 0 event', 'event_wait 0 event', 'event_wait 1 event'])
        assert.equal(r.stderr, '')
        await assertGroupGone(Number(rows(r.stdout)[0].pid))
        await assertClean(r)
      })

      test(`接続表示が出なければ指定秒で止めて poll（${kind}）`, async () => {
        const r = await run(`${START} 2 ${kind}\nrun event_wait 1`, { env: { GH_STUB_EVENT: 'noconnect' } })
        assert.deepEqual(brief(r.stdout), ['event_start 1 poll', 'event_wait 2 poll'], r.stderr)
        await assertClean(r)
      })

      for (const mode of ['forbidden', 'old', 'unauth']) {
        test(`listen が接続前に失敗（${mode}）しても poll になるだけでエラーにしない（${kind}）`, async () => {
          const r = await run(`${start}\nrun event_wait 1\n${start}`, { env: { GH_STUB_EVENT: mode } })
          assert.equal(r.status, 0, r.stderr)
          assert.equal(r.stderr, '')
          assert.deepEqual(brief(r.stdout), ['event_start 1 poll', 'event_wait 2 poll', 'event_start 1 poll'])
          assert.equal(r.stub.eventPids().length, 1)
          await assertClean(r)
        })
      }

      test(`途中切断は poll になり、同じ起動では listen し直さない（${kind}）`, async () => {
        const r = await run(`${start}\nrun event_wait 30\n${start}`, { env: { GH_STUB_EVENTS: '3000:drop' } })
        assert.deepEqual(brief(r.stdout), ['event_start 0 event', 'event_wait 2 poll', 'event_start 1 poll'], r.stderr)
        assert.equal(r.stub.eventPids().length, 1)
        await assertClean(r)
      })

      test(`listen の時間切れは poll になり、戻さない（${kind}）`, async () => {
        const r = await run(`${start}\nrun event_wait 30\n${start}`, { env: { GH_STUB_EVENT_TIMEOUT_MS: '3000' } })
        assert.deepEqual(brief(r.stdout), ['event_start 0 event', 'event_wait 2 poll', 'event_start 1 poll'], r.stderr)
        assert.equal(r.stub.eventPids().length, 1)
        await assertClean(r)
      })
    }

    test('イベントの直後に切断していれば、イベントを返してから poll', async () => {
      const r = await run(`${START}\nsleep 5\nrun event_wait 30\nrun event_wait 30`, {
        env: { GH_STUB_EVENTS: '2000:1:success 10:drop' },
      })
      assert.deepEqual(brief(r.stdout), ['event_start 0 event', 'event_wait 0 poll', 'event_wait 2 poll'], r.stderr)
      await assertClean(r)
    })

    test('event_stop は何度呼んでもよく、その後は event へ戻さない', async () => {
      const r = await run(`${START}\nrun event_stop\nrun event_stop\nrun event_wait 1\n${START}`)
      assert.deepEqual(
        brief(r.stdout),
        ['event_start 0 event', 'event_stop 0 poll', 'event_stop 0 poll', 'event_wait 2 poll', 'event_start 1 poll'],
        r.stderr,
      )
      assert.equal(r.stub.eventPids().length, 1)
      await assertGroupGone(Number(rows(r.stdout)[0].pid))
      await assertClean(r)
    })

    test('不正な入力と github.com 以外の GH_HOST では gh を呼ばずに poll', async () => {
      const cases = [
        ["'' 7 540"], ['a/b/c 7 540'], ['../x 7 540'], ['o 7 540'],
        ['o/r 0 540'], ['o/r 012 540'], ['o/r 7x 540'], ["o/r '' 540"], ['o/r 1234567890 540'],
        ['o/r 7 0'], ["o/r 7 ''"], ['o/r 7 010'], ['o/r 7 9x'], ['o/r 7 1234567890'],
        ['o/r 7 540 1+1'], ["o/r 7 540 'a[$(echo x >&2)]'"], ['o/r 7 540 08'],
        ['o/r 7 540', { GH_HOST: 'ghe.example.com' }],
        ["o/r 7 540 10 ''"], ['o/r 7 540 10 bogus'], [`o/r 7 540 10 ${STATE_TYPE}`], ['o/r 7 540 10 checks,state'],
      ]
      await Promise.all(
        cases.map(async ([args, env]) => {
          const r = await run(`run event_start ${args}`, { env })
          assert.deepEqual(brief(r.stdout), ['event_start 1 poll'], `${args}: ${r.stderr}`)
          assert.equal(r.stderr, '', args)
          assert.deepEqual(r.stub.calls(), [], args)
          await assertClean(r)
        }),
      )
    })

    test('event_wait の秒数が不正なら式として評価せず、listen を止めて poll', async () => {
      await Promise.all(
        ["''", "'a[$(echo x >&2)]'", '08', '1234567890'].map(async (arg) => {
          const r = await run(`${START}\nrun event_wait ${arg}`)
          assert.deepEqual(brief(r.stdout), ['event_start 0 event', 'event_wait 2 poll'], `${arg}: ${r.stderr}`)
          assert.equal(r.stderr, '', arg)
          await assertClean(r)
        }),
      )
    })

    // 実時間で待たず、sleep で進む仮の時計に差し替える。date は $(…) の中なので読むだけにする
    const FAKE_CLOCK = 'FAKE_NOW=0\nsleep() { FAKE_NOW=$((FAKE_NOW + 1)); }\ndate() { echo "$FAKE_NOW"; }'

    test('接続の待ちは既定で 10 秒', async () => {
      const r = await run(`${FAKE_CLOCK}\n${START}\necho "now=$FAKE_NOW"`, { env: { GH_STUB_EVENT: 'noconnect' } })
      assert.deepEqual(brief(r.stdout), ['event_start 1 poll'], r.stderr)
      assert.match(r.stdout, /^now=10$/m)
    })

    test('event_wait は指定秒で返る', async () => {
      const r = await run(`${START}\n${FAKE_CLOCK}\nrun event_wait 120\necho "now=$FAKE_NOW"`)
      assert.deepEqual(brief(r.stdout), ['event_start 0 event', 'event_wait 1 event'], r.stderr)
      assert.match(r.stdout, /^now=120$/m)
    })

    test('環境から継承した状態変数は初期化し、その PID を kill しない', async () => {
      const other = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' })
      try {
        const keep = join(scratch('iit-event-keep-'), 'keep')
        writeFileSync(keep, '')
        const r = await run('run event_wait 1\nrun event_stop', {
          env: { EVENT_PID: String(other.pid), EVENT_STATE: 'event', EVENT_OUT: keep, EVENT_ERR: keep, EVENT_USED: '1', EVENT_STARTING: '1' },
        })
        assert.deepEqual(brief(r.stdout), ['event_wait 2 poll', 'event_stop 0 poll'], r.stderr)
        assert.equal(groupAlive(other.pid), true)
        assert.equal(existsSync(keep), true)
      } finally {
        other.kill('SIGKILL')
      }
    })

    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      test(`${signal} でもグループごと止めて一時ファイルを消す`, async () => {
        const c = setup(`${START}\nrun event_wait 60`)
        const child = spawn(bash, [c.file], { env: c.env, stdio: ['ignore', 'pipe', 'ignore'] })
        let stdout = ''
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (d) => (stdout += d))
        const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)))
        const until = Date.now() + 30000
        while (!/^event_start .*\n/m.test(stdout) && Date.now() < until) await sleep(10)
        const [started] = rows(stdout)
        assert.equal(started?.state, 'event', stdout)
        child.kill(signal)
        assert.equal(await closed, 143)
        await assertGroupGone(Number(started.pid))
        await assertClean(c)
      })
    }

    test('listen の起動と PID の代入の間の TERM でもプロセスを残さない', async () => {
      const lib = scratch('iit-event-lib-')
      cpSync(LIB, lib, { recursive: true })
      const target = join(lib, 'observe-event-lib.sh')
      const parts = readFileSync(target, 'utf8').split('EVENT_PID=$!\n')
      assert.equal(parts.length, 2, '差し込み先がちょうど 1 か所でない')
      writeFileSync(target, parts.join('kill -TERM $$\n    EVENT_PID=$!\n'))
      for (let i = 0; i < 5; i++) {
        const r = await run(START, { lib })
        assert.equal(r.status, 143, r.stderr)
        const bg = Number(/^bg=(\d+)$/m.exec(r.stdout)?.[1])
        assert.ok(bg > 0, r.stdout)
        await assertGroupGone(bg)
        await assertClean(r)
      }
    })
  })
}

test('observe-event-lib.sh は run-verified.sh の照合の対象に入る', () => {
  const scripts = scratch('iit-event-scripts-')
  cpSync(SHIPPED_SCRIPTS, scripts, { recursive: true })
  const withLib = bundleSha256(scripts, 'observe-pr.sh')
  rmSync(join(scripts, 'lib', 'observe-event-lib.sh'))
  assert.notEqual(bundleSha256(scripts, 'observe-pr.sh'), withLib)
})
