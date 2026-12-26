// SKILL_DIR 基準フェンスの検査ヘルパー。正本は .claude/rules/tool-neutral-skills.md の正規形。
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const RULE = new URL('../../../../.claude/rules/tool-neutral-skills.md', import.meta.url)
const NAME = 'decide-before-ask'

const PATH_BASH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// 実体で重複を除いた bash の一覧（/bin/bash と PATH の bash の両方を回す）
export const BASHES = (() => {
  const seen = new Map()
  for (const p of ['/bin/bash', PATH_BASH]) {
    if (p && existsSync(p) && !seen.has(realpathSync(p))) seen.set(realpathSync(p), p)
  }
  return seen.size ? [...seen.values()] : ['bash']
})()

// 正規形のうち起動行（最終行）を除いた部分を decide-before-ask 用に直して返す。
export function canonicalBlock(scriptName) {
  const m = readFileSync(RULE, 'utf8').match(/<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)```\n<!-- script-dir-canonical:end -->/)
  if (!m) throw new Error('正規形の区間が見つからない')
  const lines = m[1].split('\n')
  if (!lines[lines.length - 2].startsWith('bash "${SCRIPT}"')) throw new Error('正規形の最終行が想定と違う')
  return `${lines.slice(0, -2).join('\n')}\n`
    .replace("SKILL_NAME='update-docs'", `SKILL_NAME='${NAME}'`)
    .replace('select-target.sh', scriptName)
}

// <base>/decide-before-ask/{SKILL.md, scripts/<name>} を作り、スキルディレクトリの絶対パスを返す。
export function makeSkillDir(base, scripts) {
  const dir = join(base, NAME)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${NAME}\n---\n`)
  for (const [name, content] of Object.entries(scripts)) writeFileSync(join(dir, 'scripts', name), content)
  return dir
}

// フェンスの `変数='<...>'` のプレースホルダを値で置き換える（値に単一引用符は入れない）。
export function fill(src, variable, value) {
  if (value.includes("'")) throw new Error(`${variable} に単一引用符は入れられない`)
  const re = new RegExp(`^${variable}='<[^'\\n]*>'$`, 'm')
  if (!re.test(src)) throw new Error(`${variable} のプレースホルダが無い`)
  return src.replace(re, () => `${variable}='${value}'`)
}

// cwd の 3 レイアウトに、実行されたら印を書く囮を置く。印のパスの一覧を返す。
export function plantDecoys(cwd, scriptName) {
  const decoy = "import { writeFileSync } from 'node:fs'\nwriteFileSync(new URL('./ran', import.meta.url), 'x')\n"
  return ['skills', '.agents/skills', '.claude/skills'].map((l) =>
    join(makeSkillDir(join(cwd, l), { [scriptName]: decoy }), 'scripts', 'ran'))
}
