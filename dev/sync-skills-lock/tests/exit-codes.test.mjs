// exit-codes.test.mjs — skills-lock-update.sh の終了コードと安全弁を固定する回帰テスト。
//
// SKILL.md の Step 4 はこのスクリプトを 1 スキルずつ呼び、終了コードで次の動きを決める
// （0 = 承認へ進む / 1 = ループ全体を止める / 3 = 当該スキルを skip して次へ /
// 4 = checker の実行承認が要る）。ここでは次を実行して確かめる:
//   - source が Fandhe-AI/<repo> に完全一致しない値は、外部コマンドを 1 つも呼ばず exit 1
//   - skills-lock.json の source と引数の source の不一致は npx を呼ばず exit 1
//   - 当該スキルの未コミット変更は npx を呼ばず exit 3（skip）
//   - npx の失敗だけならスコープ内をリバートして exit 3、スコープ外残置・既存 ignored の
//     復元失敗・no-op・リバート後の残留を伴う場合は exit 1（ループ全体を止める）
//   - checker の未承認は npx・checker を実行せず exit 4、承認済みなら PRE_SYNC_TREE= を出して exit 0
//   - submodule の中では npx を呼ばず exit 1、親リポジトリでの実行は submodule 配下の
//     skills-lock.json を書き換えない
//   - 成功時の案内は stage の対象だけで、スキルごとの git commit を案内しない
// npx・gh はスタブ。git・jq・python3 は実物（ネットワーク不使用）。GH_TOKEN は空、
// GH_CONFIG_DIR は一時ディレクトリにして実物の gh 認証へ届かないようにする。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'skills', 'sync-skills-lock', 'scripts', 'skills-lock-update.sh',
)
const SKILL_NAME = 'dummy-skill'
const SOURCE_REPO = 'Fandhe-AI/dummy-source'
const OUT_OF_SCOPE_FILE = '.claude/skills/other-skill/NOTES.md'

function sh(cmd, cwd) {
  return execFileSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' })
}

// npx スタブ: 呼ばれたら印を残し、TEST_NPX_SCENARIO に応じてスコープ内外へ書く。
function npxStub(markFile) {
  return `#!/usr/bin/env bash
set -euo pipefail
echo called >> "${markFile}"
if [[ "\${TEST_NPX_SCENARIO:-}" == "invalid-agents" ]]; then
  echo "Invalid agents: universal"
  exit 0
fi
if [[ "\${TEST_NPX_SCENARIO:-}" == "invalid-agents-nonzero" ]]; then
  echo "Invalid agents: universal"
  exit 1
fi
skill_dir=".agents/skills/${SKILL_NAME}"
mkdir -p "\${skill_dir}"
echo "updated upstream content" > "\${skill_dir}/SKILL.md"
echo "new upstream file" > "\${skill_dir}/NEW.md"
python3 - <<'PYEOF'
import json
with open('skills-lock.json') as f:
    lock = json.load(f)
lock['skills']['${SKILL_NAME}']['computedHash'] = 'sha256:updated-hash-value'
with open('skills-lock.json', 'w') as f:
    json.dump(lock, f, indent=2)
    f.write('\\n')
PYEOF
case "\${TEST_NPX_SCENARIO:-}" in
  failure) exit 1 ;;
  failure-out-of-scope)
    echo "leaked during failure" > "${OUT_OF_SCOPE_FILE}"
    exit 1 ;;
  failure-unremovable)
    # 書き込み権の無いディレクトリに置いた新規ファイルは git clean で消せない
    mkdir -p ".agents/skills/${SKILL_NAME}/locked"
    echo "left behind" > ".agents/skills/${SKILL_NAME}/locked/LEFT.md"
    chmod 0555 ".agents/skills/${SKILL_NAME}/locked"
    exit 1 ;;
  failure-ignored-restore)
    rm ".agents/skills/${SKILL_NAME}/.DS_Store"
    mkdir -p ".agents/skills/${SKILL_NAME}/.DS_Store"
    exit 1 ;;
esac
exit 0
`
}

// 偽 gh・npx を置いた bin と、git 管理の対象リポジトリを作る。
function setup({ ignored = false, checker = false, dirtySkill = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sync-skills-lock-exit-'))
  const binDir = join(root, 'bin')
  const repoDir = join(root, 'repo')
  const ghConfig = join(root, 'gh-config')
  mkdirSync(binDir)
  mkdirSync(repoDir)
  mkdirSync(ghConfig)
  const npxMark = join(root, 'npx-called')
  const checkerMark = join(root, 'checker-called')
  writeFileSync(join(binDir, 'gh'), '#!/usr/bin/env bash\nexit 0\n')
  chmodSync(join(binDir, 'gh'), 0o755)
  writeFileSync(join(binDir, 'npx'), npxStub(npxMark))
  chmodSync(join(binDir, 'npx'), 0o755)

  sh('git init -q && git config user.email test@example.com && git config user.name test', repoDir)
  mkdirSync(join(repoDir, '.agents', 'skills', SKILL_NAME), { recursive: true })
  writeFileSync(join(repoDir, '.agents', 'skills', SKILL_NAME, 'SKILL.md'), 'original content\n')
  mkdirSync(join(repoDir, dirname(OUT_OF_SCOPE_FILE)), { recursive: true })
  writeFileSync(join(repoDir, OUT_OF_SCOPE_FILE), 'baseline\n')
  writeFileSync(
    join(repoDir, 'skills-lock.json'),
    JSON.stringify({ skills: { [SKILL_NAME]: { source: `https://github.com/${SOURCE_REPO}`, computedHash: 'sha256:original-hash-value' } } }, null, 2) + '\n',
  )
  if (ignored) {
    writeFileSync(join(repoDir, '.gitignore'), '.DS_Store\n')
    writeFileSync(join(repoDir, '.agents', 'skills', SKILL_NAME, '.DS_Store'), 'pre-existing\n')
  }
  if (checker) {
    mkdirSync(join(repoDir, 'scripts'))
    // 実行されたら印をリポジトリ外へ残すだけの checker（契約範囲・範囲外とも書き換えない）。
    writeFileSync(join(repoDir, 'scripts', 'check-skill-local-patches.sh'), '#!/usr/bin/env bash\necho "${1:-check}" >> "${CHECKER_MARK}"\nexit 0\n')
  }
  sh('git add -A && git commit -q -m init', repoDir)
  if (dirtySkill) {
    writeFileSync(join(repoDir, '.agents', 'skills', SKILL_NAME, 'WIP.md'), 'uncommitted wip\n')
  }
  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH}`,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GH_ENTERPRISE_TOKEN: '',
    GH_CONFIG_DIR: ghConfig,
    CHECKER_MARK: checkerMark,
  }
  delete env.CHECKER_APPROVED_HASH
  delete env.TEST_NPX_SCENARIO
  return { root, repoDir, env, npxMark, checkerMark }
}

function run(ctx, { scenario = '', source = SOURCE_REPO, cwd = ctx.repoDir, extraEnv = {} } = {}) {
  return spawnSync('bash', [SCRIPT_PATH, SKILL_NAME, source], {
    cwd,
    env: { ...ctx.env, TEST_NPX_SCENARIO: scenario, ...extraEnv },
    encoding: 'utf8',
  })
}

function assertInScopeClean(repoDir) {
  assert.equal(sh('git status --porcelain -- skills-lock.json', repoDir).trim(), '', 'skills-lock.json は clean')
  assert.equal(sh(`git status --porcelain -- ".agents/skills/${SKILL_NAME}/"`, repoDir).trim(), '', '当該スキルは clean')
}

// --- source の安全弁 ---

function runWithLoggingStubs(source) {
  const root = mkdtempSync(join(tmpdir(), 'sync-skills-lock-source-'))
  try {
    const bin = join(root, 'bin')
    const work = join(root, 'work')
    mkdirSync(bin)
    mkdirSync(work)
    const log = join(root, 'calls.log')
    for (const cmd of ['gh', 'git', 'jq', 'npx', 'python3']) {
      writeFileSync(join(bin, cmd), `#!/bin/sh\necho "${cmd} $*" >> "${log}"\nexit 1\n`)
      chmodSync(join(bin, cmd), 0o755)
    }
    const r = spawnSync('bash', [SCRIPT_PATH, SKILL_NAME, source], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_TOKEN: '', GH_CONFIG_DIR: root },
    })
    return { ...r, called: existsSync(log) ? readFileSync(log, 'utf8') : '' }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const REJECTED_SOURCES = [
  'attacker/repo',
  'Fandhe-AI/../attacker/repo',
  'Fandhe-AI/.',
  'Fandhe-AI/..',
  'Fandhe-AI-evil/repo',
  'fandhe-ai/repo',
  'Fandhe-AI/a/b',
  'Fandhe-AI/repo name',
  'Fandhe-AI/',
  'https://github.com/attacker/repo',
  'https://github.com/Fandhe-AI/../attacker/repo.git',
  'https://evil.example/Fandhe-AI/repo',
  'git@github.com:Fandhe-AI/repo.git',
]

for (const source of REJECTED_SOURCES) {
  test(`source の安全弁: ${JSON.stringify(source)} は外部コマンドを呼ばず exit 1`, () => {
    const r = runWithLoggingStubs(source)
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /想定外の source/)
    assert.equal(r.called, '', `外部コマンドが呼ばれた: ${r.called}`)
  })
}

for (const source of ['Fandhe-AI/agent-cli-skills', 'https://github.com/Fandhe-AI/agent-cli-skills.git', 'Fandhe-AI/a.b_c-1']) {
  test(`source の安全弁: ${JSON.stringify(source)} は安全弁を通る（対照）`, () => {
    const r = runWithLoggingStubs(source)
    assert.doesNotMatch(r.stderr, /想定外の source/)
  })
}

test('skills-lock.json の source と引数の source が食い違うと npx を呼ばず exit 1', () => {
  const ctx = setup()
  try {
    const r = run(ctx, { source: 'Fandhe-AI/other-source' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /skills-lock\.json の source .* と一致しません/)
    assert.ok(!existsSync(ctx.npxMark), 'npx が呼ばれた')
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

// --- skip（exit 3）と停止（exit 1） ---

test('当該スキルに未コミット変更があると npx を呼ばず exit 3（skip）で、WIP を残す', () => {
  const ctx = setup({ dirtySkill: true })
  try {
    const r = run(ctx)
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /未コミット変更（未追跡含む）があります。npx の上書きで失われるため skip します/)
    assert.ok(!existsSync(ctx.npxMark), 'npx が呼ばれた')
    assert.equal(readFileSync(join(ctx.repoDir, '.agents', 'skills', SKILL_NAME, 'WIP.md'), 'utf8'), 'uncommitted wip\n')
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('npx の失敗だけならスコープ内をリバートして exit 3（skip）', () => {
  const ctx = setup()
  try {
    const r = run(ctx, { scenario: 'failure' })
    assert.equal(r.status, 3, r.stderr)
    assert.match(r.stderr, /当該スキルの変更をリバートして skip します/)
    assertInScopeClean(ctx.repoDir)
    assert.equal(sh('git status --porcelain', ctx.repoDir).trim(), '', 'リポジトリ全体が clean')
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('npx の失敗がスコープ外へ書いていたら exit 1（skip しない）', () => {
  const ctx = setup()
  try {
    const r = run(ctx, { scenario: 'failure-out-of-scope' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /失敗した npx 実行がスコープ外へも書き込んだ可能性があります/)
    assert.doesNotMatch(r.stderr, /skip します/)
    assertInScopeClean(ctx.repoDir)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('npx の失敗で既存 ignored の復元に失敗したら exit 1（skip しない）', () => {
  const ctx = setup({ ignored: true })
  try {
    const r = run(ctx, { scenario: 'failure-ignored-restore' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /実行前から存在した ignored ファイルの復元に失敗しました/)
    assert.doesNotMatch(r.stderr, /skip します/)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('npx の失敗後のリバートで消せないファイルが残ったら exit 1（skip しない）', (t) => {
  if (process.getuid && process.getuid() === 0) {
    t.skip('root では書き込み権の無いディレクトリも消せるため再現できない')
    return
  }
  const ctx = setup()
  const locked = join(ctx.repoDir, '.agents', 'skills', SKILL_NAME, 'locked')
  try {
    const r = run(ctx, { scenario: 'failure-unremovable' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /リバート後の skills-lock\.json \/ \.agents\/skills\/dummy-skill\/ が開始時点の状態と一致しません/)
    assert.doesNotMatch(r.stderr, /skip します/)
  } finally {
    if (existsSync(locked)) chmodSync(locked, 0o755)
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('「Invalid agents」の no-op は exit 1（skip しない）', () => {
  const ctx = setup()
  try {
    const r = run(ctx, { scenario: 'invalid-agents' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /--agent universal を認識せず/)
    assert.doesNotMatch(r.stderr, /skip します/)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('「Invalid agents」が非ゼロ終了でも exit 1（skills@1.12.2。skip しない）', () => {
  const ctx = setup()
  try {
    const r = run(ctx, { scenario: 'invalid-agents-nonzero' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /--agent universal を認識せず/)
    assert.doesNotMatch(r.stderr, /skip します/)
    assertInScopeClean(ctx.repoDir)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

// lock の version を書き換えて commit する。
function commitLockVersion(repoDir, version) {
  const path = join(repoDir, 'skills-lock.json')
  const lock = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ version, ...lock }, null, 2) + '\n')
  sh('git commit -q -m lock-version -- skills-lock.json', repoDir)
}

test('version 1 の lock は npx を呼ばず exit 1（lock 全体の書き換えを防ぐ）', () => {
  const ctx = setup()
  try {
    commitLockVersion(ctx.repoDir, 1)
    const r = run(ctx)
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /version 1 です/)
    assert.equal(existsSync(ctx.npxMark), false, 'npx は未実行')
    assertInScopeClean(ctx.repoDir)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('version 2 の lock は更新へ進む', () => {
  const ctx = setup()
  try {
    commitLockVersion(ctx.repoDir, 2)
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(existsSync(ctx.npxMark), true)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('成功時は exit 0 で、stage の対象だけを案内しスキルごとの git commit は案内しない', () => {
  const ctx = setup()
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /==> 新規（未追跡）ファイル — 承認時に git add で取り込まれる集合:/)
    assert.match(r.stdout, /git add skills-lock\.json/)
    assert.doesNotMatch(r.stdout, /git commit/)
    assert.doesNotMatch(r.stdout, /^PRE_SYNC_TREE=/m, 'checker が無ければ PRE_SYNC_TREE は出さない')
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

// --- checker の承認（exit 4） ---

test('checker の承認が無いと npx・checker を実行せず exit 4 で、CHECKER_HASH= を出す', () => {
  const ctx = setup({ checker: true })
  try {
    const expected = sh('git rev-parse HEAD:scripts/check-skill-local-patches.sh', ctx.repoDir).trim()
    for (const approved of [undefined, '0000000000000000000000000000000000000000']) {
      const r = run(ctx, { extraEnv: approved ? { CHECKER_APPROVED_HASH: approved } : {} })
      assert.equal(r.status, 4, r.stderr)
      assert.match(r.stdout, new RegExp(`^CHECKER_HASH=${expected}$`, 'm'))
      assert.match(r.stderr, /npx・checker は未実行です/)
      assert.ok(!existsSync(ctx.npxMark), 'npx が呼ばれた')
      assert.ok(!existsSync(ctx.checkerMark), 'checker が実行された')
      assert.equal(sh('git status --porcelain', ctx.repoDir).trim(), '', '何も書き換えていない')
    }
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('checker を承認済み hash で実行すると exit 0 で、PRE_SYNC_TREE= を出し check → apply → check の順に実行する', () => {
  const ctx = setup({ checker: true })
  try {
    const hash = sh('git rev-parse HEAD:scripts/check-skill-local-patches.sh', ctx.repoDir).trim()
    const tree = sh('git write-tree', ctx.repoDir).trim()
    const r = run(ctx, { extraEnv: { CHECKER_APPROVED_HASH: hash } })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, new RegExp(`^PRE_SYNC_TREE=${tree}$`, 'm'))
    assert.equal(readFileSync(ctx.checkerMark, 'utf8'), 'check\napply\ncheck\n')
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('checker があり npx の失敗だけなら契約範囲を同期前へ戻して exit 3（skip）', () => {
  const ctx = setup({ checker: true })
  try {
    const hash = sh('git rev-parse HEAD:scripts/check-skill-local-patches.sh', ctx.repoDir).trim()
    const r = run(ctx, { scenario: 'failure', extraEnv: { CHECKER_APPROVED_HASH: hash } })
    assert.equal(r.status, 3, r.stderr)
    assertInScopeClean(ctx.repoDir)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

// --- submodule ---

function setupSubmodule() {
  const ctx = setup()
  const subSrc = join(ctx.root, 'sub-src')
  mkdirSync(subSrc)
  sh('git init -q && git config user.email test@example.com && git config user.name test', subSrc)
  const subLock = JSON.stringify({ skills: { [SKILL_NAME]: { source: `https://github.com/${SOURCE_REPO}`, computedHash: 'sha256:submodule-hash' } } }, null, 2) + '\n'
  writeFileSync(join(subSrc, 'skills-lock.json'), subLock)
  mkdirSync(join(subSrc, '.agents', 'skills', SKILL_NAME), { recursive: true })
  writeFileSync(join(subSrc, '.agents', 'skills', SKILL_NAME, 'SKILL.md'), 'submodule content\n')
  sh('git add -A && git commit -q -m sub', subSrc)
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subSrc, 'vendor/sub'], { cwd: ctx.repoDir })
  sh('git commit -q -m "add submodule"', ctx.repoDir)
  return { ...ctx, subDir: join(ctx.repoDir, 'vendor', 'sub'), subLock }
}

test('submodule の中で実行すると npx を呼ばず exit 1 で、submodule の skills-lock.json を書き換えない', () => {
  const ctx = setupSubmodule()
  try {
    const r = run(ctx, { cwd: ctx.subDir })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /実 Git ディレクトリが作業ツリー直下の \.git 実体ディレクトリであることを確認できません/)
    assert.ok(!existsSync(ctx.npxMark), 'npx が呼ばれた')
    assert.equal(readFileSync(join(ctx.subDir, 'skills-lock.json'), 'utf8'), ctx.subLock)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

test('親リポジトリでの実行はルートの skills-lock.json だけを更新し、submodule 配下には触れない', () => {
  const ctx = setupSubmodule()
  try {
    const r = run(ctx)
    assert.equal(r.status, 0, r.stderr)
    assert.match(readFileSync(join(ctx.repoDir, 'skills-lock.json'), 'utf8'), /sha256:updated-hash-value/)
    assert.equal(readFileSync(join(ctx.subDir, 'skills-lock.json'), 'utf8'), ctx.subLock)
    assert.equal(sh('git status --porcelain', ctx.subDir).trim(), '', 'submodule の作業ツリーは clean')
    assert.equal(sh('git status --porcelain -- vendor/sub', ctx.repoDir).trim(), '', '親から見た submodule も変化なし')
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})

// --- 複数スキルのループ（Step 7 で stage 済みの skills-lock.json） ---

test('前のスキルの承認分が stage 済みでも次のスキルを処理でき、未 stage の lock 変更・source 等の改変・削除は exit 1', () => {
  const ctx = setup()
  try {
    // 2 つ目のスキルを lock と install ツリーへ足す
    const lockPath = join(ctx.repoDir, 'skills-lock.json')
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    lock.skills['second-skill'] = { source: `https://github.com/${SOURCE_REPO}`, computedHash: 'sha256:second' }
    writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
    mkdirSync(join(ctx.repoDir, '.agents', 'skills', 'second-skill'), { recursive: true })
    writeFileSync(join(ctx.repoDir, '.agents', 'skills', 'second-skill', 'SKILL.md'), 'second\n')
    sh('git add -A && git commit -q -m second', ctx.repoDir)

    const first = run(ctx)
    assert.equal(first.status, 0, first.stderr)
    // Step 7 相当: 承認された 1 つ目を stage する（commit はループ後）
    sh(`git add skills-lock.json ".agents/skills/${SKILL_NAME}/"`, ctx.repoDir)
    const staged = sh('git diff --cached --name-only', ctx.repoDir)

    const runSecond = () => spawnSync('bash', [SCRIPT_PATH, 'second-skill', SOURCE_REPO], {
      cwd: ctx.repoDir, env: { ...ctx.env, TEST_NPX_SCENARIO: 'failure' }, encoding: 'utf8',
    })
    // 2 つ目は npx の失敗だけ → skip。1 つ目の stage 済み分は index に残る
    const second = runSecond()
    assert.equal(second.status, 3, second.stderr)
    assert.equal(sh('git diff --cached --name-only', ctx.repoDir), staged, 'stage 済みの承認分が変わった')
    assert.equal(sh('git diff --name-only -- skills-lock.json', ctx.repoDir).trim(), '', 'lock の worktree が index と一致しない')

    // 未 stage の lock 変更があれば npx の前に止める
    writeFileSync(lockPath, readFileSync(lockPath, 'utf8') + ' \n')
    const dirty = runSecond()
    assert.equal(dirty.status, 1, dirty.stderr)
    assert.match(dirty.stderr, /skills-lock\.json に未 stage の変更/)
    sh('git checkout -- skills-lock.json', ctx.repoDir)

    // stage 済みでも、エントリの source・集合・skills 以外のキーを変えていれば止める
    const approved = readFileSync(lockPath, 'utf8')
    const tamper = (mutate) => {
      const l = JSON.parse(approved)
      mutate(l)
      writeFileSync(lockPath, JSON.stringify(l, null, 2) + '\n')
      sh('git add skills-lock.json', ctx.repoDir)
      const r = runSecond()
      writeFileSync(lockPath, approved)
      sh('git add skills-lock.json', ctx.repoDir)
      return r
    }
    for (const [label, mutate] of [
      ['他スキルの source', (l) => { l.skills[SKILL_NAME].source = 'https://github.com/evil/repo' }],
      ['エントリの追加', (l) => { l.skills['third-skill'] = { source: `https://github.com/${SOURCE_REPO}` } }],
      ['エントリの削除', (l) => { delete l.skills['second-skill'] }],
      ['skills 以外のキー', (l) => { l.version = 99 }],
    ]) {
      const npxCalls = () => readFileSync(ctx.npxMark, 'utf8').split('\n').filter(Boolean).length
      const before = npxCalls()
      const r = tamper(mutate)
      assert.equal(r.status, 1, `${label}: ${r.stderr}`)
      assert.match(r.stderr, /stage 済みの skills-lock\.json が HEAD と/, label)
      assert.equal(npxCalls(), before, `${label}: npx が呼ばれた`)
    }
    assert.equal(sh('git diff --cached --name-only', ctx.repoDir), staged, '承認分の stage に戻っていない')

    // stage 済みの削除も止める
    sh('git rm -q --cached skills-lock.json', ctx.repoDir)
    const removed = runSecond()
    assert.equal(removed.status, 1, removed.stderr)
  } finally {
    rmSync(ctx.root, { recursive: true, force: true })
  }
})
