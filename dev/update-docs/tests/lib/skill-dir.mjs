// skill-dir.mjs — SKILL.md の SKILL_DIR 方式（規約 .claude/rules/tool-neutral-skills.md の「同梱スクリプト」）を
// 検査するテスト用ヘルパー。update-docs の skill-fences.test.mjs・tree-dest.test.mjs が呼び出し元。
// 役割: 正規形の取り出し・SKILL_DIR の埋め込み・信頼済みスキルディレクトリと囮の用意。
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..', '..')
const REAL_SKILL = join(REPO, 'skills', 'update-docs')

// フェンスが受け付けるパス（単一引用符・改行・山括弧を含まない）の一時ディレクトリの親を返す。
// OS の一時ディレクトリがそれを満たさないとき（TMPDIR に特殊文字がある等）は /tmp に倒す。
export function safeTmpBase() {
  const t = tmpdir()
  return /^\/[^'\n<>]*$/.test(t) ? t : '/tmp'
}

// 規約の正規形のうち、SCRIPT= の行までを返す。存在確認と起動行は、規約側の変更（読めることの確認の追加等）に
// 左右されないよう照合の範囲に含めない。
export function canonicalPrefix(scriptName) {
  const rule = readFileSync(join(REPO, '.claude', 'rules', 'tool-neutral-skills.md'), 'utf8')
  const m = rule.match(/<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)\n```\n<!-- script-dir-canonical:end -->/)
  if (!m) throw new Error('正規形の区間が無い')
  const body = m[1].replaceAll('select-target.sh', scriptName)
  const idx = body.indexOf('SCRIPT=')
  const end = body.indexOf('\n', idx)
  return body.slice(0, end + 1)
}

// フェンスの SKILL_DIR 代入を 1 か所だけ置き換える。値に単一引用符を含むものは埋め込めない。
export function fillSkillDir(fence, dir) {
  if (dir.includes("'")) throw new Error('単一引用符は埋め込めない')
  const re = /^SKILL_DIR='<[^'\n]*>'$/m
  if (!re.test(fence)) throw new Error('SKILL_DIR のプレースホルダが無い')
  return fence.replace(re, () => `SKILL_DIR='${dir}'`)
}

// <base>/<name>/ に SKILL.md（スタブ）と scripts/ を作る。scripts は実物をコピーする。
export function makeSkillDir(base, { name = 'update-docs', skillMd = true, scripts = ['select-target.sh', 'agents-section.sh', 'tree-dest.sh'] } = {}) {
  const dir = join(base, name)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  if (skillMd) writeFileSync(join(dir, 'SKILL.md'), '---\nname: update-docs\n---\n')
  for (const s of scripts) cpSync(join(REAL_SKILL, 'scripts', s), join(dir, 'scripts', s))
  return dir
}

// 作業ディレクトリの 3 レイアウトに囮を置く。実行されると印のファイルを作る。印のパスの一覧を返す。
export function plantDecoys(cwd, markDir) {
  const marks = []
  for (const layout of ['skills', '.agents/skills', '.claude/skills']) {
    const dir = join(cwd, layout, 'update-docs')
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: update-docs\n---\n')
    for (const s of ['select-target.sh', 'agents-section.sh', 'tree-dest.sh']) {
      const mark = join(markDir, `mark-${layout.replaceAll('/', '_')}-${s}`)
      writeFileSync(join(dir, 'scripts', s), `#!/usr/bin/env bash\necho decoy > '${mark.replaceAll("'", "'\\''")}'\nexit 0\n`)
      chmodSync(join(dir, 'scripts', s), 0o755)
      marks.push(mark)
    }
  }
  return marks
}
