// lock-v1-guard.test.mjs — 導入経路（init-* / update-*）の skills add フェンスは、
// skills-lock.json が version 1 のとき CLI を実行しないことを固定する回帰テスト。
//
// 固定版の add は version 1 の lock 全体を version 2 へ書き換え、実体が合わないスキルの
// computedHash を空にする。6 スキルの 8 フェンスを npx のスタブで実行して確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills')
const FILES = [
  'init-claude/SKILL.md',
  'update-claude/SKILL.md',
  'init-codex/SKILL.md',
  'init-codex/references/route-b-staging.md',
  'init-opencode/SKILL.md',
  'update-codex/SKILL.md',
  'update-codex/references/route-b-staging.md',
  'update-opencode/SKILL.md',
]

function addFence(file) {
  const fences = [...readFileSync(join(SKILLS, file), 'utf8').matchAll(/```bash\n([\s\S]*?)```/g)]
    .map((m) => m[1])
    .filter((fence) => /^\s*npx\b.*\bskills@/m.test(fence))
  assert.equal(fences.length, 1, `${file}: skills add のフェンスは 1 つ`)
  return fences[0].replace(/<target(-repo)?>/g, '.')
}

function run(file, lock) {
  const root = mkdtempSync(join(tmpdir(), 'lock-v1-guard-'))
  try {
    const bin = join(root, 'bin')
    const repo = join(root, 'repo')
    const mark = join(root, 'npx-called')
    mkdirSync(bin)
    mkdirSync(repo)
    writeFileSync(join(bin, 'npx'), `#!/usr/bin/env bash\necho called >> "${mark}"\n`)
    chmodSync(join(bin, 'npx'), 0o755)
    if (lock !== null) writeFileSync(join(repo, 'skills-lock.json'), lock)
    const r = spawnSync('bash', ['-c', addFence(file)], {
      cwd: repo,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    })
    return { called: existsSync(mark), stderr: r.stderr }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

for (const file of FILES) {
  test(`${file}: version 1 の lock では skills add を実行しない`, () => {
    const r = run(file, '{ "version": 1, "skills": {} }\n')
    assert.equal(r.called, false, r.stderr)
    assert.match(r.stderr, /version 1/)
  })

  test(`${file}: version 2 の lock と lock 無しでは skills add を実行する`, () => {
    for (const lock of ['{ "skills": {}, "version": 2 }\n', null]) {
      const r = run(file, lock)
      assert.equal(r.called, true, r.stderr)
    }
  })
}
