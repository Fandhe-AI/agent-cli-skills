// create-commit Step 2 (b)（目視レビュー）のブロックの回帰テスト。
//   - 出力は `ファイル:行<TAB>本文`。本文が `++` で始まる追加行（diff 上は `+++…`）を落とさない
//   - 複数ファイル・引用形になるパス・既存行を挟んだ追加でも、実際のパスと行番号を指す
//   - サブディレクトリからの実行や diff.relative=true でも、リポジトリのトップ基準で外側まで出す
//   - TAB を含むパスは中止、staged が空なら「追加行なし」を出す
//   - (a) と (b) の AWK_ADDED 定義が逐語一致し、(b) は agent-guard に止められない
// /bin/bash（3.2）と PATH の bash の両方で流す。実時間の待機はしない。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..')
const GUARD = join(root, 'skills', 'init-codex', 'assets', 'hooks', 'agent-guard.sh')
const pathBash = execFileSync('/bin/sh', ['-c', 'command -v bash']).toString().trim()

// スキルは個別に配布されるため、他のテストの同名ヘルパーは import せず複製する
function uniqueBashes(paths) {
  const seen = new Set()
  const out = []
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  if (out.length === 0) out.push('bash')
  return out
}
const BASHES = uniqueBashes(['/bin/bash', pathBash])

function run(cmd, args, { input, cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('error', reject)
    p.on('close', (code) => resolve({ code, out, err }))
    p.stdin.on('error', () => {})
    p.stdin.end(input ?? '')
  })
}

async function verdict(bash, command, subagent) {
  const { out } = await run(bash, [GUARD], { input: JSON.stringify({ command, subagent }) })
  return (out.split('\n').filter((l) => l !== '').pop() ?? '').replace('AGENT_GUARD_RESULT ', '')
}

const md = readFileSync(join(root, 'skills', 'create-commit', 'SKILL.md'), 'utf8')
function stepBlock(heading) {
  const re = new RegExp(`^#### \\(${heading}\\)[^\\n]*\\n[\\s\\S]*?^\`\`\`bash\\n([\\s\\S]*?)^\`\`\`$`, 'm')
  const m = md.match(re)
  return m && m[1]
}
const awkDef = (block) => block.match(/^AWK_ADDED='[\s\S]*?^'$/m)?.[0]

const block = stepBlock('b')
const blockA = stepBlock('a')

describe('create-commit Step 2 (b) のブロック', () => {
  it('SKILL.md からブロックを取り出せ、`$\'` を含まない', () => {
    assert.ok(block, 'Step 2 (b) の bash ブロックが見つからない')
    assert.ok(block.includes('AWK_ADDED='), '(b) が単独で完結していない（AWK_ADDED の定義が無い）')
    assert.ok(!block.includes("$'"), "ブロックに `$'` がある")
  })

  it('AWK_ADDED の定義が (a) と逐語で一致する', () => {
    assert.ok(awkDef(block) && awkDef(blockA))
    assert.equal(awkDef(block), awkDef(blockA))
  })

  for (const bash of BASHES) {
    for (const subagent of [true, null]) {
      for (const [form, command] of [['素のまま', block], ["bash <<'EOF' で包んだ形", `bash <<'EOF'\n${block}EOF`]]) {
        it(`allow（${form}・${bash}・subagent=${subagent}）`, async () => {
          assert.equal(await verdict(bash, command, subagent), 'allow')
        })
      }
    }
  }

  const dirs = []
  after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  function setup(extraConfig = []) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'step2b-review-')))
    dirs.push(dir)
    const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' }
    const git = (...a) => execFileSync('git', a, { cwd: dir, env })
    git('init', '-q')
    git('config', 'user.email', 't@example.com')
    git('config', 'user.name', 't')
    for (const [k, v] of extraConfig) git('config', k, v)
    return { dir, env, git }
  }

  for (const bash of BASHES) {
    it(`本文が ++ で始まる追加行を出し、ヘッダー行は出さない（${bash}）`, async () => {
      const { dir, env, git } = setup()
      writeFileSync(join(dir, 'a.txt'), 'l1\n++x\n++ b/evil\n+++ y\nl5\n')
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      const lines = r.out.split('\n')
      assert.equal(lines[0], '追加行: 5 行（ファイル:行<TAB>本文）')
      assert.deepEqual(lines.slice(1, 6), ['a.txt:1\tl1', 'a.txt:2\t++x', 'a.txt:3\t++ b/evil', 'a.txt:4\t+++ y', 'a.txt:5\tl5'])
      assert.ok(!/^diff --git|^@@|^\+\+\+ b\//m.test(r.out), `ヘッダー行が出た: ${r.out}`)
    })

    it(`複数ファイル（サブディレクトリ・引用形になるパス）で正しいパスと行番号を出す（${bash}）`, async () => {
      const { dir, env, git } = setup()
      mkdirSync(join(dir, 'sub'))
      const names = ['sub/in.txt', '日本語.txt', 'with space.txt', 'q"uote.txt', 'plain.txt']
      names.forEach((n, i) => writeFileSync(join(dir, n), `a${i}\nb${i}\n`))
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      const lines = r.out.split('\n')
      assert.equal(lines[0], '追加行: 10 行（ファイル:行<TAB>本文）')
      names.forEach((n, i) => {
        assert.ok(lines.includes(`${n}:1\ta${i}`), `${n}:1 が出ない: ${r.out}`)
        assert.ok(lines.includes(`${n}:2\tb${i}`), `${n}:2 が出ない: ${r.out}`)
      })
    })

    for (const inter of [null, '5']) {
      it(`既存行を挟んだ 2 か所の追加でも実際の行番号を指し、削除行は出ない（${bash}・interHunkContext=${inter}）`, async () => {
        const { dir, env, git } = setup(inter ? [['diff.interHunkContext', inter]] : [])
        writeFileSync(join(dir, 'a.txt'), 'l1\nl2\nl3\nl4\nl5\n')
        git('add', '-A')
        git('commit', '-q', '-m', 'init')
        writeFileSync(join(dir, 'a.txt'), 'l1\nnew2\nl3\nl5\nnew6\n')
        git('add', '-A')
        const r = await run(bash, ['-c', block], { cwd: dir, env })
        assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
        const lines = r.out.split('\n')
        assert.equal(lines[0], '追加行: 2 行（ファイル:行<TAB>本文）')
        assert.deepEqual(lines.slice(1, 3), ['a.txt:2\tnew2', 'a.txt:5\tnew6'])
        assert.ok(!r.out.includes('l4'), `削除行が出た: ${r.out}`)
      })
    }

    it(`サブディレクトリから diff.relative=true で実行しても外側のファイルまでトップ相対で出す（${bash}）`, async () => {
      const { dir, env, git } = setup([['diff.relative', 'true']])
      mkdirSync(join(dir, 'sub'))
      writeFileSync(join(dir, 'outer.txt'), 'o1\n')
      writeFileSync(join(dir, 'sub', 'inner.txt'), 'i1\n')
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: join(dir, 'sub'), env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      const lines = r.out.split('\n')
      assert.ok(lines.includes('outer.txt:1\to1'), `外側のファイルが出ない: ${r.out}`)
      assert.ok(lines.includes('sub/inner.txt:1\ti1'), `内側のファイルがトップ相対で出ない: ${r.out}`)
    })

    it(`TAB を含むパスは終了コード 1 で中止する（${bash}）`, async () => {
      const { dir, env, git } = setup()
      writeFileSync(join(dir, 'a\tb.txt'), 'x\n')
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 1, `終了コードが 1 でない: ${r.out}${r.err}`)
      assert.ok(r.err.includes('表示失敗'), `失敗の文言が出ない: ${r.err}`)
    })

    it(`staged が空なら「追加行なし」を出す（${bash}）`, async () => {
      const { dir, env } = setup()
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      assert.equal(r.out, '追加行なし\n')
    })
  }
})
