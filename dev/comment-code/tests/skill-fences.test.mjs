// skill-fences.test.mjs — references/trim-mode.md のスクリプト呼び出しフェンスが、規約の正規形どおりに動くことの回帰テスト。
// 契約: フェンスは SKILL_DIR（読み込んだ SKILL.md のディレクトリ）の scripts/ だけを実行する。作業ディレクトリの 3 レイアウトに
// 同名の囮があっても実行せず、ユーザー領域・空白・symlink のスキルディレクトリでも動く。SKILL_DIR が不正・スクリプトが無ければ
// スクリプトを起動せずに exit 1 で止まる。フェンスは trim-mode.md から抜き出し、プレースホルダだけを埋めて実行する。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, SKILL, cleanup, git, makeRepo, tmp, write } from './lib/harness.mjs'
import { canonicalFence, fillSkillDir, fillTarget, makeSkillDir, plantDecoys } from './lib/skill-dir.mjs'

after(cleanup)

const TRIM = readFileSync(join(SKILL, 'references', 'trim-mode.md'), 'utf8')
const SKILL_MD = readFileSync(join(SKILL, 'SKILL.md'), 'utf8')
const fences = [...TRIM.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1]).filter((f) => f.includes('SKILL_DIR='))
const [scanFence, verifyFence] = fences
const hasZsh = spawnSync('zsh', ['-c', 'true']).status === 0

// 作業ディレクトリに囮を置いた一時リポジトリと、その外の信頼済みスキルディレクトリを作る。
function setup(files, skillOpts) {
  const { root, env } = makeRepo(files)
  const parent = tmp('cc-fence-')
  mkdirSync(join(parent, 'marks'))
  const marks = plantDecoys(root, join(parent, 'marks'))
  // 囮は追跡済みにする（未追跡のままだと verify が TARGET 外の変更として NG にする）
  git(root, ['add', '-A'], env)
  git(root, ['commit', '-qm', 'decoys'], env)
  const dir = makeSkillDir(join(parent, 'trusted'), skillOpts)
  return { root, env, marks, dir }
}
function run(shell, ctx, fence, { dir = ctx.dir, target = 'src', base } = {}) {
  const script = fillTarget(fence.includes("SKILL_DIR='<") ? fillSkillDir(fence, dir) : fence, target, base)
  const r = spawnSync(shell, ['-c', script], { cwd: ctx.root, env: ctx.env, encoding: 'utf8' })
  for (const m of ctx.marks) assert.equal(existsSync(m), false, `作業ディレクトリの囮が実行された: ${m}`)
  return r
}

describe('trim-mode.md のフェンスの形', () => {
  it('スクリプトを呼ぶ bash フェンスは 2 つ（scan・verify）', () => {
    assert.equal(fences.length, 2)
    assert.match(scanFence, /trim-scan\.sh/)
    assert.match(verifyFence, /trim-verify\.sh/)
  })
  it('両フェンスが規約の正規形（存在確認まで）を逐語で含む。照合が空振りしていない', () => {
    assert.ok(scanFence.includes(canonicalFence('trim-scan.sh')))
    assert.ok(verifyFence.includes(canonicalFence('trim-verify.sh')))
    assert.ok(!scanFence.includes(canonicalFence('trim-scan.sh').replace('*/../*|', '')))
  })
  it('起動行は引数つきで SCRIPT を実行し、3 レイアウト探索や dirname 解決を含まない', () => {
    assert.match(scanFence, /^bash "\$\{SCRIPT\}" "\$\{TARGET\}"$/m)
    assert.match(verifyFence, /^bash "\$\{SCRIPT\}" "\$\{TARGET\}" "\$\{BASE\}"$/m)
    for (const f of fences) {
      for (const bad of ['for CANDIDATE', 'skills/comment-code/scripts', '.agents/skills/comment-code', '.claude/skills/comment-code', 'dirname', 'CLAUDE_SKILL_DIR']) {
        assert.ok(!f.includes(bad), bad)
      }
    }
  })
  it('SKILL.md と trim-mode.md は作業ディレクトリ相対の同梱スクリプトパスを書かない', () => {
    for (const t of [TRIM, SKILL_MD]) assert.doesNotMatch(t, /(^|[^A-Za-z0-9_./~$}-])(\.\/)?(\.agents\/|\.claude\/)?skills\/[^/\s]+\/scripts\//m)
  })
  it('Step 4: 区分の表より前に、対象リポジトリの規約で日付の扱いを確かめる段がある', () => {
    const step4 = TRIM.split('## 整理 Step 4:')[1].split('\n## ')[0]
    const rule = step4.indexOf('対象リポジトリの規約')
    assert.ok(rule >= 0 && rule < step4.indexOf('| 区分 |'))
    assert.match(step4.slice(rule, step4.indexOf('| 区分 |')), /日付の扱い/)
  })
  it('SKILL.md: name がディレクトリ名と一致し、description が 1,024 文字以内', () => {
    assert.match(SKILL_MD, /^name: comment-code$/m)
    const d = SKILL_MD.match(/^description: >\n([\s\S]*?)\nmodel:/m)[1]
    assert.ok(d.length <= 1024, `${d.length}`)
  })
})

for (const shell of [...BASHES, ...(hasZsh ? ['zsh'] : [])]) {
  describe(`[${shell}] フェンスの実行`, () => {
    it('scan: SKILL_DIR 基準で候補を列挙する（作業ディレクトリの囮は実行されない）', () => {
      const ctx = setup({ 'src/a.js': 'x()\n// #1 と #2\ny()\n' })
      const r = run(shell, ctx, scanFence)
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /番号 2 件/)
    })
    it('verify: コメントだけの削除は終了コード 0、コードの変更は 1', () => {
      const ctx = setup({ 'src/a.js': '// c\nx()\n' })
      write(ctx.root, 'src/a.js', 'x()\n')
      const ok = run(shell, ctx, verifyFence)
      assert.equal(ok.status, 0, ok.stdout + ok.stderr)
      write(ctx.root, 'src/a.js', 'y()\n')
      assert.equal(run(shell, ctx, verifyFence).status, 1)
    })
    it('verify: BASE が不正なら 2', () => {
      const ctx = setup({ 'src/a.js': '// c\nx()\n' })
      write(ctx.root, 'src/a.js', 'x()\n')
      assert.equal(run(shell, ctx, verifyFence, { base: '-x' }).status, 2)
    })
    it('ユーザー領域（HOME 配下）・空白を含むパス・symlink のスキルディレクトリでも動く', () => {
      const ctx = setup({ 'src/a.js': 'x()\n' })
      const home = makeSkillDir(join(ctx.env.HOME, '.agents', 'skills'))
      assert.equal(run(shell, ctx, scanFence, { dir: home }).status, 0)
      const spaced = makeSkillDir(join(tmp('cc-sp-'), 'my skills'))
      assert.equal(run(shell, ctx, scanFence, { dir: spaced }).status, 0)
      const link = join(tmp('cc-ln-'), 'comment-code')
      symlinkSync(ctx.dir, link)
      assert.equal(run(shell, ctx, scanFence, { dir: link }).status, 0)
    })
    for (const [name, mutate] of [
      ['相対パス', () => 'skills/comment-code'],
      ['未置換のプレースホルダ', () => '<このスキルの SKILL.md があるディレクトリの絶対パス>'],
      ['.. の成分', (ctx) => `${ctx.dir}/../comment-code`],
      ['ディレクトリ名の不一致', (ctx) => { const d = makeSkillDir(tmp('cc-nm-'), { name: 'other' }); return d }],
      ['SKILL.md が無い', () => makeSkillDir(tmp('cc-nomd-'), { skillMd: false })],
      ['scripts が無い', () => makeSkillDir(tmp('cc-nosc-'), { scripts: [] })],
    ]) {
      it(`不備（${name}）はスクリプトを起動せず exit 1`, () => {
        const ctx = setup({ 'src/a.js': 'x()\n' })
        for (const fence of [scanFence, verifyFence]) {
          const r = spawnSync(shell, ['-c', fillTarget(fillSkillDir(fence, mutate(ctx)), 'src')], { cwd: ctx.root, env: ctx.env, encoding: 'utf8' })
          assert.equal(r.status, 1, r.stdout + r.stderr)
          assert.equal(r.stdout, '')
          for (const m of ctx.marks) assert.equal(existsSync(m), false)
        }
      })
    }
    it('TARGET に .. を渡すとスクリプトが拒否して 2', () => {
      const ctx = setup({ 'src/a.js': 'x()\n' })
      assert.equal(run(shell, ctx, scanFence, { target: '../x' }).status, 2)
    })
  })
}
