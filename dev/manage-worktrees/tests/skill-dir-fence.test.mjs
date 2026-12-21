// SKILL.md の SKILL_DIR フェンスが正規形と逐語で一致し、作業ディレクトリの囮を実行しないことを確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { canonicalBlock, makeSkillDir, fillSkillDir, plantDecoys } from './lib/skill-dir.mjs'
import { BASHES } from './lib/sandbox.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL_MD = resolve(HERE, '../../../skills/manage-worktrees/SKILL.md')
const SCRIPT_NAME = 'worktree.sh'
const AUDIT_NAME = 'audit.sh'

function fences() {
  const md = readFileSync(SKILL_MD, 'utf8')
  return [...md.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((f) => f.includes("SKILL_NAME='manage-worktrees'"))
}

const scriptOf = (f) => f.match(/^SCRIPT="\$\{SKILL_DIR\}\/scripts\/([\w.-]+)"$/m)?.[1]
const auditFence = () => fences().find((f) => scriptOf(f) === AUDIT_NAME)

test('フェンスが 4 本（create・list・remove・audit）あり、スクリプトごとの正規形と逐語で一致して起動行で終わる', () => {
  const fs = fences()
  assert.equal(fs.length, 4)
  for (const f of fs) {
    const name = scriptOf(f)
    assert.ok([SCRIPT_NAME, AUDIT_NAME].includes(name), `未知のスクリプト: ${name}`)
    assert.ok(f.startsWith(canonicalBlock(name)), '正規形の前半と逐語で一致しない')
    const last = f.trimEnd().split('\n').pop()
    assert.match(last, name === AUDIT_NAME ? /^bash "\$\{SCRIPT\}"$/ : /^bash "\$\{SCRIPT\}" (create|list|remove)/)
  }
})

for (const bash of BASHES) {
  test(`list フェンスは SKILL_DIR のスクリプトを実行し、cwd の囮は実行しない (${bash})`, () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'wt-fence-')))
    try {
      const cwd = join(work, 'cwd')
      mkdirSync(cwd)
      const marks = plantDecoys(cwd, SCRIPT_NAME)
      const dir = makeSkillDir(join(work, 'user'), { [SCRIPT_NAME]: '#!/usr/bin/env bash\necho "REAL $*"\n' })
      const list = fences().find((f) => f.trimEnd().endsWith('list'))
      const file = join(work, 'fence.sh')
      writeFileSync(file, fillSkillDir(list, dir))
      const r = spawnSync(bash, [file], { cwd, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /REAL list/)
      for (const m of marks) assert.ok(!existsSync(m), `囮が実行された: ${m}`)
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`不備な SKILL_DIR ではスクリプトを起動せず exit 1 (${bash})`, () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'wt-fence-')))
    try {
      const list = fences().find((f) => f.trimEnd().endsWith('list'))
      const dir = makeSkillDir(join(work, 'user'), { [SCRIPT_NAME]: 'echo REAL\n' })
      for (const bad of ['relative/manage-worktrees', `${dir}/../manage-worktrees`, join(work, 'other', 'manage-worktrees'), '<placeholder>']) {
        const file = join(work, 'fence.sh')
        writeFileSync(file, list.replace(/^SKILL_DIR='<[^'\n]*>'$/m, () => `SKILL_DIR='${bad}'`))
        const r = spawnSync(bash, [file], { cwd: work, encoding: 'utf8' })
        assert.equal(r.status, 1, bad)
        assert.ok(!r.stdout.includes('REAL'))
      }
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`audit フェンスは SKILL_DIR のスクリプトを実行し、cwd の囮は実行しない (${bash})`, () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'wt-fence-')))
    try {
      const cwd = join(work, 'cwd')
      mkdirSync(cwd)
      const marks = plantDecoys(cwd, AUDIT_NAME)
      const dir = makeSkillDir(join(work, 'user'), { [AUDIT_NAME]: '#!/usr/bin/env bash\necho "REAL $*"\n' })
      const file = join(work, 'fence.sh')
      writeFileSync(file, fillSkillDir(auditFence(), dir))
      const r = spawnSync(bash, [file], { cwd, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /REAL/)
      for (const m of marks) assert.ok(!existsSync(m), `囮が実行された: ${m}`)
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`audit フェンスも不備な SKILL_DIR では起動せず exit 1 (${bash})`, () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'wt-fence-')))
    try {
      const dir = makeSkillDir(join(work, 'user'), { [AUDIT_NAME]: 'echo REAL\n' })
      for (const bad of ['relative/manage-worktrees', `${dir}/../manage-worktrees`, join(work, 'other', 'manage-worktrees'), '<placeholder>']) {
        const file = join(work, 'fence.sh')
        writeFileSync(file, auditFence().replace(/^SKILL_DIR='<[^'\n]*>'$/m, () => `SKILL_DIR='${bad}'`))
        const r = spawnSync(bash, [file], { cwd: work, encoding: 'utf8' })
        assert.equal(r.status, 1, bad)
        assert.ok(!r.stdout.includes('REAL'))
      }
    } finally { rmSync(work, { recursive: true, force: true }) }
  })
}
