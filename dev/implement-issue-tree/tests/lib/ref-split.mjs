// references/<name>.md（索引）と、そこから分けた references/<name>/*.md 群の列挙・合算読み。
// 索引の表のリンク順が分割前の本文の順で、そこへ載っていない・実在しないファイルは分割の取りこぼしとして落とす。
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// 索引 <name>.md と、その表が指す <name>/*.md を、skillDir からの相対パス（'references/…'）で返す。
export function refSplitRelPaths(skillDir, name) {
  const refs = join(skillDir, 'references')
  const index = readFileSync(join(refs, `${name}.md`), 'utf8')
  const linked = []
  for (const m of index.matchAll(new RegExp(`\\]\\(${name}/([\\w-]+\\.md)\\)`, 'g'))) {
    if (!linked.includes(m[1])) linked.push(m[1])
  }
  const onDisk = readdirSync(join(refs, name)).filter((n) => n.endsWith('.md')).sort()
  if (linked.length < 2 || [...linked].sort().join() !== onDisk.join()) {
    throw new Error(`${name} の索引の表と ${name}/ の中身が一致しない: 表=${linked.join(', ')} 実在=${onDisk.join(', ')}`)
  }
  return [`references/${name}.md`, ...linked.map((n) => `references/${name}/${n}`)]
}

// 分割ファイルの先頭に足した見出し・案内・（節の途中から始まるときの）続きの見出しを除いた本文。
function stripPartHeader(text) {
  const lines = text.split('\n')
  if (!lines[0].startsWith('# ') || !lines[2]?.startsWith('本書は [')) {
    throw new Error('分割ファイルの先頭が想定の形でない（# 見出し・空行・本書は [索引] の案内）')
  }
  let i = 4
  if (/^#+ .*（続き[:：]/.test(lines[i] ?? '')) i += 2
  return lines.slice(i).join('\n')
}

// 各分割ファイルの本文（先頭の足し書きを除く）を索引の表の順に連ねた全文。索引の表は含めない
// （索引に見出し名が載っているため、本文の見出しが消えても索引だけで通る検査にならないようにする）。
export function readRefSplit(skillDir, name) {
  const [, ...partRels] = refSplitRelPaths(skillDir, name)
  return partRels
    .map((r) => stripPartHeader(readFileSync(join(skillDir, ...r.split('/')), 'utf8')))
    .join('\n')
}
