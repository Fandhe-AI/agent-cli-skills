// skill-dir.mjs — update-issue-tree の同梱スクリプト解決（SKILL_DIR 基準・#948）のテスト共通ヘルパー。
//
// SKILL.md の Step 3・4・8・9 のフェンスは、読み込んだ SKILL.md のディレクトリ（SKILL_DIR）の
// scripts/ だけを実行する。呼び出し元は各テストで、フェンスの単一引用符プレースホルダを
// 作業ディレクトリの外の絶対パスで埋めて実行し、作業ディレクトリ側の同名ファイルが
// 実行されないことを副作用（印のファイル）で確かめる。
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = join(HERE, '..', '..', '..', '..')
export const SKILL_MD = join(REPO_ROOT, 'skills', 'update-issue-tree', 'SKILL.md')
export const SCRIPTS_SRC = join(REPO_ROOT, 'skills', 'update-issue-tree', 'scripts')
const RULE_MD = join(REPO_ROOT, '.claude', 'rules', 'tool-neutral-skills.md')

// 規約の正規形から、最終行（bash "${SCRIPT}" ...）を除いた部分を、このスキル向けに直して返す。
// 規約側の正規形が変わればフェンスとの逐語一致が崩れるため、ここで検知できる。
export function canonicalBlock(scriptName) {
  const rule = readFileSync(RULE_MD, 'utf8')
  const m = /<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)```\n<!-- script-dir-canonical:end -->/.exec(rule)
  if (!m) throw new Error('規約の正規形の区間が見つからない')
  const lines = m[1].replace(/\n$/, '').split('\n')
  if (!lines[lines.length - 1].startsWith('bash "${SCRIPT}"')) {
    throw new Error('正規形の最終行が bash "${SCRIPT}" で始まらない')
  }
  return `${lines.slice(0, -1).join('\n')}\n`
    .replace("SKILL_NAME='update-docs'", "SKILL_NAME='update-issue-tree'")
    .replace('select-target.sh', scriptName)
}

// <base>/update-issue-tree/{SKILL.md, scripts/*} を作り、スキルディレクトリの絶対パスを返す。
// scripts は { 名前: 内容 } か { 名前: { copyFrom: 絶対パス } }。
export function makeSkillDir(base, scripts = {}, { skillMd = true, name = 'update-issue-tree' } = {}) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  if (skillMd) writeFileSync(join(dir, 'SKILL.md'), '# stub\n')
  for (const [n, body] of Object.entries(scripts)) {
    const dest = join(dir, 'scripts', n)
    if (typeof body === 'object' && body.copyFrom) copyFileSync(body.copyFrom, dest)
    else writeFileSync(dest, body)
  }
  return dir
}

const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`
// フェンスの SKILL_DIR='<…>' を 1 か所だけ実際の値で置き換える。
export function fillSkillDir(src, dir, { pageOffset = '0' } = {}) {
  if (dir.includes("'")) throw new Error('SKILL_DIR に単一引用符は入れられない')
  const re = /^SKILL_DIR='[^'\n]*'$/m
  if (!re.test(src)) throw new Error('SKILL_DIR のプレースホルダが無い')
  const filled = src.replace(re, () => `SKILL_DIR='${dir}'`)
  // Step 7・Step 9 のフェンスにある PAGE_OFFSET のプレースホルダ（pageOffset が null なら置き換えない＝置き忘れの再現）
  return pageOffset === null ? filled : filled.replace(/^PAGE_OFFSET='<[^'\n]*>'$/m, () => `PAGE_OFFSET='${pageOffset}'`)
}

// 作業ディレクトリの 3 レイアウトへ、実行されたら印を書く同名の囮を置く。印の一覧を返す。
export function plantDecoys(cwd, scriptNames) {
  const marks = []
  for (const base of ['skills', '.agents/skills', '.claude/skills']) {
    const dir = join(cwd, base, 'update-issue-tree')
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), '# decoy\n')
    for (const n of scriptNames) {
      const mark = join(cwd, `DECOY-RAN-${base.replace(/\W/g, '_')}-${n}`)
      marks.push(mark)
      writeFileSync(join(dir, 'scripts', n), `#!/usr/bin/env bash\n: > ${shq(mark)}\nexit 0\n`)
    }
  }
  return marks
}
