// プロンプトのファイル取得（Issue #1187）の Codex 版ランナーでの結合テスト。
// 生成物（dist）が出す implement の取得コマンドを、偽 codex が hook を通して実際に実行し、
// 出力がファイルのバイト列に一致し、返却の promptToken が生成物に埋め込まれた期待値と一致することを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { createAdapter } from '../../../skills/implement-issue-tree/runner/adapters/codex.mjs'
import { BASE_ARGS, runScript } from './lib/stub-run.mjs'
import { PROMPTS_DIR, promptFileToken } from './lib/prompt-expand.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FAKE = join(HERE, 'lib', 'fake-codex.mjs')
const SKILL_DIR = join(HERE, '..', '..', '..', 'skills', 'implement-issue-tree')
const cmdRe = (name) => new RegExp(`^bash '[^'\\n]+/scripts/run-verified\\.sh' --prompt [0-9a-f]{64} ${name}$`, 'm')

function setup(turns, label = 'impl:#2') {
  const root = trackTmp(realpathSync(mkdtempSync(join(tmpdir(), 'iit-prompt-fetch-'))))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec node ${JSON.stringify(FAKE)} "$@"\n`)
  chmodSync(join(bin, 'codex'), 0o755)
  const scenario = join(root, 'scenario.json')
  writeFileSync(scenario, JSON.stringify({ turns }))
  const mainRoot = join(root, 'main')
  mkdirSync(join(mainRoot, '.git', 'worktrees'), { recursive: true })
  const home = join(root, 'home')
  mkdirSync(home)
  const runDir = join(root, 'run')
  mkdirSync(runDir)
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_CODEX_SCENARIO: scenario, FAKE_CODEX_LOG: join(root, 'fake.log') }
  const adapter = createAdapter({ skillDir: SKILL_DIR, mainRoot, runDir, toolConfig: {}, guard: {}, env })
  const req = {
    prompt: 'P', schema: { type: 'object', properties: { promptToken: { type: 'string' } }, required: ['promptToken'] }, model: 'gpt-6.1-sol', effort: 'medium',
    cwd: mainRoot, label, allowMerge: false, timeoutMs: 20000, resume: null, logDir: join(runDir, 'agents', 'a1'),
  }
  return { adapter, req, runDir }
}

// 生成物が実際に出す implement の取得コマンド（skillDir は実リポジトリのスキル）
async function promptCommand(label, name, override) {
  const { calls } = await runScript({ args: { ...BASE_ARGS, skillDir: SKILL_DIR }, target: 'dist', override })
  const raw = calls.find((c) => c.opts.label === label).rawPrompt
  const m = cmdRe(name).exec(raw)
  assert.ok(m, '取得コマンドの行が無い')
  return m[0]
}
const implementCommand = () => promptCommand('impl:#2', 'implement')

test('偽 codex: 取得コマンドは hook に拒否されず exit 0 で、出力はファイルのバイト列。読了トークンが返却に載る', async () => {
  const cmd = await implementCommand()
  const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [cmd], run: true, message: '{"promptToken":"{{lastToken}}"}' }])
  const r = await t.adapter.run(t.req)
  const events = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.type === 'item.completed' && e.item.type === 'command_execution').map((e) => e.item)
  assert.equal(events.length, 1)
  assert.equal(events[0].status, 'completed', 'hook が取得コマンドを拒否した')
  assert.equal(events[0].exit_code, 0)
  assert.equal(events[0].aggregated_output, readFileSync(join(PROMPTS_DIR, 'implement.md'), 'utf8'))
  assert.equal(JSON.parse(r.text).promptToken, promptFileToken('implement'))
})

test('偽 codex: sha を 1 文字変えた取得コマンドは exit 3 で出力が空。返却に読了トークンが載らない', async () => {
  const cmd = await implementCommand()
  const sha = /--prompt ([0-9a-f]{64})/.exec(cmd)[1]
  const bad = cmd.replace(sha, `${sha[0] === '0' ? '1' : '0'}${sha.slice(1)}`)
  const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [bad], run: true, message: '{"promptToken":"{{lastToken}}"}' }])
  const r = await t.adapter.run(t.req)
  const item = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .find((e) => e.type === 'item.completed' && e.item.type === 'command_execution').item
  assert.equal(item.exit_code, 3)
  assert.equal(item.aggregated_output, '')
  assert.notEqual(JSON.parse(r.text).promptToken, promptFileToken('implement'))
})

test('偽 codex: monitor（merge:#2）の取得コマンドも hook に拒否されず exit 0 で、出力はファイルのバイト列。読了トークンが返却に載る（Issue #1188）', async () => {
  const cmd = await promptCommand('merge:#2', 'monitor')
  const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [cmd], run: true, message: '{"promptToken":"{{lastToken}}"}' }], 'merge:#2')
  const r = await t.adapter.run(t.req)
  const item = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .find((e) => e.type === 'item.completed' && e.item.type === 'command_execution').item
  assert.equal(item.status, 'completed', 'hook が取得コマンドを拒否した')
  assert.equal(item.exit_code, 0)
  assert.equal(item.aggregated_output, readFileSync(join(PROMPTS_DIR, 'monitor.md'), 'utf8'))
  assert.equal(JSON.parse(r.text).promptToken, promptFileToken('monitor'))
})

test('偽 codex: fix（fix:#2）の取得コマンドも hook に拒否されず exit 0 で、出力はファイルのバイト列。読了トークンが返却に載る（Issue #1189）', async () => {
  let n = 0
  const cmd = await promptCommand('fix:#2', 'fix', (label) => (label === 'merge:#2' ? (n++ === 0 ? { state: 'needs-fix', summary: 'CI 失敗' } : { state: 'ready', summary: 'ok', headSha: 'a'.repeat(40) }) : undefined))
  const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [cmd], run: true, message: '{"promptToken":"{{lastToken}}"}' }], 'fix:#2')
  const r = await t.adapter.run(t.req)
  const item = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .find((e) => e.type === 'item.completed' && e.item.type === 'command_execution').item
  assert.equal(item.status, 'completed', 'hook が取得コマンドを拒否した')
  assert.equal(item.exit_code, 0)
  assert.equal(item.aggregated_output, readFileSync(join(PROMPTS_DIR, 'fix.md'), 'utf8'))
  assert.equal(JSON.parse(r.text).promptToken, promptFileToken('fix'))
})

for (const name of ['review', 'pr-create']) {
  test(`偽 codex: ${name}（${name}:#2）の取得コマンドも hook に拒否されず exit 0 で、出力はファイルのバイト列。読了トークンが返却に載る（Issue #1190）`, async () => {
    const cmd = await promptCommand(`${name}:#2`, name)
    const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [cmd], run: true, message: '{"promptToken":"{{lastToken}}"}' }], `${name}:#2`)
    const r = await t.adapter.run(t.req)
    const item = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      .find((e) => e.type === 'item.completed' && e.item.type === 'command_execution').item
    assert.equal(item.status, 'completed', 'hook が取得コマンドを拒否した')
    assert.equal(item.exit_code, 0)
    assert.equal(item.aggregated_output, readFileSync(join(PROMPTS_DIR, `${name}.md`), 'utf8'))
    assert.equal(JSON.parse(r.text).promptToken, promptFileToken(name))
  })
}

for (const [label, name] of [['plan:#2', 'plan'], ['plan:issue-tree', 'tree-fetch'], ['plan:declared-deps-1', 'declared-deps']]) {
  test(`偽 codex: ${name}（${label}）の取得コマンドも hook に拒否されず exit 0 で、出力はファイルのバイト列。読了トークンが返却に載る（Issue #1191）`, async () => {
    const cmd = await promptCommand(label, name)
    const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [cmd], run: true, message: '{"promptToken":"{{lastToken}}"}' }], label)
    const r = await t.adapter.run(t.req)
    const item = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      .find((e) => e.type === 'item.completed' && e.item.type === 'command_execution').item
    assert.equal(item.status, 'completed', 'hook が取得コマンドを拒否した')
    assert.equal(item.exit_code, 0)
    assert.equal(item.aggregated_output, readFileSync(join(PROMPTS_DIR, `${name}.md`), 'utf8'))
    assert.equal(JSON.parse(r.text).promptToken, promptFileToken(name))
  })
}

test('偽 codex: 欠落時の再取得コマンド（| tail -n 1）も hook に拒否されず exit 0 で、出力はトークン行 1 行（Issue #1217）', async () => {
  const { calls } = await runScript({
    args: { ...BASE_ARGS, skillDir: SKILL_DIR },
    target: 'dist',
    override: (label) => (label === 'impl:#2' ? { branch: 'feat/2-x', summary: 's', worktreePath: '/repo/wt/2', promptToken: undefined } : undefined),
  })
  const raw = calls.find((c) => c.opts.label === 'token-recheck:implement:#2').rawPrompt
  const cmd = /^bash '[^'\n]+\/scripts\/run-verified\.sh' --prompt [0-9a-f]{64} implement \| tail -n 1$/m.exec(raw)?.[0]
  assert.ok(cmd, '再取得コマンドの行が無い')
  const t = setup([{ threadId: '11111111-1111-4111-8111-111111111111', toolCalls: [cmd], run: true, message: '{"promptToken":"{{lastToken}}"}' }], 'token-recheck:implement:#2')
  const r = await t.adapter.run(t.req)
  const item = readFileSync(join(t.runDir, 'agents', 'a1', 'events-t1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .find((e) => e.type === 'item.completed' && e.item.type === 'command_execution').item
  assert.equal(item.status, 'completed', 'hook が再取得コマンドを拒否した')
  assert.equal(item.exit_code, 0)
  assert.equal(item.aggregated_output, `読了トークン（promptToken に返す値）: ${promptFileToken('implement')}\n`)
  assert.equal(JSON.parse(r.text).promptToken, promptFileToken('implement'))
})
