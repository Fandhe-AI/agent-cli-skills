// tree-dest.test.mjs — scripts/tree-dest.sh と references/tree-details.md のフェンスの回帰テスト。
//
// 検証する契約: CLAUDE.md に置き場所の宣言があればそれだけを使う（declared・危ない宣言は error-declared で止める）。
// 無ければ書く先は「ある方」。docs/repo-structure/ があれば split
// （両方あっても split・stderr に警告）、docs/repo-structure-details.md だけなら details、どちらも無ければ claude
// （従来どおり・何も作らない）。--base では変更のあったトップレベルのディレクトリごとに書く先を返し、split で
// 対応するファイルが無いものは、BASE に既にあったなら skip、新しいなら ask。
// CLAUDE.md が 20000 バイトを超えると警告するが止めない（バイトで数える）。
// 書く先がリポジトリの外へ逃げる構成・--base で --root が git のトップでない・wc の失敗は止める。
// 読み取り専用。/bin/bash（3.2）と PATH の bash で流す。
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalPrefix, fillSkillDir, makeSkillDir, plantDecoys, safeTmpBase } from './lib/skill-dir.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = join(HERE, '..', '..', '..', 'skills', 'update-docs')
const SCRIPT = join(SKILL_DIR, 'scripts', 'tree-dest.sh')
const SKILL = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
const REF = readFileSync(join(SKILL_DIR, 'references', 'tree-details.md'), 'utf8')

const pathBash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// 回す bash。実体で重複を除く（skill-fences.test.mjs と同じ。スキルは個別に配布されるため import せず複製する）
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

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
}

const parents = []
after(() => { for (const p of parents) rmSync(p, { recursive: true, force: true }) })

// <parent>/work を作業ディレクトリとして返す（外側に <parent>/outside.md を置けるようにする）。
function makeRoot(claude = '# CLAUDE.md\n') {
  const parent = mkdtempSync(join(safeTmpBase(), 'update-docs-tree-test-'))
  parents.push(parent)
  const root = join(parent, 'work')
  mkdirSync(root)
  if (claude !== null) writeFileSync(join(root, 'CLAUDE.md'), claude)
  return root
}

const put = (root, rel, body = 'x\n') => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), body)
}

const runScript = (bash, args) => spawnSync(bash, [SCRIPT, ...args], { encoding: 'utf8', env: GIT_ENV })
const lines = (r) => r.stdout.trim().split('\n')
const last = (r) => lines(r).pop()

// ルート配下の全ファイルの内容のハッシュ（読み取り専用であることの確認用）。
function snapshot(root) {
  const out = {}
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.name === '.git') continue
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) out[p] = createHash('sha256').update(readFileSync(p)).digest('hex')
    }
  }
  walk(root)
  return out
}

// 2 コミットの git リポジトリにする。first の後に changed のファイルを足して second を作り、first の hash を返す。
function gitRepo(root, changed) {
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env: GIT_ENV })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', 'first')
  const first = git('rev-parse', 'HEAD').trim()
  for (const rel of changed) put(root, rel)
  git('add', '-A')
  git('commit', '-q', '-m', 'second')
  return first
}

// 偽のコマンド（終了コード 2 で何も出さない）を置いたディレクトリを PATH の先頭にした環境を返す。
// TMPDIR も専用の空ディレクトリにし、一時ファイルが残らないことを確かめられるようにする。
function fakeEnv(names) {
  const parent = mkdtempSync(join(safeTmpBase(), 'update-docs-tree-fake-'))
  parents.push(parent)
  const bin = join(parent, 'bin')
  const tmp = join(parent, 'tmp')
  mkdirSync(bin)
  mkdirSync(tmp)
  for (const n of names) {
    writeFileSync(join(bin, n), '#!/bin/sh\nexit 2\n')
    chmodSync(join(bin, n), 0o755)
  }
  return { env: { ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp }, tmp }
}

describe('tree-dest.sh: 移動先の判定', () => {
  for (const bash of BASHES) {
    it(`[${bash}] どちらも無ければ claude（従来どおり）で、docs を作らず何も変えない`, () => {
      const root = makeRoot()
      const before = snapshot(root)
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_CLAUDE_BYTES 12', 'UPDATE_DOCS_TREE_DEST claude'])
      assert.equal(r.stderr, '')
      assert.equal(existsSync(join(root, 'docs')), false)
      assert.deepEqual(snapshot(root), before)
    })

    it(`[${bash}] docs/repo-structure-details.md だけなら details`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md')
      const before = snapshot(root)
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), [
        'UPDATE_DOCS_TREE_FILE docs/repo-structure-details.md',
        'UPDATE_DOCS_CLAUDE_BYTES 12',
        'UPDATE_DOCS_TREE_DEST details',
      ])
      assert.deepEqual(snapshot(root), before)
    })

    it(`[${bash}] docs/repo-structure/ なら split で、*.md を名前順に返す（ディレクトリと他の拡張子は返さない）`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure/skills.md')
      put(root, 'docs/repo-structure/dev.md')
      put(root, 'docs/repo-structure/.github.md')
      put(root, 'docs/repo-structure/notes.txt')
      mkdirSync(join(root, 'docs/repo-structure/sub.md'))
      const before = snapshot(root)
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), [
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/.github.md',
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/dev.md',
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/skills.md',
        'UPDATE_DOCS_CLAUDE_BYTES 12',
        'UPDATE_DOCS_TREE_DEST split',
      ])
      assert.deepEqual(snapshot(root), before)
    })

    it(`[${bash}] 空の docs/repo-structure/ でも split（ファイルの行は出ない）`, () => {
      const root = makeRoot()
      mkdirSync(join(root, 'docs', 'repo-structure'), { recursive: true })
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_CLAUDE_BYTES 12', 'UPDATE_DOCS_TREE_DEST split'])
    })

    it(`[${bash}] 両方あれば split を優先し、stderr に書く先を出し、details のファイルは返さない`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md', 'details\n')
      put(root, 'docs/repo-structure/skills.md')
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST split')
      assert.ok(!r.stdout.includes('repo-structure-details.md'))
      assert.ok(r.stdout.includes('UPDATE_DOCS_TREE_FILE docs/repo-structure/skills.md\n'))
      assert.match(r.stderr, /両方がある/)
      assert.match(r.stderr, /docs\/repo-structure\/ を優先/)
    })
  }
})

describe('tree-dest.sh: --base による書く先の対応', () => {
  for (const bash of BASHES) {
    it(`[${bash}] details: 管理区間は CLAUDE.md、それ以外は details、ルート直下のファイルは対象外`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md')
      const base = gitRepo(root, ['skills/a/SKILL.md', '.claude/agents/x.md', '.agents/skills/r/SKILL.md', 'dev/a/tests/t.mjs', 'README.md'])
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), [
        'UPDATE_DOCS_TREE_FILE docs/repo-structure-details.md',
        'UPDATE_DOCS_TREE_MAP .agents CLAUDE.md',
        'UPDATE_DOCS_TREE_MAP .claude CLAUDE.md',
        'UPDATE_DOCS_TREE_MAP dev docs/repo-structure-details.md',
        'UPDATE_DOCS_TREE_MAP skills docs/repo-structure-details.md',
        'UPDATE_DOCS_CLAUDE_BYTES 12',
        'UPDATE_DOCS_TREE_DEST details',
      ])
    })

    it(`[${bash}] split: 変更のあったディレクトリのファイルだけを返し、無い新しいディレクトリは ask`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure/skills.md')
      put(root, 'docs/repo-structure/dev.md')
      put(root, 'docs/repo-structure/.claude.md')
      const base = gitRepo(root, ['skills/a/scripts/x.sh', 'newdir/a.txt', '.claude/rules/r.md', '.codex/agents/a.toml'])
      const before = snapshot(root)
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      const maps = lines(r).filter((l) => l.startsWith('UPDATE_DOCS_TREE_MAP '))
      assert.deepEqual(maps, [
        'UPDATE_DOCS_TREE_MAP .claude CLAUDE.md',
        'UPDATE_DOCS_TREE_MAP .claude docs/repo-structure/.claude.md',
        'UPDATE_DOCS_TREE_MAP .codex CLAUDE.md',
        'UPDATE_DOCS_TREE_MAP newdir ask',
        'UPDATE_DOCS_TREE_MAP skills docs/repo-structure/skills.md',
      ])
      assert.ok(!r.stdout.includes('MAP dev '), '変更の無いディレクトリは返さない')
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST split')
      assert.equal(existsSync(join(root, 'docs/repo-structure/newdir.md')), false, 'ファイルを作らない')
      assert.deepEqual(snapshot(root), before)
    })

    it(`[${bash}] split: BASE に既にあったディレクトリでファイルが無いものは skip（人に尋ねない）、新しいものだけ ask`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure/skills.md')
      put(root, '.github/workflows/ci.yml')
      put(root, 'tools/a.sh')
      // update-docs 自身が docs/repo-structure/*.md を書き換えた次の回と、既存の .github・tools の変更を再現する
      const base = gitRepo(root, ['docs/repo-structure/skills.md.tmp', '.github/workflows/new.yml', 'tools/b.sh', 'brandnew/x.md'])
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r).filter((l) => l.startsWith('UPDATE_DOCS_TREE_MAP ')), [
        'UPDATE_DOCS_TREE_MAP .github skip',
        'UPDATE_DOCS_TREE_MAP brandnew ask',
        'UPDATE_DOCS_TREE_MAP docs skip',
        'UPDATE_DOCS_TREE_MAP tools skip',
      ])
      assert.equal(existsSync(join(root, 'docs/repo-structure/brandnew.md')), false)
    })

    it(`[${bash}] claude（移動先なし）では --base を渡しても MAP を出さない`, () => {
      const root = makeRoot()
      const base = gitRepo(root, ['skills/a/SKILL.md'])
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_CLAUDE_BYTES 12', 'UPDATE_DOCS_TREE_DEST claude'])
    })

    it(`[${bash}] 名前に使えない文字を含むトップレベルのディレクトリは書く先を返さず stderr で人へ回す`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure/skills.md')
      const base = gitRepo(root, ['a b/x.md', 'skills/a/SKILL.md'])
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r).filter((l) => l.startsWith('UPDATE_DOCS_TREE_MAP ')), ['UPDATE_DOCS_TREE_MAP skills docs/repo-structure/skills.md'])
      assert.match(r.stderr, /1 件/)
    })

    it(`[${bash}] 移動（rename）は移動元と移動先の両方のディレクトリを返す`, () => {
      for (const [docs, want] of [
        ['docs/repo-structure/old.md', ['UPDATE_DOCS_TREE_MAP new ask', 'UPDATE_DOCS_TREE_MAP old docs/repo-structure/old.md']],
        ['docs/repo-structure-details.md', ['UPDATE_DOCS_TREE_MAP new docs/repo-structure-details.md', 'UPDATE_DOCS_TREE_MAP old docs/repo-structure-details.md']],
      ]) {
        const root = makeRoot()
        put(root, docs)
        put(root, 'old/a.txt', 'same content for rename detection\n'.repeat(20))
        const git = (...a) => {
          const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env: GIT_ENV })
          assert.equal(r.status, 0, r.stderr)
          return r.stdout
        }
        git('init', '-q')
        git('add', '-A')
        git('commit', '-q', '-m', 'first')
        const base = git('rev-parse', 'HEAD').trim()
        mkdirSync(join(root, 'new'))
        renameSync(join(root, 'old/a.txt'), join(root, 'new/a.txt'))
        git('add', '-A')
        git('commit', '-q', '-m', 'move')
        const r = runScript(bash, ['--root', root, '--base', base])
        assert.equal(r.status, 0, r.stderr)
        assert.deepEqual(lines(r).filter((l) => l.startsWith('UPDATE_DOCS_TREE_MAP ')), want, docs)
      }
    })

    it(`[${bash}] 存在しない BASE は error-git（終了コード 4）`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md')
      gitRepo(root, ['skills/a/SKILL.md'])
      const r = runScript(bash, ['--root', root, '--base', 'f'.repeat(40)])
      assert.equal(r.status, 4)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-git'])
    })
  }
})

describe('tree-dest.sh: CLAUDE.md の 20000 バイト境界', () => {
  for (const bash of BASHES) {
    for (const [name, body, warn] of [
      ['20000 バイトちょうどは警告しない', 'a'.repeat(19999) + '\n', false],
      ['20001 バイトは警告し、止めない', 'a'.repeat(20000) + '\n', true],
      ['マルチバイト: 6667 文字・20001 バイトはバイトで数えて警告する', '日'.repeat(6667), true],
      ['マルチバイト: 6666 文字・19998 バイトは警告しない', '日'.repeat(6666), false],
    ]) {
      it(`[${bash}] ${name}`, () => {
        const root = makeRoot(body)
        const bytes = Buffer.byteLength(body)
        for (const docs of [null, 'docs/repo-structure-details.md']) {
          if (docs) put(root, docs)
          const r = runScript(bash, ['--root', root])
          assert.equal(r.status, 0, r.stderr)
          assert.ok(r.stdout.includes(`UPDATE_DOCS_CLAUDE_BYTES ${bytes}\n`), r.stdout)
          if (warn) {
            assert.match(r.stderr, /警告: CLAUDE\.md が \d+ バイトで 20000 バイトを超えた/)
            assert.match(r.stderr, new RegExp(`超過 ${bytes - 20000} バイト`))
            assert.match(r.stderr, /docs へ移す/)
          } else {
            assert.equal(r.stderr, '')
          }
        }
        assert.equal(statSync(join(root, 'CLAUDE.md')).size, bytes, 'CLAUDE.md は変えない')
      })
    }
  }
})

describe('tree-dest.sh: 止める条件', () => {
  for (const bash of BASHES) {
    it(`[${bash}] 引数の誤りは error-usage（1）`, () => {
      const root = makeRoot()
      for (const args of [[], ['--root'], ['--x'], ['--root', root, '--base', 'abc'], ['--root', root, '--base', 'A'.repeat(40)], ['--root', root, '--base', `${'a'.repeat(40)};x`]]) {
        const r = runScript(bash, args)
        assert.equal(r.status, 1, JSON.stringify(args))
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-usage'])
      }
    })

    it(`[${bash}] ルートが無い・CLAUDE.md が無いときは 2`, () => {
      const root = makeRoot(null)
      let r = runScript(bash, ['--root', join(root, 'nope')])
      assert.equal(r.status, 2)
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST error-root')
      r = runScript(bash, ['--root', root])
      assert.equal(r.status, 2)
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST error-no-claude')
    })

    it(`[${bash}] 書く先の実体がリポジトリの外なら error-symlink（3）で、外のファイルを変えない`, () => {
      const cases = [
        ['details のファイルが外を指す', (root, out) => { mkdirSync(join(root, 'docs')); symlinkSync(out, join(root, 'docs/repo-structure-details.md')) }],
        ['split のディレクトリが外を指す', (root, out) => { mkdirSync(join(root, 'docs')); symlinkSync(dirname(out), join(root, 'docs/repo-structure')) }],
        ['split の中のファイルが外を指す', (root, out) => { mkdirSync(join(root, 'docs/repo-structure'), { recursive: true }); symlinkSync(out, join(root, 'docs/repo-structure/skills.md')) }],
        ['壊れたリンク', (root) => { mkdirSync(join(root, 'docs')); symlinkSync('nowhere.md', join(root, 'docs/repo-structure-details.md')) }],
        ['CLAUDE.md が外を指す', (root, out) => { rmSync(join(root, 'CLAUDE.md')); symlinkSync(out, join(root, 'CLAUDE.md')) }],
        ['CLAUDE.md と AGENTS.md が同じファイル', (root) => { symlinkSync('CLAUDE.md', join(root, 'AGENTS.md')) }],
      ]
      for (const [name, setup] of cases) {
        const root = makeRoot()
        const out = join(dirname(root), 'outside.md')
        writeFileSync(out, 'outside\n')
        setup(root, out)
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 3, `${name}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-symlink'], name)
        assert.equal(readFileSync(out, 'utf8'), 'outside\n', name)
      }
    })

    it(`[${bash}] docs 側のファイルが AGENTS.md・CLAUDE.md と同じファイル（symlink・ハードリンク）なら error-symlink（3）で、どちらも変えない`, () => {
      const cases = [
        ['details が AGENTS.md への symlink', (root) => { mkdirSync(join(root, 'docs')); symlinkSync('../AGENTS.md', join(root, 'docs/repo-structure-details.md')) }],
        ['details が AGENTS.md のハードリンク', (root) => { mkdirSync(join(root, 'docs')); linkSync(join(root, 'AGENTS.md'), join(root, 'docs/repo-structure-details.md')) }],
        ['split のファイルが AGENTS.md への symlink', (root) => { mkdirSync(join(root, 'docs/repo-structure'), { recursive: true }); symlinkSync('../../AGENTS.md', join(root, 'docs/repo-structure/skills.md')) }],
        ['split のファイルが AGENTS.md のハードリンク', (root) => { mkdirSync(join(root, 'docs/repo-structure'), { recursive: true }); linkSync(join(root, 'AGENTS.md'), join(root, 'docs/repo-structure/skills.md')) }],
        ['details が CLAUDE.md への symlink', (root) => { mkdirSync(join(root, 'docs')); symlinkSync('../CLAUDE.md', join(root, 'docs/repo-structure-details.md')) }],
        ['split のファイルが CLAUDE.md のハードリンク', (root) => { mkdirSync(join(root, 'docs/repo-structure'), { recursive: true }); linkSync(join(root, 'CLAUDE.md'), join(root, 'docs/repo-structure/skills.md')) }],
      ]
      for (const [name, setup] of cases) {
        const root = makeRoot()
        writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md\n')
        setup(root)
        const before = snapshot(root)
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 3, `${name}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-symlink'], name)
        assert.deepEqual(snapshot(root), before, name)
      }
    })

    it(`[${bash}] docs/repo-structure が壊れたリンク・ファイルへのリンクなら error-symlink（3）で、details や claude へ流れない`, () => {
      const cases = [
        ['壊れたリンク', (root) => { mkdirSync(join(root, 'docs')); symlinkSync('nowhere', join(root, 'docs/repo-structure')) }],
        ['壊れたリンク（details もある）', (root) => { put(root, 'docs/repo-structure-details.md'); symlinkSync('nowhere', join(root, 'docs/repo-structure')) }],
        ['リポジトリ内の通常ファイルへのリンク', (root) => { put(root, 'notes/a.md'); mkdirSync(join(root, 'docs')); symlinkSync('../notes/a.md', join(root, 'docs/repo-structure')) }],
        ['ループするリンク', (root) => { mkdirSync(join(root, 'docs')); symlinkSync('repo-structure', join(root, 'docs/repo-structure')) }],
      ]
      for (const [name, setup] of cases) {
        const root = makeRoot()
        setup(root)
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 3, `${name}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-symlink'], name)
      }
    })

    it(`[${bash}] split のファイル名に空白・* ・[ を含んでも 1 行が割れず、glob 展開されず、has_file も正しく照合する`, () => {
      const root = makeRoot()
      for (const n of ['a b.md', '*.md', '[x].md', 'x.md', 'skills.md']) put(root, `docs/repo-structure/${n}`)
      const base = gitRepo(root, ['skills/a/SKILL.md', 'x/y.txt', 'newdir/z.txt'])
      // 作業ディレクトリを split のディレクトリにし、未引用の展開があれば *.md・[x].md が実ファイルへ展開されるようにする
      const r = spawnSync(bash, [SCRIPT, '--root', root, '--base', base], { cwd: join(root, 'docs/repo-structure'), encoding: 'utf8', env: GIT_ENV })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), [
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/*.md',
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/[x].md',
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/a b.md',
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/skills.md',
        'UPDATE_DOCS_TREE_FILE docs/repo-structure/x.md',
        'UPDATE_DOCS_TREE_MAP newdir ask',
        'UPDATE_DOCS_TREE_MAP skills docs/repo-structure/skills.md',
        'UPDATE_DOCS_TREE_MAP x docs/repo-structure/x.md',
        'UPDATE_DOCS_CLAUDE_BYTES 12',
        'UPDATE_DOCS_TREE_DEST split',
      ])
    })

    it(`[${bash}] split の列挙で find・sort が失敗したら error-list（4）で止め、空の一覧で成功しない。一時ファイルを残さない`, () => {
      for (const cmd of ['find', 'sort']) {
        const root = makeRoot()
        put(root, 'docs/repo-structure/skills.md')
        const { env, tmp } = fakeEnv([cmd])
        const r = spawnSync(bash, [SCRIPT, '--root', root], { encoding: 'utf8', env })
        assert.equal(r.status, 4, `${cmd}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-list'], cmd)
        assert.deepEqual(readdirSync(tmp), [], `${cmd}: 一時ファイルが残った`)
      }
    })

    it(`[${bash}] --base のディレクトリの整列で sort が失敗したら error-list（4）で止め、MAP を出さずに成功しない`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md')
      const base = gitRepo(root, ['skills/a/SKILL.md'])
      const { env, tmp } = fakeEnv(['sort'])
      const r = spawnSync(bash, [SCRIPT, '--root', root, '--base', base], { encoding: 'utf8', env })
      assert.equal(r.status, 4, `${r.stdout}${r.stderr}`)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-list'])
      assert.deepEqual(readdirSync(tmp), [], '一時ファイルが残った')
    })

    it(`[${bash}] 成功したときも一時ファイルを残さない`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure/skills.md')
      const base = gitRepo(root, ['skills/a/SKILL.md'])
      const { env, tmp } = fakeEnv([])
      const r = spawnSync(bash, [SCRIPT, '--root', root, '--base', base], { encoding: 'utf8', env })
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(readdirSync(tmp), [])
    })

    it(`[${bash}] リポジトリ内を指すリンクは受け付ける`, () => {
      const root = makeRoot()
      put(root, 'notes/details.md')
      mkdirSync(join(root, 'docs'))
      symlinkSync('../notes/details.md', join(root, 'docs/repo-structure-details.md'))
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST details')
    })

    it(`[${bash}] docs/repo-structure がリポジトリ内のディレクトリへのリンクなら split`, () => {
      const root = makeRoot()
      put(root, 'notes/tree/skills.md')
      mkdirSync(join(root, 'docs'))
      symlinkSync('../notes/tree', join(root, 'docs/repo-structure'))
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_FILE docs/repo-structure/skills.md', 'UPDATE_DOCS_CLAUDE_BYTES 12', 'UPDATE_DOCS_TREE_DEST split'])
    })
  }
})

// ---- references/tree-details.md のフェンス ----
const fences = [...REF.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1])
const BASE_PH = "BASE_HASH='<Step 1 の BASE_COMMIT の値>'"

describe('references/tree-details.md のフェンスと SKILL.md の索引', () => {
  it('フェンスは 1 つで、規約の正規形を含み、作業ディレクトリ相対の探索を含まない', () => {
    assert.equal(fences.length, 1)
    assert.ok(fences[0].includes(canonicalPrefix('tree-dest.sh')))
    assert.ok(fences[0].includes(BASE_PH))
    for (const bad of ['for CANDIDATE', 'skills/update-docs/scripts', '.agents/skills/update-docs', '.claude/skills/update-docs']) {
      assert.ok(!fences[0].includes(bad), bad)
    }
  })

  it('SKILL.md に索引の行（Step 3 の前に必ず読む）と Step 3 の分岐・止める条件がある', () => {
    const index = SKILL.split('\n').find((l) => l.includes('`references/tree-details.md` |'))
    assert.ok(index, '参照索引に tree-details.md の行が無い')
    assert.match(index, /必ず読む/)
    const step3 = SKILL.slice(SKILL.indexOf('#### Repository Structure の更新'), SKILL.indexOf('#### その他の更新対象'))
    for (const word of ['`claude`', '`details`', '`split`', '`error-*`', '`ask`', '`skip`', '20,000 バイト', 'docs/repo-structure-details.md', 'docs/repo-structure/<dir>.md', '書かずに報告して止める']) {
      assert.ok(step3.includes(word), word)
    }
  })

  for (const bash of BASHES) {
    it(`[${bash}] SKILL_DIR 基準で動き、作業ディレクトリの囮を実行しない。BASE の有無と不正値を扱う`, () => {
      const root = makeRoot()
      const parent = dirname(root)
      mkdirSync(join(parent, 'marks'))
      const marks = plantDecoys(root, join(parent, 'marks'))
      const dir = makeSkillDir(join(parent, 'trusted'))
      put(root, 'docs/repo-structure/skills.md')
      const base = gitRepo(root, ['skills/a/SKILL.md', 'newdir/x.md'])
      const run = (baseValue, skillDir = dir) => {
        const script = fillSkillDir(fences[0], skillDir).replace(BASE_PH, () => `BASE_HASH='${baseValue}'`)
        const r = spawnSync(bash, ['-c', script], { cwd: root, encoding: 'utf8', env: GIT_ENV })
        for (const m of marks) assert.equal(existsSync(m), false, `作業ディレクトリの囮が実行された: ${m}`)
        return r
      }
      const withBase = run(base)
      assert.equal(withBase.status, 0, withBase.stderr)
      assert.equal(last(withBase), 'UPDATE_DOCS_TREE_DEST split')
      assert.match(withBase.stdout, /^UPDATE_DOCS_TREE_MAP newdir ask$/m)
      assert.match(withBase.stdout, /^UPDATE_DOCS_TREE_MAP skills docs\/repo-structure\/skills\.md$/m)

      const initial = run('')
      assert.equal(initial.status, 0, initial.stderr)
      assert.ok(!initial.stdout.includes('UPDATE_DOCS_TREE_MAP'), '初回は MAP を出さない')

      for (const value of ['<Step 1 の BASE_COMMIT の値>', '--output=pwned', `${base}; touch pwned`, '$(touch pwned)', 'a'.repeat(39)]) {
        const bad = run(value)
        assert.equal(bad.status, 1, value)
        assert.equal(bad.stdout, '', value)
        assert.equal(existsSync(join(root, 'pwned')), false, value)
      }

      for (const badDir of ['<このスキルの SKILL.md があるディレクトリの絶対パス>', 'skills/update-docs', `${dir}/..`, `${dir}//`, makeSkillDir(join(parent, 'nots'), { scripts: [] })]) {
        const r = run(base, badDir)
        assert.equal(r.status, 1, badDir)
        assert.match(r.stderr, /エラー/)
        assert.equal(r.stdout, '')
      }
    })
  }
})

// ---- CLAUDE.md の宣言（declared） ----
const DECL = (rest) => `<!-- update-docs:tree-details ${rest} -->`
const claudeWith = (...decls) => `# CLAUDE.md\n\n${decls.join('\n')}\n`

describe('tree-dest.sh: CLAUDE.md の宣言', () => {
  for (const bash of BASHES) {
    it(`[${bash}] 宣言があれば declared で、宣言の順にファイルを返す（--base なしは MAP を出さない）。何も変えない`, () => {
      const root = makeRoot(claudeWith(DECL('docs/architecture/repo-structure-details.md'), DECL('.claude/rules/repo-structure.md skills dev')))
      put(root, 'docs/architecture/repo-structure-details.md')
      put(root, '.claude/rules/repo-structure.md')
      const before = snapshot(root)
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r).slice(0, 2), [
        'UPDATE_DOCS_TREE_FILE docs/architecture/repo-structure-details.md',
        'UPDATE_DOCS_TREE_FILE .claude/rules/repo-structure.md',
      ])
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST declared')
      assert.ok(!r.stdout.includes('UPDATE_DOCS_TREE_MAP'))
      assert.equal(r.stderr, '')
      assert.deepEqual(snapshot(root), before)
    })

    it(`[${bash}] --base: 名指しした宣言 → 受け皿（ディレクトリなし）→ skip / ask の順。管理区間は CLAUDE.md と名指しした宣言だけ`, () => {
      const root = makeRoot(claudeWith(
        DECL('.claude/rules/repo-structure.md'),
        DECL('docs/repo-structure/crates-core.md crates .claude'),
        DECL('docs/repo-structure/misc-dirs.md tools templates'),
        DECL('docs/repo-structure/crates-http.md crates'),
      ))
      for (const f of ['.claude/rules/repo-structure.md', 'docs/repo-structure/crates-core.md', 'docs/repo-structure/misc-dirs.md', 'docs/repo-structure/crates-http.md', 'tools/a.sh', '.github/ci.yml']) put(root, f)
      const base = gitRepo(root, ['crates/core/src/lib.rs', 'tools/b.sh', '.claude/agents/x.md', '.codex/agents/a.toml', '.github/new.yml', 'newdir/x.md'])
      const before = snapshot(root)
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r).filter((l) => l.startsWith('UPDATE_DOCS_TREE_MAP ')), [
        'UPDATE_DOCS_TREE_MAP .claude CLAUDE.md',
        'UPDATE_DOCS_TREE_MAP .claude docs/repo-structure/crates-core.md',
        'UPDATE_DOCS_TREE_MAP .codex CLAUDE.md',
        'UPDATE_DOCS_TREE_MAP .github .claude/rules/repo-structure.md',
        'UPDATE_DOCS_TREE_MAP crates docs/repo-structure/crates-core.md',
        'UPDATE_DOCS_TREE_MAP crates docs/repo-structure/crates-http.md',
        'UPDATE_DOCS_TREE_MAP newdir .claude/rules/repo-structure.md',
        'UPDATE_DOCS_TREE_MAP tools docs/repo-structure/misc-dirs.md',
      ])
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST declared')
      assert.deepEqual(snapshot(root), before)
    })

    it(`[${bash}] --base: 受け皿が無ければ、名指しの無いディレクトリは BASE にあれば skip・新しければ ask`, () => {
      const root = makeRoot(claudeWith(DECL('docs/repo-structure/crates-core.md crates')))
      put(root, 'docs/repo-structure/crates-core.md')
      put(root, 'tools/a.sh')
      const base = gitRepo(root, ['crates/core/a.rs', 'tools/b.sh', 'brandnew/x.md'])
      const r = runScript(bash, ['--root', root, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r).filter((l) => l.startsWith('UPDATE_DOCS_TREE_MAP ')), [
        'UPDATE_DOCS_TREE_MAP brandnew ask',
        'UPDATE_DOCS_TREE_MAP crates docs/repo-structure/crates-core.md',
        'UPDATE_DOCS_TREE_MAP tools skip',
      ])
    })

    it(`[${bash}] 宣言は split・details より優先し、stderr に自動判定を使わないことを出す。宣言していないファイルは返さない`, () => {
      const root = makeRoot(claudeWith(DECL('docs/repo-structure/crates-core.md crates')))
      put(root, 'docs/repo-structure/crates-core.md')
      put(root, 'docs/repo-structure/skills.md')
      put(root, 'docs/repo-structure-details.md')
      const r = runScript(bash, ['--root', root])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_FILE docs/repo-structure/crates-core.md', 'UPDATE_DOCS_CLAUDE_BYTES ' + statSync(join(root, 'CLAUDE.md')).size, 'UPDATE_DOCS_TREE_DEST declared'])
      assert.match(r.stderr, /宣言があるため/)
    })

    it(`[${bash}] コードフェンスの中の宣言・行頭が <!-- でない言及は読まない（従来の判定のまま）。CRLF の改行は受け付ける`, () => {
      const fenced = makeRoot(`# CLAUDE.md\n\n\`\`\`markdown\n${DECL('docs/nope.md')}\n\`\`\`\n\n~~~~\n${DECL('docs/nope2.md')}\n~~~\n~~~~\n\n- 例: \`${DECL('docs/nope3.md')}\`\n`)
      put(fenced, 'docs/repo-structure-details.md')
      let r = runScript(bash, ['--root', fenced])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST details')

      const crlf = makeRoot(`# CLAUDE.md\r\n${DECL('docs/a.md')}\r\n`)
      put(crlf, 'docs/a.md')
      r = runScript(bash, ['--root', crlf])
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(lines(r)[0], 'UPDATE_DOCS_TREE_FILE docs/a.md')
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST declared')
    })

    it(`[${bash}] バッククォートのフェンスは情報文字列にバッククォートを含まない行だけ。チルダのフェンスは情報文字列を問わない`, () => {
      // 行頭のインラインコード（情報文字列にバッククォートを含む）はフェンスを開かず、後ろの宣言を読む
      for (const opener of ['```js `x`', '```inline```', '  ```` a`b']) {
        const root = makeRoot(`# CLAUDE.md\n\n${opener}\n${DECL('docs/a.md')}\n`)
        put(root, 'docs/a.md')
        put(root, 'docs/repo-structure-details.md')
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 0, `${opener}: ${r.stderr}`)
        assert.deepEqual(lines(r)[0], 'UPDATE_DOCS_TREE_FILE docs/a.md', opener)
        assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST declared', opener)
      }
      // 開くフェンスは従来どおり中の宣言を読まない。閉じるのは同じ文字で長さが開始以上の行だけ
      const hidden = [
        `~~~ a\`b\n${DECL('docs/nope.md')}\n~~~\n`,
        `~~~\n\`\`\`\n${DECL('docs/nope.md')}\n~~~\n`,
        `\`\`\`\`js\n\`\`\`\n${DECL('docs/nope.md')}\n\`\`\`\`\n`,
        `\`\`\`js\n\`\`\`js \`x\`\n${DECL('docs/nope.md')}\n\`\`\`\n`,
      ]
      for (const body of hidden) {
        const root = makeRoot(`# CLAUDE.md\n\n${body}`)
        put(root, 'docs/repo-structure-details.md')
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 0, `${body}: ${r.stderr}`)
        assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST details', body)
      }
    })

    it(`[${bash}] .git・.agents・.codex の判定は大文字小文字を問わず error-declared（3）で止める（.git はどの成分でも）`, () => {
      const cases = [
        ['.GIT/a.md', /\.git の中/],
        ['.Git/a.md', /\.git の中/],
        ['docs/.GIT/x.md', /\.git の中/],
        ['docs/.Git/x.md', /\.git の中/],
        ['docs/sub/.gIT/x.md', /\.git の中/],
        ['.Agents/skills/update-docs/SKILL.md', /\.agents・\.codex の中/],
        ['.AGENTS/a.md', /\.agents・\.codex の中/],
        ['.CODEX/a.md', /\.agents・\.codex の中/],
        ['.Codex/agents/a.md', /\.agents・\.codex の中/],
      ]
      for (const [p, reason] of cases) {
        const root = makeRoot(claudeWith(DECL(p)))
        put(root, p)
        const before = snapshot(root)
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 3, `${p}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-declared'], p)
        assert.match(r.stderr, reason, p)
        assert.deepEqual(snapshot(root), before, p)
      }
    })

    it(`[${bash}] 危ない・形の違う宣言は error-declared（3）で止め、値を stderr に出さず何も変えない`, () => {
      const cases = [
        ['.. の成分', DECL('docs/../outside.md'), (root) => put(root, 'docs/x.md')],
        ['リポジトリの外（..）', DECL('../outside.md'), () => {}],
        ['絶対パス', DECL('/etc/hosts.md'), () => {}],
        ['. の成分', DECL('docs/./a.md'), (root) => put(root, 'docs/a.md')],
        ['空の成分', DECL('docs//a.md'), (root) => put(root, 'docs/a.md')],
        ['末尾の /', DECL('docs/a.md/'), (root) => put(root, 'docs/a.md')],
        ['存在しない', DECL('docs/missing.md'), () => {}],
        ['ディレクトリ', DECL('docs/dir.md'), (root) => mkdirSync(join(root, 'docs/dir.md'), { recursive: true })],
        ['.md で終わらない', DECL('docs/a.txt'), (root) => put(root, 'docs/a.txt')],
        ['ファイルが symlink（リポジトリ内）', DECL('docs/link.md'), (root) => { put(root, 'docs/real.md'); symlinkSync('real.md', join(root, 'docs/link.md')) }],
        ['途中のディレクトリが symlink', DECL('alias/a.md'), (root) => { put(root, 'docs/a.md'); symlinkSync('docs', join(root, 'alias')) }],
        ['symlink の先がリポジトリの外', DECL('docs/out.md'), (root) => { mkdirSync(join(root, 'docs')); symlinkSync(join(dirname(root), 'outside.md'), join(root, 'docs/out.md')) }],
        ['CLAUDE.md 自身', DECL('CLAUDE.md'), () => {}],
        ['AGENTS.md 自身', DECL('AGENTS.md'), () => {}],
        ['下の階層の claude.md（大文字小文字違い）', DECL('sub/claude.md'), (root) => put(root, 'sub/claude.md')],
        ['CLAUDE.md のハードリンク', DECL('docs/h.md'), (root) => { mkdirSync(join(root, 'docs')); linkSync(join(root, 'CLAUDE.md'), join(root, 'docs/h.md')) }],
        ['AGENTS.md のハードリンク', DECL('docs/h.md'), (root) => { mkdirSync(join(root, 'docs')); linkSync(join(root, 'AGENTS.md'), join(root, 'docs/h.md')) }],
        ['.git の中', DECL('.git/a.md'), (root) => put(root, '.git/a.md')],
        ['.agents の中', DECL('.agents/skills/x/a.md'), (root) => put(root, '.agents/skills/x/a.md')],
        ['.codex の中', DECL('.codex/a.md'), (root) => put(root, '.codex/a.md')],
        ['同じパスの 2 重の宣言', `${DECL('docs/a.md skills')}\n${DECL('docs/a.md dev')}`, (root) => put(root, 'docs/a.md')],
        ['同じファイル（ハードリンク）の 2 つの宣言', `${DECL('docs/a.md')}\n${DECL('docs/b.md')}`, (root) => { put(root, 'docs/a.md'); linkSync(join(root, 'docs/a.md'), join(root, 'docs/b.md')) }],
        ['タブ', DECL('docs/a\tb.md'), () => {}],
        ['制御文字', DECL('docs/a\u0001.md'), () => {}],
        ['途中の CR', DECL('docs/a\r.md'), () => {}],
        ['空白を含むパス', DECL('docs/a b.md'), (root) => put(root, 'docs/a b.md')],
        ['ディレクトリ名に /', DECL('docs/a.md crates/core'), (root) => put(root, 'docs/a.md')],
        ['ディレクトリ名が ..', DECL('docs/a.md ..'), (root) => put(root, 'docs/a.md')],
        ['空白が 2 つ', DECL('docs/a.md  skills'), (root) => put(root, 'docs/a.md')],
        ['パスが無い', '<!-- update-docs:tree-details  -->', () => {}],
        ['--> の前に空白が無い', '<!-- update-docs:tree-details docs/a.md-->', (root) => put(root, 'docs/a.md')],
        ['<!-- の後に空白が無い', '<!--update-docs:tree-details docs/a.md -->', (root) => put(root, 'docs/a.md')],
        ['行頭に空白', `  ${DECL('docs/a.md')}`, (root) => put(root, 'docs/a.md')],
        ['正しい宣言の後の誤った宣言', `${DECL('docs/a.md')}\n${DECL('docs/../a.md')}`, (root) => put(root, 'docs/a.md')],
      ]
      for (const [name, decl, setup] of cases) {
        const root = makeRoot(claudeWith(decl))
        writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md\n')
        const out = join(dirname(root), 'outside.md')
        writeFileSync(out, 'outside\n')
        setup(root)
        const before = snapshot(root)
        const r = runScript(bash, ['--root', root])
        assert.equal(r.status, 3, `${name}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-declared'], name)
        assert.match(r.stderr, /CLAUDE\.md の \d+ 行目の宣言/, name)
        assert.ok(!/[\u0001\t\r]/.test(r.stderr), `${name}: 値を stderr に出した`)
        assert.deepEqual(snapshot(root), before, name)
        assert.equal(readFileSync(out, 'utf8'), 'outside\n', name)
      }
    })
  }
})

describe('tree-dest.sh: --root の検査とバイト数の失敗', () => {
  for (const bash of BASHES) {
    it(`[${bash}] --base のとき --root が git のトップでなければ error-root（2）、git の作業ツリーでなければ error-git（4）`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md')
      put(root, 'sub/CLAUDE.md')
      put(root, 'sub/docs/repo-structure-details.md')
      const base = gitRepo(root, ['skills/a/SKILL.md'])
      let r = runScript(bash, ['--root', join(root, 'sub'), '--base', base])
      assert.equal(r.status, 2, `${r.stdout}${r.stderr}`)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-root'])
      assert.match(r.stderr, /リポジトリのルート/)

      r = runScript(bash, ['--root', join(root, 'sub')])
      assert.equal(r.status, 0, '--base が無ければ git を使わないので従来どおり')

      const plain = makeRoot()
      put(plain, 'docs/repo-structure-details.md')
      r = runScript(bash, ['--root', plain, '--base', 'a'.repeat(40)])
      assert.equal(r.status, 4, `${r.stdout}${r.stderr}`)
      assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-git'])
    })

    it(`[${bash}] --root がトップへのリンクでも、物理パスが同じなら受け付ける`, () => {
      const root = makeRoot()
      put(root, 'docs/repo-structure-details.md')
      const base = gitRepo(root, ['skills/a/SKILL.md'])
      const alias = join(dirname(root), 'alias')
      symlinkSync(root, alias)
      const r = runScript(bash, ['--root', alias, '--base', base])
      assert.equal(r.status, 0, r.stderr)
      assert.equal(last(r), 'UPDATE_DOCS_TREE_DEST details')
    })

    it(`[${bash}] wc が失敗する・数でない値を出すときは error-command（4）で止め、バイト数の行を出さない。一時ファイルを残さない`, () => {
      for (const [name, body] of [['exit 2', '#!/bin/sh\nexit 2\n'], ['数でない出力', '#!/bin/sh\necho abc\n'], ['空の出力', '#!/bin/sh\nexit 0\n']]) {
        const root = makeRoot()
        put(root, 'docs/repo-structure-details.md')
        const base = gitRepo(root, ['skills/a/SKILL.md'])
        const { env, tmp } = fakeEnv([])
        const bin = env.PATH.split(':')[0]
        writeFileSync(join(bin, 'wc'), body)
        chmodSync(join(bin, 'wc'), 0o755)
        const r = spawnSync(bash, [SCRIPT, '--root', root, '--base', base], { encoding: 'utf8', env })
        assert.equal(r.status, 4, `${name}: ${r.stdout}${r.stderr}`)
        assert.deepEqual(lines(r), ['UPDATE_DOCS_TREE_DEST error-command'], name)
        assert.deepEqual(readdirSync(tmp), [], `${name}: 一時ファイルが残った`)
      }
    })
  }
})
