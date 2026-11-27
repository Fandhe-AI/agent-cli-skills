// contribute-skill の Step 5 フェンスが SKILL_DIR 基準であることを、フェンスを抜き出して実行して確かめる回帰テスト（#957）。
//
// 見るのは (a) 規約の正規形との逐語一致、(b) 作業ディレクトリの 3 レイアウトの囮を実行しない、
// (c) ユーザー領域の配置で動く、(d) 不備なら gh を呼ばず exit 1 で止まる、の 4 点。
// 前の Step のシェル状態（REPO_SLUG・LOCAL_SKILL_DIR）は先頭に補う。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync, openSync, closeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { canonicalBlock, makeSkillDir, fillSkillDir, plantDecoys, isolatedEnv } from './lib/skill-dir.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL_MD = resolve(HERE, '../../../skills/contribute-skill/SKILL.md')
const SCRIPT_NAME = 'skills-contribute.sh'
const PATH_BASH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
const BASHES = [...new Set(['/bin/bash', PATH_BASH].filter(Boolean))]

function extractFence() {
  const md = readFileSync(SKILL_MD, 'utf8')
  const a = md.indexOf('### Step 5')
  const b = md.indexOf('### Step 6')
  assert.ok(a >= 0 && b > a, 'Step 5 の範囲が取れない')
  const fences = [...md.slice(a, b).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((f) => f.includes("SKILL_NAME='contribute-skill'"))
  assert.equal(fences.length, 1, 'Step 5 の呼び出しフェンスがちょうど 1 本ではない')
  return fences[0]
}

// 作業ディレクトリのパスはシェルコードへ埋め込まず、環境変数 TEST_WS で渡す。
const STUB = () => `#!/usr/bin/env bash
echo "ARGS $*"
echo "ENV_LOCAL_SKILL_DIR=\${LOCAL_SKILL_DIR}"
echo "CONTRIBUTE_SKILL_WORKDIR=\${TEST_WS}/wd/upstream"
echo "CONTRIBUTE_SKILL_UPSTREAM_PATH=skills/foo"
`

const PRELUDE = "REPO_SLUG='Fandhe-AI/agent-cli-skills'\nLOCAL_SKILL_DIR='skills/foo'\n"
const POST = '\nprintf \'AFTER_SKILL_NAME=%s\\n\' "${SKILL_NAME}"\n'

// SKILL_DIR を値で埋めて貢献対象名も埋めたフェンス全文。検証前の値をそのまま渡せる（単一引用符のみ不可）。
function buildFence(skillDir, target = 'foo') {
  const src = fillSkillDir(extractFence(), skillDir)
  return PRELUDE + src.replace(/^SKILL_NAME='<引数のスキル名>'$/m, () => `SKILL_NAME='${target}'`) + POST
}

function runScript(bash, work, cwd, ghEnv, body) {
  const file = join(work, 'fence.sh')
  writeFileSync(file, body)
  // フェンスは tee /dev/stderr で stderr を開き直す。Linux では stderr がソケットだと開き直せないため、
  // stderr はファイルへ向けて読み戻す（実運用の端末・ファイルと同じ条件）。
  const errFile = join(work, 'fence.stderr')
  const fd = openSync(errFile, 'w')
  try {
    const r = spawnSync(bash, [file], { cwd, env: ghEnv.env, encoding: 'utf8', stdio: ['ignore', 'pipe', fd] })
    return { ...r, stderr: readFileSync(errFile, 'utf8') }
  } finally { closeSync(fd) }
}

function setup() {
  const work = mkdtempSync(join(tmpdir(), 'contrib-fence-'))
  mkdirSync(join(work, 'wd', 'upstream'), { recursive: true })
  const cwd = join(work, 'cwd')
  mkdirSync(cwd)
  return { work, cwd, ghEnv: isolatedEnv(work) }
}

test('(a) フェンスは正規形を逐語で含み、旧方式の探索を持たない', () => {
  const fence = extractFence()
  const canon = canonicalBlock(SCRIPT_NAME)
  assert.ok(fence.includes(canon), '正規形と逐語で一致しない')
  assert.ok(!fence.includes(canon.replace('*/../*|', '')), '対照: 1 要素を消した写しは一致してはならない')
  for (const bad of [/\bCONTRIBUTE_SKILL_DIR\b/, /have_contribute_/, /\$\{ORIG_DIR\}\/(\.agents\/|\.claude\/)?skills\/contribute-skill/]) {
    assert.doesNotMatch(fence, bad)
  }
  assert.match(fence, /LOCAL_SKILL_DIR="\$\{LOCAL_SKILL_DIR\}" bash "\$\{SCRIPT\}" "\$\{SKILL_NAME\}" "\$\{REPO_SLUG\}"/)
  assert.ok(fence.includes('ORIG_DIR="$(pwd && printf x)"') && fence.includes('cd -- "${ORIG_DIR}"'))
  const iScript = fence.indexOf('SCRIPT="${SKILL_DIR}/scripts/skills-contribute.sh"')
  const iRe = fence.indexOf("SKILL_NAME='<引数のスキル名>'")
  const iCheck = fence.indexOf('=~ ^[a-z][a-z0-9-]+$')
  const iRun = fence.indexOf('bash "${SCRIPT}"')
  assert.ok(iScript >= 0 && iScript < iRe && iRe < iCheck && iCheck < iRun, '再代入と検証の順序が想定と違う')
})

for (const bash of BASHES) {
  test(`(b)(c) 囮を実行せず信頼済みの SKILL_DIR だけを動かす（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const marks = plantDecoys(cwd, SCRIPT_NAME)
      const skillDir = makeSkillDir(join(work, 'home with space', '.agents', 'skills'), { [SCRIPT_NAME]: STUB() })
      const r = runScript(bash, work, cwd, ghEnv, buildFence(skillDir))
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stderr, /^ARGS foo Fandhe-AI\/agent-cli-skills$/m)
      assert.match(r.stderr, /^ENV_LOCAL_SKILL_DIR=skills\/foo$/m)
      assert.match(r.stdout, /^AFTER_SKILL_NAME=foo$/m)
      for (const m of marks) assert.ok(!existsSync(m), `囮が実行された: ${m}`)
      assert.ok(!existsSync(ghEnv.ghLog))
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(c) symlink のスキルディレクトリでも動く（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const real = makeSkillDir(join(work, 'real'), { [SCRIPT_NAME]: STUB() })
      mkdirSync(join(work, 'links'))
      const link = join(work, 'links', 'contribute-skill')
      symlinkSync(real, link)
      const r = runScript(bash, work, cwd, ghEnv, buildFence(link))
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stderr, /^ARGS foo /m)
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(d) 不備な SKILL_DIR は gh を呼ばず exit 1（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const marks = plantDecoys(cwd, SCRIPT_NAME)
      const good = makeSkillDir(join(work, 'good'), { [SCRIPT_NAME]: STUB() })
      const noMd = makeSkillDir(join(work, 'nomd'), { [SCRIPT_NAME]: STUB() }, { skillMd: false })
      const noScript = makeSkillDir(join(work, 'noscript'), {})
      const wrongName = join(work, 'wrong')
      mkdirSync(join(wrongName, 'scripts'), { recursive: true })
      writeFileSync(join(wrongName, 'SKILL.md'), 'x')
      writeFileSync(join(wrongName, 'scripts', SCRIPT_NAME), STUB())
      const cases = {
        '未置換': '<このスキルの SKILL.md があるディレクトリの絶対パス>',
        '相対パス': 'contribute-skill',
        './ 始まり': './contribute-skill',
        'cwd 相対の skills': 'skills/contribute-skill',
        '.. の成分': `${join(work, 'good')}/../good/contribute-skill`,
        '改行': `${good}\nx`,
        '山括弧': `${good}<x>`,
        '. の成分': `${join(work, 'good')}/./contribute-skill`,
        '末尾 ..': `${good}/..`,
        '末尾 //': `${good}//`,
        '名前の不一致': wrongName,
        'SKILL.md 欠落': noMd,
        'スクリプト欠落': noScript,
      }
      for (const [label, dir] of Object.entries(cases)) {
        const r = runScript(bash, work, cwd, ghEnv, buildFence(dir))
        assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/, label)
        assert.match(r.stderr, /エラー/, label)
      }
      for (const m of marks) assert.ok(!existsSync(m))
      assert.ok(!existsSync(ghEnv.ghLog), 'gh が呼ばれた')
      const ok = runScript(bash, work, cwd, ghEnv, buildFence(good))
      assert.equal(ok.status, 0, ok.stderr)
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(e) 実体が checkout 内、または確定できない SKILL_DIR は gh を呼ばず exit 1（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const ext = makeSkillDir(join(work, 'ext'), { [SCRIPT_NAME]: STUB() })
      // checkout 内の実体
      const inside = makeSkillDir(join(cwd, 'vendor'), { [SCRIPT_NAME]: STUB() })
      const cases = {}
      // SKILL_DIR 自体が外部のリンクで、実体は checkout 内
      mkdirSync(join(work, 'l1'))
      symlinkSync(inside, join(work, 'l1', 'contribute-skill'))
      cases['SKILL_DIR が checkout 内を指す'] = join(work, 'l1', 'contribute-skill')
      // scripts/ が checkout 内を指す
      const sd = join(work, 'l2', 'contribute-skill')
      mkdirSync(sd, { recursive: true })
      writeFileSync(join(sd, 'SKILL.md'), 'x')
      symlinkSync(join(inside, 'scripts'), join(sd, 'scripts'))
      cases['scripts/ が checkout 内を指す'] = sd
      // スクリプト単体のリンクが checkout 内を指す
      const sd3 = join(work, 'l3', 'contribute-skill')
      mkdirSync(join(sd3, 'scripts'), { recursive: true })
      writeFileSync(join(sd3, 'SKILL.md'), 'x')
      symlinkSync(join(inside, 'scripts', SCRIPT_NAME), join(sd3, 'scripts', SCRIPT_NAME))
      cases['スクリプトのリンクが checkout 内'] = sd3
      // SKILL.md のリンクが checkout 内を指す
      const sd4 = join(work, 'l4', 'contribute-skill')
      mkdirSync(join(sd4, 'scripts'), { recursive: true })
      writeFileSync(join(sd4, 'scripts', SCRIPT_NAME), STUB())
      symlinkSync(join(inside, 'SKILL.md'), join(sd4, 'SKILL.md'))
      cases['SKILL.md のリンクが checkout 内'] = sd4
      // 実体を確定できない（循環リンク）。-f は偽になるので別の不備で止まるが、gh と実行が無いことを確かめる
      const sd5 = join(work, 'l5', 'contribute-skill')
      mkdirSync(join(sd5, 'scripts'), { recursive: true })
      writeFileSync(join(sd5, 'SKILL.md'), 'x')
      symlinkSync(join(sd5, 'scripts', SCRIPT_NAME), join(sd5, 'scripts', SCRIPT_NAME))
      cases['循環リンク'] = sd5
      // checkout 内の中継 symlink を経由して外の正規の場所へ出る経路（最終結果は外でも途中で checkout に入る）
      mkdirSync(join(cwd, 'relay'), { recursive: true })
      symlinkSync(ext, join(cwd, 'relay', 'hop'))
      mkdirSync(join(work, 'l6'))
      symlinkSync(join(cwd, 'relay', 'hop'), join(work, 'l6', 'contribute-skill'))
      cases['checkout 内の中継 symlink 経由'] = join(work, 'l6', 'contribute-skill')
      // リンク先名が改行で終わる symlink は解決失敗
      const sd7 = join(work, 'l7', 'contribute-skill')
      mkdirSync(sd7, { recursive: true })
      writeFileSync(join(sd7, 'SKILL.md'), 'x')
      mkdirSync(join(work, 'l7', 'tgt\n'))
      writeFileSync(join(work, 'l7', 'tgt\n', SCRIPT_NAME), STUB())
      mkdirSync(join(work, 'l7', 'tgt'))
      writeFileSync(join(work, 'l7', 'tgt', SCRIPT_NAME), STUB())
      symlinkSync(join(work, 'l7', 'tgt\n'), join(sd7, 'scripts'))
      cases['改行で終わるリンク先'] = sd7
      for (const [label, dir] of Object.entries(cases)) {
        const r = runScript(bash, work, cwd, ghEnv, buildFence(dir))
        assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/, label)
        assert.match(r.stderr, /エラー/, label)
      }
      assert.ok(!existsSync(ghEnv.ghLog), 'gh が呼ばれた')
      // 対照: 外部の実体は通る
      const ok = runScript(bash, work, cwd, ghEnv, buildFence(ext))
      assert.equal(ok.status, 0, ok.stderr)
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(f) 大文字小文字違いの symlink と改行終端の checkout を実体で照合する（${bash}）`, () => {
    // 大文字小文字を区別しないボリューム（macOS 既定）でだけ、表記違いの経路を作れる
    const probe = mkdtempSync(join(tmpdir(), 'contrib-case-'))
    const insensitive = existsSync(join(probe, '.')) && (() => { mkdirSync(join(probe, 'Ab')); return existsSync(join(probe, 'aB')) })()
    rmSync(probe, { recursive: true, force: true })
    // 改行で終わる名前の checkout
    {
      const { work, ghEnv } = setup()
      try {
        const cwd = join(work, 'nl\n')
        mkdirSync(cwd)
        const inside = makeSkillDir(join(cwd, 'vendor'), { [SCRIPT_NAME]: STUB() })
        mkdirSync(join(work, 'l1'))
        symlinkSync(inside, join(work, 'l1', 'contribute-skill'))
        const r = runScript(bash, work, cwd, ghEnv, buildFence(join(work, 'l1', 'contribute-skill')))
        assert.equal(r.status, 1, `${r.stdout}${r.stderr}`)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/)
        assert.ok(!existsSync(ghEnv.ghLog), 'gh が呼ばれた')
      } finally { rmSync(work, { recursive: true, force: true }) }
    }
    // 切り詰めた名前（末尾の改行なし）のディレクトリも実在する場合: 改行を落とす捕捉だと
    // 別の実体を境界にしてしまい、checkout 内の実体を見逃す。
    {
      const { work, ghEnv } = setup()
      try {
        mkdirSync(join(work, 'nl'))
        const cwd = join(work, 'nl\n')
        mkdirSync(cwd)
        const inside = makeSkillDir(join(cwd, 'vendor'), { [SCRIPT_NAME]: STUB() })
        mkdirSync(join(work, 'l2'))
        symlinkSync(inside, join(work, 'l2', 'contribute-skill'))
        const r = runScript(bash, work, cwd, ghEnv, buildFence(join(work, 'l2', 'contribute-skill')))
        assert.equal(r.status, 1, `${r.stdout}${r.stderr}`)
        assert.match(r.stderr, /エラー/)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/)
        assert.ok(!existsSync(ghEnv.ghLog), 'gh が呼ばれた')
      } finally { rmSync(work, { recursive: true, force: true }) }
    }
    if (!insensitive) return
    const { work, cwd, ghEnv } = setup()
    try {
      const inside = makeSkillDir(join(cwd, 'Vendor'), { [SCRIPT_NAME]: STUB() })
      const swapped = inside.replace('/Vendor/', '/vENDOR/').replace(cwd, cwd.toUpperCase())
      mkdirSync(join(work, 'l1'))
      symlinkSync(swapped, join(work, 'l1', 'contribute-skill'))
      const r = runScript(bash, work, cwd, ghEnv, buildFence(join(work, 'l1', 'contribute-skill')))
      assert.equal(r.status, 1, `${r.stdout}${r.stderr}`)
      assert.doesNotMatch(r.stdout + r.stderr, /ARGS/)
      assert.ok(!existsSync(ghEnv.ghLog), 'gh が呼ばれた')
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(d2) 貢献対象の名前が不正なら起動前に exit 1（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const skillDir = makeSkillDir(join(work, 'good'), { [SCRIPT_NAME]: STUB() })
      for (const bad of ['Foo', 'a', '../x', '']) {
        const r = runScript(bash, work, cwd, ghEnv, buildFence(skillDir, bad))
        assert.equal(r.status, 1, `${JSON.stringify(bad)}: ${r.stdout}`)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/)
      }
      assert.ok(!existsSync(ghEnv.ghLog))
    } finally { rmSync(work, { recursive: true, force: true }) }
  })
}
