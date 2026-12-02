// skill-dir.mjs — SKILL_DIR 方式（規約 .claude/rules/tool-neutral-skills.md の「同梱スクリプト」）を検査するテスト用ヘルパー。
// 役割: 正規形の取り出し・フェンスのプレースホルダの置換・信頼済みスキルディレクトリと囮の用意。
// update-docs の dev/update-docs/tests/lib/skill-dir.mjs と同じ考え方。スキルは個別に配布されるため import せず複製する。
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO, SKILL } from './harness.mjs'

const SCRIPT_FILES = ['comment-scan.awk', 'trim-lib.sh', 'trim-scan.sh', 'trim-verify.sh']

// 規約の正規形（マーカー区間）を、スキル名とスクリプト名を直して返す。起動行（最終行）は含めない。
export function canonicalFence(scriptName) {
  const rule = readFileSync(join(REPO, '.claude', 'rules', 'tool-neutral-skills.md'), 'utf8')
  const m = rule.match(/<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)\n```\n<!-- script-dir-canonical:end -->/)
  if (!m) throw new Error('正規形の区間が無い')
  const lines = m[1].replaceAll("SKILL_NAME='update-docs'", "SKILL_NAME='comment-code'").replaceAll('select-target.sh', scriptName).split('\n')
  return lines.slice(0, -1).join('\n') + '\n'
}

export function fillSkillDir(fence, dir) {
  if (dir.includes("'")) throw new Error('単一引用符は埋め込めない')
  const re = /^SKILL_DIR='<[^'\n]*>'$/m
  if (!re.test(fence)) throw new Error('SKILL_DIR のプレースホルダが無い')
  return fence.replace(re, () => `SKILL_DIR='${dir}'`)
}

export function fillTarget(fence, target, base) {
  let out = fence.replace(/^TARGET='<[^'\n]*>'$/m, () => `TARGET='${target}'`)
  if (base !== undefined) out = out.replace(/^BASE='[^'\n]*'$/m, () => `BASE='${base}'`)
  return out
}

// <base>/<name>/ に SKILL.md（スタブ）と scripts/ を作る。scripts は実物をコピーする。
export function makeSkillDir(base, { name = 'comment-code', skillMd = true, scripts = SCRIPT_FILES } = {}) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  if (skillMd) writeFileSync(join(dir, 'SKILL.md'), '---\nname: comment-code\n---\n')
  for (const s of scripts) cpSync(join(SKILL, 'scripts', s), join(dir, 'scripts', s))
  return dir
}

// 作業ディレクトリの 3 レイアウトに囮を置く。実行されると印のファイルを作る。印のパスの一覧を返す。
export function plantDecoys(cwd, markDir) {
  const marks = []
  for (const layout of ['skills', '.agents/skills', '.claude/skills']) {
    const dir = join(cwd, layout, 'comment-code')
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: comment-code\n---\n')
    for (const s of ['trim-scan.sh', 'trim-verify.sh']) {
      const mark = join(markDir, `mark-${layout.replaceAll('/', '_')}-${s}`)
      writeFileSync(join(dir, 'scripts', s), `#!/usr/bin/env bash\necho decoy > '${mark.replaceAll("'", "'\\''")}'\nexit 0\n`)
      chmodSync(join(dir, 'scripts', s), 0o755)
      marks.push(mark)
    }
  }
  return marks
}
