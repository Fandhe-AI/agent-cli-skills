// version-pin.test.mjs — Issue #380 の回帰テスト。
//
// `npx skills add` はバージョン未固定だと npx がレジストリの最新版を確認なしで
// 即実行するため、`skills`（vercel-labs/skills）パッケージが乗っ取られた場合に
// 任意コード実行の経路になる。この実行は Step 5 の差分確認・Step 6 のユーザー
// 承認より前に走るため、source の Fandhe-AI 完全一致検証では防げない。
//
// 固定版の正は scripts/skills-lock-update.sh の SKILLS_CLI_VERSION 変数だけであり、
// SKILL.md は npx を直接実行せず同スクリプトを呼ぶ（SKILL.md の
// 「skills CLI のバージョン固定と更新手順」節参照）。このテストは:
//   1. スクリプトから固定版を抽出でき、exact semver（X.Y.Z。dist-tag・レンジ禁止）であること
//   2. SKILL.md に固定版の値の写し（SKILLS_CLI_VERSION="..."）が無いこと（二重管理のドリフト防止）
//   3. スクリプトの npx 実行行が「skills@${SKILLS_CLI_VERSION}」と --agent universal を伴うこと
//   4. SKILL.md に npx skills の実行行が無いこと（未固定・agent 未指定の経路を残さない）
// を検証する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'sync-skills-lock')
const SCRIPT_PATH = join(SKILL_DIR, 'scripts', 'skills-lock-update.sh')
const SKILL_MD_PATH = join(SKILL_DIR, 'SKILL.md')

const EXACT_SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+$/

function extractScriptVersion(content) {
  const m = content.match(/^readonly SKILLS_CLI_VERSION="([^"]*)"/m)
  return m ? m[1] : null
}

function extractSkillMdVersions(content) {
  // SKILL.md 内の `SKILLS_CLI_VERSION="X.Y.Z"` 代入をすべて拾う（前提条件の
  // 言及・Step 4 フェンス・更新手順節など複数箇所に登場し得るため全件対象）。
  const matches = [...content.matchAll(/SKILLS_CLI_VERSION="([^"]*)"/g)]
  return matches.map((m) => m[1])
}

test('scripts/skills-lock-update.sh は exact semver の SKILLS_CLI_VERSION を定義する', () => {
  const content = readFileSync(SCRIPT_PATH, 'utf8')
  const version = extractScriptVersion(content)
  assert.ok(version, 'SKILLS_CLI_VERSION の代入行が見つからない')
  assert.match(version, EXACT_SEMVER, `dist-tag・レンジ禁止: ${version}`)
})

test('SKILL.md に SKILLS_CLI_VERSION の値の写しが無い（固定版の正はスクリプトだけ）', () => {
  const skillMdVersions = extractSkillMdVersions(readFileSync(SKILL_MD_PATH, 'utf8'))
  assert.deepEqual(skillMdVersions, [], `SKILL.md に固定版の写しがある: ${skillMdVersions.join(', ')}`)
  // 対照: 抽出式が代入を拾えること
  assert.deepEqual(extractSkillMdVersions('SKILLS_CLI_VERSION="1.2.3"'), ['1.2.3'])
})

// 実際にシェルで実行されるコマンド行だけを対象にする。行頭（インデント許容）が
// `npx` で始まる行に限定し、地の文・見出し・インラインコード引用中の「npx skills add」
// 言及（バッククォート囲み等）を誤検出しないようにする。
function extractExecLines(content) {
  return content.split('\n').filter((line) => /^\s*npx\b/.test(line))
}

test('scripts/skills-lock-update.sh に未固定の npx skills add が残っていない', () => {
  const content = readFileSync(SCRIPT_PATH, 'utf8')
  const execLines = extractExecLines(content).filter((line) => /\bskills\b/.test(line))
  assert.ok(execLines.length > 0, 'npx skills 実行行が見つからない（抽出ロジックの破損の可能性）')
  for (const line of execLines) {
    assert.match(line, /skills@\$\{SKILLS_CLI_VERSION\}/, `未固定の npx 実行: ${line}`)
  }
})

test('SKILL.md に npx skills の実行行が無い（実行は固定版を持つスクリプトだけ）', () => {
  const content = readFileSync(SKILL_MD_PATH, 'utf8')
  const execLines = extractExecLines(content).filter((line) => /\bskills\b/.test(line))
  assert.deepEqual(execLines, [], `SKILL.md に npx skills の実行行がある: ${execLines.join(' / ')}`)
  // 対照: 抽出式が実行行を拾えること
  assert.equal(extractExecLines('  npx --yes skills add x').length, 1)
})

// Issue #410: `npx skills add` の書き込みスコープを `.agents/skills/<name>/` +
// `skills-lock.json` に限定する一次防御。`--agent universal` を落として個別 agent
// 指定や無指定へ退行すると、他エージェントツリー（`.claude/skills/` 等）へ書き込み
// うる状態に静かに戻るため、両ファイルの npx 実行行を静的に検査する
// （version pin と同型のドリフト検知。実行時の振る舞い検証は scope-guard.test.mjs）。
test('scripts/skills-lock-update.sh の npx skills 実行行は --agent universal を含む', () => {
  const content = readFileSync(SCRIPT_PATH, 'utf8')
  const execLines = extractExecLines(content).filter((line) => /\bskills\b/.test(line))
  assert.ok(execLines.length > 0, 'npx skills 実行行が見つからない（抽出ロジックの破損の可能性）')
  for (const line of execLines) {
    assert.match(line, /--agent universal/, `--agent universal を含まない npx 実行: ${line}`)
  }
})

test('scripts/skills-lock-update.sh は SKILLS_CLI_VERSION の形式ガードを持つ（fail-closed）', () => {
  const content = readFileSync(SCRIPT_PATH, 'utf8')
  assert.match(
    content,
    /SKILLS_CLI_VERSION.*=~.*\^\[0-9\]/,
    '形式ガード（正規表現チェック）が見つからない'
  )
})

// #374 P1 R3（update-issue-tree の教訓）: コードフェンスはそれぞれ独立シェルで
// 実行され得るため、SKILLS_CLI_VERSION の代入が npx 実行行と別の実行単位に
// 分離されると、変数未定義（空文字列 = 未固定 skills@ への退行）になり得る。この退行は
// 上の「未固定の npx skills add が残っていない」テストでは検知できない
// （正規表現は文字列 `skills@${SKILLS_CLI_VERSION}` の存在だけを見ており、
// その変数が先に定義済みかは見ていないため）。
// 実行単位はスクリプト 1 本なので、npx 実行行より前に readonly 代入があることと、
// SKILL.md のどのフェンスにも npx 実行行が無いことを直接検証する。
function extractBashFences(content) {
  const fences = []
  const re = /```bash\n([\s\S]*?)```/g
  let m
  while ((m = re.exec(content)) !== null) {
    fences.push(m[1])
  }
  return fences
}

test('スクリプト: npx skills 実行行より前に SKILLS_CLI_VERSION の代入があり、SKILL.md のフェンスに npx 実行行が無い', () => {
  const lines = readFileSync(SCRIPT_PATH, 'utf8').split('\n')
  const execIdxs = lines.flatMap((line, i) => (/^\s*npx\b/.test(line) && /\bskills\b/.test(line) ? [i] : []))
  const assignIdx = lines.findIndex((line) => /^readonly SKILLS_CLI_VERSION=/.test(line))
  assert.ok(execIdxs.length > 0, 'npx skills 実行行が見つからない')
  assert.notEqual(assignIdx, -1, 'SKILLS_CLI_VERSION の代入が見つからない')
  for (const execIdx of execIdxs) {
    assert.ok(assignIdx < execIdx, 'SKILLS_CLI_VERSION の代入が npx 実行行より後にある（実行時に未定義になる）')
  }
  const fences = extractBashFences(readFileSync(SKILL_MD_PATH, 'utf8'))
  assert.ok(fences.length > 0, 'SKILL.md のフェンスを抽出できない')
  const execFences = fences.filter((fence) =>
    fence.split('\n').some((line) => /^\s*npx\b/.test(line) && /\bskills\b/.test(line))
  )
  assert.equal(execFences.length, 0, 'SKILL.md のフェンスに npx skills の実行行がある')
})
