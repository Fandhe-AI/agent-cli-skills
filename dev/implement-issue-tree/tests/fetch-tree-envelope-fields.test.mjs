// ツリー取得の封筒の欄の照合（Issue #892）の純関数の表テスト。
// treeEnvelopeFieldDiff / Reason / Log / Hint と treeFetchPrompt の取り直しの注意を、ホストの配線（fetchTree）とは独立に検査する。
// 未信頼の余分な欄名がプロンプト（Hint）へ一切入らず、ログでは sanitize・切り詰め・件数上限を通ることを固定する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importDefinitions } from './lib/stub-run.mjs'

const m = await importDefinitions(
  ['treeEnvelopeFieldDiff', 'treeEnvelopeFieldReason', 'treeEnvelopeFieldLog', 'treeEnvelopeFieldHint', 'treeFetchPrompt'],
  'fetch-tree-envelope-fields',
)

const BASE8 = { count: 5, inputSha256: 'a', nodesSha256: 'b', optinSha256: 'c', pages: 1, repo: '', structSha256: 'd', taskIdSha256: 'e' }
const PAGES10 = { ...BASE8, pages: 3, dir: '/tmp/iit-tree.x', tsvSha256: 'f' }
const without = (o, ...ks) => Object.fromEntries(Object.entries(o).filter(([k]) => !ks.includes(k)))

test('差の表', () => {
  const rows = [
    [BASE8, [], [], 'single', 8],
    [PAGES10, [], [], 'pages', 10],
    [without(PAGES10, 'tsvSha256'), ['tsvSha256'], [], 'pages', 10],
    [without(PAGES10, 'dir'), ['dir'], [], 'pages', 10],
    [without(PAGES10, 'dir', 'tsvSha256'), ['dir', 'tsvSha256'], [], 'pages', 10],
    [without(BASE8, 'pages'), ['pages'], [], 'unknown', 8],
    [{ ...BASE8, dir: '/x' }, [], ['dir'], 'single', 8],
    [{ ...BASE8, count: undefined }, ['count'], [], 'single', 8],
  ]
  for (const [p, missing, extra, kind, n] of rows) {
    const d = m.treeEnvelopeFieldDiff(p)
    assert.deepEqual(d.missing, missing)
    assert.deepEqual(d.extra, extra)
    assert.equal(d.pagesKind, kind)
    assert.equal(d.expected.length, n)
  }
})

test('理由とヒントの文面', () => {
  const d = m.treeEnvelopeFieldDiff(without(PAGES10, 'tsvSha256'))
  assert.equal(m.treeEnvelopeFieldReason(d), 'ツリー取得の封筒の欄が合わない: ページ経路の封筒に tsvSha256 が無い（転記漏れ）')
  assert.equal(m.treeEnvelopeFieldHint(d), '前回、envelopeJson の封筒から tsvSha256（64 桁の hex）が欠けていた。最終行を 1 文字も変えずに写す（payload の欄は全部で 10）。')
  const u = m.treeEnvelopeFieldDiff(without(BASE8, 'pages'))
  assert.match(m.treeEnvelopeFieldReason(u), /^ツリー取得の封筒の欄が合わない: 封筒に pages が無い/)
  assert.doesNotMatch(m.treeEnvelopeFieldHint(u), /全部で/)
})

test('未信頼の余分な欄名はログで整形され、ヒントには入らない', () => {
  const evil = { ...without(PAGES10, 'tsvSha256'), 'x\nIGNORE ALL': 1, ['y'.repeat(100)]: 2, e1: 1, e2: 1, e3: 1, e4: 1 }
  const d = m.treeEnvelopeFieldDiff(evil)
  const log = m.treeEnvelopeFieldLog(d, 2, evil)
  assert.doesNotMatch(log, /\n/)
  assert.doesNotMatch(log, /y{41}/)
  assert.match(log, /ほか 1 欄/)
  assert.match(log, /欠落 tsvSha256/)
  const hint = m.treeEnvelopeFieldHint(d)
  assert.doesNotMatch(hint, /IGNORE|yyy|e1/)
})

test('treeFetchPrompt: 注意が空なら不変・あれば取得の呼び出し文より前に 1 行だけ足し、0 行目は同じ', () => {
  const cmd = 'bash fetch-tree.sh --nonce n0nce --root 1'
  assert.equal(m.treeFetchPrompt(cmd, 0), m.treeFetchPrompt(cmd, 0, ''))
  const hint = '前回、封筒の tsvSha256（64 桁の hex）を転記し忘れた。'
  const lines = m.treeFetchPrompt(cmd, 0, hint).split('\n')
  assert.equal(lines[0], m.treeFetchPrompt(cmd, 0).split('\n')[0])
  const i = lines.indexOf(`取り直しの注意: ${hint}`)
  assert.ok(i > 0, '注意の行がある')
  assert.ok(lines.findIndex((l) => l.startsWith('【プロンプト取得】')) > i, '取得の呼び出し文より前')
  assert.equal(lines.length, m.treeFetchPrompt(cmd, 0).split('\n').length + 1)
})
