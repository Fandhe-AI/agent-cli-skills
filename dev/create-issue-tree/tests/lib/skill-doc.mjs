// SKILL.md の「<条件>は references/<file>.md の「<見出し>」を読む。」の行を、参照先の節の本文で置き換えて返す。
// 要約の行（`<!-- 要約 -->` の行から参照の行の直前まで）は、置き換えるときに取り除く。
// SKILL.md から references/ へ逐語で移した文を、移す前と同じ位置（同じ Step の中）にあるものとして検査するための展開。
// 呼び出し元: create-issue-tree と update-issue-tree の、SKILL.md の文面を検査するテスト。
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const SUMMARY_MARK = '<!-- 要約 -->'
export const POINTER_RE = /^(?:[^\n]*?)(references\/[A-Za-z0-9._-]+\.md) の「(.+)」を読む。$/

// コードフェンスの外にある `## ` の見出しで節に分ける。戻り値は Map<見出し, 本文（前後の空行を除く）>。
export function refSections(text) {
  const out = new Map()
  let inFence = false
  let fenceLen = 0
  let cur = null
  for (const line of text.split('\n')) {
    const f = /^(`{3,})/.exec(line)
    if (f) {
      if (!inFence) { inFence = true; fenceLen = f[1].length } else if (f[1].length >= fenceLen && /^`+\s*$/.test(line)) inFence = false
    }
    const h = !inFence && !f ? /^## (.+)$/.exec(line) : null
    if (h) { cur = { title: h[1], lines: [] }; out.set(cur.title, cur); continue }
    if (cur) cur.lines.push(line)
  }
  const res = new Map()
  for (const [t, s] of out) {
    const ls = s.lines.slice()
    while (ls.length && ls[0] === '') ls.shift()
    while (ls.length && ls[ls.length - 1] === '') ls.pop()
    res.set(t, ls.join('\n'))
  }
  return res
}

// SKILL.md を読み、参照の行を節の本文へ展開した全文を返す。参照先・見出しが無ければ throw する。
export function readSkillDoc(skillMdPath) {
  const dir = dirname(skillMdPath)
  const cache = new Map()
  const out = []
  let mark = -1
  for (const l of readFileSync(skillMdPath, 'utf8').split('\n')) {
    if (l === SUMMARY_MARK) { if (mark >= 0) throw new Error('要約の印が参照の行より前に重なっている'); mark = out.length; continue }
    const m = POINTER_RE.exec(l)
    if (!m) { out.push(l); continue }
    const file = join(dir, m[1])
    if (!existsSync(file)) throw new Error(`参照先が無い: ${m[1]}`)
    if (!cache.has(file)) cache.set(file, refSections(readFileSync(file, 'utf8')))
    const body = cache.get(file).get(m[2])
    if (body === undefined) throw new Error(`参照先に見出しが無い: ${m[1]} の「${m[2]}」`)
    if (mark >= 0) { out.length = mark; mark = -1 }
    out.push(body)
  }
  if (mark >= 0) throw new Error('要約の印の後に参照の行が無い')
  return out.join('\n')
}

// SKILL.md の参照の一覧 [{file, title, line}]。
export function listPointers(skillMdPath) {
  return readFileSync(skillMdPath, 'utf8').split('\n').flatMap((l, i) => {
    const m = POINTER_RE.exec(l)
    return m ? [{ file: m[1], title: m[2], line: i + 1 }] : []
  })
}

export function referenceFiles(skillMdPath) {
  const d = join(dirname(skillMdPath), 'references')
  if (!existsSync(d)) return []
  return readdirSync(d).filter((f) => f.endsWith('.md')).map((f) => join(d, f)).filter((p) => statSync(p).isFile())
}
