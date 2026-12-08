// ホスト側の merge-gate.sh 封筒の照合（Issue #603 第 6 弾）。merge-exec が転記した封筒を、ホストが再計算して照合し、通ったときだけ
// 新規マージ（merged: true / reason: merged）を受理する契約を固定する。
//
//   - verifyMergeGate（純粋関数）: nonce・sha256・入力（PR・repo・base・期待 sha・外部チェック宣言）・verdict ok・取得失敗でないこと・
//     最終段階まで到達・封筒の HEAD sha と merge-exec 申告の HEAD sha の一致（期待 sha があればそれとも一致）の全部が揃ったときだけ ok
//   - 結合: 実装スクリプト全体を stub agent に対して走らせ、封筒が欠落・不正な merged: true を merged として確定しない
//     （blocked + quality で次回ランの already-merged 回復に回す = 従来の「独立確認で裏付けられなかった」経路と同じ）
//   - 封筒は呼び出しごと（ラウンドごと）に別の nonce を持ち、前の呼び出しの封筒の流用は通らない
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ARGS, importDefinitions, runScript } from './lib/stub-run.mjs'
import { inputSha256, makeEnvelope, nonceOf } from './lib/signed-output.mjs'

const { verifyMergeGate, mergeGateInputText, mergeGateExternalArg, mergeGateCommand, baseBranch, repoArg } = await importDefinitions(
  ['verifyMergeGate', 'mergeGateInputText', 'mergeGateExternalArg', 'mergeGateCommand', 'baseBranch', 'repoArg'],
  'merge-gate-host',
)

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const PR = 1002
const NONCE = 'n0nce1x2'
const EXT = [{ app: 'example-app', contexts: ['Example Review'] }]

// 独立に計算した入力（ホストの mergeGateInputText とは別の実装で、定義が壊れたときに期待値ごと壊れないようにする）
const inputOf = (pr, expect, external) => ['merge-gate', String(pr), repoArg, baseBranch, expect, external].join('\n')
const payloadOf = (over = {}, ext = '', expect = '') => ({
  mode: 'merge-gate', err: 0, verdict: 'ok', stage: 'done', detail: 'ok', headSha: HEAD, inputSha256: inputSha256(inputOf(PR, expect, ext)),
  checks: 2, notGreen: 0, unresolved: 0, requiredTotal: 2, clientOnly: 0, unbound: 0, unissued: 0, ...over,
})
const check = (env, { nonce = NONCE, pr = PR, expect = '', ext = '', exec = HEAD } = {}) => verifyMergeGate(env, nonce, pr, expect, ext, exec)

test('verifyMergeGate: 正しい封筒（verdict ok・stage done・HEAD sha 一致）だけが ok', () => {
  assert.deepEqual(check(makeEnvelope(NONCE, payloadOf())), { ok: true, reason: '' })
  const ext = mergeGateExternalArg(EXT)
  assert.equal(check(makeEnvelope(NONCE, payloadOf({}, ext)), { ext }).ok, true)
  // 期待 sha があれば、封筒の入力にも HEAD sha にも一致が要る
  assert.equal(check(makeEnvelope(NONCE, payloadOf({}, '', HEAD)), { expect: HEAD }).ok, true)
})

test('verifyMergeGate: 封筒なし・形の不完全・nonce 違い・sha256 の転記ミスは拒否する', () => {
  const good = makeEnvelope(NONCE, payloadOf())
  assert.equal(check(undefined).reason, 'missing')
  assert.equal(check(null).reason, 'missing')
  assert.equal(check({ nonce: NONCE, payload: payloadOf() }).reason, 'missing')
  assert.equal(check({ ...good, payload: 'x' }).reason, 'missing')
  assert.equal(check(makeEnvelope('othernonce', payloadOf())).reason, 'nonce')
  assert.equal(check({ ...good, sha256: '0'.repeat(64) }).reason, 'sha256')
  assert.equal(check({ ...good, payload: { ...good.payload, verdict: 'ok', checks: 3 } }).reason, 'sha256', 'payload の改変')
})

test('verifyMergeGate: 別の入力（別 PR・外部チェック宣言の違い・期待 sha の違い）を検証した封筒は拒否する', () => {
  assert.equal(check(makeEnvelope(NONCE, payloadOf({ inputSha256: inputSha256(inputOf(PR + 1, '', '')) }))).reason, 'input')
  const ext = mergeGateExternalArg(EXT)
  // 宣言なしで検証した封筒を、宣言ありの呼び出しの証拠にはできない
  assert.equal(check(makeEnvelope(NONCE, payloadOf({}, '')), { ext }).reason, 'input')
  assert.equal(check(makeEnvelope(NONCE, payloadOf({}, ext)), { ext: mergeGateExternalArg([{ app: 'example-app', contexts: ['Other'] }]) }).reason, 'input')
  assert.equal(check(makeEnvelope(NONCE, payloadOf({}, '', OTHER)), { expect: HEAD }).reason, 'input')
})

test('verifyMergeGate: verdict が ok でない・取得失敗・最終段階に達していない・mode 違いは拒否する', () => {
  for (const over of [{ verdict: 'checks-not-green' }, { verdict: 'server-enforcement-missing' }, { verdict: '' }, { err: 1 }, { stage: 'external' }, { stage: 'g0' }, { mode: 'checks' }]) {
    assert.equal(check(makeEnvelope(NONCE, payloadOf(over))).reason, 'verdict', JSON.stringify(over))
  }
})

test('verifyMergeGate: 封筒の HEAD sha が merge-exec 申告と違う・40 桁 16 進でない・期待 sha と違うなら拒否する', () => {
  assert.equal(check(makeEnvelope(NONCE, payloadOf({ headSha: OTHER }))).reason, 'head')
  assert.equal(check(makeEnvelope(NONCE, payloadOf()), { exec: OTHER }).reason, 'head')
  assert.equal(check(makeEnvelope(NONCE, payloadOf({ headSha: '' })), { exec: '' }).reason, 'head')
  assert.equal(check(makeEnvelope(NONCE, payloadOf({ headSha: 'A'.repeat(40) })), { exec: 'A'.repeat(40) }).reason, 'head')
  // 期待 sha は封筒の入力に含まれていても、HEAD sha が違えば拒否（スクリプトを経ない偽造への多重防御）
  assert.equal(check(makeEnvelope(NONCE, payloadOf({ headSha: OTHER }, '', HEAD)), { expect: HEAD, exec: OTHER }).reason, 'head')
})

test('mergeGateCommand: コマンドの引数が入力文字列と一致する（ホストの再計算と同じ値を束縛する）', () => {
  const ext = mergeGateExternalArg(EXT)
  const cmd = mergeGateCommand(NONCE, PR, HEAD, ext)
  assert.match(cmd, new RegExp(`merge-gate\\.sh --nonce ${NONCE} --pr ${PR} --base ${baseBranch}`))
  assert.ok(cmd.includes(`--expect-sha ${HEAD}`))
  assert.ok(cmd.includes(`--external '${ext}'`))
  assert.equal(mergeGateInputText(PR, HEAD, ext), inputOf(PR, HEAD, ext))
  assert.ok(!mergeGateCommand(NONCE, PR, '', '').includes('--expect-sha'))
  assert.ok(!mergeGateCommand(NONCE, PR, '', '').includes('--external'))
  assert.throws(() => mergeGateCommand(NONCE, 0, '', ''), /PR 番号/)
  assert.throws(() => mergeGateCommand(NONCE, PR, 'zz', ''), /expect-sha/)
})

// --- 結合 ---
const ARGS = { ...BASE_ARGS, autoMerge: true, externalChecks: [] }
const verifyReply = { state: 'MERGED', headRefOid: HEAD, mergeCommitOid: 'c'.repeat(40), headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }

async function runMerge(execReply) {
  const prNumbers = []
  const out = await runScript({
    args: ARGS,
    override: (label, _opts, prompt) => {
      if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
      if (label.startsWith('merge:#')) return { state: 'ready', summary: 'マージ条件充足', headSha: HEAD }
      if (label.startsWith('merge-exec:#')) {
        prNumbers.push(Number(/gh pr merge (\d+) /.exec(prompt)?.[1]))
        return execReply(prompt, prNumbers.length)
      }
      if (label.startsWith('merge-verify:#')) return verifyReply
      return undefined
    },
  })
  return { ...out, prNumbers }
}
const gateInputOf = (prompt) => {
  const m = /--pr (\d+) --base \S+/.exec(prompt)
  return inputSha256(inputOf(Number(m[1]), '', ''))
}
const merged = (_prompt, gate) => ({ merged: true, reason: 'merged', summary: 'マージ済み', issueClosed: true, headSha: HEAD, ...(gate === undefined ? {} : { gate }) })
const honest = (prompt, over = {}) => makeEnvelope(nonceOf(prompt), { mode: 'merge-gate', err: 0, verdict: 'ok', stage: 'done', detail: 'ok', headSha: HEAD, inputSha256: gateInputOf(prompt), checks: 2, notGreen: 0, unresolved: 0, requiredTotal: 2, clientOnly: 0, unbound: 0, unissued: 0, ...over })
const doneOf = (result) => result.done.find((d) => d.issue === 2)

test('結合: 正しい封筒つきの merged: true は merged として確定する', async () => {
  const { result, prNumbers } = await runMerge((prompt) => merged(prompt, honest(prompt)))
  assert.equal(prNumbers.length, 1)
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
})

test('結合: 封筒が無い・nonce 違い・sha256 不一致・別入力・verdict が ok でない・HEAD sha が申告と違う merged: true は確定しない（blocked + quality）', async () => {
  const variants = {
    封筒なし: () => merged(null, undefined),
    nonce違い: (p) => merged(p, makeEnvelope('othernonce1', honest(p).payload)),
    sha256不一致: (p) => merged(p, { ...honest(p), sha256: '0'.repeat(64) }),
    別入力: (p) => merged(p, honest(p, { inputSha256: inputSha256('merge-gate\n999\n\nmain\n\n') })),
    verdict違い: (p) => merged(p, honest(p, { verdict: 'checks-not-green', stage: 'checks' })),
    取得失敗: (p) => merged(p, honest(p, { err: 1 })),
    HEAD違い: (p) => merged(p, honest(p, { headSha: 'b'.repeat(40) })),
  }
  for (const [name, make] of Object.entries(variants)) {
    const { result } = await runMerge((prompt) => make(prompt))
    const d = doneOf(result)
    assert.notEqual(d.status, 'merged', `${name}: 確定してはならない`)
    assert.equal(d.status, 'blocked', `${name}: ${d.status} ${d.note}`)
    assert.ok(d.note.includes('検証スクリプトの封筒'), `${name}: 拒否の理由が note に残る: ${d.note}`)
  }
})

test('結合: already-merged の回復は封筒を要求しない（新規マージではない）', async () => {
  const { result } = await runScript({
    args: { ...ARGS, autoMerge: true },
    override: (label) => {
      if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
      if (label.startsWith('merge:#')) return { state: 'ready', summary: 'ok', headSha: HEAD }
      if (label.startsWith('merge-exec:#')) return { merged: true, reason: 'already-merged', summary: '既にマージ済み', issueClosed: true, headSha: '' }
      if (label.startsWith('merge-verify:#')) return verifyReply
      return undefined
    },
  })
  assert.equal(doneOf(result).status, 'merged', doneOf(result).note)
})

test('結合: merge-exec 呼び出しごとに nonce が別で、前の呼び出しの封筒を流用しても通らない', async () => {
  const nonces = []
  let first = null
  const { result } = await runScript({
    args: ARGS,
    override: (label, _opts, prompt) => {
      if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
      if (label.startsWith('merge:#')) return { state: 'ready', summary: 'ok', headSha: HEAD }
      if (label.startsWith('merge-exec:#')) {
        nonces.push(nonceOf(prompt))
        if (first === null) {
          first = honest(prompt)
          // 1 回目は一過性の理由で見送り（次ラウンドで再監視 → 再度 merge-exec）
          return { merged: false, reason: 'checks-not-green', summary: '見送り', issueClosed: false }
        }
        // 2 回目は 1 回目の封筒を流用して merged: true を申告する
        return merged(prompt, first)
      }
      if (label.startsWith('merge-verify:#')) return verifyReply
      return undefined
    },
  })
  assert.ok(nonces.length >= 2, `merge-exec が 2 回走る: ${nonces.length}`)
  assert.equal(new Set(nonces).size, nonces.length, `nonce が呼び出しごとに一意: ${nonces.join(',')}`)
  assert.notEqual(doneOf(result).status, 'merged', '前の呼び出しの封筒の流用は通らない')
})

// --- 組織の workflows 規則の宣言（args.orgWorkflows。Issue #1015）---
const ORG = [{ path: '.github/workflows/validate.yml', sha: 'c'.repeat(40) }]
const ORG_ARG = JSON.stringify(ORG)

test('orgWorkflows: 宣言ありのとき merge-gate のコマンドに --org-workflows が単一引用符で渡り、封筒の入力は宣言を末尾に束縛する', async () => {
  const seen = []
  const gateOf = (prompt, declared) => {
    const m = /--pr (\d+) --base \S+/.exec(prompt)
    return inputSha256([inputOf(Number(m[1]), '', ''), ...(declared ? [ORG_ARG] : [])].join('\n'))
  }
  const envelope = (prompt, declared) => makeEnvelope(nonceOf(prompt), { mode: 'merge-gate', err: 0, verdict: 'ok', stage: 'done', detail: 'ok', headSha: HEAD, inputSha256: gateOf(prompt, declared), checks: 2, notGreen: 0, unresolved: 0, requiredTotal: 2, clientOnly: 0, unbound: 0, unissued: 0 })
  const exec = (declaredEnvelope) =>
    runScript({
      args: { ...ARGS, orgWorkflows: ORG },
      override: (label, _opts, prompt) => {
        if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
        if (label.startsWith('merge:#')) return { state: 'ready', summary: 'ok', headSha: HEAD }
        if (label.startsWith('merge-exec:#')) {
          seen.push(prompt)
          return merged(prompt, envelope(prompt, declaredEnvelope))
        }
        if (label.startsWith('merge-verify:#')) return verifyReply
        return undefined
      },
    })
  const good = await exec(true)
  assert.equal(doneOf(good.result).status, 'merged', doneOf(good.result).note)
  assert.ok(seen[0].includes(`--org-workflows '${ORG_ARG}'`), '宣言がコマンドに入る')
  // 宣言なしで検証した封筒は、宣言ありのランの証拠にならない
  const bad = await exec(false)
  assert.notEqual(doneOf(bad.result).status, 'merged')
})

test('orgWorkflows: 未宣言のコマンドに --org-workflows は出ない（従来とバイト一致）', () => {
  assert.ok(!mergeGateCommand(NONCE, PR, HEAD, '').includes('--org-workflows'))
  assert.equal(mergeGateInputText(PR, HEAD, ''), inputOf(PR, HEAD, ''))
})

test('orgWorkflows: 形式不正の宣言は起動時に throw する', async () => {
  for (const bad of ['x', [{ path: '.github/workflows/a.yml' }], [{ path: '../a.yml', sha: 'c'.repeat(40) }]]) {
    await assert.rejects(() => runScript({ args: { ...ARGS, orgWorkflows: bad } }), /orgWorkflows/)
  }
})

test('externalChecks: 文字列要素は agent を呼ばず起動時に throw する', async () => {
  for (const bad of [['sonarcloud'], [{ app: 'x', context: 'y' }, 'x']]) {
    let calls = 0
    const override = () => { calls++; return undefined }
    await assert.rejects(() => runScript({ args: { ...ARGS, externalChecks: bad }, override }), /externalChecks/)
    assert.equal(calls, 0)
  }
})

// --- 集約チェックの宣言（args.aggregateChecks。Issue #1120）---
const AGG = [
  { name: 'ci-complete', path: '.github/workflows/ci.yml', sha: 'e1'.repeat(20) },
  { name: 'ai-review / ai-review-gate', path: '.github/workflows/ai-review.yml', sha: 'e2'.repeat(20) },
]
const AGG_ARG = JSON.stringify(AGG)
const AGG_PIN = [{ name: 'ci-complete', path: '.github/workflows/ci.yml', sha: 'e1'.repeat(20), pinPaths: ['scripts/ci-gate.sh', '.github/actions/x/action.yml'] }]
const AGG_PIN_ARG = JSON.stringify(AGG_PIN)
// 任意の末尾欄の固定位置: --org-workflows の欄（空もあり）→ --aggregate-checks の欄。どちらも空なら欄ごと無い（独立に書いた定義）
const tailInputOf = (pr, ow, ag) => [inputOf(pr, '', ''), ...(ow !== '' || ag !== '' ? [ow] : []), ...(ag !== '' ? [ag] : [])].join('\n')

async function execWith(args, declared) {
  const seen = []
  const envelope = (prompt) => {
    const m = /--pr (\d+) --base \S+/.exec(prompt)
    return makeEnvelope(nonceOf(prompt), { mode: 'merge-gate', err: 0, verdict: 'ok', stage: 'done', detail: 'ok', headSha: HEAD, inputSha256: inputSha256(tailInputOf(Number(m[1]), declared.ow, declared.ag)), checks: 2, notGreen: 0, unresolved: 0, requiredTotal: 2, clientOnly: 0, unbound: 0, unissued: 0 })
  }
  const out = await runScript({
    args,
    override: (label, _opts, prompt) => {
      if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
      if (label.startsWith('merge:#')) return { state: 'ready', summary: 'ok', headSha: HEAD }
      if (label.startsWith('merge-exec:#')) {
        seen.push(prompt)
        return merged(prompt, envelope(prompt))
      }
      if (label.startsWith('merge-verify:#')) return verifyReply
      return undefined
    },
  })
  return { ...out, seen }
}

test('aggregateChecks: 宣言ありのとき merge-gate のコマンドに --aggregate-checks が単一引用符で渡り、封筒の入力は orgWorkflows の欄（空）の次に宣言を束縛する', async () => {
  const good = await execWith({ ...ARGS, aggregateChecks: AGG }, { ow: '', ag: AGG_ARG })
  assert.equal(doneOf(good.result).status, 'merged', doneOf(good.result).note)
  assert.ok(good.seen[0].includes(`--aggregate-checks '${AGG_ARG}'`), '宣言がコマンドに入る')
  assert.ok(!good.seen[0].includes('--org-workflows'))
  // 宣言なしで検証した封筒・別の宣言で検証した封筒は、宣言ありのランの証拠にならない
  for (const declared of [{ ow: '', ag: '' }, { ow: '', ag: JSON.stringify([{ ...AGG[0], sha: 'f0'.repeat(20) }, AGG[1]]) }, { ow: '', ag: JSON.stringify([AGG[1], AGG[0]]) }]) {
    const bad = await execWith({ ...ARGS, aggregateChecks: AGG }, declared)
    assert.notEqual(doneOf(bad.result).status, 'merged', JSON.stringify(declared))
  }
})

test('aggregateChecks: orgWorkflows との併用では、orgWorkflows の欄 → 集約の欄の順に束縛される（片方だけの封筒は通らない）', async () => {
  const both = { ...ARGS, orgWorkflows: ORG, aggregateChecks: AGG }
  const good = await execWith(both, { ow: ORG_ARG, ag: AGG_ARG })
  assert.equal(doneOf(good.result).status, 'merged', doneOf(good.result).note)
  assert.ok(good.seen[0].includes(`--org-workflows '${ORG_ARG}'`) && good.seen[0].includes(`--aggregate-checks '${AGG_ARG}'`))
  for (const declared of [{ ow: ORG_ARG, ag: '' }, { ow: '', ag: AGG_ARG }, { ow: AGG_ARG, ag: ORG_ARG }]) {
    const bad = await execWith(both, declared)
    assert.notEqual(doneOf(bad.result).status, 'merged', JSON.stringify(declared))
  }
  // orgWorkflows だけのランは従来どおり（集約の欄を足さない）
  const orgOnly = await execWith({ ...ARGS, orgWorkflows: ORG }, { ow: ORG_ARG, ag: '' })
  assert.equal(doneOf(orgOnly.result).status, 'merged', doneOf(orgOnly.result).note)
  assert.ok(!orgOnly.seen[0].includes('--aggregate-checks'))
})

test('aggregateChecks: 単一引用符を含む名前も shellSingleQuote で 1 つの引数として入る', async () => {
  const entry = { name: "it's-ci", path: '.github/workflows/ci.yml', sha: 'e1'.repeat(20) }
  const arg = JSON.stringify([entry])
  const run1 = await execWith({ ...ARGS, aggregateChecks: [entry] }, { ow: '', ag: arg })
  assert.equal(doneOf(run1.result).status, 'merged', doneOf(run1.result).note)
  assert.ok(run1.seen[0].includes(`--aggregate-checks '${arg.replace(/'/g, `'\\''`)}'`), run1.seen[0])
})

test('aggregateChecks: 未宣言（undefined・null・[]）のコマンドに --aggregate-checks は出ず、入力は従来とバイト一致', async () => {
  assert.ok(!mergeGateCommand(NONCE, PR, HEAD, '').includes('--aggregate-checks'))
  assert.equal(mergeGateInputText(PR, HEAD, ''), inputOf(PR, HEAD, ''))
  for (const v of [undefined, null, []]) {
    const r = await execWith({ ...ARGS, ...(v === undefined ? {} : { aggregateChecks: v }) }, { ow: '', ag: '' })
    assert.equal(doneOf(r.result).status, 'merged', doneOf(r.result).note)
    assert.ok(!r.seen[0].includes('--aggregate-checks'))
  }
})

test('aggregateChecks: 宣言は name・path・sha の順の固定したキーで正規化され、同じ要素の重複は畳む（別の path・sha を重ねた同名は throw）', async () => {
  const swapped = { sha: AGG[0].sha, path: AGG[0].path, name: AGG[0].name }
  const run1 = await execWith({ ...ARGS, aggregateChecks: [swapped, AGG[0], AGG[1]] }, { ow: '', ag: AGG_ARG })
  assert.equal(doneOf(run1.result).status, 'merged', doneOf(run1.result).note)
  assert.ok(run1.seen[0].includes(`--aggregate-checks '${AGG_ARG}'`), 'キーの順・重複を正規化した JSON がコマンドに入る')
  await assert.rejects(() => runScript({ args: { ...ARGS, aggregateChecks: [AGG[0], { ...AGG[0], sha: 'f0'.repeat(20) }] } }), /aggregateChecks/)
})

test('aggregateChecks: pinPaths ありの宣言は正規化してコマンドへ渡り、封筒の入力に束縛される', async () => {
  const good = await execWith({ ...ARGS, aggregateChecks: AGG_PIN }, { ow: '', ag: AGG_PIN_ARG })
  assert.equal(doneOf(good.result).status, 'merged', doneOf(good.result).note)
  assert.ok(good.seen[0].includes(`--aggregate-checks '${AGG_PIN_ARG}'`), '宣言がコマンドに入る')
  const e = AGG_PIN[0]
  const unsorted = { pinPaths: e.pinPaths, sha: e.sha, path: e.path, name: e.name }
  const norm = await execWith({ ...ARGS, aggregateChecks: [unsorted] }, { ow: '', ag: AGG_PIN_ARG })
  assert.equal(doneOf(norm.result).status, 'merged', doneOf(norm.result).note)
  assert.ok(norm.seen[0].includes(`--aggregate-checks '${AGG_PIN_ARG}'`), 'キー順を name・path・sha・pinPaths に揃える')
  const declaredBad = [
    { ow: '', ag: JSON.stringify([{ name: e.name, path: e.path, sha: e.sha }]) },
    { ow: '', ag: JSON.stringify([{ ...e, pinPaths: ['scripts/other.sh'] }]) },
    { ow: '', ag: JSON.stringify([{ ...e, pinPaths: [...e.pinPaths].reverse() }]) },
    { ow: '', ag: '' },
  ]
  for (const declared of declaredBad) {
    const bad = await execWith({ ...ARGS, aggregateChecks: AGG_PIN }, declared)
    assert.notEqual(doneOf(bad.result).status, 'merged', JSON.stringify(declared))
  }
})

test('aggregateChecks: pinPaths の形式不正・同名に別の pinPaths は起動時に throw し、gate の衝突検査は pinPaths ありでも name を拾う', async () => {
  const e = AGG_PIN[0]
  const bads = [[{ ...e, pinPaths: [] }], [{ ...e, pinPaths: null }], [{ ...e, pinPaths: ['../x'] }], [{ ...e, pinPaths: ['/abs'] }],
    [{ ...e, pinPaths: ['a/*'] }], [{ ...e, pinPaths: ['a', 'a'] }], [{ ...e, pinPaths: Array.from({ length: 11 }, (_, i) => `s${i}`) }],
    [e, { ...e, pinPaths: ['other'] }], [e, { name: e.name, path: e.path, sha: e.sha }]]
  for (const bad of bads) {
    await assert.rejects(() => runScript({ args: { ...ARGS, aggregateChecks: bad } }), /aggregateChecks/, JSON.stringify(bad))
  }
  const cov = [{ gate: { app: 'github-actions', context: e.name }, covers: [`${e.name} / x`] }]
  await assert.rejects(() => runScript({ args: { ...ARGS, aggregateChecks: AGG_PIN, coveredChecks: cov } }), /coveredChecks/)
})

test('aggregateChecks: 形式不正の宣言は起動時に throw する（エージェントを 1 回も呼ばない）', async () => {
  const e = AGG[0]
  const bads = ['x', {}, ['ci-complete'], [1], [null], [{ name: 'ci' }], [{ ...e, extra: 1 }], [{ name: e.name, path: e.path }],
    [{ ...e, name: '' }], [{ ...e, name: ' ci' }], [{ ...e, name: 'ci ' }], [{ ...e, name: 'a\nb' }], [{ ...e, name: 'a'.repeat(256) }],
    [{ ...e, path: 'ci.yml' }], [{ ...e, path: '.github/workflows/../x.yml' }], [{ ...e, path: '.github/workflows/ci.txt' }],
    [{ ...e, sha: 'a'.repeat(39) }], [{ ...e, sha: 'A'.repeat(40) }], [{ ...e, sha: 'main' }],
    Array.from({ length: 11 }, (_, i) => ({ ...e, name: `c${i}` }))]
  for (const bad of bads) {
    await assert.rejects(() => runScript({ args: { ...ARGS, aggregateChecks: bad } }), /aggregateChecks/, JSON.stringify(bad))
  }
})

// --- 集約 gate が代表する context の宣言（args.coveredChecks。Issue #1126）---
const COV = [{ gate: { app: 'github-actions', context: 'ai-review / ai-review-gate' }, covers: ['ai-review / codex / *', 'ai-review / local-llm / *'] }]
const COV_ARG = JSON.stringify(COV)
// 任意の末尾欄の固定位置: org → 集約 → covered。後ろの欄があれば前の欄を空でも置く（独立に書いた定義）
const tail3InputOf = (pr, ow, ag, cv) => [
  inputOf(pr, '', ''),
  ...(ow !== '' || ag !== '' || cv !== '' ? [ow] : []),
  ...(ag !== '' || cv !== '' ? [ag] : []),
  ...(cv !== '' ? [cv] : []),
].join('\n')
async function execWithCov(args, declared) {
  const seen = []
  const out = await runScript({
    args,
    override: (label, _opts, prompt) => {
      if (label.startsWith('pr-bind:#')) return { state: 'OPEN', headRefOid: HEAD, headRefName: 'feat/2-x', baseRefName: 'main', isCrossRepository: false, closingIssues: [2] }
      if (label.startsWith('merge:#')) return { state: 'ready', summary: 'ok', headSha: HEAD }
      if (label.startsWith('merge-exec:#')) {
        seen.push(prompt)
        const m = /--pr (\d+) --base \S+/.exec(prompt)
        const sha = inputSha256(tail3InputOf(Number(m[1]), declared.ow, declared.ag, declared.cv))
        return merged(prompt, makeEnvelope(nonceOf(prompt), { mode: 'merge-gate', err: 0, verdict: 'ok', stage: 'done', detail: 'ok', headSha: HEAD, inputSha256: sha, checks: 2, notGreen: 0, unresolved: 0, requiredTotal: 2, clientOnly: 0, unbound: 0, unissued: 0 }))
      }
      if (label.startsWith('merge-verify:#')) return verifyReply
      return undefined
    },
  })
  return { ...out, seen }
}

test('coveredChecks: 宣言ありのとき merge-gate のコマンドに --covered-checks が単一引用符で渡り、封筒の入力は org・集約の欄（空）の次に宣言を束縛する', async () => {
  const good = await execWithCov({ ...ARGS, coveredChecks: COV }, { ow: '', ag: '', cv: COV_ARG })
  assert.equal(doneOf(good.result).status, 'merged', doneOf(good.result).note)
  assert.ok(good.seen[0].includes(`--covered-checks '${COV_ARG}'`), '宣言がコマンドに入る')
  assert.ok(!good.seen[0].includes('--aggregate-checks') && !good.seen[0].includes('--org-workflows'))
  // 宣言なし・集約の欄に置いた封筒・別の宣言の封筒は、宣言ありのランの証拠にならない
  for (const declared of [{ ow: '', ag: '', cv: '' }, { ow: '', ag: COV_ARG, cv: '' }, { ow: COV_ARG, ag: '', cv: '' }, { ow: '', ag: '', cv: JSON.stringify([{ ...COV[0], covers: ['ai-review / codex / *'] }]) }]) {
    const bad = await execWithCov({ ...ARGS, coveredChecks: COV }, declared)
    assert.notEqual(doneOf(bad.result).status, 'merged', JSON.stringify(declared))
  }
})

test('coveredChecks: org・集約と併用すると org → 集約 → covered の順に束縛される。8 通りの入力は互いに異なり、covered なしの 4 通りは従来の定義と一致する', async () => {
  const AG1 = JSON.stringify([AGG[0]])
  const all = await execWithCov({ ...ARGS, orgWorkflows: ORG, aggregateChecks: [AGG[0]], coveredChecks: COV }, { ow: ORG_ARG, ag: AG1, cv: COV_ARG })
  assert.equal(doneOf(all.result).status, 'merged', doneOf(all.result).note)
  const texts = []
  for (const ow of ['', ORG_ARG]) for (const ag of ['', AG1]) for (const cv of ['', COV_ARG]) {
    texts.push(tail3InputOf(PR, ow, ag, cv))
    if (cv === '') assert.equal(tail3InputOf(PR, ow, ag, cv), tailInputOf(PR, ow, ag))
  }
  assert.equal(new Set(texts).size, 8)
  const agCov = await execWithCov({ ...ARGS, aggregateChecks: [AGG[0]], coveredChecks: COV }, { ow: '', ag: AG1, cv: COV_ARG })
  assert.equal(doneOf(agCov.result).status, 'merged', doneOf(agCov.result).note)
})

test('coveredChecks: 未宣言（undefined・null・[]）のコマンドに --covered-checks は出ず、入力は従来とバイト一致', async () => {
  assert.ok(!mergeGateCommand(NONCE, PR, HEAD, '').includes('--covered-checks'))
  for (const v of [undefined, null, []]) {
    const r = await execWithCov({ ...ARGS, ...(v === undefined ? {} : { coveredChecks: v }) }, { ow: '', ag: '', cv: '' })
    assert.equal(doneOf(r.result).status, 'merged', doneOf(r.result).note)
    assert.ok(!r.seen[0].includes('--covered-checks'))
  }
})

test('coveredChecks: 形式不正・aggregateChecks の name と同じ gate は起動時に throw する（エージェントを 1 回も呼ばない）', async () => {
  const e = COV[0]
  const bads = ['x', {}, [1], [null], [{ gate: e.gate }], [{ ...e, x: 1 }], [{ ...e, covers: [] }], [{ ...e, covers: ['*'] }], [{ ...e, covers: ['ai-review / *'] }],
    [{ ...e, covers: ['ai-reviewX / codex / *'] }], [{ ...e, covers: ['ai-review / ai-review-gate'] }], [{ ...e, covers: ['ai-review / co*dex / *'] }],
    [{ ...e, gate: { ...e.gate, context: 'ai-review-gate' } }], [{ ...e, gate: { ...e.gate, app: 'Bad App' } }], [e, e],
    Array.from({ length: 6 }, (_, i) => ({ gate: { app: 'github-actions', context: `n${i} / gate` }, covers: [`n${i} / x / *`] }))]
  for (const bad of bads) {
    await assert.rejects(() => runScript({ args: { ...ARGS, coveredChecks: bad } }), /coveredChecks/, JSON.stringify(bad))
  }
  await assert.rejects(() => runScript({ args: { ...ARGS, aggregateChecks: AGG, coveredChecks: COV } }), /coveredChecks/)
})
