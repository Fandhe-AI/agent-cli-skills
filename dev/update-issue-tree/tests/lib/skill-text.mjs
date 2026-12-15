// skill-text.mjs — update-issue-tree の SKILL.md を「参照先を展開した 1 つの文書」として返すテスト共通ヘルパー。
//
// SKILL.md は手順の骨格・安全上の契約・スクリプトを起動するフェンスだけを持ち、長い表・判定の細則・
// コード例は references/ へ逐語で移してある。SKILL.md の `> 詳細: このスキルの references/<名>.md` の行を、
// その行の位置へ参照先の本文（先頭の H1 を除き、見出しを 2 段下げたもの）で置き換えると、
// 移す前と同じ節の並びの文書になる。散文の契約・フェンスの抽出・節の切り出し（step(md, n)）は
// この展開後の文書に対して行い、移したことで検査が外れないようにする。
//
// 守ること（どれかが崩れたら throw する）:
//   - ポインタ行が指す参照先が存在する
//   - 同じ参照先を 2 回指さない
//   - references/ にあるファイルはすべてポインタ行から指されている（孤立した参照先を検査の外に置かない）
//   - 参照先は 30,000 バイト以内
// 見出しは `##` → `####` と 2 段下げる（Step の節は `##`・`###` の見出しで切られるため、
// 展開した本文の見出しで節が途中で切れないようにする）。コードフェンスの中は触らない。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SKILL_DIR = join(HERE, '..', '..', '..', '..', 'skills', 'update-issue-tree')
export const SKILL_MD_PATH = join(SKILL_DIR, 'SKILL.md')
export const REFS_DIR = join(SKILL_DIR, 'references')
export const MAX_REF_BYTES = 30000

const POINTER = /^> 詳細: このスキルの references\/([a-z0-9][a-z0-9-]*\.md)(?:[ （。]|$)/

function demote(lines) {
  let inFence = false
  return lines.map((l) => {
    if (/^\s*```/.test(l)) { inFence = !inFence; return l }
    if (!inFence && /^#{2,} /.test(l)) return `##${l}`
    return l
  })
}

export function skillText({ path = SKILL_MD_PATH, refsDir = REFS_DIR } = {}) {
  const raw = readFileSync(path, 'utf8')
  const used = new Set()
  const out = []
  for (const line of raw.split('\n')) {
    const m = POINTER.exec(line)
    out.push(line)
    if (!m) continue
    const name = m[1]
    if (used.has(name)) throw new Error(`references/${name} を 2 回指している`)
    used.add(name)
    const file = join(refsDir, name)
    if (!existsSync(file)) throw new Error(`references/${name} が無い`)
    if (statSync(file).size > MAX_REF_BYTES) throw new Error(`references/${name} が ${MAX_REF_BYTES} バイトを超える`)
    const body = readFileSync(file, 'utf8').split('\n')
    if (!body[0].startsWith('# ')) throw new Error(`references/${name} の先頭が H1 でない`)
    // H1 と、その直後の空行 1 つを落とす
    const rest = body.slice(body[1] === '' ? 2 : 1)
    while (rest.length && rest[rest.length - 1] === '') rest.pop()
    out.push('', ...demote(rest))
  }
  if (existsSync(refsDir)) {
    for (const f of readdirSync(refsDir)) {
      if (f.endsWith('.md') && !used.has(f)) throw new Error(`references/${f} が SKILL.md のポインタ行から指されていない`)
    }
  }
  return out.join('\n')
}
