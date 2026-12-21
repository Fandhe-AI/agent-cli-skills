// SKILL_DIR 基準フェンスの検査ヘルパー。正本は .claude/rules/tool-neutral-skills.md の正規形。
import { mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const RULE = new URL('../../../../.claude/rules/tool-neutral-skills.md', import.meta.url)

// 正規形のうち起動行（最終行）を除いた部分を manage-worktrees 用に直して返す。
export function canonicalBlock(scriptName) {
  const m = readFileSync(RULE, 'utf8').match(/<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)```\n<!-- script-dir-canonical:end -->/)
  if (!m) throw new Error('正規形の区間が見つからない')
  const lines = m[1].split('\n')
  if (!lines[lines.length - 2].startsWith('bash "${SCRIPT}"')) throw new Error('正規形の最終行が想定と違う')
  return `${lines.slice(0, -2).join('\n')}\n`
    .replace("SKILL_NAME='update-docs'", "SKILL_NAME='manage-worktrees'")
    .replace('select-target.sh', scriptName)
}

// <base>/manage-worktrees/{SKILL.md, scripts/<name>} を作り、スキルディレクトリの絶対パスを返す。
// スクリプトに実行ビットは付けない（bash "${SCRIPT}" 起動で動くことを確かめるため）。
export function makeSkillDir(base, scripts, { skillMd = true } = {}) {
  const dir = join(base, 'manage-worktrees')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  if (skillMd) writeFileSync(join(dir, 'SKILL.md'), '---\nname: manage-worktrees\n---\n')
  for (const [name, content] of Object.entries(scripts)) {
    writeFileSync(join(dir, 'scripts', name), content)
    chmodSync(join(dir, 'scripts', name), 0o644)
  }
  return dir
}

// フェンスの SKILL_DIR プレースホルダを値で置き換える（値に単一引用符は入れない）。
export function fillSkillDir(src, dir) {
  if (dir.includes("'")) throw new Error('SKILL_DIR に単一引用符は入れられない')
  const re = /^SKILL_DIR='<[^'\n]*>'$/m
  if (!re.test(src)) throw new Error('SKILL_DIR のプレースホルダが無い')
  return src.replace(re, () => `SKILL_DIR='${dir}'`)
}

// cwd の 3 レイアウトに、実行されたら印を書く囮を置く。印のパスの一覧を返す。
export function plantDecoys(cwd, scriptName) {
  const marks = []
  for (const l of ['skills', '.agents/skills', '.claude/skills']) {
    const dir = makeSkillDir(join(cwd, l), { [scriptName]: '#!/usr/bin/env bash\necho decoy > "${0%/*}/ran"\nexit 0\n' })
    marks.push(join(dir, 'scripts', 'ran'))
  }
  return marks
}
