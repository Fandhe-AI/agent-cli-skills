// scripts/wait-pr-merge.sh（PR のマージかクローズを待つ）の回帰テスト（Issue #1440）。
// 偽 gh（tests/lib/gh-observe-stub.mjs）を bash ごとに実行する。実 gh は呼ばない。
// 読み直しの間隔は、偽の date / sleep の仮想時計で、pr view どうしの差分を見る。イベントの到着は実時間。
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createObserveStub } from './lib/gh-observe-stub.mjs'
import { SHIPPED_SCRIPTS } from './lib/paths.mjs'
import { hangSeconds } from './lib/run-async.mjs'
import { availableBashes, toolExists } from './lib/signed-output.mjs'
import { trackTmp } from './lib/tmp-track.mjs'

const SCRIPT = join(SHIPPED_SCRIPTS, 'wait-pr-merge.sh')
const SHA = 'a1'.repeat(20)
const ARGS = ['--repo', 'o/r', '--pr', '12', '--base', 'main']
const KILL_MS = 60000

const view = (state, sha = null, base = 'main') => ({ out: JSON.stringify({ state, mergeCommit: sha === null ? null : { oid: sha }, baseRefName: base }) })
const OPEN = view('OPEN')
const CLOSED = view('CLOSED')
const MERGED = view('MERGED', SHA)
const FAIL = { out: '', exit: 1 }
const times = (n, v) => Array.from({ length: n }, () => v)
const events = (n, ms) => times(n, `${ms}:state`).join(' ')
const MERGED_LINE = `result=merged pr=12 sha=${SHA}\n`

const scratch = (prefix) => trackTmp(mkdtempSync(join(tmpdir(), prefix)))

// GH_TOKEN と GH_CONFIG_DIR は、偽 gh を外れても実アカウントに購読を作らないための備え
function setup(prview, env = {}) {
  const stub = createObserveStub({ prview })
  const tmp = scratch('iit-wait-merge-tmp-')
  const home = scratch('iit-wait-merge-home-')
  const fullEnv = stub.env({
    TMPDIR: tmp, GH_HOST: '', GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: home,
    GH_STUB_EVENT: 'on', GH_STUB_EVENTS: '', GH_STUB_EVENT_TIMEOUT_MS: '60000', ...env,
  })
  return { stub, tmp, env: fullEnv }
}

// 偽の date / sleep の仮想時計。`sleep 1` だけが 5 秒進め、ほかの sleep（gh の見張り）は実物を呼ぶ。
// 最初の pr view までは進めない（listen の接続待ちが期限と間隔に混ざらない）
function virtualClock(c) {
  const dir = scratch('iit-wait-merge-clock-')
  const now = join(dir, 'now')
  const log = join(dir, 'times')
  writeFileSync(now, '1000000\n')
  writeFileSync(log, '')
  writeFileSync(join(dir, 'date'), `#!/bin/sh\nif [ "$*" = "+%s" ]; then cat "${now}"; else exec /bin/date "$@"; fi\n`, { mode: 0o755 })
  writeFileSync(
    join(dir, 'sleep'),
    `#!/bin/sh
[ "$*" = 1 ] || exec /bin/sleep "$@"
[ -s "${log}" ] || exec /bin/sleep 0.05
echo $(($(cat "${now}") + 5)) >"${now}.new" && mv "${now}.new" "${now}"
`,
    { mode: 0o755 },
  )
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\n[ "$1 $2" != "pr view" ] || cat "${now}" >>"${log}"\nexec "${c.stub.dir}/gh" "$@"\n`, { mode: 0o755 })
  c.env.PATH = `${dir}:${c.env.PATH}`
  const reads = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number)
  return { gaps: () => reads().slice(1).map((t, i) => t - reads()[i]) }
}

const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}
// listen のプロセス（グループ全体）と一時ファイルが残っていないこと。残っていれば止めてから落とす
async function assertClean(c) {
  const left = []
  for (const pgid of c.stub.eventPids()) {
    const until = Date.now() + 10000
    while (groupAlive(pgid) && Date.now() < until) await delay(10)
    if (groupAlive(pgid)) {
      left.push(pgid)
      process.kill(-pgid, 'SIGKILL')
    }
  }
  assert.deepEqual(left, [], 'listen のプロセスグループが残っている')
  assert.deepEqual(readdirSync(c.tmp), [], '一時ファイルが残っている')
}

// 終わらない欠陥でも赤になるよう、全ての子に SIGKILL の期限を付ける
function start(bash, args, env) {
  const child = spawn(bash, [SCRIPT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (d) => (stdout += d))
  child.stderr.on('data', (d) => (stderr += d))
  // 出力も閉じる: 残った子が pipe を持つと close が来ない
  const timer = setTimeout(() => {
    child.kill('SIGKILL')
    child.stdout.destroy()
    child.stderr.destroy()
  }, KILL_MS)
  const done = new Promise((resolve) =>
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      resolve({ status, signal, stdout, stderr })
    }),
  )
  return { child, done }
}

const skip = !toolExists('jq')

availableBashes().forEach((bash, bashIndex) => {
  describe(`[${bash}] wait-pr-merge.sh`, { concurrency: 8, skip }, () => {
    async function exec(c, args = ARGS) {
      const started = Date.now()
      const r = await start(bash, args, c.env).done
      const ms = Date.now() - started
      await assertClean(c)
      return { ...r, ms }
    }
    const expect = (r, status, stdout) => assert.deepEqual({ status: r.status, stdout: r.stdout }, { status, stdout }, r.stderr)
    const reads = (c) => c.stub.countOf('prview')

    for (const [name, response, status, stdout] of [['MERGED', MERGED, 0, MERGED_LINE], ['CLOSED', CLOSED, 3, 'result=closed pr=12\n']]) {
      test(`起動時に ${name} なら 1 回の読み取りで終わる。状態変化の listen が読み取りより前`, async () => {
        const c = setup(response)
        expect(await exec(c), status, stdout)
        assert.equal(reads(c), 1)
        const calls = c.stub.calls()
        assert.equal(calls[0], 'event listen --resource https://github.com/o/r/pull/12 --event com.github.pull_request.state.changed.v1 --follow --timeout 43200s')
        assert.match(calls[1], /^pr view 12 -R o\/r /)
      })
    }

    test('イベントが届いたら間隔を待たずに読み直す', async () => {
      const c = setup([OPEN, MERGED], { GH_STUB_EVENTS: events(1, 1500) })
      const r = await exec(c)
      expect(r, 0, MERGED_LINE)
      assert.equal(reads(c), 2)
      assert.ok(r.ms < 20000, `${r.ms} ms`)
    })

    test('起床しても OPEN なら終わらず、次の 1 回だけ 25 秒で、その後は 600 秒', async () => {
      const c = setup([OPEN, OPEN, OPEN, OPEN, MERGED], { GH_STUB_EVENTS: events(1, 200) })
      const clock = virtualClock(c)
      expect(await exec(c), 0, MERGED_LINE)
      const [first, ...rest] = clock.gaps()
      assert.ok(first < 600, `${first} 秒`)
      assert.deepEqual(rest, [25, 600, 600])
    })

    test('イベントが無ければ 600 秒間隔で読み直す', async () => {
      const c = setup([OPEN, OPEN, OPEN, CLOSED])
      const clock = virtualClock(c)
      expect(await exec(c), 3, 'result=closed pr=12\n')
      assert.deepEqual(clock.gaps(), [600, 600, 600])
    })

    for (const [name, env, listens] of [
      ['403', { GH_STUB_EVENT: 'forbidden' }, 1],
      ['古い gh', { GH_STUB_EVENT: 'old' }, 1],
      ['GH_HOST が別のホスト', { GH_HOST: 'ghe.example.com' }, 0],
    ]) {
      test(`通知が使えない（${name}）ときは 60 秒間隔で同じ結果`, async () => {
        const c = setup([OPEN, OPEN, OPEN, MERGED], env)
        const clock = virtualClock(c)
        expect(await exec(c), 0, MERGED_LINE)
        assert.deepEqual(clock.gaps(), [60, 60, 60])
        assert.equal(c.stub.calls().filter((l) => l.startsWith('event listen ')).length, listens)
      })
    }

    test('途中で切断されたら 60 秒間隔になる', async () => {
      const c = setup([OPEN, OPEN, OPEN, MERGED], { GH_STUB_EVENTS: '200:drop' })
      const clock = virtualClock(c)
      expect(await exec(c), 0, MERGED_LINE)
      const [first, ...rest] = clock.gaps()
      // 切断は実時間で起きるので、最初の間隔は切断に気づくまでの仮想の秒が足される
      assert.ok(first >= 60 && first < 600, `${first} 秒`)
      assert.deepEqual(rest, [60, 60])
    })

    test('--max-sec に達したら残り時間だけ待ち、1 回読み直して timeout', async () => {
      const c = setup(OPEN, { GH_STUB_EVENT: 'forbidden' })
      const clock = virtualClock(c)
      expect(await exec(c, [...ARGS, '--max-sec', '150']), 4, 'result=timeout pr=12\n')
      assert.deepEqual(clock.gaps(), [60, 60, 30])
    })

    test('取得失敗が 10 回続いたら error。イベントが多数届いていても 60 秒間隔', async () => {
      const c = setup(FAIL, { GH_STUB_EVENTS: events(40, 0) })
      const clock = virtualClock(c)
      const r = await exec(c)
      expect(r, 5, 'result=error pr=12\n')
      assert.equal(reads(c), 10)
      assert.deepEqual(clock.gaps(), times(9, 60))
      assert.match(r.stderr, /連続 10\/10 回/)
    })

    test('読み取りが成功したら失敗の連続回数は戻る', async () => {
      const c = setup([...times(9, FAIL), OPEN, ...times(9, FAIL), MERGED], { GH_STUB_EVENT: 'forbidden' })
      virtualClock(c)
      expect(await exec(c), 0, MERGED_LINE)
      assert.equal(reads(c), 20)
    })

    for (const [name, sha] of [['null', null], ['40 桁未満', 'abc123'], ['16 進でない 40 桁', 'g'.repeat(40)]]) {
      test(`MERGED で mergeCommit が ${name} の応答は読み直す`, async () => {
        const c = setup([view('MERGED', sha), MERGED], { GH_STUB_EVENT: 'forbidden' })
        virtualClock(c)
        expect(await exec(c), 0, MERGED_LINE)
        assert.equal(reads(c), 2)
      })
    }

    test('MERGED のままマージコミットが取れなければ 10 回で error', async () => {
      const c = setup(view('MERGED'), { GH_STUB_EVENT: 'forbidden' })
      virtualClock(c)
      expect(await exec(c), 5, 'result=error pr=12\n')
      assert.equal(reads(c), 10)
    })

    for (const [state, response] of [['OPEN', view('OPEN', null, 'release/x')], ['MERGED', view('MERGED', SHA, 'release/x')]]) {
      test(`base が違う ${state} は wrong-base。ブランチ名は出さない`, async () => {
        const c = setup(response)
        const r = await exec(c)
        expect(r, 6, 'result=wrong-base pr=12\n')
        assert.doesNotMatch(r.stderr, /release/)
      })
    }

    test('返らない gh は時間の上限で止めて読み直し、子プロセスを残さない', async () => {
      const hang = hangSeconds(0, bashIndex)
      const c = setup(MERGED, { GH_STUB_DELAYS: `${hang} 0`, WAIT_PR_MERGE_GH_TIMEOUT_SEC: '1', WAIT_PR_MERGE_POLL_SEC: '1' })
      const survivors = () => spawnSync('pgrep', ['-f', `^sleep ${hang}$`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number)
      try {
        const r = await exec(c)
        expect(r, 0, MERGED_LINE)
        assert.ok(r.ms < 20000, `${r.ms} ms`)
        assert.match(r.stderr, /連続 1\/10 回/)
        const until = Date.now() + 5000
        while (survivors().length > 0 && Date.now() < until) await delay(20)
        assert.deepEqual(survivors(), [])
      } finally {
        for (const pid of survivors()) process.kill(pid, 'SIGKILL')
      }
    })

    const replaced = (flag, value) => ARGS.map((a, i) => (ARGS[i - 1] === flag ? value : a))
    for (const [name, args] of [
      ['引数なし', []],
      ['値の無いオプション', [...ARGS, '--max-sec']],
      ['未知の引数', [...ARGS, '--x', '1']],
      ['--repo が owner だけ', replaced('--repo', 'o')],
      ['--pr が 0', replaced('--pr', '0')],
      ['--pr が数でない', replaced('--pr', '1;id')],
      ['--base が - で始まる', replaced('--base', '-x')],
      ['--base に ..', replaced('--base', 'a..b')],
      ['--base に空白', replaced('--base', 'a b')],
      ['--base が無い', ARGS.slice(0, 4)],
      ['--max-sec が 59', [...ARGS, '--max-sec', '59']],
      ['--max-sec が 82801', [...ARGS, '--max-sec', '82801']],
    ]) {
      test(`使い方の誤り（${name}）は 2 で、gh を呼ばない`, async () => {
        const c = setup(MERGED)
        const r = await exec(c, args)
        expect(r, 2, '')
        assert.match(r.stderr, /使い方:/)
        assert.deepEqual(c.stub.calls(), [])
      })
    }

    test('gh が無ければ 2', async () => {
      const c = setup(MERGED)
      const bin = scratch('iit-wait-merge-bin-')
      const dirname = spawnSync('sh', ['-c', 'command -v dirname'], { encoding: 'utf8' }).stdout.trim()
      symlinkSync(dirname, join(bin, 'dirname'))
      c.env.PATH = bin
      const r = await exec(c)
      expect(r, 2, '')
      assert.match(r.stderr, /gh が無い/)
    })

    for (const [where, env] of [['イベント待ち', {}], ['60 秒の待ち', { GH_STUB_EVENT: 'forbidden' }]]) {
      for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
        test(`${where}の最中の ${signal} は結果行なしの exit 143 で、何も残さない`, async () => {
          const c = setup(OPEN, env)
          const { child, done } = start(bash, ARGS, c.env)
          const until = Date.now() + 20000
          while (reads(c) < 1 && Date.now() < until) await delay(20)
          assert.equal(reads(c), 1)
          await delay(1000)
          const sent = Date.now()
          child.kill(signal)
          const r = await done
          expect(r, 143, '')
          assert.ok(Date.now() - sent < 10000, `${Date.now() - sent} ms`)
          assert.equal(c.stub.eventPids().length, 1)
          await assertClean(c)
        })
      }
    }
  })
})
