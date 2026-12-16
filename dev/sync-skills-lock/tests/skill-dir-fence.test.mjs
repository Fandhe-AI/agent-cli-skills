// sync-skills-lock の Step 4 フェンスが SKILL_DIR 基準で同梱スクリプトを起動することを、フェンスを抜き出して
// 実行して確かめる回帰テスト。
//
// 見るのは (a) 規約の正規形との逐語一致と起動行の形、(b) 作業ディレクトリの 3 レイアウトの囮を実行しない、
// (c) ユーザー領域・symlink の配置で動く、(d) 不備な SKILL_DIR・同期対象名・REPO_SLUG・承認 hash なら
// スクリプトを起動せず exit 1、(e) スクリプトの終了コード（0・1・3・4）をそのまま返す、
// (f) 別プロセスで起動するので呼び出し元シェルの errexit を変えない、の 6 点。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { canonicalBlock, makeSkillDir, fillSkillDir, plantDecoys, isolatedEnv } from './lib/skill-dir.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL_MD = resolve(HERE, '../../../skills/sync-skills-lock/SKILL.md')
const SCRIPT_NAME = 'skills-lock-update.sh'
const PATH_BASH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// 回す bash。実体で重複を除く（macOS の /bin/bash 3.2 と PATH の bash 5 系は別物なので両方回す）。
// スキルは個別に配布されるため兄弟のテストから import せず複製する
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
const BASHES = uniqueBashes(['/bin/bash', PATH_BASH])
const HASH = 'a'.repeat(40)

function extractFence() {
  const md = readFileSync(SKILL_MD, 'utf8')
  const a = md.indexOf('#### Step 4')
  const b = md.indexOf('#### Step 5')
  assert.ok(a >= 0 && b > a, 'Step 4 の範囲が取れない')
  const fences = [...md.slice(a, b).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((f) => f.includes("SKILL_NAME='sync-skills-lock'"))
  assert.equal(fences.length, 1, 'Step 4 の呼び出しフェンスがちょうど 1 本ではない')
  return fences[0]
}

// 受け取った引数と承認 hash を出し、STUB_EXIT の終了コードで終わる。
const STUB = () => `#!/usr/bin/env bash
echo "ARGS $*"
echo "APPROVED=\${CHECKER_APPROVED_HASH-unset}"
exit "\${STUB_EXIT:-0}"
`

function buildFence(skillDir, { target = 'foo', slug = 'Fandhe-AI/agent-cli-skills', hash = '' } = {}) {
  let src = fillSkillDir(extractFence(), skillDir)
  for (const [re, v] of [
    [/^SKILL_NAME='<[^'\n]*>'$/m, target],
    [/^REPO_SLUG='<[^'\n]*>'$/m, slug],
    [/^CHECKER_APPROVED_HASH='<[^'\n]*>'$/m, hash],
  ]) {
    assert.ok(re.test(src), `プレースホルダが無い: ${re}`)
    src = src.replace(re, (m) => `${m.slice(0, m.indexOf('=') + 1)}'${v}'`)
  }
  return src
}

function runFence(bash, work, cwd, ghEnv, body, extraEnv = {}) {
  const file = join(work, 'fence.sh')
  writeFileSync(file, body)
  return spawnSync(bash, [file], { cwd, env: { ...ghEnv.env, ...extraEnv }, encoding: 'utf8' })
}

function setup() {
  const work = mkdtempSync(join(tmpdir(), 'sync-lock-fence-'))
  const cwd = join(work, 'cwd')
  mkdirSync(cwd)
  return { work, cwd, ghEnv: isolatedEnv(work) }
}

test('(a) フェンスは正規形を逐語で含み、同梱スクリプトを別プロセスで起動する', () => {
  const fence = extractFence()
  const canon = canonicalBlock(SCRIPT_NAME)
  assert.ok(fence.includes(canon), '正規形と逐語で一致しない')
  assert.ok(!fence.includes(canon.replace('*/../*|', '')), '対照: 1 要素を消した写しは一致してはならない')
  const run = 'CHECKER_APPROVED_HASH="${CHECKER_APPROVED_HASH}" bash "${SCRIPT}" "${SKILL_NAME}" "${REPO_SLUG}"'
  assert.ok(fence.trimEnd().endsWith(run), '最終行がスクリプトの起動ではない')
  assert.doesNotMatch(fence, /^\s*(source|\.)\s/m, 'source で読み込んではならない（呼び出し元シェルの状態を変える）')
  assert.doesNotMatch(fence, /(\.agents\/|\.claude\/)?skills\/sync-skills-lock\/scripts/, '作業ディレクトリ相対のスクリプトを指してはならない')
  const iScript = fence.indexOf('SCRIPT="${SKILL_DIR}/scripts/skills-lock-update.sh"')
  const iRe = fence.indexOf("SKILL_NAME='<")
  const iCheck = fence.indexOf('"${SKILL_NAME}" =~ ^[a-z][a-z0-9-]+$')
  const iSlug = fence.indexOf('"${REPO_SLUG}" =~ ^Fandhe-AI/[A-Za-z0-9._-]+$')
  const iRun = fence.indexOf(run)
  assert.ok(iScript >= 0 && iScript < iRe && iRe < iCheck && iCheck < iRun && iSlug >= 0 && iSlug < iRun, '再代入と検証の順序が想定と違う')
})

for (const bash of BASHES) {
  test(`(b)(c) 囮を実行せず信頼済みの SKILL_DIR だけを動かす（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const marks = plantDecoys(cwd, SCRIPT_NAME)
      const skillDir = makeSkillDir(join(work, 'home with space', '.agents', 'skills'), { [SCRIPT_NAME]: STUB() })
      const r = runFence(bash, work, cwd, ghEnv, buildFence(skillDir, { hash: HASH }))
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^ARGS foo Fandhe-AI\/agent-cli-skills$/m)
      assert.match(r.stdout, new RegExp(`^APPROVED=${HASH}$`, 'm'))
      for (const m of marks) assert.ok(!existsSync(m), `囮が実行された: ${m}`)
      assert.ok(!existsSync(ghEnv.ghLog))
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(c) symlink のスキルディレクトリでも動き、承認 hash が空なら空で渡す（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const real = makeSkillDir(join(work, 'real'), { [SCRIPT_NAME]: STUB() })
      mkdirSync(join(work, 'links'))
      const link = join(work, 'links', 'sync-skills-lock')
      symlinkSync(real, link)
      const r = runFence(bash, work, cwd, ghEnv, buildFence(link), { CHECKER_APPROVED_HASH: HASH })
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^ARGS foo /m)
      assert.match(r.stdout, /^APPROVED=$/m, '環境の CHECKER_APPROVED_HASH を引き継いではならない')
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(d) 不備な SKILL_DIR はスクリプトを起動せず exit 1（${bash}）`, () => {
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
        '相対パス': 'sync-skills-lock',
        'cwd 相対の skills': 'skills/sync-skills-lock',
        '.. の成分': `${join(work, 'good')}/../good/sync-skills-lock`,
        '改行': `${good}\nx`,
        '山括弧': `${good}<x>`,
        '. の成分': `${join(work, 'good')}/./sync-skills-lock`,
        '名前の不一致': wrongName,
        'SKILL.md 欠落': noMd,
        'スクリプト欠落': noScript,
      }
      for (const [label, dir] of Object.entries(cases)) {
        const r = runFence(bash, work, cwd, ghEnv, buildFence(dir))
        assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/, label)
        assert.match(r.stderr, /エラー/, label)
      }
      for (const m of marks) assert.ok(!existsSync(m))
      assert.ok(!existsSync(ghEnv.ghLog), 'gh が呼ばれた')
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(d2) 同期対象名・REPO_SLUG・承認 hash が不正なら起動前に exit 1（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const skillDir = makeSkillDir(join(work, 'good'), { [SCRIPT_NAME]: STUB() })
      const bad = [
        ...['Foo', 'a', '../x', ''].map((target) => ({ target })),
        ...['attacker/repo', 'Fandhe-AI/..', 'Fandhe-AI/.', 'Fandhe-AI/a/b', 'https://github.com/Fandhe-AI/x', 'Fandhe-AI-x/y', ''].map((slug) => ({ slug })),
        ...['A'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), 'g'.repeat(40), `${'a'.repeat(40)} x`].map((hash) => ({ hash })),
      ]
      for (const args of bad) {
        const r = runFence(bash, work, cwd, ghEnv, buildFence(skillDir, args))
        assert.equal(r.status, 1, `${JSON.stringify(args)}: ${r.stdout}`)
        assert.doesNotMatch(r.stdout + r.stderr, /ARGS/)
      }
      for (const hash of ['a'.repeat(64), '0123456789abcdef0123456789abcdef01234567']) {
        const r = runFence(bash, work, cwd, ghEnv, buildFence(skillDir, { hash }))
        assert.equal(r.status, 0, `${hash}: ${r.stderr}`)
      }
      assert.ok(!existsSync(ghEnv.ghLog))
    } finally { rmSync(work, { recursive: true, force: true }) }
  })

  test(`(e)(f) 終了コードをそのまま返し、呼び出し元の errexit を変えない（${bash}）`, () => {
    const { work, cwd, ghEnv } = setup()
    try {
      const skillDir = makeSkillDir(join(work, 'good'), { [SCRIPT_NAME]: STUB() })
      const fence = buildFence(skillDir)
      for (const code of [0, 1, 3, 4]) {
        const r = runFence(bash, work, cwd, ghEnv, fence, { STUB_EXIT: String(code) })
        assert.equal(r.status, code, r.stderr)
      }
      for (const prefix of ['set +e', 'set -e']) {
        const body = `${prefix}\n${fence}\necho "STATE=$-"\n`
        const r = runFence(bash, work, cwd, ghEnv, body, { STUB_EXIT: '0' })
        assert.equal(r.status, 0, r.stderr)
        const state = r.stdout.match(/^STATE=(\S*)$/m)?.[1] ?? ''
        assert.equal(state.includes('e'), prefix === 'set -e', `${prefix} で開始したのに $-=${state}`)
      }
    } finally { rmSync(work, { recursive: true, force: true }) }
  })
}
