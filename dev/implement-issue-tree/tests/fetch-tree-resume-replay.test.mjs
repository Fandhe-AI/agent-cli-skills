// resumeFromRunId の再生で、取得の検査に落ちた返却が同じ理由で止まり続けないことの結合テスト（Issue #894）。
//
// Workflow の再開は、開始順に「prompt が同じ完了済みの agent」の保存結果を返し続け、最初に prompt が違う agent から先はすべて実際に動く。
// 検査はホストの JS で agent の返却の後に走るため、検査に落ちた取得の返却も完了済みとして再生される。args.treeFetchEpoch は
// ルート取得の nonce の鍵素材だけを変え、取得より前の保存結果を保ったまま取得を呼び直すための入力である。
// ここでは 1 回目の呼び出し列（label と prompt）を記録し、2 回目は先頭から label と prompt が一致する間だけ再生とみなす偽ランタイムで流す。
// 再生される agent の返却は、既定応答が prompt から決定的に作る値と同じなので、再生中は override が undefined を返して既定応答に任せる
// （取得だけは 1 回目の検査に落ちた返却を記録して返す）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runScript, importDefinitions, BASE_ARGS, buildTree } from './lib/stub-run.mjs'
import { wrapTreeReply } from './lib/signed-output.mjs'

const isMain = (l) => l === 'plan:issue-tree' || l === 'plan:issue-tree-retry'
const nonceOf = (p) => /--nonce ([0-9a-z]+)/.exec(p)[1]
// 署名（sha256）が合わない取得の返却。ホストの封筒の検査で必ず落ちる
// 取得の返却は envelopeJson（封筒の 1 行 JSON。Issue #893）なので、その中の sha256 を差し替える
const corrupt = (prompt) => {
  const r = wrapTreeReply(prompt, { nodes: buildTree([2]) })
  return { ...r, envelopeJson: JSON.stringify({ ...JSON.parse(r.envelopeJson), sha256: 'f'.repeat(64) }) }
}

async function run1(args) {
  const journal = []
  let err = null
  await runScript({
    args,
    override: (label, _o, prompt) => {
      const result = isMain(label) ? corrupt(prompt) : undefined
      journal.push({ label, prompt, result })
      return result
    },
  }).catch((e) => { err = e })
  assert.ok(err, '1 回目は取得の検査に落ちて止まる')
  return { journal, err }
}

// journal を先頭から再生する。最初に label か prompt が違う呼び出しから先は live
async function run2(args, journal) {
  let i = 0
  let diverged = false
  const live = []
  const r = await runScript({
    args,
    override: (label, _o, prompt) => {
      const j = journal[i++]
      if (!diverged && j !== undefined && j.label === label && j.prompt === prompt) return j.result
      diverged = true
      live.push({ label, prompt })
      return undefined
    },
  }).then((x) => ({ ok: x }), (e) => ({ err: e }))
  return { ...r, live }
}

test('前提: 同じ args の再開は取得を再生し、実際に動く呼び出しが 0 件のまま同じ理由で止まる', async () => {
  const { journal, err } = await run1(BASE_ARGS)
  const again = await run2(BASE_ARGS, journal)
  assert.equal(again.live.length, 0)
  assert.equal(again.err.message, err.message)
})

test('treeFetchEpoch を上げた再開は、取得より前を再生して取得から先を新しい nonce で実際に動かす', async () => {
  const { journal } = await run1(BASE_ARGS)
  const again = await run2({ ...BASE_ARGS, treeFetchEpoch: 1 }, journal)
  assert.equal(again.err, undefined, again.err?.message)
  assert.equal(again.live[0].label, 'plan:issue-tree')
  const old = journal.filter((j) => isMain(j.label)).map((j) => nonceOf(j.prompt))
  assert.equal(old.length, 2)
  assert.ok(!old.includes(nonceOf(again.live[0].prompt)))
  // 取得より前（nonce:seed・ハッシュ事前照合・状態の読み込み等）は再生のまま
  const firstFetch = journal.findIndex((j) => isMain(j.label))
  assert.ok(firstFetch > 0)
  const replayed = journal.slice(0, firstFetch).map((j) => j.label)
  for (const want of ['nonce:seed', 'script-hash-precheck', 'state:load']) assert.ok(replayed.includes(want), want)
  // 実際に動いた先頭が取得なので、それより前の呼び出しはすべて再生されている
  assert.equal(again.live[0].prompt === journal[firstFetch].prompt, false)
})

test('treeFetchEpoch 未指定と 0 は、全 prompt が従来と同一', async () => {
  const seen = async (args) => {
    const ps = []
    await runScript({ args, override: (_l, _o, p) => { ps.push(p) } })
    return ps
  }
  const base = await seen(BASE_ARGS)
  assert.deepEqual(await seen({ ...BASE_ARGS, treeFetchEpoch: 0 }), base)
  assert.notDeepEqual(await seen({ ...BASE_ARGS, treeFetchEpoch: 2 }), base)
})

test('parseTreeFetchEpoch: 整数 0〜1000 だけ受理し、誤記は拒否する', async () => {
  const { parseTreeFetchEpoch } = await importDefinitions(['parseTreeFetchEpoch'], 'fetch-epoch')
  for (const [raw, want] of [[undefined, 0], [null, 0], [0, 0], [1, 1], [1000, 1000]]) assert.equal(parseTreeFetchEpoch(raw), want)
  for (const bad of [-1, 1001, 1.5, '1', true, NaN]) assert.throws(() => parseTreeFetchEpoch(bad), /args\.treeFetchEpoch/, String(bad))
})

test('停止メッセージに treeFetchEpoch の案内が付く', async () => {
  const { err } = await run1(BASE_ARGS)
  assert.match(err.message, /args\.treeFetchEpoch を前回より大きい整数にして再開/)
})
