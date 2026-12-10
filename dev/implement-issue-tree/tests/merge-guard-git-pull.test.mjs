// merge-guard-hook.sh の git pull deny の回帰テスト。
//
// 契約: subagent（agent_id あり）の git pull は deny、main スレッド（agent_id なし）は許可（出力なし）。
// 判定は小文字へ寄せ、引用符・バックスラッシュを空白にした形と削除した形の両方へのコマンド全体の文字列照合で、
// cwd は見ない（worktree 内の pull も止める）。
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
  'bash -c "git pull"',
  "bash -c 'git-pull'",
  'sh -c /usr/lib/git-core/git-pull',
  'env git pull',
  'x=$(git pull)',
  '/usr/lib/git-core/git-pull',
  'git fetch origin main && git pull origin main',
  "bash -c 'cd x && git pull'",
  'sudo git pull',
  'eval git pull',
  'env X=1 git pull',
  'FOO=1 git pull',
  'git \\\npull',
  // 引用符・バックスラッシュ・行継続で語を割る形と、空白を含む -C / -c の値
  "g''it pull",
  'git p""ull',
  'g\\it pull',
  'git pu\\\nll',
  "g''it-pull",
  'git -C "/tmp/my repo" pull',
  "git -c 'a=b c' pull --ff-only",
  // 意図した過検知: 引数・引用符内・コミット本文に書いただけでも止める（言い換えるか本文をファイルで渡す）
  'grep -n "git pull" file',
  'env grep -n git-pull file',
  'bash -c true "git pull"',
  'git commit -m "fix: git pull を止める"',
  'gh pr create --title t --body "git pull"',
  "echo 'git pull'",
  'ls /usr/lib/git-core/git-pull',
  'git -c a=b log --grep pull',
]

const ALLOW = [
  'git fetch origin main',
  'git log --oneline origin/main..HEAD',
  'git log --grep pull',
  'git log --oneline | grep pull',
  'git commit -m "docs: pull request テンプレートを更新"',
  'git push -u origin x && gh pr create --title t --body "pull request"',
  'gh api repos/o/r/pulls/12',
  'git -C /main log --oneline',
  'git -C "/tmp/my repo" log --oneline',
  'bash -c "grep -n pull file"',
  'git -c pull.rebase=true fetch',
  'git -c pull.ff=only status',
  'git --no-pager log --oneline | grep pull',
]

for (const bash of BASHES) {
  test(`subagent の git pull は deny（${bash}）`, () => {
    for (const cmd of DENY) {
      const r = run(bash, cmd)
      assert.equal(r.decision, 'deny', cmd)
      assert.match(r.reason, /implement-issue-tree-merge-guard: subagent からの git pull は禁止/, cmd)
    }
  })

  test(`git と pull の並びが無いコマンドは許可（${bash}）`, () => {
    for (const cmd of ALLOW) assert.equal(run(bash, cmd).decision, 'allow', cmd)
  })

  test(`main スレッド（agent_id なし）は git pull も許可（${bash}）`, () => {
    for (const cmd of DENY) assert.equal(run(bash, cmd, { agentId: '' }).decision, 'allow', cmd)
  })
}
