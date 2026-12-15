// skill-refs.test.mjs — SKILL.md から references/ へ移した本文が、検査の外に出ていないことの回帰テスト。
//
// 散文の契約・フェンスの抽出・節の切り出しは lib/skill-text.mjs の展開後の文書に対して行う。
// 展開は `> 詳細: このスキルの references/<名>.md` の行ごとに、参照先の本文をその位置へ入れる。
// ここでは展開そのものの契約（参照先の存在・重複なし・孤立なし・サイズ上限・節の切り出しが壊れない）を確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTmp } from './lib/tmp-track.mjs'
import { MAX_REF_BYTES, REFS_DIR, SKILL_MD_PATH, skillText } from './lib/skill-text.mjs'

const raw = readFileSync(SKILL_MD_PATH, 'utf8')

test('参照先はすべて SKILL.md のポインタ行から 1 回ずつ指され、サイズ上限を超えない', () => {
  const pointers = [...raw.matchAll(/^> 詳細: このスキルの references\/([a-z0-9-]+\.md)/gm)].map((m) => m[1])
  const files = readdirSync(REFS_DIR).filter((f) => f.endsWith('.md'))
  assert.deepEqual([...pointers].sort(), [...files].sort())
  assert.equal(new Set(pointers).size, pointers.length)
  for (const f of files) assert.ok(statSync(join(REFS_DIR, f)).size <= MAX_REF_BYTES, `${f} が上限を超える`)
})

test('展開した文書は SKILL.md の全行と参照先の全行を含み、Step の見出しの並びが変わらない', () => {
  const x = skillText()
  const xs = new Set(x.split('\n'))
  for (const l of raw.split('\n')) assert.ok(xs.has(l), `SKILL.md の行が展開後に無い: ${l.slice(0, 40)}`)
  for (const f of readdirSync(REFS_DIR)) {
    for (const l of readFileSync(join(REFS_DIR, f), 'utf8').split('\n').slice(1)) {
      if (l === '' || /^#{2,} /.test(l)) continue
      assert.ok(xs.has(l), `${f} の行が展開後に無い: ${l.slice(0, 40)}`)
    }
  }
  const heads = (t) => t.split('\n').filter((l) => /^### Step /.test(l))
  assert.deepEqual(heads(x), heads(raw))
  // 参照先の見出しは 2 段下げて入るので、節（## / ###）を途中で切らない
  const sections = (t) => {
    let inFence = false
    return t.split('\n').filter((l) => {
      if (/^\s*```/.test(l)) { inFence = !inFence; return false }
      return !inFence && /^#{2,3} /.test(l)
    })
  }
  assert.deepEqual(sections(x), sections(raw))
})

function scratch(files, md) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'uit-refs-')))
  const refs = join(dir, 'references')
  mkdirSync(refs)
  for (const [n, body] of Object.entries(files)) writeFileSync(join(refs, n), body)
  const p = join(dir, 'SKILL.md')
  writeFileSync(p, md)
  return { path: p, refsDir: refs }
}

test('展開は壊れた配置で throw する（参照先が無い・2 回指す・孤立・上限超え・H1 が無い）', () => {
  const ptr = (n) => `> 詳細: このスキルの references/${n}（SKILL.md と同じディレクトリ）を読む。`
  const ok = scratch({ 'a.md': '# A\n\n本文\n' }, `### Step 1: x\n\n${ptr('a.md')}\n`)
  assert.match(skillText(ok), /^本文$/m)
  assert.throws(() => skillText(scratch({}, `${ptr('a.md')}\n`)), /が無い/)
  assert.throws(() => skillText(scratch({ 'a.md': '# A\n\nx\n' }, `${ptr('a.md')}\n${ptr('a.md')}\n`)), /2 回/)
  assert.throws(() => skillText(scratch({ 'a.md': '# A\n\nx\n', 'b.md': '# B\n\ny\n' }, `${ptr('a.md')}\n`)), /指されていない/)
  assert.throws(() => skillText(scratch({ 'a.md': `# A\n\n${'x'.repeat(MAX_REF_BYTES)}\n` }, `${ptr('a.md')}\n`)), /超える/)
  assert.throws(() => skillText(scratch({ 'a.md': '本文だけ\n' }, `${ptr('a.md')}\n`)), /H1/)
})

test('展開で参照先の見出しは 2 段下がり、コードフェンスの中の # 行は変えない', () => {
  const ptr = '> 詳細: このスキルの references/a.md（SKILL.md と同じディレクトリ）を読む。'
  const t = skillText(scratch({ 'a.md': '# A\n\n## 節\n\n```\n## 例\n```\n' }, `### Step 1: x\n\n${ptr}\n\n### Step 2: y\n`))
  assert.match(t, /^#### 節$/m)
  assert.match(t, /^## 例$/m)
})

// 安全上の契約の要点は、参照先ではなく SKILL.md 本体に置く（エージェントが参照先を読み飛ばしても承認境界が消えない）。
// 展開後の文書ではなく生の SKILL.md に対する検査で、移した節の詳細は上のテストが追う。
test('承認境界・fail-closed・書き込み前の待ちの要点が SKILL.md 本体にある', () => {
  const must = [
    ['付け替えの明示承認（Step 3）', 'この会話の中でユーザーの明示の返答を得るまで `scripts/reassign-sub-issue.sh`'],
    ['付け替えは起動時の「確認なしで」では省けない（Step 2）', '起動時の「確認なしで」では省けない'],
    ['owner ラベル除去の承認（Step 7.5）', '`scripts/apply-owner-relabel.sh` を `--expect-sha256` 付きで実行しない'],
    ['承認が無ければラベルも本文も変えない（Step 2）', '承認が無ければラベルも本文も変えない'],
    ['起票マーカーの除外と別枠の承認', '--allow-creation-marker'],
    ['起票マーカーの承認の語', 'creation-confirmed'],
    ['最初の書き込みの前に SKILL_DIR を確かめる', '最初の GitHub 書き込みの前に止める'],
    ['書き込み前の待ち', 'WRITE_INTERVAL_SEC'],
    ['ラベル無しで作り直さない（Step 7）', 'ラベル無しで作り直さずに止める'],
    ['非ゼロ終了を握り潰さない（Step 3）', '非ゼロ終了は 1 件も握り潰さず'],
    ['管理マーカーの不整合で止まる（Step 8）', 'exit 4'],
  ]
  for (const [name, s] of must) assert.ok(raw.includes(s), `SKILL.md 本体に無い: ${name}`)
})
