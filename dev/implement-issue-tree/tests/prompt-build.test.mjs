// ビルダーのプロンプト埋め込み（embedPromptHashes・promptToken・Issue #1186）の回帰テスト。
// prompts/*.md の sha256 と読了トークンの期待値を生成物へ埋め込み、参照とファイルの集合の不一致・形式違反はビルドを止める。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { embedPromptHashes, promptToken, runBuild, PROMPTS_DIR, SRC_PATH, PROMPT_HASH_PLACEHOLDER_RE } from '../scripts/build-workflow.mjs'
import { trackTmp } from './lib/tmp-track.mjs'
import { promptFileText } from './lib/prompt-expand.mjs'
import { stripMetaExport } from './lib/workflow-script-contract.mjs'

const mk = (files = {}) => {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-prompt-build-')))
  const prompts = join(dir, 'prompts')
  mkdirSync(prompts)
  for (const [n, c] of Object.entries(files)) writeFileSync(join(prompts, n), c)
  return { dir, prompts }
}
const refs = (...names) => names.map((n) => `'${n}': { sha256: '@@PROMPT_SHA256:${n}@@', token: '@@PROMPT_TOKEN:${n}@@' }`).join(',\n')
const sha = (s) => createHash('sha256').update(s).digest('hex')
const A = promptFileText('手順 A\n')

test('目印をファイルの sha256（バイト列そのもの）とトークンへ置換し、行数を保つ', () => {
  const { prompts } = mk({ 'a.md': A })
  const src = `const F = {\n${refs('a')}\n}\n`
  const out = embedPromptHashes(src, prompts)
  assert.equal(out.split('\n').length, src.split('\n').length)
  assert.ok(out.includes(`sha256: '${sha(A)}'`))
  const token = /読了トークン（promptToken に返す値）: ([0-9a-f]{16})\n$/.exec(A)[1]
  assert.ok(out.includes(`token: '${token}'`))
  assert.equal(out.includes('@@PROMPT_'), false)
})

test('トークンはファイルの sha256 の部分文字列でなく、トークン行より前の本文から導かれる', () => {
  const body = '手順 A\n'
  const t = promptToken(body)
  assert.match(t, /^[0-9a-f]{16}$/)
  assert.equal(sha(promptFileText(body)).includes(t), false)
  assert.notEqual(t, sha(body).slice(0, 16))
  assert.notEqual(promptToken('手順 B\n'), t)
})

test('prompts/ が無く参照も無ければ恒等。参照だけあってファイルが無ければ throw', () => {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-prompt-build-none-')))
  const none = join(dir, 'nope')
  assert.equal(embedPromptHashes('const x = 1\n', none), 'const x = 1\n')
  assert.throws(() => embedPromptHashes(`const F = {\n${refs('a')}\n}\n`, none), /ファイルが無い/)
})

test('未参照のファイルは throw（鮮度ゲート）。SHA256 と TOKEN の片方だけの参照も throw', () => {
  const { prompts } = mk({ 'a.md': A })
  assert.throws(() => embedPromptHashes('const x = 1\n', prompts), /揃っていない|未参照/)
  assert.throws(() => embedPromptHashes("const F = { a: '@@PROMPT_SHA256:a@@' }\n", prompts), /揃っていない/)
  assert.throws(() => embedPromptHashes("const F = { a: '@@PROMPT_TOKEN:a@@' }\n", prompts), /揃っていない/)
})

test('トークン行の欠落・誤り・末尾の改行違いは throw し、期待値を表示する', () => {
  const body = '手順 A\n'
  const want = promptToken(body)
  const bad = {
    'no-token.md': body,
    'wrong-token.md': `${body}読了トークン（promptToken に返す値）: ${'0'.repeat(16)}\n`,
    'no-newline.md': `${body}読了トークン（promptToken に返す値）: ${want}`,
    'two-newlines.md': `${body}読了トークン（promptToken に返す値）: ${want}\n\n`,
  }
  for (const [name, text] of Object.entries(bad)) {
    const { prompts } = mk({ [name]: text })
    const n = name.replace(/\.md$/, '')
    assert.throws(() => embedPromptHashes(`const F = {\n${refs(n)}\n}\n`, prompts), (e) => /トークン/.test(e.message) && (name !== 'wrong-token.md' || e.message.includes(want)), name)
  }
})

test('置けない名前・symlink・ディレクトリ・NUL・CR・64 KiB 超・UTF-8 でないものは throw', () => {
  const cases = {
    'README.md': A,
    '.hidden.md': A,
    'Upper.md': A,
    'a.txt': A,
    'nul.md': Buffer.concat([Buffer.from('a\0\n'), Buffer.from(promptFileText('x\n'))]),
    'cr.md': promptFileText('a\r\nb\n'),
    'big.md': promptFileText(`${'あ'.repeat(30000)}\n`),
    'bad-utf8.md': Buffer.from([0xff, 0xfe, 0x0a]),
  }
  for (const [name, c] of Object.entries(cases)) {
    const { prompts } = mk({ [name]: c })
    assert.throws(() => embedPromptHashes('const x = 1\n', prompts), undefined, name)
  }
  const dirCase = mk()
  mkdirSync(join(dirCase.prompts, 'sub.md'))
  assert.throws(() => embedPromptHashes('const x = 1\n', dirCase.prompts), /通常ファイル/)
  const linkCase = mk({ 'real.md': A })
  symlinkSync(join(linkCase.prompts, 'real.md'), join(linkCase.prompts, 'link.md'))
  assert.throws(() => embedPromptHashes(`const F = {\n${refs('real', 'link')}\n}\n`, linkCase.prompts), /通常ファイル/)
})

test('不正な書式の目印が残れば throw', () => {
  const { prompts } = mk()
  assert.throws(() => embedPromptHashes("const x = '@@PROMPT_SHA256:Bad_Name@@'\n", prompts), /不正な書式/)
})

test('実リポジトリの src は、prompts/ の実ファイルと参照の集合が一致する（今は両方 0 件で恒等）', () => {
  const src = readFileSync(SRC_PATH, 'utf8')
  const out = embedPromptHashes(src, PROMPTS_DIR)
  assert.equal(out.includes('@@PROMPT_'), false)
  const n = [...src.matchAll(PROMPT_HASH_PLACEHOLDER_RE)].length
  assert.equal(out === src, n === 0)
})

test('ビルドの鮮度: prompts/ のファイルの追加・変更で --check が落ちる。値は生成物へ入り、生成物は評価できる', () => {
  const { dir, prompts } = mk({ 'a.md': A })
  const srcPath = join(dir, 'min.src.js')
  const distPath = join(dir, 'min.js')
  writeFileSync(srcPath, `export const meta = { name: 'min' }\nconst F = {\n${refs('a')}\n}\nreturn F\n`)
  const built = runBuild({ srcPath, distPath, promptsDir: prompts })
  assert.equal(built.status, 0, built.stderr.join('\n'))
  const dist = readFileSync(distPath, 'utf8')
  assert.ok(dist.includes(sha(A)))
  assert.equal(dist.includes('@@PROMPT_'), false)
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const F = new AsyncFunction(stripMetaExport(dist))
  return F().then((v) => {
    assert.equal(v.a.sha256, sha(A))
    assert.equal(runBuild({ srcPath, distPath, promptsDir: prompts, checkOnly: true }).status, 0)
    // ファイルの変更（トークンも合わせ直す）
    writeFileSync(join(prompts, 'a.md'), promptFileText('手順 A 改\n'))
    assert.equal(runBuild({ srcPath, distPath, promptsDir: prompts, checkOnly: true }).status, 1)
    // 未参照のファイルの追加
    writeFileSync(join(prompts, 'a.md'), A)
    assert.equal(runBuild({ srcPath, distPath, promptsDir: prompts, checkOnly: true }).status, 0)
    writeFileSync(join(prompts, 'b.md'), promptFileText('手順 B\n'))
    assert.equal(runBuild({ srcPath, distPath, promptsDir: prompts, checkOnly: true }).status, 1)
    rmSync(dir, { recursive: true, force: true })
  })
})
