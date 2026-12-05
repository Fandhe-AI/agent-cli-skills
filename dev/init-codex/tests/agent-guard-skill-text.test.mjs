// スキル本文のコマンド文面が、サブエージェントでも agent-guard.sh に止められないことの回帰テスト。
//
// 背景: agent-guard.sh は subagent が true / null のとき、コマンドに `$'` があれば obfuscated で拒否する
// （例外は許可リストの単純コマンドだけ）。単一引用符の文字列が `$` で終わると、閉じ引用符と並んで `$'` になる。
// create-commit の Step 2 (a) のブロック（複数行のスクリプト）にこの形があり、OpenCode の実装エージェントが
// 標準手順どおりに実行して止められた（Phase 3 の通し確認）。ガードは変えず、文面を `$'` を含まない等価な形
// （正規表現全体を括弧で包み、末尾を `$)'` にする）へ直した。このテストはその形が戻らないことを見る。
//   - create-commit Step 2 (a) のブロックを SKILL.md から実物で取り出し、素のままと `bash <<'EOF'` で包んだ形
//     （実際に止められた形）の両方が、subagent=true / null で allow になる
//   - 同じブロックを一時 git リポジトリで 1 つのシェルとして実行し、自己テストが通って検査まで進む
//   - 検査の出力は件数と「ファイル:行」だけで、秘密値は stdout にも stderr にも出ない。パスは git の引用表示ではなく
//     生のパス（日本語・空白・引用符・*）で示し、リネーム前の認証情報ファイルも検出する。TAB・改行を含むパスと、
//     検査中に壊れたパターン（grep の exit 2）は、検出なしと扱わず検査失敗で中止する
//   - skills/ の Markdown のコードフェンスに `$'` が無い（ANSI-C 引用符 `$'\…'` は別の問題なので対象外）
// 判定と実行は /bin/bash（3.2）と PATH の bash（5 系）の両方で行う。子プロセスは並列に流し、実時間の待機はしない。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..')
const GUARD = join(root, 'skills', 'init-codex', 'assets', 'hooks', 'agent-guard.sh')
const pathBash = execFileSync('/bin/sh', ['-c', 'command -v bash']).toString().trim()
// 回す bash。実体（realpathSync）で重複を除き、先に並べたパスを残す。ubuntu の /bin は /usr/bin へのリンクで PATH の bash と同じ実体なので
// 1 つだけ回し、macOS の /bin/bash（3.2）と PATH の bash（5 系）は別物なので両方回す（イシュー #989）。
// implement-issue-tree の tests/lib/signed-output.mjs の availableBashes と同じ考え方。スキルは個別に配布されるため import せず複製する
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

// create-commit の Step 2 (a) の bash ブロック（`#### (a)` の後の最初の ```bash から ``` まで）
function createCommitStep2a() {
  const md = readFileSync(join(root, 'skills', 'create-commit', 'SKILL.md'), 'utf8')
  const m = md.match(/^#### \(a\)[^\n]*\n[\s\S]*?^```bash\n([\s\S]*?)^```$/m)
  return m && m[1]
}

describe('create-commit Step 2 (a) のブロック', () => {
  const block = createCommitStep2a()
  // Phase 3 で止められたのは、ブロックを引用符つき heredoc で bash へ渡す形だった
  const wrapped = `bash <<'EOF'\n${block}EOF`

  it('SKILL.md からブロックを取り出せ、`$\'` を含まない', () => {
    assert.ok(block, 'Step 2 (a) の bash ブロックが見つからない')
    assert.ok(block.includes('RE_CREDFILE='), 'RE_CREDFILE の定義が無い（取り出す範囲がずれた）')
    assert.ok(!block.includes("$'"), "ブロックに `$'` がある（サブエージェントでは obfuscated で止められる）")
  })
  for (const bash of BASHES) {
    for (const subagent of [true, null]) {
      for (const [form, command] of [['素のまま', block], ["bash <<'EOF' で包んだ形", wrapped]]) {
        it(`allow（${form}・${bash}・subagent=${subagent}）`, async () => {
          assert.equal(await verdict(bash, command, subagent), 'allow')
        })
      }
    }
  }

  const dirs = []
  after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  // 秘密値はテスト内で組み立てる（このファイル自体が検査に引っかからないように）
  const SECRET = 'AKIA' + 'ABCDEFGHIJKLMNOP'
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'agent-guard-skill-text-'))
    dirs.push(dir)
    const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' }
    const git = (...a) => execFileSync('git', a, { cwd: dir, env })
    git('init', '-q')
    return { dir, env, git }
  }
  for (const bash of BASHES) {
    it(`1 つのシェルで実行すると自己テストが通り、検査まで進む（${bash}）`, async () => {
      const { dir, env, git } = setup()
      // 認証情報ファイル（.env）は検出され、公開鍵（id_rsa.pub）は除外されることまで見る
      writeFileSync(join(dir, 'notes.md'), 'hello\n')
      writeFileSync(join(dir, '.env'), 'K=v\n')
      writeFileSync(join(dir, 'id_rsa.pub'), 'x\n')
      git('add', 'notes.md', '.env', 'id_rsa.pub')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      assert.ok(!r.err.includes('機能していない'), `自己テストが失敗した: ${r.err}`)
      const lines = r.out.split('\n')
      assert.ok(lines.includes('認証情報ファイル: 1 件'), `認証情報ファイルの件数が出ない: ${r.out}`)
      assert.ok(lines.includes('  .env'), `.env が検出されない: ${r.out}`)
      assert.ok(!r.out.includes('id_rsa.pub'), `id_rsa.pub が除外されない: ${r.out}`)
      assert.ok(lines.includes('高信頼パターン: 検出なし'), `検査 2 まで進んでいない: ${r.out}`)
    })

    it(`追加行の秘密値は stdout にも stderr にも出ず、ファイル:行 の形で示す（${bash}）`, async () => {
      const { dir, env, git } = setup()
      // git が引用・エスケープして表示するパス（日本語・空白・引用符・*）でも、実在のパスと行番号を指す
      const names = ['日本語.txt', 'with space.txt', 'q"uote.txt', '*star.txt', 'plain.txt']
      for (const n of names) writeFileSync(join(dir, n), `l1\nl2\nkey=${SECRET}\n`)
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET), '秘密値が出力に出た')
      const lines = r.out.split('\n')
      assert.ok(lines.includes('高信頼パターン: 5 件'), `件数が出ない: ${r.out}`)
      for (const n of names) assert.ok(lines.includes(`  ${n}:3`), `${n}:3 が出ない: ${r.out}`)
    })

    for (const inter of [null, '5']) {
      it(`間に既存行を挟んだ 2 か所の追加でも実際の行番号を指す（${bash}・interHunkContext=${inter}）`, async () => {
        const { dir, env, git } = setup()
        writeFileSync(join(dir, 'a.txt'), 'l1\nl2\nl3\nl4\n')
        git('add', '-A')
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
        if (inter) git('config', 'diff.interHunkContext', inter)
        writeFileSync(join(dir, 'a.txt'), `l1\nk=${SECRET}\nl2\nk=${SECRET}\nl3\nl4\n`)
        git('add', '-A')
        const r = await run(bash, ['-c', block], { cwd: dir, env })
        assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
        assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET), '秘密値が出力に出た')
        const lines = r.out.split('\n')
        assert.ok(lines.includes('高信頼パターン: 2 件'), `件数が出ない: ${r.out}`)
        assert.ok(lines.includes('  a.txt:2') && lines.includes('  a.txt:4'), `行番号がずれた: ${r.out}`)
      })
    }

    it(`TAB を含むパスは検査失敗で中止する（${bash}）`, async () => {
      const { dir, env, git } = setup()
      writeFileSync(join(dir, 'a\tb.txt'), `key=${SECRET}\n`)
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 1, `終了コードが 1 でない: ${r.out}`)
      assert.ok(r.err.includes('検査失敗'), `検査失敗が出ない: ${r.err}`)
      assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET), '秘密値が出力に出た')
    })

    it(`パターンを壊すと検査失敗で中止する（${bash}）`, async () => {
      const { dir, env, git } = setup()
      writeFileSync(join(dir, 'notes.md'), 'hello\n')
      git('add', '-A')
      const broken = block.replace("RE_HIGH='sk-", "RE_HIGH='(sk-")
      assert.notEqual(broken, block, 'RE_HIGH の書き換えが効いていない')
      const r = await run(bash, ['-c', broken], { cwd: dir, env })
      assert.equal(r.code, 1, `終了コードが 1 でない: ${r.out}`)
      assert.ok(!r.out.includes('検出なし'), `検出なしと扱った: ${r.out}`)
    })

    it(`検査の途中でパターンが壊れると、検出なしにせず検査失敗で中止する（${bash}）`, async () => {
      const { dir, env, git } = setup()
      writeFileSync(join(dir, 'notes.md'), 'hello\n')
      git('add', '-A')
      // 自己テストを通ったあと、検査の直前で RE_HIGH を壊す（grep exit 2 の経路）
      const broken = block.replace('# ---- 検査 ----\n', "# ---- 検査 ----\nRE_HIGH='('\n")
      assert.notEqual(broken, block, '検査の見出しが見つからない')
      const r = await run(bash, ['-c', broken], { cwd: dir, env })
      assert.equal(r.code, 1, `終了コードが 1 でない: ${r.out}`)
      assert.ok(r.err.includes('検査失敗: 追加行照合の grep が exit 2'), `検査失敗が出ない: ${r.err}`)
      assert.ok(!r.out.includes('高信頼パターン: 検出なし'), `検出なしと扱った: ${r.out}`)
    })

    it(`サブディレクトリから実行しても、追加行の検出がルート相対のパスで出る（${bash}）`, async () => {
      const { dir, env, git } = setup()
      mkdirSync(join(dir, 'sub'))
      writeFileSync(join(dir, 'sub', 'x.txt'), `l1\nkey=${SECRET}\n`)
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: join(dir, 'sub'), env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET), '秘密値が出力に出た')
      const lines = r.out.split('\n')
      assert.ok(lines.includes('高信頼パターン: 1 件'), `サブディレクトリで検出が漏れた: ${r.out}`)
      assert.ok(lines.includes('  sub/x.txt:2'), `ルート相対の sub/x.txt:2 が出ない: ${r.out}`)
    })

    it(`diff.relative=true でもサブディレクトリの外の追加行をルート相対で検出する（${bash}）`, async () => {
      const { dir, env, git } = setup()
      git('config', 'diff.relative', 'true')
      mkdirSync(join(dir, 'sub'))
      writeFileSync(join(dir, 'sub', 'x.txt'), `l1\nkey=${SECRET}\n`)
      writeFileSync(join(dir, 'y.txt'), `l1\nkey=${SECRET}\n`)
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: join(dir, 'sub'), env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET), '秘密値が出力に出た')
      const lines = r.out.split('\n')
      assert.ok(lines.includes('高信頼パターン: 2 件'), `diff.relative で検出が漏れた: ${r.out}`)
      assert.ok(lines.includes('  sub/x.txt:2'), `ルート相対の sub/x.txt:2 が出ない: ${r.out}`)
      assert.ok(lines.includes('  y.txt:2'), `サブディレクトリ外の y.txt:2 が出ない: ${r.out}`)
    })

    it(`引用形になるパスの認証情報ファイルと、リネーム前の認証情報ファイルを検出する（${bash}）`, async () => {
      const { dir, env, git } = setup()
      mkdirSync(join(dir, '日本語 dir'))
      mkdirSync(join(dir, 'with space'))
      writeFileSync(join(dir, '日本語 dir', '.env'), 'K=v\n')
      git('add', '-A')
      git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
      git('mv', '日本語 dir/.env', 'config.txt')
      writeFileSync(join(dir, 'with space', '.env.local'), 'K=v\n')
      git('add', '-A')
      const r = await run(bash, ['-c', block], { cwd: dir, env })
      assert.equal(r.code, 0, `終了コードが 0 でない: ${r.err}`)
      const lines = r.out.split('\n')
      assert.ok(lines.includes('認証情報ファイル: 1 件') && lines.includes('  with space/.env.local'), `検出 1 が出ない: ${r.out}`)
      assert.ok(lines.includes('認証情報ファイルのリネーム（旧パス）: 1 件') && lines.includes('  日本語 dir/.env'), `検出 4 が出ない: ${r.out}`)
    })
  }
})

// skills/ の Markdown のコードフェンス（行頭の空白は許す）にある `$'` を集める。`$'\` で始まる ANSI-C 引用符
// （`IFS=$'\t'` 等）は、括弧で包む書き換えでは直せない別の形なので対象外にする。
function sqDollarInFences() {
  const found = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile() && e.name.endsWith('.md')) {
        let inFence = false
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (/^\s*```/.test(line)) { inFence = !inFence; return }
          if (inFence && /\$'(?!\\)/.test(line)) found.push(`${relative(root, p)}:${i + 1}: ${line.trim()}`)
        })
      }
    }
  }
  walk(join(root, 'skills'))
  return found
}

describe('skills/ の Markdown のコードフェンス', () => {
  it("単一引用符の末尾の `$` が閉じ引用符と並ぶ形（`$'`）が無い", () => {
    assert.deepEqual(sqDollarInFences(), [])
  })
})
