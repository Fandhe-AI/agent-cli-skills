// references/skill-details.md（索引）と、そこから分けた skill-details-<主題>.md 群の列挙・合算読み。
// SKILL.md から逐語で移した本文は主題別の複数ファイルにあるため、走査するテストは合算を対象にする。
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// 索引 skill-details.md と skill-details-*.md を、references からの相対パス（'references/…'）で返す。
export function skillDetailsRelPaths(skillDir) {
  const names = readdirSync(join(skillDir, 'references'))
    .filter((n) => n === 'skill-details.md' || /^skill-details-.+\.md$/.test(n))
    .sort()
  if (!names.includes('skill-details.md') || names.length < 2) {
    throw new Error(`skill-details の索引または分割ファイルが見つからない: ${names.join(', ')}`)
  }
  return names.map((n) => `references/${n}`)
}

export function readSkillDetails(skillDir) {
  return skillDetailsRelPaths(skillDir)
    .map((p) => readFileSync(join(skillDir, ...p.split('/')), 'utf8'))
    .join('\n')
}
