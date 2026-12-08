// run-verified.sh の取得モード（--prompt <sha256> <名前>・Issue #1186）の回帰テスト。
// 一致したときだけ、照合したのと同じバイト列を標準出力へ出す。どの失敗でも標準出力は空（fail-closed）。
// 実行できる全 bash（/bin/bash 3.2 と PATH の bash）で流す。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { availableBashes } from './lib/signed-output.mjs'

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'implement-issue-tree', 'scripts')
const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex')
const BODY = '手順 1\n$(touch MARKER) `id` "$HOME"\n\n末尾の改行 2 つ\n\n'

// <dir>/scripts/run-verified.sh と、兄弟の <dir>/prompts/<名前>.md を持つ skillDir を作る（files が null なら prompts/ を作らない）
function makeSkill(files) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-prompt-fetch-')))
  const scripts = join(dir, 'scripts')
  mkdirSync(join(scripts, 'lib'), { recursive: true })
  copyFileSync(join(SCRIPTS, 'run-verified.sh'), join(scripts, 'run-verified.sh'))
  if (files) {
    mkdirSync(join(dir, 'prompts'))
    for (const [n, c] of Object.entries(files)) writeFileSync(join(dir, 'prompts', `${n}.md`), c)
  }
  return { dir, scripts }
}
const fetchPrompt = (bash, scripts, sha, name, extra = []) => spawnSync(bash, [join(scripts, 'run-verified.sh'), '--prompt', sha, name, ...extra], { encoding: 'utf8' })

for (const bash of availableBashes()) {
  const tag = `[${bash}]`

  test(`${tag} --prompt: ハッシュが一致すればファイルのバイト列をそのまま出す（末尾の改行・コマンド置換の文字列を保つ）。実行はしない`, () => {
    const { dir, scripts } = makeSkill({ alpha: BODY })
    try {
      const r = fetchPrompt(bash, scripts, sha256Of(BODY), 'alpha')
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout, BODY)
      assert.equal(existsSync(join(process.cwd(), 'MARKER')), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: ハッシュ不一致は exit 3 で標準出力が空。本文を標準エラーへ出さない`, () => {
    const { dir, scripts } = makeSkill({ alpha: BODY })
    try {
      const r = fetchPrompt(bash, scripts, sha256Of('別の内容'), 'alpha')
      assert.equal(r.status, 3)
      assert.equal(r.stdout, '')
      assert.match(r.stderr, /ハッシュ不一致/)
      assert.equal(r.stderr.includes('手順 1'), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: 1 バイトの書き換えは exit 3、ファイルが無ければ exit 4（どちらも標準出力は空）`, () => {
    const { dir, scripts } = makeSkill({ alpha: BODY })
    try {
      const sha = sha256Of(BODY)
      appendFileSync(join(dir, 'prompts', 'alpha.md'), 'x')
      const t = fetchPrompt(bash, scripts, sha, 'alpha')
      assert.equal(t.status, 3)
      assert.equal(t.stdout, '')
      const m = fetchPrompt(bash, scripts, sha, 'beta')
      assert.equal(m.status, 4)
      assert.equal(m.stdout, '')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: prompts ディレクトリが無い（exit 4）・NUL を含むファイルは出さない`, () => {
    const { dir, scripts } = makeSkill(null)
    try {
      const r = fetchPrompt(bash, scripts, sha256Of(BODY), 'alpha')
      assert.equal(r.status, 4)
      assert.equal(r.stdout, '')
      mkdirSync(join(dir, 'prompts'))
      const nul = Buffer.from('a\0b\n')
      writeFileSync(join(dir, 'prompts', 'nul.md'), nul)
      const n = fetchPrompt(bash, scripts, sha256Of(nul), 'nul')
      assert.notEqual(n.status, 0)
      assert.equal(n.stdout, '')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: ファイルが symlink なら出さない（exit 4）`, () => {
    const { dir, scripts } = makeSkill({ alpha: BODY })
    try {
      writeFileSync(join(dir, 'real.txt'), BODY)
      symlinkSync(join(dir, 'real.txt'), join(dir, 'prompts', 'link.md'))
      const r = fetchPrompt(bash, scripts, sha256Of(BODY), 'link')
      assert.equal(r.status, 4)
      assert.equal(r.stdout, '')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: prompts ディレクトリが symlink なら出さない（exit 4）`, () => {
    const real = makeSkill({ alpha: BODY })
    const linked = makeSkill(null)
    try {
      symlinkSync(join(real.dir, 'prompts'), join(linked.dir, 'prompts'))
      const r = fetchPrompt(bash, linked.scripts, sha256Of(BODY), 'alpha')
      assert.equal(r.status, 4)
      assert.equal(r.stdout, '')
    } finally {
      rmSync(real.dir, { recursive: true, force: true })
      rmSync(linked.dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: skillDir 自体が symlink の配置（vendored）では出せる`, () => {
    const { dir, scripts } = makeSkill({ alpha: BODY })
    const holder = trackTmp(mkdtempSync(join(tmpdir(), 'iit-prompt-fetch-ln-')))
    try {
      symlinkSync(dir, join(holder, 'skill'))
      const r = fetchPrompt(bash, join(holder, 'skill', 'scripts'), sha256Of(BODY), 'alpha')
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout, BODY)
      assert.ok(scripts)
    } finally {
      rmSync(holder, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test(`${tag} --prompt: 不正な名前・sha256・引数の数は exit 2（標準出力は空）`, () => {
    const { dir, scripts } = makeSkill({ alpha: BODY })
    try {
      const sha = sha256Of(BODY)
      for (const name of ['../alpha', 'a/b', 'Alpha', 'alpha.md', '', '-alpha', '.', '..', 'a b']) {
        const r = fetchPrompt(bash, scripts, sha, name)
        assert.equal(r.status, 2, `name=${JSON.stringify(name)}`)
        assert.equal(r.stdout, '')
      }
      for (const bad of ['', 'abc', sha.toUpperCase(), `${sha}0`, sha.slice(1)]) {
        const r = fetchPrompt(bash, scripts, bad, 'alpha')
        assert.equal(r.status, 2, `sha=${bad}`)
        assert.equal(r.stdout, '')
      }
      assert.equal(fetchPrompt(bash, scripts, sha, 'alpha', ['extra']).status, 2)
      assert.equal(spawnSync(bash, [join(scripts, 'run-verified.sh'), '--prompt', sha], { encoding: 'utf8' }).status, 2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}
