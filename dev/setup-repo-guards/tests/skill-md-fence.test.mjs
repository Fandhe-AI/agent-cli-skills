// skill-md-fence.test.mjs: SKILL.md の SKILL_DIR フェンスが正規形のとおり動くことの回帰テスト。
// 契約: フェンスは SKILL_DIR（読み込んだ SKILL.md のディレクトリ）の scripts/ だけを実行する。作業ディレクトリに同名の囮があっても
// 実行しない。SKILL_DIR が不正・スクリプトが無ければ gh を呼ばずに exit 1 で止まる。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BASHES, SKILL_DIR } from './lib/fake-gh.mjs'

const SKILL = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
const fences = [...SKILL.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1]).filter((f) => f.startsWith("SKILL_NAME='setup-repo-guards'"))
const PLACEHOLDER = "SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'"
const parents = []
after(() => { for (const p of parents) rmSync(p, { recursive: true, force: true }) })

const scriptOf = (f) => f.match(/scripts\/([a-z-]+\.sh)"/)[1]

function setup() {
  const parent = mkdtempSync(join(tmpdir(), 'guards-fence-test-'))
  parents.push(parent)
  const work = join(parent, 'work')
  const bin = join(parent, 'bin')
  mkdirSync(bin)
  mkdirSync(join(work, 'skills', 'setup-repo-guards', 'scripts'), { recursive: true })
  for (const n of ['guards-scan.sh', 'verify-ai-review-wrapper.sh']) {
    writeFileSync(join(work, 'skills', 'setup-repo-guards', 'scripts', n), `#!/bin/bash\ntouch "${join(parent, 'decoy-ran')}"\n`)
  }
  writeFileSync(join(bin, 'gh'), `#!/bin/bash\necho "$*" >>"${join(parent, 'gh-log')}"\nprintf 'HTTP/2.0 502 X\\r\\n\\r\\n{}'\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  return { parent, work, bin }
}

function runFence(bash, fence, skillDir, { work, bin, parent }) {
  const body = fence.replace(PLACEHOLDER, `SKILL_DIR='${skillDir}'`).replace("REPO_COUNT='<対象リポジトリ数>'", "REPO_COUNT='3'")
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: parent, GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: parent }
  const r = spawnSync(bash, ['-c', body], { cwd: work, env, encoding: 'utf8' })
  const ran = (n) => existsSync(join(parent, n))
  return { ...r, decoy: ran('decoy-ran'), gh: ran('gh-log') }
}

describe('SKILL.md の SKILL_DIR フェンス', () => {
  it('フェンスが見つかり、プレースホルダを 1 つだけ持つ', () => {
    assert.ok(fences.length >= 3, `見つかった数: ${fences.length}`)
    for (const f of fences) assert.equal(f.split(PLACEHOLDER).length, 2)
    assert.deepEqual([...new Set(fences.map(scriptOf))].sort(), ['guards-scan.sh', 'verify-ai-review-wrapper.sh'])
  })

  it('正規形の検証部分が全フェンスで同一', () => {
    const head = (f) => f.split('\nSCRIPT=')[0]
    assert.equal(new Set(fences.map(head)).size, 1)
  })

  for (const bash of BASHES) {
    describe(bash, () => {
      for (const [i, fence] of fences.entries()) {
        if (scriptOf(fence) !== 'guards-scan.sh') continue
        it(`フェンス ${i}: 正しい SKILL_DIR なら囮でなく SKILL_DIR 側を実行する（gh を呼ぶ）`, () => {
          const ctx = setup()
          const r = runFence(bash, fence, SKILL_DIR, ctx)
          assert.equal(r.decoy, false, '作業ディレクトリの囮を実行した')
          assert.equal(r.gh, true, `SKILL_DIR 側の guards-scan.sh が動いていない: ${r.stderr}`)
        })
        it(`フェンス ${i}: 不正な SKILL_DIR は gh を呼ばず exit 1`, () => {
          const bad = ['relative/setup-repo-guards', '/x/other-name', '/tmp/<setup-repo-guards', '/a/../setup-repo-guards', '/nonexistent/setup-repo-guards']
          for (const dir of bad) {
            const ctx = setup()
            const r = runFence(bash, fence, dir, ctx)
            assert.equal(r.status, 1, dir)
            assert.equal(r.gh, false, dir)
            assert.equal(r.decoy, false, dir)
          }
        })
      }
      it('symlink とスクリプト欠落', () => {
        const fence = fences.find((f) => scriptOf(f) === 'guards-scan.sh')
        const ctx = setup()
        const link = join(ctx.parent, 'setup-repo-guards')
        symlinkSync(SKILL_DIR, link)
        const ok = runFence(bash, fence, link, ctx)
        assert.equal(ok.gh, true, ok.stderr)
        const empty = join(ctx.parent, 'empty', 'setup-repo-guards')
        mkdirSync(empty, { recursive: true })
        writeFileSync(join(empty, 'SKILL.md'), '')
        const ng = runFence(bash, fence, empty, setup())
        assert.equal(ng.status, 1)
      })
    })
  }
})
