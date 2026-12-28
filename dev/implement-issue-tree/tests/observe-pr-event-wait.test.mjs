// observe-pr.sh の checks --until settled の待機を、check suite の完了イベントで切り上げる経路の回帰テスト（Issue #1426）。
// 偽 gh（tests/lib/gh-observe-stub.mjs）を bash ごとに実行する。実 gh は呼ばない。
// イベントの到着は実時間なので、イベントを使うケースは余裕のある上限で、待ちの間隔は偽の date / sleep の仮想時計の差分で見る。
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createObserveStubPages } from './lib/gh-observe-stub.mjs'
import { SHIPPED_SCRIPTS } from './lib/paths.mjs'
import { spawnAsync } from './lib/run-async.mjs'
import { availableBashes, expectedSha256, toolExists } from './lib/signed-output.mjs'
import { trackTmp } from './lib/tmp-track.mjs'

const SCRIPT = join(SHIPPED_SCRIPTS, 'observe-pr.sh')
const NONCE = 'k3x9a0b1c2d4e5f6g7h8i9j0k1l2'
const SHA = 'a1'.repeat(20)
const SETTLED = ['--mode', 'checks', '--pr', '12', '--until', 'settled']
const WAIT = ['--wait', '--attempt', '1']
const REPO = ['--repo', 'o/r']
const ARGS = [...REPO, ...SETTLED, ...WAIT]

const run = (status, conclusion = null) => ({ name: 'x', status, conclusion, app: { slug: 'github-actions' } })
const runs = (...rs) => ({ out: JSON.stringify([{ total_count: rs.length, check_runs: rs }]) })
const PENDING = runs(run('in_progress'))
const DONE = runs(run('completed', 'success'))
const ROUTES = {
  prview: { out: JSON.stringify({ headRefOid: SHA }) },
  status: { out: JSON.stringify({ state: 'pending', statuses: [] }) },
}
const events = (n, ms, conclusion = 'success') => Array.from({ length: n }, (_, i) => `${ms}:${i + 1}:${conclusion}`).join(' ')

const scratch = (prefix) => trackTmp(mkdtempSync(join(tmpdir(), prefix)))

// GH_TOKEN と GH_CONFIG_DIR は、偽 gh を外れても実アカウントに購読を作らないための備え
function setup(checkRuns, { env = {}, routes = {} } = {}) {
  const stub = createObserveStubPages({ ...ROUTES, 'check-runs': checkRuns, ...routes })
  const tmp = scratch('iit-event-wait-tmp-')
  const home = scratch('iit-event-wait-home-')
  const fullEnv = stub.env({
    TMPDIR: tmp, GH_HOST: '', GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: home,
    GH_STUB_EVENT: 'on', GH_STUB_EVENTS: '', GH_STUB_EVENT_TIMEOUT_MS: '60000', ...env,
  })
  return { stub, tmp, env: fullEnv }
}

// gh の呼び出しの前に PATH へ置く記録用ラッパー。観測（PrObserveSnapshot）の時刻を timeCmd の出力で残す
function recordObservations(c, timeCmd) {
  const dir = scratch('iit-event-wait-bin-')
  const times = join(dir, 'times')
  writeFileSync(times, '')
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\ncase "$*" in *PrObserveSnapshot*) ${timeCmd} >>"${times}" ;; esac\nexec "${c.stub.dir}/gh" "$@"\n`, { mode: 0o755 })
  c.env.PATH = `${dir}:${c.env.PATH}`
  return {
    dir,
    times: () => readFileSync(times, 'utf8').split('\n').filter(Boolean).map(Number),
  }
}

// 偽の date / sleep の仮想時計。1 秒と 11 秒以上の整数の sleep が時計を進め、ほかは実物を呼ぶ。listen の接続前の sleep 1 は進めない。
// GH_TIMEOUT 10 はどの間隔とも一致しない値（gh の見張りの sleep が時計を進めない）
function virtualClock(c) {
  const dir = scratch('iit-event-wait-clock-')
  const now = join(dir, 'now')
  writeFileSync(now, '1000000\n')
  writeFileSync(join(dir, 'date'), `#!/bin/sh\nif [ "$*" = "+%s" ]; then cat "${now}"; else exec /bin/date "$@"; fi\n`, { mode: 0o755 })
  writeFileSync(
    join(dir, 'sleep'),
    `#!/bin/sh
case "$1" in
  1) [ -f "${c.stub.dir}/event.connected" ] || [ "\${GH_STUB_EVENT}" != on ] || exec /bin/sleep 0.05 ;;
  1[1-9] | [2-9][0-9] | [1-9][0-9][0-9]) ;;
  *) exec /bin/sleep "$@" ;;
esac
echo $(($(cat "${now}") + $1)) >"${now}.new" && mv "${now}.new" "${now}"
`,
    { mode: 0o755 },
  )
  const rec = recordObservations(c, `cat "${now}"`)
  c.env.PATH = `${dir}:${c.env.PATH}`
  c.env.OBSERVE_PR_GH_TIMEOUT_SEC = '10'
  return {
    elapsed: () => Number(readFileSync(now, 'utf8')) - 1000000,
    gaps: () => rec.times().slice(1).map((t, i) => t - rec.times()[i]),
  }
}

function payload(r) {
  assert.equal(r.status, 0, `exit ${r.status} / stderr: ${r.stderr}`)
  const e = JSON.parse(r.stdout)
  assert.equal(e.sha256, expectedSha256(NONCE, e.payload))
  return e.payload
}
const brief = (p) => ({ outcome: p.outcome, err: p.err, failed: p.failed, pending: p.pending })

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
  assert.deepEqual(c.stub.eventPids({ live: true }), [])
  assert.deepEqual(readdirSync(c.tmp), [], '一時ファイルが残っている')
}

const skip = !toolExists('jq')

for (const bash of availableBashes()) {
  describe(`[${bash}] observe-pr.sh のイベント待ち`, { concurrency: 8, skip }, () => {
    async function exec(c, args = ARGS) {
      const started = Date.now()
      const r = await spawnAsync(bash, [SCRIPT, '--nonce', NONCE, ...args], { env: c.env })
      const ms = Date.now() - started
      await assertClean(c)
      return { ...r, ms }
    }
    const count = (c) => c.stub.countOf('graphql-snapshot')

    test('イベントが届いたら間隔を待たずに観測し直して met', async () => {
      const c = setup([PENDING, DONE], { env: { GH_STUB_EVENTS: events(1, 1500), OBSERVE_PR_WALL_SEC: '40' } })
      const r = await exec(c)
      assert.deepEqual(brief(payload(r)), { outcome: 'met', err: 0, failed: 0, pending: 0 })
      assert.equal(count(c), 2)
      assert.ok(r.ms < 20000, `${r.ms} ms`)
    })

    test('イベントで起きた観測がまだ未完了なら met にせず、次は短い間隔で観測し直す', async () => {
      const c = setup([PENDING, PENDING, DONE], { env: { GH_STUB_EVENTS: events(1, 1500), OBSERVE_PR_SLEEP_SEC: '2', OBSERVE_PR_WALL_SEC: '40' } })
      const r = await exec(c)
      assert.equal(payload(r).outcome, 'met')
      assert.equal(count(c), 3)
      assert.ok(r.ms < 20000, `${r.ms} ms`)
    })

    test('イベントの conclusion が success でも、観測した不合格は件数に出る', async () => {
      const c = setup([PENDING, runs(run('completed', 'failure'))], { env: { GH_STUB_EVENTS: events(1, 1500), OBSERVE_PR_WALL_SEC: '40' } })
      assert.deepEqual(brief(payload(await exec(c))), { outcome: 'met', err: 0, failed: 1, pending: 0 })
    })

    test('イベントが続いても起床は観測回数の上限と同じ回数までで、pending で返る', async () => {
      const c = setup(PENDING, { env: { GH_STUB_EVENTS: events(12, 1500), OBSERVE_PR_POLLS: '2', OBSERVE_PR_SLEEP_SEC: '5', OBSERVE_PR_WALL_SEC: '60' } })
      assert.deepEqual(brief(payload(await exec(c))), { outcome: 'pending', err: 0, failed: 0, pending: 1 })
      assert.equal(count(c), 4)
    })

    for (const [name, env, args, listens] of [
      ['403', { GH_STUB_EVENT: 'forbidden' }, ARGS, 1],
      ['古い gh', { GH_STUB_EVENT: 'old' }, ARGS, 1],
      ['未ログイン', { GH_STUB_EVENT: 'unauth' }, ARGS, 1],
      ['接続表示が出ない', { GH_STUB_EVENT: 'noconnect' }, ARGS, 1],
      ['GH_HOST が別のホスト', { GH_HOST: 'ghe.example.com' }, ARGS, 0],
      ['--repo が無い', {}, [...SETTLED, ...WAIT], 0],
      ['途中の切断', { GH_STUB_EVENTS: '1500:drop' }, ARGS, 1],
    ]) {
      test(`イベントが使えない（${name}）ときは、ポーリングと同じ結果になる`, async () => {
        const c = setup([PENDING, DONE], { env: { OBSERVE_PR_SLEEP_SEC: '1', OBSERVE_PR_WALL_SEC: '60', ...env } })
        const r = await exec(c, args)
        assert.deepEqual(brief(payload(r)), { outcome: 'met', err: 0, failed: 0, pending: 0 })
        assert.equal(r.stderr, '')
        assert.equal(count(c), 2)
        assert.equal(c.stub.eventPids().length, listens)
      })
    }

    test('最初の観測で全完了なら待たずに met。listen の起動は最初の観測より前', async () => {
      const c = setup(DONE)
      const r = await exec(c)
      assert.equal(payload(r).outcome, 'met')
      assert.equal(count(c), 1)
      const calls = c.stub.calls()
      assert.match(calls[0], /^event listen --resource https:\/\/github\.com\/o\/r\/pull\/12 /)
      assert.match(calls[1], /^api graphql /)
      assert.ok(r.ms < 20000, `${r.ms} ms`)
    })

    test('取得失敗の後はイベントが連続しても間隔を縮めず、4 回連続で error', async () => {
      const c = setup(DONE, { env: { GH_STUB_EVENTS: events(40, 500), OBSERVE_PR_SLEEP_SEC: '2', OBSERVE_PR_WALL_SEC: '40' } })
      const first = JSON.stringify({
        data: { repository: { pullRequest: {
          state: 'OPEN', headRefOid: SHA, mergeable: 'MERGEABLE', headRefName: 'feat/x', baseRefName: 'main', isCrossRepository: false,
          commits: { nodes: [{ commit: { oid: SHA, statusCheckRollup: { contexts: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [{ __typename: 'CheckRun', databaseId: 1, name: 'x', status: 'IN_PROGRESS', conclusion: null, checkSuite: { app: { databaseId: 15368, slug: 'github-actions' } } }],
          } } } }] },
        } } },
      })
      c.stub.set('graphql-snapshot', [{ out: first }, { out: '', exit: 1 }])
      const rec = recordObservations(c, 'jq -n now')
      assert.deepEqual(brief(payload(await exec(c))), { outcome: 'error', err: 1, failed: 0, pending: 0 })
      assert.equal(count(c), 5)
      const failed = rec.times().slice(1)
      for (let i = 1; i < failed.length; i++) assert.ok(failed[i] - failed[i - 1] >= 1.9, `失敗した観測の間隔 ${failed[i] - failed[i - 1]} 秒`)
    })

    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      test(`イベント待ちの最中に ${signal} を受けたら exit 143 で、listen と一時ファイルが残らない`, async () => {
        const c = setup(PENDING, { env: { OBSERVE_PR_WALL_SEC: '60' } })
        const child = spawn(bash, [SCRIPT, '--nonce', NONCE, ...ARGS], { env: c.env, stdio: 'ignore' })
        const closed = new Promise((resolve) => child.on('close', (status) => resolve(status)))
        const until = Date.now() + 20000
        while (count(c) < 1 && Date.now() < until) await delay(20)
        assert.equal(count(c), 1)
        await delay(1000)
        child.kill(signal)
        const timer = setTimeout(() => child.kill('SIGKILL'), 20000)
        const status = await closed
        clearTimeout(timer)
        assert.equal(status, 143)
        assert.equal(c.stub.eventPids().length, 1)
        await assertClean(c)
      })
    }

    for (const [name, args] of [
      ['待機なしの settled', [...REPO, ...SETTLED]],
      ['--until の無い checks --wait', [...REPO, '--mode', 'checks', '--pr', '12', ...WAIT]],
      ['reviews --until settled --wait', [...REPO, '--mode', 'reviews', '--pr', '12', '--slug', 'bot', '--until', 'settled', ...WAIT]],
      ['pr --wait', [...REPO, '--mode', 'pr', '--pr', '12', '--base', 'main', '--branch', 'feat/x', '--issue', '3', '--wait']],
    ]) {
      test(`${name} は listen を起動しない`, async () => {
        const c = setup(DONE, {
          env: { OBSERVE_PR_SLEEP_SEC: '0', OBSERVE_PR_SETTLE_SEC: '0' },
          routes: {
            prview: { out: JSON.stringify({ state: 'OPEN', headRefOid: SHA, mergeable: 'MERGEABLE', headRefName: 'feat/x', baseRefName: 'main', closingIssuesReferences: [], isCrossRepository: false }) },
            reviews: { out: '[[]]' },
          },
        })
        assert.equal(payload(await exec(c, args)).err, 0)
        assert.deepEqual(c.stub.eventPids(), [])
      })
    }

    // ---- 仮想時計（観測どうしの間隔の差分を見る）----
    test('イベントが無ければ 120 秒間隔で観測し、540 秒以内に返る', async () => {
      const c = setup(PENDING)
      const clock = virtualClock(c)
      assert.equal(payload(await exec(c)).outcome, 'pending')
      assert.deepEqual(clock.gaps().slice(0, 4), [120, 120, 120, 120])
      assert.equal(count(c), 6)
      assert.ok(clock.elapsed() <= 540, `${clock.elapsed()} 秒`)
    })

    test('イベントで起きた後の間隔は 25 秒の 1 回だけで、その後は 120 秒に戻る', async () => {
      const c = setup(PENDING, { env: { GH_STUB_EVENTS: events(1, 200) } })
      const clock = virtualClock(c)
      assert.equal(payload(await exec(c)).outcome, 'pending')
      assert.deepEqual(clock.gaps().slice(1, 4), [25, 120, 120])
      assert.ok(clock.elapsed() <= 540, `${clock.elapsed()} 秒`)
    })

    for (const [name, env] of [['途中の切断の後', { GH_STUB_EVENTS: '100:drop' }], ['接続できない（403）とき', { GH_STUB_EVENT: 'forbidden' }]]) {
      test(`${name}の間隔は 25 秒`, async () => {
        const c = setup(PENDING, { env: { OBSERVE_PR_POLLS: '3', ...env } })
        const clock = virtualClock(c)
        assert.equal(payload(await exec(c)).outcome, 'pending')
        const [first, second] = clock.gaps()
        // 切断は実時間で起きるので、最初の間隔は切断に気づくまでの仮想の秒が足される
        assert.ok(first >= 25 && first < 120, `${first} 秒`)
        assert.equal(second, 25)
        assert.equal(count(c), 3)
      })
    }
  })
}
