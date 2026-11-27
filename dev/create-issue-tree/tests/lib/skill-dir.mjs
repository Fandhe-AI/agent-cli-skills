// SKILL_DIR 基準の呼び出しフェンス（Step 5〜7）を検査するテスト共通のヘルパー。
// 規約 .claude/rules/tool-neutral-skills.md の正規形（script-dir-canonical 区間）を正本とし、
// create-issue-tree の 4 本のフェンスがそれと逐語で一致すること・作業ディレクトリの囮を実行しないことを
// 各テストが確かめる。呼び出し元: create-phase-issues / step6-root-body / human-blockers / skill-dir-fence の各テスト。
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const RULE = new URL('../../../../.claude/rules/tool-neutral-skills.md', import.meta.url)

// 正規形のうち、スクリプトの起動行（最終行）を除いた部分を create-issue-tree 用に直して返す。
export function canonicalBlock(scriptName) {
  const m = readFileSync(RULE, 'utf8').match(/<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)```\n<!-- script-dir-canonical:end -->/)
  if (!m) throw new Error('正規形の区間が見つからない')
  const lines = m[1].split('\n')
  if (!lines[lines.length - 2].startsWith('bash "${SCRIPT}"')) throw new Error('正規形の最終行が想定と違う')
  return `${lines.slice(0, -2).join('\n')}\n`
    .replace("SKILL_NAME='update-docs'", "SKILL_NAME='create-issue-tree'")
    .replace('select-target.sh', scriptName)
}

// <base>/create-issue-tree/{SKILL.md, scripts/<name>} を作り、スキルディレクトリの絶対パスを返す。
export function makeSkillDir(base, scripts, { skillMd = true } = {}) {
  const dir = join(base, 'create-issue-tree')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  if (skillMd) writeFileSync(join(dir, 'SKILL.md'), '---\nname: create-issue-tree\n---\n')
  for (const [name, content] of Object.entries(scripts)) writeFileSync(join(dir, 'scripts', name), content)
  return dir
}

// フェンスの SKILL_DIR プレースホルダを値で置き換える（単一引用符・値に単一引用符は入れない）。
export function fillSkillDir(src, dir, { pageOffset = '0' } = {}) {
  if (dir.includes("'")) throw new Error('SKILL_DIR に単一引用符は入れられない')
  const re = /^SKILL_DIR='<[^'\n]*>'$/m
  if (!re.test(src)) throw new Error('SKILL_DIR のプレースホルダが無い')
  const filled = src.replace(re, () => `SKILL_DIR='${dir}'`)
  // Step 7・Step 9 のフェンスにある PAGE_OFFSET のプレースホルダ（pageOffset が null なら置き換えない＝置き忘れの再現）
  return pageOffset === null ? filled : filled.replace(/^PAGE_OFFSET='<[^'\n]*>'$/m, () => `PAGE_OFFSET='${pageOffset}'`)
}

// cwd の 3 レイアウトに、SKILL.md 付きで「実行されたら印を書く」囮を置く。印のパスの一覧を返す。
export function plantDecoys(cwd, scriptName) {
  const marks = []
  for (const l of ['skills', '.agents/skills', '.claude/skills']) {
    const mark = join(cwd, `decoy-ran-${l.replace(/[^a-z]/g, '_')}`)
    makeSkillDir(join(cwd, l), { [scriptName]: `#!/usr/bin/env bash\necho decoy > '${mark}'\necho "ARGS decoy"\nexit 0\n` })
    marks.push(mark)
  }
  return marks
}
