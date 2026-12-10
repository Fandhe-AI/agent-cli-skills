// merge-guard-hook.sh の git pull deny の回帰テスト。
//
// 契約: subagent（agent_id あり）の git pull は deny、main スレッド（agent_id なし）は許可（出力なし）。
// 判定はサブコマンドの位置で行い、引用符内の本文にある語の並びは止めない。cwd は見ないので worktree 内の pull も止める。
// /bin/bash（3.2）と PATH の bash の両方で流す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts', 'merge-guard-hook.sh')
const BASHES = [...new Set(['/bin/bash', 'bash'])]

function run(bash, command, { agentId = 'agent-1' } = {}) {
  const input = { tool_name: 'Bash', tool_input: { command } }
  if (agentId) input.agent_id = agentId
  const out = execFileSync(bash, [HOOK], { input: JSON.stringify(input) }).toString()
  if (out.trim() === '') return { decision: 'allow' }
  const o = JSON.parse(out).hookSpecificOutput
  return { decision: o.permissionDecision, reason: o.permissionDecisionReason }
}

const DENY = [
  'git pull',
  'git pull --ff-only',
  'cd /main && git pull --ff-only',
  'git -C /main pull',
  'git -c pull.rebase=true pull',
  'git --git-dir=/x/.git pull',
  '/usr/bin/git pull',
  'GIT pull',
  'git -C "$(git rev-parse --show-toplevel)" pull',
  'bash -c "git pull"',
  'x=$(git pull)',
  '/usr/lib/git-core/git-pull',
  'git fetch origin main && git pull origin main',
  'git -C "/tmp/my repo" pull',
  "git -c 'a=b c' pull --ff-only",
  "bash -c 'git pull'",
  "bash -c 'cd x && git pull'",
  'sudo git pull',
  'eval git pull',
  'env X=1 git pull',
  'FOO=1 git pull',
]

const ALLOW = [
  'git fetch origin main',
  'git log --oneline origin/main..HEAD',
  'git log --grep pull',
  'git log --oneline | grep pull',
  'git commit -m "docs: pull request テンプレートを更新"',
  'git push -u origin x && gh pr create --title t --body "pull request"',
  'git -C /main log --oneline',
  'grep -n "git pull" file',
  'git commit -m "docs: git pull の注意"',
  'gh pr create --title t --body "git pull"',
  "echo 'git pull'",
  'git -C "/tmp/my repo" log --oneline',
  'grep -n git-pull file',
  'ls /usr/lib/git-core/git-pull',
  "bash -c 'echo git pull'",
  'bash -c "grep -n pull file"',
  'echo git-pull',
]

for (const bash of BASHES) {
  test(`subagent の git pull は deny（${bash}）`, () => {
    for (const cmd of DENY) {
      const r = run(bash, cmd)
      assert.equal(r.decision, 'deny', cmd)
      assert.match(r.reason, /implement-issue-tree-merge-guard: subagent からの git pull は禁止/, cmd)
    }
  })

  test(`サブコマンドの位置でない pull の語は許可（${bash}）`, () => {
    for (const cmd of ALLOW) assert.equal(run(bash, cmd).decision, 'allow', cmd)
  })

  test(`main スレッド（agent_id なし）は git pull も許可（${bash}）`, () => {
    for (const cmd of DENY) assert.equal(run(bash, cmd, { agentId: '' }).decision, 'allow', cmd)
  })
}
