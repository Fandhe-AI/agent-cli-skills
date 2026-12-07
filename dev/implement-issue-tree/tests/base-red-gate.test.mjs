// base 側の失敗のゲート（Issue #1113。#1088 の名前の一致だけの判定を、base 上の失敗の証拠での判定へ設計し直した）の回帰テスト。
//
// 検証する契約:
//   - lib の checks_failed_names: checks_classify と同じ分類・重複排除で不合格の名前を集め、安全な形の名前だけを重複なし・昇順・20 件まで出す
//   - 封筒の分類（classifyFailedChecks・classifyBaseChecks）: 照合を通り、名前と同じ長さ・語彙の結論だけを ok にする。baseErr は skip にせず全部 0 の結論で返す。
//     base-checks は base にある名前すべての結論（--all-names）で、payload の名前もホストで形・件数・重複を確かめ直し、結論 0 は受け取らない。payload に無い名前は 0（baseVerdictsFor）
//   - 停止の判定（baseRedDecision）: PR の HEAD で不合格かつ base の最新コミットでも不合格（3）の名前だけで止める。控えている名前は結論が 1 でない限り止め続ける。集約チェックは除く。
//     名前の一致だけ（結論が 0 無し・2 未完了・取得失敗）では新しく止めない（指摘 1）
//   - 控え（baseRedHeld）: 名前ごとに持ち、別のチェックの停止は足す（指摘 3）。解く根拠は base の成功（1）の観測だけで、PR の CI の通過では解かない（指摘 2）。
//     解除のログは base の sha と名前だけで PR 番号を書かない（指摘 4）。状態ファイルの記録（baseRedChecks）は status・strandedKind に関係なく読み、ラン開始時に base で不合格のものだけ控えに入れる（制限 1）。
//     控えている間はマージ成功・CI の通過・実行中が 0 になる直前に base を再観測し、成功なら同じランで新規着手を再開する。再観測の回数は上限で有界（制限 2）。
//     1 回の再観測は base の観測 1 回で控えている名前を全部判定する（件数の上限もチャンク分割もない。codex の指摘: 40 件の上限が解除漏れを生んだ）
//   - 再観測の応答を待つ間に足された名前は、その応答では解かない（発行前の名前だけを突き合わせる。次の再観測が判定する。Issue #1156）
//   - 結合: baseRedGate は既定 false の opt-in で、未指定・false なら観測も控えも保存済みの読み戻しもしない。マージ判定（merge-exec・merge-gate）には何も渡さない
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableBashes, inputSha256, makeEnvelope, nonceOf, toolExists } from './lib/signed-output.mjs'
import { BASE_ARGS, definitionPart, driverPart, importDefinitions, runScript } from './lib/stub-run.mjs'
import { savedStateOverride } from './lib/saved-state.mjs'

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts')
const LIB = join(SCRIPTS, 'lib', 'observe-checks-lib.sh')
const jq = toolExists('jq')
const HEAD = 'a1'.repeat(20)
const BASE_SHA = 'c3'.repeat(20)
const BASE_SHA2 = 'e5'.repeat(20)

const m = await importDefinitions(['classifyFailedChecks', 'classifyBaseChecks', 'baseRedDecision', 'holdView', 'releaseBaseRed', 'baseRedSeeds', 'adoptBaseRedSeeds', 'baseRedRecheckAllowed', 'baseRedReleaseLog',
  'baseRedBlockedReason', 'BASE_RED_RECHECK_MAX', 'BASE_ALL_NAMES_MAX', 'baseVerdictsFor', 'MERGE_SCHEMA', 'observeInputText', 'observeCommand', 'observeArgs', 'stopNote'], 'base-red-gate')

// ホストの FAILED_CHECK_NAME_RE が拒む名前（シェルで意味を持つ文字・制御文字。base-checks の payload の名前にも同じ検査を当てる）
const UNSAFE_NAMES = ['a`b', 'a\\b', 'a\rb', 'a\tb', 'a!b', 'a"b']
const cr = (id, name, status, conclusion = null, app = 1) => ({ id, name, status, conclusion, app: { id: app } })
const st = (id, context, state) => ({ id, context, state })

for (const bash of availableBashes()) {
  const t = (name, fn) => test(`[${bash}] ${name}`, { skip: !jq }, fn)
  const names = (runs, sts) => {
    const r = spawnSync(bash, ['-c', '. "$1" || exit 9; checks_failed_names "$2" "$3"', 'x', LIB, JSON.stringify(runs), JSON.stringify(sts)], { encoding: 'utf8' })
    return r.status === 0 ? JSON.parse(r.stdout) : { rc: r.status }
  }

  t('checks_failed_names: app.id が null の同名の check-run は畳まず、新しい success が古い failure を消さない', () => {
    const nul = (id, name, conclusion) => ({ id, name, app: { id: null }, status: 'completed', conclusion })
    assert.deepEqual(names([nul(1, 'build', 'failure'), nul(2, 'build', 'success')], []), { failed: 1, names: ['build'], unsafe: 0 })
    // app.id が数値なら従来どおり id 最大の 1 件に畳む
    assert.deepEqual(names([cr(1, 'build', 'completed', 'failure'), cr(2, 'build', 'completed', 'success')], []), { failed: 0, names: [], unsafe: 0 })
  })

  t('checks_failed_names: 不合格だけを集め、重複は最新の 1 件で数える。安全でない名前は unsafe に数える', () => {
    assert.deepEqual(names([
      cr(1, 'audit deps', 'completed', 'failure'),
      cr(2, 'lint', 'completed', 'failure'), cr(3, 'lint', 'completed', 'success'),
      cr(4, 'test', 'in_progress', 'failure'),
      cr(5, 'neutral', 'completed', 'neutral'),
      cr(6, '日本語のチェック', 'completed', 'timed_out'),
      cr(7, 'a'.repeat(101), 'completed', 'failure'),
      cr(8, 'Rust CI / clippy (ubuntu) [x]', 'completed', 'cancelled'),
      cr(9, 'audit deps', 'completed', 'failure', 2),
    ], [st(1, 'ci/legacy', 'error'), st(2, 'ci/ok', 'success'), st(3, 'ci/wait', 'pending'), st(4, 'ci/legacy', 'failure')]), {
      failed: 6,
      names: ['Rust CI / clippy (ubuntu) [x]', 'audit deps', 'ci/legacy'],
      unsafe: 2,
    })
    assert.deepEqual(names([], []), { failed: 0, names: [], unsafe: 0 })
    const many = Array.from({ length: 25 }, (_, i) => cr(i + 1, `check-${String(i).padStart(2, '0')}`, 'completed', 'failure'))
    const r = names(many, [])
    assert.equal(r.names.length, 20)
    assert.deepEqual([r.failed, r.unsafe], [25, 5])
    assert.deepEqual(names({ x: 1 }, []), { rc: 1 }, '形の違う入力は何も出さない')
  })
}

// ---- 封筒の分類 ----
const failedInput = (pr, base = 'main') => ['observe-pr', 'failed-checks', String(pr), '', base, '', '', '', ''].join('\n')
const payloadOf = (over = {}) => ({
  mode: 'failed-checks', inputSha256: inputSha256(failedInput(7)), outcome: 'observed', err: 0, headSha: HEAD, failed: 2, unsafe: 0, names: ['audit deps', 'lint'],
  baseErr: 0, baseSha: BASE_SHA, baseVerdict: [3, 1], ...over,
})
const classify = (payload, nonce = 'k1') => m.classifyFailedChecks(makeEnvelope(nonce, payload), 'k1', inputSha256(failedInput(7)))

test('classifyFailedChecks: 照合を通った封筒だけを ok にする（base の結論つき）。形・件数の矛盾は skip', () => {
  assert.deepEqual(classify(payloadOf()), { kind: 'ok', names: ['audit deps', 'lint'], failed: 2, headSha: HEAD, baseErr: 0, baseSha: BASE_SHA, baseVerdict: [3, 1], reason: '' })
  assert.equal(classify(payloadOf(), 'other').kind, 'skip')
  assert.equal(classify(payloadOf({ err: 1, outcome: 'error' })).reason, 'fetch-error')
  for (const over of [{ names: ['bad;name'] }, { names: ['a', 'a'], failed: 2 }, { failed: 1 }, { unsafe: -1 }, { headSha: '' }, { headSha: 'x'.repeat(40) }, { names: 'lint' },
    { names: Array.from({ length: 21 }, (_, i) => `c${i}`), failed: 30 }, ...UNSAFE_NAMES.map((nm) => ({ names: [nm], baseVerdict: [3] }))]) {
    assert.equal(classify(payloadOf(over)).kind, 'skip', JSON.stringify(over))
  }
})

test('classifyFailedChecks: base の結論の矛盾は skip。長さの不一致・語彙の外・baseErr と baseSha と結論の矛盾・names が空なのに baseSha がある', () => {
  for (const over of [
    { baseVerdict: [3] }, { baseVerdict: [3, 1, 0] }, { baseVerdict: 'x' }, { baseVerdict: [3, 4] }, { baseVerdict: [3, -1] }, { baseVerdict: [3, '1'] }, { baseVerdict: [3, 1.5] },
    { baseErr: 2 }, { baseErr: '0' }, { baseErr: 1 }, { baseErr: 1, baseSha: '', baseVerdict: [3, 0] }, { baseErr: 1, baseSha: '', baseVerdict: [1, 1] },
    { baseSha: '' }, { baseSha: 'x'.repeat(40) }, { baseSha: BASE_SHA.slice(1) }, { baseSha: BASE_SHA.toUpperCase() },
    { names: [], failed: 0, baseVerdict: [], baseSha: BASE_SHA },
  ]) {
    assert.equal(classify(payloadOf(over)).kind, 'skip', JSON.stringify(over))
  }
  // base の取得失敗（baseErr: 1）は skip にせず、結論が全部 0 の ok（PR 側の名前は使える）
  assert.deepEqual(classify(payloadOf({ baseErr: 1, baseSha: '', baseVerdict: [0, 0] })), { kind: 'ok', names: ['audit deps', 'lint'], failed: 2, headSha: HEAD, baseErr: 1, baseSha: '', baseVerdict: [0, 0], reason: '' })
  // names が空（failed が 0）なら結論も空・baseSha も空
  assert.equal(classify(payloadOf({ names: [], failed: 0, baseVerdict: [], baseSha: '' })).kind, 'ok')
})

// base-checks の入力は 9 行 + 固定の 1 行 all-names（名前は引数で渡さない）
const baseInput = (pr) => ['observe-pr', 'base-checks', String(pr), '', 'main', '', '', '', '', 'all-names'].join('\n')
const classifyBase = (payload, { nonce = 'k1' } = {}) => m.classifyBaseChecks(makeEnvelope(nonce, payload), 'k1', inputSha256(baseInput(7)))
const basePayload = (over = {}) => ({ mode: 'base-checks', inputSha256: inputSha256(baseInput(7)), outcome: 'observed', err: 0, baseSha: BASE_SHA, names: ['audit deps', 'lint'], verdict: [3, 1], unsafe: 0, ...over })
const verdictMap = (r) => Object.fromEntries(r.verdictOf)

test('classifyBaseChecks: 照合を通り、names と同じ長さで 1〜3 の結論だけを ok にする（名前 → 結論の Map）。取得失敗・形の矛盾は skip', () => {
  const ok = classifyBase(basePayload({ unsafe: 2 }))
  assert.deepEqual([ok.kind, ok.baseSha, ok.reason, verdictMap(ok)], ['ok', BASE_SHA, '', { 'audit deps': 3, lint: 1 }])
  assert.deepEqual(verdictMap(classifyBase(basePayload({ names: [], verdict: [] }))), {}, 'base にチェックが無ければ空（全部 0 として読む）')
  assert.equal(classifyBase(basePayload(), { nonce: 'other' }).kind, 'skip')
  assert.equal(classifyBase(basePayload({ err: 1, outcome: 'error', baseSha: '', names: [], verdict: [] })).reason, 'fetch-error')
  const tooMany = Array.from({ length: m.BASE_ALL_NAMES_MAX + 1 }, (_, i) => `n${i}`)
  for (const over of [{ verdict: [3] }, { verdict: [3, 1, 1] }, { verdict: [3, 9] }, { verdict: [3, '1'] }, { verdict: 'x' }, { verdict: [3, 0] }, { baseSha: '' }, { baseSha: 'zz' }, { mode: 'failed-checks' },
    { names: 'lint' }, { names: ['lint', 'lint'], verdict: [1, 1] }, { names: ['lint', 7], verdict: [1, 1] }, { unsafe: -1 }, { unsafe: '0' }, { unsafe: undefined },
    ...UNSAFE_NAMES.map((nm) => ({ names: ['lint', nm], verdict: [1, 1] })), { names: ['-lint'], verdict: [1] }, { names: ['a'.repeat(101)], verdict: [1] },
    { names: tooMany, verdict: tooMany.map(() => 1) }]) {
    assert.equal(classifyBase(basePayload(over)).kind, 'skip', JSON.stringify(over).slice(0, 80))
  }
  assert.equal(m.BASE_ALL_NAMES_MAX, 1000)
  const atMax = Array.from({ length: m.BASE_ALL_NAMES_MAX }, (_, i) => `n${String(i).padStart(4, '0')}`)
  assert.equal(classifyBase(basePayload({ names: atMax, verdict: atMax.map(() => 1) })).kind, 'ok', '上限ちょうどは受け取る')
  // 入力の束縛: 名前を渡していた旧形式（個数と各名前）の封筒は照合に落ちる
  const oldInput = ['observe-pr', 'base-checks', '7', '', 'main', '', '', '', '', '2', 'audit deps', 'lint'].join('\n')
  assert.equal(classifyBase(basePayload({ inputSha256: inputSha256(oldInput) })).kind, 'skip')
})

test('baseVerdictsFor: 自分の名前を回して結論を引く。payload に無い名前は 0（無い）。Object の既定のプロパティ名も 0', () => {
  const r = classifyBase(basePayload({ names: ['audit deps', 'lint', 'test'], verdict: [3, 1, 2] }))
  assert.deepEqual(m.baseVerdictsFor(r, ['lint', 'missing', 'test', 'audit deps', 'constructor', 'toString']), [1, 0, 2, 3, 0, 0])
  assert.deepEqual(m.baseVerdictsFor(r, []), [])
})

// ---- 停止の判定 ----
test('baseRedDecision: 結論 3（base でも不合格）だけで止める。控えている名前は結論が 1 でない限り止め続ける。1 なら解く（指摘 1・2）', () => {
  const held = new Set(['audit deps'])
  const none = new Set()
  const D = (names, verdict, h, aggregate = []) => m.baseRedDecision({ names, verdict, held: h, aggregate })
  // 控えていない名前: 3 だけが止める根拠。0 無し・2 未完了・1 合格は止めない（名前の一致だけでは止めない）
  assert.deepEqual(D(['lint'], [3], none), { red: ['lint'], evidence: ['lint'], released: [] })
  for (const v of [0, 1, 2]) assert.deepEqual(D(['lint'], [v], none), { red: [], evidence: [], released: [] }, `未保持・結論 ${v}`)
  // 控えている名前: 1 は解く。0・2・3 は止め続ける（3 は証拠つき、0・2 は控えの維持）
  assert.deepEqual(D(['audit deps'], [1], held), { red: [], evidence: [], released: ['audit deps'] })
  assert.deepEqual(D(['audit deps'], [3], held), { red: ['audit deps'], evidence: ['audit deps'], released: [] })
  for (const v of [0, 2]) assert.deepEqual(D(['audit deps'], [v], held), { red: ['audit deps'], evidence: [], released: [] }, `保持・結論 ${v}`)
  // 集約チェックは証拠にも控えにも使わない（除く）。控えにあっても、結論 1 なら解く
  assert.deepEqual(D(['ci-complete', 'lint'], [3, 3], none, ['ci-complete']), { red: ['lint'], evidence: ['lint'], released: [] })
  assert.deepEqual(D(['ci-complete'], [0], new Set(['ci-complete']), ['ci-complete']), { red: [], evidence: [], released: [] })
  assert.deepEqual(D(['ci-complete'], [1], new Set(['ci-complete']), ['ci-complete']), { red: [], evidence: [], released: ['ci-complete'] })
  // 複数の名前は昇順・添字で対応する。base の取得失敗（全部 0）では、控えているものだけが残る
  assert.deepEqual(D(['audit deps', 'lint', 'test'], [3, 1, 3], new Set(['lint'])), { red: ['audit deps', 'test'], evidence: ['audit deps', 'test'], released: ['lint'] })
  assert.deepEqual(D(['audit deps', 'lint'], [0, 0], held), { red: ['audit deps'], evidence: [], released: [] })
  assert.deepEqual(D([], [], held), { red: [], evidence: [], released: [] })
})

test('holdView / releaseBaseRed: 空なら null・昇順。結論が 1 の名前だけを外し、他は変えない', () => {
  assert.equal(m.holdView(new Map()), null)
  assert.deepEqual(m.holdView(new Map([['lint', new Set([1003, 1002])], ['audit', new Set([1002, 1004])]])), { checks: ['audit', 'lint'], prs: [1002, 1003, 1004] })
  const held = new Map([['audit', new Set([1002])], ['lint', new Set([1003])], ['test', new Set([1004])]])
  assert.deepEqual(m.releaseBaseRed(held, ['audit', 'lint', 'test', 'other'], [3, 1, 2, 1]), ['lint'])
  assert.deepEqual([...held.keys()], ['audit', 'test'], '3・2 は変えず、控えていない名前（other）は無視する')
  assert.deepEqual(m.releaseBaseRed(held, ['audit'], [0]), [])
  assert.deepEqual(m.releaseBaseRed(held, ['audit', 'test'], [3]), [], '結論が足りない名前は外さない')
  assert.deepEqual([...held.keys()], ['audit', 'test'])
})

test('baseRedSeeds / adoptBaseRedSeeds: status と strandedKind に関係なく読み、base で不合格のものだけ控えに入れる', () => {
  const saved = {
    2: { status: 'monitoring', strandedKind: '', pr: 1002, baseRedChecks: ['audit deps', 'bad;name', 5, 'lint'] },
    3: { status: 'blocked', strandedKind: 'base-red', pr: 1003, baseRedChecks: ['audit deps'] },
    4: { status: 'failed', strandedKind: 'fix-budget-exhausted', pr: 1004, baseRedChecks: ['test'] },
    5: { status: 'blocked', strandedKind: 'base-red', pr: 0, baseRedChecks: ['audit deps'] },
    6: { status: 'blocked', strandedKind: 'base-red', pr: 1006, baseRedChecks: 'audit deps' },
    7: { status: 'blocked', strandedKind: 'base-red', pr: 1007, baseRedChecks: ['closed-issue'] },
    8: { status: 'blocked', strandedKind: 'base-red', pr: 1008 },
    9: { status: 'blocked', strandedKind: 'base-red', pr: '1009', baseRedChecks: ['x'] },
  }
  const seeds = m.baseRedSeeds(saved, [2, 3, 4, 5, 6, 8, 9])
  assert.deepEqual(seeds, [
    { check: 'audit deps', pr: 1002, issue: 2 }, { check: 'lint', pr: 1002, issue: 2 },
    { check: 'audit deps', pr: 1003, issue: 3 }, { check: 'test', pr: 1004, issue: 4 },
  ], '閉じた issue（7）・pr が 0・型の崩れ・安全でない名前は読まない')
  assert.deepEqual(m.baseRedSeeds(undefined, [2]), [])
  assert.deepEqual(m.baseRedSeeds({ 2: { pr: 1, baseRedChecks: ['a', 'a', 'a'] } }, [2, 2]), [{ check: 'a', pr: 1, issue: 2 }], '重複は読まない')
  // 読み戻す名前の上限は base-checks の payload の上限（BASE_ALL_NAMES_MAX）。PR ごとに 5 件ずつなので 5 つの PR（25 件）は全部読む
  const many = Object.fromEntries([1, 2, 3, 4, 5].map((i) => [i, { pr: 100 + i, baseRedChecks: Array.from({ length: 5 }, (_, j) => `c${i}-${j}`) }]))
  assert.equal(new Set(m.baseRedSeeds(many, [1, 2, 3, 4, 5]).map((x) => x.check)).size, 25, '20 件で切らない')
  assert.equal(new Set(m.baseRedSeeds({ ...many, 6: { pr: 106, baseRedChecks: ['late'] } }, [1, 2, 3, 4, 5, 6]).map((x) => x.check)).size, 26, '21 件目以降の名前も読む')
  // 上限（1000 件）を超えた名前は読まず、overflow（Set）に集める。重複した名前は数えず、読んだ名前と同じ名前の別 PR の記録は上限に関係なく読む
  const N = m.BASE_ALL_NAMES_MAX / 5
  const huge = Object.fromEntries(Array.from({ length: N + 2 }, (_, i) => [i + 1, { pr: 1000 + i, baseRedChecks: Array.from({ length: 5 }, (_, j) => `h${String(i).padStart(3, '0')}-${j}`) }]))
  huge[N + 3] = { pr: 5000, baseRedChecks: ['h000-0', 'h000-0'] }
  const open = Object.keys(huge).map(Number)
  const overflow = new Set()
  const readAll = m.baseRedSeeds(huge, open, overflow)
  assert.equal(new Set(readAll.map((x) => x.check)).size, m.BASE_ALL_NAMES_MAX, '名前は 1000 件まで読む')
  assert.equal(overflow.size, 10, '読まなかった名前（2 つの PR × 5 件）を数える')
  assert.ok(readAll.some((x) => x.check === 'h000-0' && x.pr === 5000), '読んだ名前の別 PR の記録は上限に関係なく読む')
  assert.ok(![...overflow].some((nm) => readAll.some((x) => x.check === nm)), '読んだ名前は overflow に入らない')
  assert.deepEqual(m.baseRedSeeds(many, [1, 2, 3, 4, 5], new Set()).length, 25)

  const held = new Map()
  const adopted = m.adoptBaseRedSeeds(held, seeds, ['audit deps', 'lint', 'test'], [3, 1, 2], [])
  assert.deepEqual(adopted, ['audit deps'], '結論 3 だけが控えに入る（1 合格・2 未完了は入れない）')
  assert.deepEqual([...held].map(([k, v]) => [k, [...v]]), [['audit deps', [1002, 1003]]], '記録していた PR と一緒に')
  assert.deepEqual(m.adoptBaseRedSeeds(new Map(), seeds, ['audit deps'], [3], ['audit deps']), [], '集約チェックは入れない')
  assert.deepEqual(m.adoptBaseRedSeeds(new Map(), seeds, ['audit deps'], [0], []), [])
})

test('baseRedRecheckAllowed: signal は開始時の観測を含む上限 6 回まで、drain は上限と別枠で 1 回だけ（純粋な述語で、待ちも時計もない）', () => {
  assert.equal(m.BASE_RED_RECHECK_MAX, 6)
  for (let used = 0; used < 6; used += 1) assert.equal(m.baseRedRecheckAllowed('signal', used, false), true, `used=${used}`)
  assert.equal(m.baseRedRecheckAllowed('signal', 6, false), false)
  assert.equal(m.baseRedRecheckAllowed('signal', 99, true), false)
  assert.equal(m.baseRedRecheckAllowed('drain', 6, false), true, 'drain は signal の上限と別枠')
  assert.equal(m.baseRedRecheckAllowed('drain', 0, true), false, 'drain は 1 回だけ')
})

test('baseRedReleaseLog / baseRedBlockedReason: 解除のログは base の sha と名前だけで PR 番号を書かない。停止の文面は証拠と控えの維持を分ける', () => {
  const log = m.baseRedReleaseLog(BASE_SHA, ['audit deps', 'lint'])
  assert.match(log, /base（main）の最新コミット c3c3c3c で audit deps, lint の成功を観測したため、base 側の失敗の控えを解除する/)
  assert.doesNotMatch(log, /PR|#\d/)
  const both = m.baseRedBlockedReason(1002, { red: ['audit deps', 'lint'], evidence: ['audit deps'], released: [] }, BASE_SHA)
  assert.match(both, /PR #1002 で失敗したチェック（audit deps）は、base（main）の最新コミット c3c3c3c でも失敗している/)
  assert.match(both, /チェック（lint）は、base 側の失敗とみて控えているチェックで、base の成功をまだ観測していない/)
  assert.match(both, /fix を起動せず停止した/)
  assert.match(both, /args\.baseRedGate を false に/)
  assert.doesNotMatch(m.baseRedBlockedReason(1002, { red: ['lint'], evidence: [], released: [] }, ''), /最新コミット/)
})

test('MERGE_SCHEMA.failedChecks: 起動の合図にすぎないので件数・長さの上限を置かない（大きな CI マトリクスで schema 検証が落ち、monitor の結果ごと失われない）', () => {
  const p = m.MERGE_SCHEMA.properties.failedChecks
  assert.equal(p.type, 'array')
  assert.deepEqual(p.items, { type: 'string' })
  assert.equal(p.maxItems, undefined)
})

test('observeInputText / observeCommand: failed-checks と base-checks は base が必須。base-checks は名前を渡さず --all-names だけを付け、入力の最後の行は all-names', () => {
  assert.equal(m.observeInputText({ mode: 'failed-checks', pr: 7, base: 'main' }), failedInput(7))
  assert.match(m.observeCommand('k1', { mode: 'failed-checks', pr: 7, base: 'main' }), /observe-pr\.sh --nonce k1 --mode failed-checks --pr 7 --base main$/)
  assert.throws(() => m.observeCommand('k1', { mode: 'failed-checks', pr: 7 }), /failed-checks には base が必要/)
  assert.equal(m.observeInputText({ mode: 'base-checks', pr: 7, base: 'main', allNames: true }), baseInput(7))
  assert.match(m.observeCommand('k1', { mode: 'base-checks', pr: 7, base: 'main', allNames: true }), /observe-pr\.sh --nonce k1 --mode base-checks --pr 7 --base main --all-names$/)
  assert.throws(() => m.observeCommand('k1', { mode: 'base-checks', pr: 7, allNames: true }), /base-checks には base が必要/)
  for (const allNames of [undefined, false, 'true', 1]) {
    assert.throws(() => m.observeCommand('k1', { mode: 'base-checks', pr: 7, base: 'main', allNames }), /allNames は base-checks だけが true で取る/, String(allNames))
  }
  for (const allNames of [true, false]) {
    assert.throws(() => m.observeCommand('k1', { mode: 'failed-checks', pr: 7, base: 'main', allNames }), /allNames は base-checks だけが true で取る/, 'allNames は base-checks だけ')
  }
  assert.doesNotMatch(m.observeCommand('k1', { mode: 'base-checks', pr: 7, base: 'main', allNames: true, checks: ['lint'] }), /--check/, '名前を渡す引数は組み立てない')
})

test('stopNote: base 側の失敗の控えは実装の新規着手にだけ理由として出る', () => {
  const b = { limit: 1000, starts: 0 }
  const red = { checks: ['audit deps'], prs: [1, 2] }
  assert.match(m.stopNote({ resume: false, kind: 'implement', baseRed: red }, b), /base 側の失敗とみたチェック（audit deps）があるため新規着手を控えた/)
  assert.doesNotMatch(m.stopNote({ resume: true, kind: 'implement', baseRed: red }, b), /base 側の失敗/)
  assert.doesNotMatch(m.stopNote({ resume: false, kind: 'verify-close', baseRed: red }, b), /base 側の失敗/)
})

test('駆動部: ゲートは対象外ゲート・fixCount の上限判定より前で、fix 起動の前に 1 か所。新規着手の控えは実装だけ。控えの更新は refreshBaseRedHold だけ', () => {
  assert.equal(driverPart.split('__BASE_RED_GATE__').length, 2)
  const gate = driverPart.indexOf('__BASE_RED_GATE__')
  assert.ok(driverPart.indexOf('__OUT_OF_SCOPE_ONLY_GATE__') > gate)
  assert.ok(driverPart.indexOf('label: `fix:#${item.number}`', gate) > gate)
  assert.equal(driverPart.split('observeFailedChecks(').length, 2)
  assert.equal(driverPart.split('observeBaseChecks(').length, 3, 'ラン開始時の確認と再観測の 2 か所だけ')
  assert.match(driverPart, /if \(baseRedHold && item\.kind === 'implement'\) continue/)
  assert.equal((driverPart.match(/^\s*(?:let )?baseRedHold = /gm) ?? []).length, 2, '宣言と refreshBaseRedHold だけが baseRedHold へ代入する')
  assert.match(driverPart, /if \(baseRedGateEnabled && !dryRunEnabled\) \{\n  const seeds = baseRedSeeds\(/)
  assert.match(driverPart, /baseRedSeeds\(savedItems, [^\n]*, seedOverflow\)\n  if \(seedOverflow\.size > 0\) log\(`[^`]*\$\{BASE_ALL_NAMES_MAX\}[^`]*\$\{seedOverflow\.size\}/, '上限で読まなかった名前の件数をログに出す（黙って捨てない）')
  assert.match(driverPart, /if \(baseRedGateEnabled && lastState === 'needs-fix' && finding === m/)
})

test('原則（M1）: 控え・base の結論はマージ判定へ渡さない。merge-exec のプロンプトの組み立て・merge-gate.sh・その lib に baseRed 系の語が出てこない', () => {
  const start = definitionPart.indexOf('function mergeExecutePrompt(')
  const end = definitionPart.indexOf('\nfunction ', start + 10)
  assert.ok(start > 0 && end > start)
  assert.doesNotMatch(definitionPart.slice(start, end), /baseRed|baseVerdict|base-red|failedChecks/)
  for (const f of ['merge-gate.sh', 'lib/merge-gate-lib.sh']) {
    assert.doesNotMatch(readFileSync(join(SCRIPTS, f), 'utf8'), /baseRed|baseVerdict|base-red|base-checks/, f)
  }
  // merge-exec の起動（label merge-exec:#）の周辺にも渡さない
  const call = driverPart.indexOf('label: `merge-exec:#${item.number}`')
  assert.ok(call > 0)
  assert.doesNotMatch(driverPart.slice(call - 600, call + 300), /baseRed/)
})

// ---- 結合 ----
const failingMonitor = (over = {}) => ({ state: 'needs-fix', summary: 'audit deps が落ちた', failedChecks: ['audit deps'], ...over })
const quit = { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' }
// 偽の base の状態。verdicts = チェック名 → 結論（無ければ 0 無し）。テストの途中で書き換えられる
const newBase = (verdicts = {}) => ({ sha: BASE_SHA, verdicts, err: false })
const verdictsOf = (base, names) => names.map((nm) => base.verdicts[nm] ?? 0)
const failedChecksReply = (prompt, nms, base) => {
  const pr = /--pr (\d+)/.exec(prompt)[1]
  const baseErr = base.err ? 1 : 0
  return makeEnvelope(nonceOf(prompt), {
    mode: 'failed-checks', inputSha256: inputSha256(failedInput(pr)), outcome: 'observed', err: 0, headSha: HEAD, failed: nms.length, unsafe: 0, names: nms,
    baseErr, baseSha: baseErr || nms.length === 0 ? '' : base.sha, baseVerdict: baseErr ? nms.map(() => 0) : verdictsOf(base, nms),
  })
}
// base-checks --all-names の応答: base にある名前（結論 1〜3）すべてを昇順で返す。base.payload は payload の差し替え（形の崩れ等を試すテストだけ）
const baseChecksReply = (prompt, base) => {
  const pr = /--pr (\d+)/.exec(prompt)[1]
  const nms = Object.keys(base.verdicts).filter((nm) => [1, 2, 3].includes(base.verdicts[nm])).sort()
  return makeEnvelope(nonceOf(prompt), {
    mode: 'base-checks', inputSha256: inputSha256(baseInput(pr)), outcome: base.err ? 'error' : 'observed', err: base.err ? 1 : 0,
    ...(base.err ? { baseSha: '', names: [], verdict: [], unsafe: 0 } : { baseSha: base.sha, names: nms, verdict: nms.map((nm) => base.verdicts[nm]), unsafe: 0 }),
    ...base.payload,
  })
}
// ゲートは既定 false の opt-in なので、ゲートを前提にするテストは baseRedGate: true を明示する。omitGate: true は引数の未指定（既定）を試す
const gateArgs = (args, omitGate) => {
  const a = { ...BASE_ARGS, baseRedGate: true, ...args }
  if (omitGate) delete a.baseRedGate
  return a
}
// 同じ微小タスクの流れ切りを待つ（agent の応答は微小タスクだけなので setImmediate で流れ切る）
const settle = () => new Promise((r) => setImmediate(r))
async function runTree({ args = {}, leaves = [2, 3, 4], parallel = 2, monitor, names = () => ['audit deps'], base = newBase(), saved, omitGate = false, recheck }) {
  const observed = []
  const rechecks = []
  const fixes = {}
  const monitorCalls = {}
  const savedOverride = saved ? savedStateOverride(saved) : () => undefined
  const out = await runScript({
    args: { ...gateArgs(args, omitGate), parallel },
    leaves,
    override: (label, opts, prompt) => {
      const s = savedOverride(label, prompt)
      if (s !== undefined) return s
      const n = Number(/#(\d+)/.exec(label)?.[1])
      if (label.startsWith('merge:failed-checks:#')) {
        observed.push(n)
        return failedChecksReply(prompt, names(n), base)
      }
      if (label.startsWith('base-red:recheck:#')) {
        rechecks.push({ issue: n, allNames: / --all-names(?:\s|$)/m.test(prompt) && !/ --check /.test(prompt), pr: Number(/--pr (\d+)/.exec(prompt)[1]) })
        // 応答を遅らせる・途中で base を書き換える必要があるテストだけが recheck を渡す（override が undefined 以外を返せば既定の応答は使われない）
        return recheck ? Promise.resolve(recheck(rechecks.length, base)).then(() => baseChecksReply(prompt, base)) : baseChecksReply(prompt, base)
      }
      if (label.startsWith('merge:#')) {
        monitorCalls[n] = (monitorCalls[n] ?? 0) + 1
        return monitor(n, monitorCalls[n])
      }
      if (label.startsWith('fix:#')) {
        fixes[n] = (fixes[n] ?? 0) + 1
        return { pushed: true, summary: 'fix', worktreePath: `/repo/wt/f${n}-${fixes[n]}` }
      }
      return undefined
    },
  })
  return { ...out, observed, rechecks, fixes }
}
const entry = (result, issue) => result.done.find((d) => d.issue === issue)
const ready = { state: 'ready', summary: 'ok', headSha: HEAD }

test('結合 R1（指摘 1）: 別々の変更で同名の lint を落とした 2 PR でも、base の lint が合格（1）なら止めず fix を起動する。新規着手も控えない', async () => {
  const { result, fixes, observed } = await runTree({
    parallel: 2, leaves: [2, 3, 4], base: newBase({ lint: 1 }), names: () => ['lint'],
    monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: ['lint'] }) : quit),
  })
  assert.ok(observed.length >= 2)
  assert.ok(fixes[2] >= 1 && fixes[3] >= 1, JSON.stringify(fixes))
  assert.equal(result.baseRed, null)
  assert.ok(result.done.every((e) => e.strandedKind !== 'base-red'), JSON.stringify(result.done))
  assert.notEqual(entry(result, 4).status, 'not-started')
})

test('結合 R1b（指摘 1）: base に lint が無い（0）・未完了（2）・base の取得失敗（baseErr: 1）のどれでも止めない（名前の一致は止める根拠にしない）', async () => {
  for (const base of [newBase({}), newBase({ lint: 2 }), { ...newBase({ lint: 3 }), err: true }]) {
    const { result, fixes } = await runTree({ parallel: 2, leaves: [2, 3], base, names: () => ['lint'], monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: ['lint'] }) : quit) })
    assert.ok(fixes[2] >= 1 && fixes[3] >= 1, JSON.stringify([base, fixes]))
    assert.equal(result.baseRed, null, JSON.stringify(base))
  }
})

test('結合 R1c: PR が 1 件でも、base の最新コミットでも不合格（3）なら 1 件目で fix を呼ばずに blocked（base-red）。新規着手を控え、未着手の note に理由が出る', async () => {
  const { result, fixes, observed, logs, calls } = await runTree({
    parallel: 1, leaves: [2, 3, 4], base: newBase({ 'audit deps': 3 }),
    monitor: (n, k) => (n === 2 && k === 1 ? failingMonitor() : quit),
  })
  const two = entry(result, 2)
  assert.deepEqual([two.status, two.strandedKind], ['blocked', 'base-red'], JSON.stringify(two))
  assert.deepEqual(fixes, {}, 'fix を 1 回も呼ばない')
  assert.deepEqual(observed, [2])
  assert.match(two.note, /PR #1002 で失敗したチェック（audit deps）は、base（main）の最新コミット c3c3c3c でも失敗している。.*fix を起動せず停止した/)
  for (const n of [3, 4]) {
    const e = entry(result, n)
    assert.equal(e.status, 'not-started', `${n}: ${JSON.stringify(e)}`)
    assert.match(e.note, /base 側の失敗とみたチェック（audit deps）があるため新規着手を控えた/)
  }
  assert.deepEqual(result.baseRed, { checks: ['audit deps'], prs: [1002], active: true, baseSha: BASE_SHA, released: [] })
  const s = result.strandedPrs.find((x) => x.issue === 2)
  assert.equal(s.kind, 'base-red')
  assert.deepEqual(s.checks, ['audit deps'])
  assert.ok(calls.some((c) => c.opts.label === 'state:update:#2' && c.prompt.includes('"strandedKind":"base-red"') && c.prompt.includes('"baseRedChecks":["audit deps"]')), '止めた PR のチェック名を状態ファイルへ書く')
  assert.ok(logs.some((l) => /新規着手を控えたまま終了した（base の最新コミット c3c3c3c で成功を観測できず解除できなかった）/.test(l)))
})

test('結合: monitor の申告が無ければ観測しない。別々の名前のチェックが落ちても（base では 0）止めない', async () => {
  const silent = await runTree({ leaves: [2, 3], base: newBase({ 'audit deps': 3 }), monitor: (n, k) => (k <= 2 ? { state: 'needs-fix', summary: 'x' } : quit) })
  assert.deepEqual(silent.observed, [], '申告が無ければ観測しない')
  assert.equal(silent.result.baseRed, null)
  const diff = await runTree({ leaves: [2, 3], monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: [`lint-${n}`] }) : quit), names: (n) => [`lint-${n}`] })
  assert.equal(diff.result.baseRed, null)
  assert.ok(diff.fixes[2] >= 1 && diff.fixes[3] >= 1)
})

test('結合 A1: 集約チェック（args.aggregateChecks の name）は、PR と base の両方で落ちていても証拠にしない。宣言が無ければ止まる', async () => {
  const agg = { name: 'ci-complete', path: '.github/workflows/ci.yml', sha: 'ab'.repeat(20) }
  const opts = { parallel: 1, leaves: [2], base: newBase({ 'ci-complete': 3 }), names: () => ['ci-complete', 'lint'], monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: ['ci-complete', 'lint'] }) : quit) }
  const declared = await runTree({ ...opts, args: { aggregateChecks: [agg] } })
  assert.ok(declared.fixes[2] >= 1, '集約チェックだけが一致していても止めない')
  assert.equal(declared.result.baseRed, null)
  const control = await runTree(opts)
  assert.deepEqual(control.fixes, {}, '対照: 宣言が無ければ止まる')
  assert.deepEqual(control.result.baseRed.checks, ['ci-complete'])
})

test('結合 R2（指摘 2）: 控えがある間、無関係な PR の通過でも、止めていた PR に当たる PR の CI の通過でも、控えは解かない（base の再観測が不合格のまま）', async () => {
  // #2 が audit deps で止まる（base で 3）。#3 は無関係な指摘だけで fix のあと ready（CI の通過 = 再観測の合図）。#4 は #2 と同じチェックで落ち（控え維持で止まる）、fix の対象にならない
  const { result, logs, rechecks, fixes } = await runTree({
    parallel: 3, leaves: [2, 3, 4], base: newBase({ 'audit deps': 3 }),
    monitor: async (n, k) => {
      if (n === 2) return k === 1 ? failingMonitor() : quit
      await settle()
      await settle()
      if (n === 3) return k === 1 ? { state: 'needs-fix', summary: '指摘' } : ready
      return k === 1 ? failingMonitor() : ready
    },
  })
  assert.ok(rechecks.length >= 1, 'CI の通過が再観測の合図になる')
  assert.ok(rechecks.every((r) => r.allNames), '再観測は名前を渡さず --all-names で base の全名前を取る')
  assert.ok(!logs.some((l) => /控えを解除する/.test(l)), '解除のログが出ない')
  assert.equal(result.baseRed.active, true)
  assert.deepEqual(result.baseRed.released, [])
  assert.equal(fixes[2], undefined)
  assert.equal(entry(result, 4).strandedKind, 'base-red', '控えている名前は base の結論が 3 のままなら止め続ける')
})

test('結合 R2b / R4: 再観測で base の audit deps が合格（1）なら控えを解き、待っていた実装を同じランで着手する。解除のログは base の sha と名前だけで PR 番号を含まない', async () => {
  const base = newBase({ 'audit deps': 3 })
  const { result, logs, rechecks } = await runTree({
    parallel: 3, leaves: [2, 3, 4, 5], base,
    monitor: async (n, k) => {
      if (n === 2) return k === 1 ? failingMonitor() : quit
      if (n === 3) {
        await settle()
        await settle()
        base.verdicts['audit deps'] = 1
        base.sha = BASE_SHA2
        return k === 1 ? { state: 'needs-fix', summary: '指摘' } : ready
      }
      return ready
    },
  })
  assert.ok(rechecks.length >= 1)
  const rel = logs.filter((l) => /控えを解除する/.test(l))
  assert.equal(rel.length, 1, JSON.stringify(rel))
  assert.match(rel[0], /base（main）の最新コミット e5e5e5e で audit deps の成功を観測したため、base 側の失敗の控えを解除する/)
  assert.doesNotMatch(rel[0], /PR|#\d/, '解除のログに PR 番号を出さない')
  assert.deepEqual(result.baseRed, { checks: ['audit deps'], prs: [1002], active: false, baseSha: BASE_SHA2, released: ['audit deps'] })
  assert.notEqual(entry(result, 5).status, 'not-started', '解除後に控えていた実装が同じランで着手する')
  assert.ok(!logs.some((l) => /新規着手を控えたまま終了した/.test(l)))
})

test('結合 R3（指摘 3）: 別のチェックで base-red になっても、先のチェックの控えは置き換わらない。再観測で lint だけが 1 になっても audit は残り、新規着手は控えたまま', async () => {
  const base = newBase({ audit: 3, lint: 3 })
  const monitors = { 2: failingMonitor({ failedChecks: ['audit'] }), 3: failingMonitor({ failedChecks: ['lint'] }) }
  const { result, logs, rechecks } = await runTree({
    parallel: 3, leaves: [2, 3, 4, 5], base, names: (n) => (n === 2 ? ['audit'] : ['lint']),
    monitor: async (n, k) => {
      if (n === 2 || n === 3) {
        if (n === 3) await settle()
        return k === 1 ? monitors[n] : quit
      }
      // #4 は #2・#3 が止まった後で、再観測の前に lint だけを base で直す。fix のあと ready（CI の通過 = 再観測の合図）
      await settle()
      await settle()
      await settle()
      base.verdicts.lint = 1
      return k === 1 ? { state: 'needs-fix', summary: '指摘' } : ready
    },
  })
  assert.ok(rechecks.length >= 1 && rechecks.every((r) => r.allNames), `再観測は --all-names の 1 回で控えの和集合を判定する: ${JSON.stringify(rechecks)}`)
  assert.ok(logs.some((l) => /で lint の成功を観測したため/.test(l)), 'lint だけを解除')
  assert.ok(!logs.some((l) => /で audit の成功を観測/.test(l)))
  assert.deepEqual(result.baseRed.checks, ['audit', 'lint'], 'このランで控えた名前の和集合')
  assert.deepEqual(result.baseRed.released, ['lint'])
  assert.equal(result.baseRed.active, true)
  assert.match(entry(result, 5).note, /base 側の失敗とみたチェック（audit）があるため新規着手を控えた/, '新規着手は audit の控えで止まったまま')
})

test('結合: 控えている名前が PR の観測で base 合格（1）になっていれば、その観測で解き、その PR は fix へ進む（R2b の PR 観測側）', async () => {
  const base = newBase({ 'audit deps': 3 })
  const { result, fixes, logs } = await runTree({
    parallel: 2, leaves: [2, 3], base,
    monitor: async (n, k) => {
      // #3 は #2 が止まった後で、base が直ってから同じチェックで落ちる
      if (n === 3 && k === 1) {
        for (let i = 0; i < 4; i += 1) await settle()
        base.verdicts['audit deps'] = 1
      }
      return k === 1 ? failingMonitor() : quit
    },
  })
  assert.equal(entry(result, 2).strandedKind, 'base-red')
  assert.equal(fixes[3], 1, '#3 は base の合格を観測して解除し、fix へ進む')
  assert.equal(entry(result, 3).strandedKind === 'base-red', false)
  assert.ok(logs.some((l) => /で audit deps の成功を観測したため/.test(l)))
  assert.equal(result.baseRed.active, false)
})

test('結合 L1（制限 1）: 状態ファイルの記録（monitoring・strandedKind が空・baseRedChecks つき）をラン開始時に base で確かめ、不合格なら開始時から控える。再開した PR は base の結論が 0 でも fix を呼ばずに止まる', async () => {
  const saved = { 2: { type: 'implement', status: 'monitoring', pr: 1002, branch: 'feat/2-x', fixCount: 0, strandedKind: '', baseRedChecks: ['audit deps'] } }
  const { result, fixes, rechecks, logs } = await runTree({ parallel: 1, leaves: [2, 3], saved, base: newBase({ 'audit deps': 3 }), monitor: (n, k) => (k === 1 ? failingMonitor() : quit) })
  assert.equal(rechecks[0].issue, 2, 'ラン開始時の観測（記録していた PR の issue の label）')
  assert.equal(rechecks[0].allNames, true, 'ラン開始時の観測も名前を渡さない')
  assert.ok(logs.some((l) => /前のランで base 側の失敗とみたチェック（audit deps）は base（main）の最新コミット c3c3c3c でも不合格のため、控えを引き継ぐ/.test(l)))
  assert.deepEqual(fixes, {})
  assert.equal(entry(result, 2).strandedKind, 'base-red')
  assert.equal(entry(result, 3).status, 'not-started', '開始時から控えているので #3 は着手しない')
  // 対照: base の結論が 0 のまま（開始時に不合格でない）なら、PR 側の観測が 0 でも止めない
  const loose = await runTree({ parallel: 1, leaves: [2], saved, base: newBase({}), monitor: (n, k) => (k === 1 ? failingMonitor() : quit) })
  assert.ok(loose.fixes[2] >= 1)
})

test('結合 L1b: ラン開始時の観測が 1（合格）・0（無し）・取得失敗なら控えない（古い記録だけでは止めない）。観測は 1 回だけ', async () => {
  const saved = { 2: { type: 'implement', status: 'blocked', pr: 1002, branch: 'feat/2-x', fixCount: 0, strandedKind: 'base-red', baseRedChecks: ['audit deps'] } }
  for (const base of [newBase({ 'audit deps': 1 }), newBase({}), newBase({ 'audit deps': 2 }), { ...newBase({ 'audit deps': 3 }), err: true }]) {
    const { fixes, result, rechecks } = await runTree({ parallel: 1, leaves: [2], saved, base, monitor: (n, k) => (k === 1 ? failingMonitor() : quit) })
    assert.ok(fixes[2] >= 1, JSON.stringify(base))
    assert.equal(result.baseRed, null)
    // 観測できなかった（取得失敗）ときは observeGate が sonnet で 1 回だけ取り直す
    assert.equal(rechecks.length, base.err ? 2 : 1, JSON.stringify(base))
  }
})

test('結合 L2（制限 2）: 実行中が 0 になる直前に 1 回だけ再観測し、base が直っていれば break せずに着手を続ける。再観測の回数は上限（6 回 + drain の 1 回）を超えない', async () => {
  const base = newBase({ 'audit deps': 3 })
  // #2 が止まる。#3・#4 は控えのため着手されず、実行中が 0 になる。drain の再観測の前に base が直る
  const fixed = await runTree({
    parallel: 1, leaves: [2, 3], base,
    monitor: (n, k) => (n === 2 && k === 1 ? failingMonitor() : quit),
    recheck: async (count) => { base.verdicts['audit deps'] = 1 },
  })
  assert.equal(fixed.rechecks.length, 1, 'drain の再観測は 1 回')
  assert.notEqual(entry(fixed.result, 3).status, 'not-started', '同じランで #3 を着手した')
  assert.equal(fixed.result.baseRed.active, false)
  // 直らないとき: drain の再観測の結論が 3 のままなら break して終わる（再観測は 1 回。ループしない）
  const stuck = await runTree({ parallel: 1, leaves: [2, 3], base: newBase({ 'audit deps': 3 }), monitor: (n, k) => (n === 2 && k === 1 ? failingMonitor() : quit) })
  assert.equal(stuck.rechecks.length, 1)
  assert.equal(entry(stuck.result, 3).status, 'not-started')
  assert.equal(stuck.result.baseRed.active, true)
})

test('結合 L2: CI の通過の合図は上限 6 回で打ち切る（開始時の観測を含む）。drain の 1 回は別枠', async () => {
  // #2 が止まり、#3〜#10 は同時に走って ready になる（CI の通過が 8 回）。base は 3 のまま
  const leaves = [2, 3, 4, 5, 6, 7, 8, 9, 10]
  const { rechecks, result } = await runTree({
    parallel: 9, leaves, base: newBase({ 'audit deps': 3 }),
    monitor: async (n, k) => {
      if (n === 2) return k === 1 ? failingMonitor() : quit
      for (let i = 0; i < n; i += 1) await settle()
      return ready
    },
  })
  const signalRechecks = rechecks.length - 1
  assert.ok(signalRechecks >= 1 && signalRechecks <= 6, `signal の再観測は 6 回まで（${rechecks.length}）`)
  assert.ok(rechecks.length <= 7, `drain の 1 回を足して 7 回まで（${rechecks.length}）`)
  assert.equal(result.baseRed.active, true)
})

test('結合 L2b: 合図が並行して 2 つ出ても、再観測は 1 回だけ（観測中の Promise を共有する）', async () => {
  const { rechecks, logs } = await runTree({
    parallel: 3, leaves: [2, 3, 4], base: newBase({ 'audit deps': 3 }),
    monitor: async (n, k) => {
      if (n === 2) return k === 1 ? failingMonitor() : quit
      for (let i = 0; i < 6; i += 1) await settle()
      return ready
    },
    // 再観測の応答を遅らせ、その間にもう 1 つの合図が出るようにする
    recheck: async () => { for (let i = 0; i < 12; i += 1) await settle() },
  })
  const signal = rechecks.filter((r) => r.pr !== 1002 || true)
  assert.equal(signal.length >= 1, true)
  assert.equal(rechecks.length, 2, `signal の 1 回（2 つの合図が共有）+ drain の 1 回（${JSON.stringify(rechecks)}）`)
  assert.ok(!logs.some((l) => /控えを解除する/.test(l)))
})

test('releaseBaseRed: 発行前の控えの名前だけを突き合わせる。応答を待つ間に足した名前は、応答が成功を示しても解かない（Issue #1156）', () => {
  const held = new Map([['audit deps', new Set([1002])]])
  const names = [...held.keys()].sort()
  held.set('lint', new Set([1004]))
  const r = { verdictOf: new Map([['audit deps', 1], ['lint', 1]]) }
  assert.deepEqual(m.releaseBaseRed(held, names, m.baseVerdictsFor(r, names)), ['audit deps'])
  assert.ok(held.has('lint') && !held.has('audit deps'))
})

test('結合 R5（Issue #1156）: 再観測の応答を待つ間に別の PR が足した控えは、その応答では解かず、後の再観測（drain）で base の成功を観測して解く', async () => {
  const base = newBase({ 'audit deps': 3, lint: 3 })
  const { result, rechecks, logs } = await runTree({
    parallel: 3, leaves: [2, 3, 4], base,
    names: (n) => (n === 4 ? ['lint'] : ['audit deps']),
    monitor: async (n, k) => {
      if (n === 2) return k === 1 ? failingMonitor() : quit
      if (n === 3) { for (let i = 0; i < 6; i += 1) await settle(); return ready }
      if (k === 1) { for (let i = 0; i < 14; i += 1) await settle(); return failingMonitor({ failedChecks: ['lint'] }) }
      return quit
    },
    // 1 回目の再観測の応答を待つ間に #4 の失敗が lint を足す。応答の直前に base が両方とも合格になる
    recheck: async (count, b) => {
      if (count !== 1) return
      for (let i = 0; i < 60; i += 1) await settle()
      b.verdicts = { 'audit deps': 1, lint: 1 }
    },
  })
  assert.ok(rechecks.length >= 2, JSON.stringify(rechecks))
  const releases = logs.filter((l) => /控えを解除する/.test(l))
  assert.equal(releases.length, 2, JSON.stringify(releases))
  assert.ok(releases[0].includes('audit deps') && !releases[0].includes('lint'), releases[0])
  assert.ok(releases[1].includes('lint'), releases[1])
  assert.deepEqual([...result.baseRed.released].sort(), ['audit deps', 'lint'])
  assert.equal(result.baseRed.active, false)
})

test('結合 G1: baseRedGate が未指定または false なら、観測・開始時の確認・再観測のどれもしない。boolean 以外はエラー', async () => {
  const saved = { 2: { type: 'implement', status: 'blocked', pr: 1002, branch: 'feat/2-x', fixCount: 0, strandedKind: 'base-red', baseRedChecks: ['audit deps'] } }
  for (const omitGate of [true, false]) {
    const { observed, rechecks, fixes, result } = await runTree({
      omitGate, args: omitGate ? {} : { baseRedGate: false }, parallel: 1, leaves: [2, 3], saved, base: newBase({ 'audit deps': 3 }),
      monitor: (n, k) => (k <= 2 ? failingMonitor() : quit),
    })
    assert.deepEqual([observed, rechecks], [[], []])
    assert.ok(fixes[2] >= 1 && fixes[3] >= 1, `fix を従来どおり起動する（${JSON.stringify(fixes)}）`)
    assert.equal(result.baseRed, null)
    assert.ok(result.done.every((e) => e.strandedKind !== 'base-red'))
  }
  await assert.rejects(runScript({ args: { ...BASE_ARGS, baseRedGate: 'yes' } }), /args\.baseRedGate は boolean/)
})

test('結合 G2: base-red 以外の終端は、同じ書き込みで baseRedChecks を空にする（古い記録を減らす）。ゲートが無効なら書かない', async () => {
  const run = (omitGate) => runTree({ omitGate, parallel: 1, leaves: [2], monitor: (n, k) => (k === 1 ? { state: 'blocked', blockedReason: 'quality', summary: '打ち切り' } : quit) })
  const on = await run(false)
  assert.ok(on.calls.some((c) => c.opts.label === 'state:update:#2' && c.prompt.includes('"baseRedChecks":[]')), 'ゲート有効: 空の記録を書く')
  const off = await run(true)
  assert.ok(!off.calls.some((c) => c.prompt.includes('baseRedChecks')), 'ゲート無効: 触らない')
})

test('結合: monitor が大きな CI マトリクスの失敗名を 20 件を超えて申告しても、ゲートは起動する（件数は合図にすぎない）', async () => {
  const many = Array.from({ length: 40 }, (_, i) => `matrix-${i}-${'x'.repeat(120)}`)
  const { result, observed } = await runTree({ leaves: [2], parallel: 1, base: newBase({ 'audit deps': 3 }), monitor: (n, k) => (k <= 2 ? failingMonitor({ failedChecks: many }) : quit) })
  assert.ok(observed.length >= 1)
  assert.equal(entry(result, 2).strandedKind, 'base-red')
})

test('結合: 先に落ちた PR が直った後で、別の PR が同じ名前のチェックを落としても、base が合格なら止めない（名前の一致だけでは止めない）', async () => {
  const { result, fixes } = await runTree({
    parallel: 1, leaves: [2, 3], base: newBase({ 'audit deps': 1 }),
    monitor: (n, k) => (n === 2 ? (k === 1 ? failingMonitor() : ready) : k === 1 ? failingMonitor() : quit),
  })
  assert.equal(fixes[3], 1, '#3 は fix へ進む')
  assert.equal(result.baseRed, null)
})

// 21 件以上の控え（レビューの指摘: 先頭 20 件しか問い合わせなかった。codex の指摘: 1 回 40 件の上限で、3 PR × 20 件の控えの残り 20 件が解けなかった）。
// 1 PR の封筒は 20 件までなので、互いに素な名前を複数の PR に返させる。再観測は base の観測 1 回で控えの全部を判定する
const cname = (i) => `c${String(i).padStart(2, '0')}`
const range = (from, to) => Array.from({ length: to - from }, (_, i) => cname(from + i))
const manyNames = (perPr) => (n) => range((n - 2) * perPr, (n - 1) * perPr)
const sixtyHeld = (base, recheck) => runTree({
  parallel: 3, leaves: [2, 3, 4, 5], base, names: manyNames(20),
  monitor: (n, k) => (n <= 4 && k === 1 ? failingMonitor({ failedChecks: manyNames(20)(n) }) : quit),
  recheck,
})

test('結合 C1: 3 PR × 20 件 = 60 件を控え、base で全部が合格なら、drain の再観測 1 回（base の観測 1 回）で全部を解き、待っていた実装を着手する', async () => {
  // base には控えていない合格のチェックもある（payload の名前の和は控えより多くてよい）
  const base = newBase({ ...Object.fromEntries(range(0, 60).map((nm) => [nm, 3])), 'other ok': 1 })
  const { result, rechecks, logs } = await sixtyHeld(base, () => { for (const nm of range(0, 60)) base.verdicts[nm] = 1 })
  assert.deepEqual(result.baseRed.checks, range(0, 60), '3 PR の和集合で 60 件を控えた')
  assert.equal(rechecks.length, 1, 'base-red:recheck の呼び出しはちょうど 1 回')
  assert.equal(rechecks[0].allNames, true)
  assert.deepEqual(result.baseRed.released, range(0, 60), '60 件を全部解く')
  assert.equal(result.baseRed.active, false)
  assert.notEqual(entry(result, 5).status, 'not-started', '同じランで #5 を着手した')
  assert.ok(!logs.some((l) => /新規着手を控えたまま終了した/.test(l)))
  assert.ok(!logs.some((l) => /other ok/.test(l)), 'payload の名前（控えていないもの）はログに出さない')
})

test('結合 C2: 60 件の控えのうち base で合格（1）の名前だけを解く。不合格（3）・未完了（2）・base に無い（0）は控えたまま。昇順の後ろの名前も解く', async () => {
  const base = newBase(Object.fromEntries(range(0, 60).map((nm) => [nm, 3])))
  const { result, rechecks } = await sixtyHeld(base, () => {
    for (const nm of range(45, 60)) base.verdicts[nm] = 1
    for (const nm of range(10, 20)) base.verdicts[nm] = 2
    for (const nm of range(20, 30)) delete base.verdicts[nm]
  })
  assert.equal(rechecks.length, 1)
  assert.deepEqual(result.baseRed.released, range(45, 60))
  assert.equal(result.baseRed.active, true, 'c00〜c44 は控えたまま')
  assert.equal(entry(result, 5).status, 'not-started')
})

test('結合 C3: 再観測の封筒が形の検査に落ちたら（payload の名前が許可外・結論 0・取得失敗）、控えを変えず、終了時の案内に理由を出す（黙って控えたままにしない）', async () => {
  for (const [name, payload, err] of [
    ['許可外の名前', { names: ['c00', 'a`b'], verdict: [1, 1] }, false],
    ['結論 0', { names: ['c00'], verdict: [0] }, false],
    ['取得失敗', undefined, true],
  ]) {
    const base = newBase(Object.fromEntries(range(0, 60).map((nm) => [nm, 3])))
    const { result, rechecks, logs } = await sixtyHeld(base, () => {
      for (const nm of range(0, 60)) base.verdicts[nm] = 1
      base.payload = payload
      base.err = err
    })
    // 形の検査に落ちた封筒（payload）は取り直さない。取得失敗は sonnet で 1 回取り直す（observeGate）
    assert.equal(rechecks.length, err ? 2 : 1, name)
    assert.deepEqual(result.baseRed.released, [], name)
    assert.equal(result.baseRed.active, true, name)
    assert.ok(logs.some((l) => /base 側の失敗の控えの再観測を飛ばした/.test(l)), name)
    assert.ok(logs.some((l) => /新規着手を控えたまま終了した/.test(l) && /最後の再観測は base の結論を得られず〔(?:payload|fetch-error)〕解除できなかった/.test(l)), `${name}: ${JSON.stringify(logs.filter((l) => /控えたまま終了/.test(l)))}`)
  }
})
