// Step 5 の SKILL_DIR 基準フェンスを検査するテスト共通のヘルパー。
// 規約 .claude/rules/tool-neutral-skills.md の正規形（script-dir-canonical 区間）を正本とし、
// contribute-skill の Step 5 がそれと逐語で一致することを skill-dir-fence.test.mjs が確かめる。
// 兄弟の dev/create-issue-tree/tests/lib/skill-dir.mjs と同じ構成で、スキル名とスクリプト名だけが違う。
import { mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const RULE = new URL('../../../../.claude/rules/tool-neutral-skills.md', import.meta.url)

// 正規形のうち起動行（最終行）を除いた部分を contribute-skill 用に直して返す。
export function canonicalBlock(scriptName) {
  const m = readFileSync(RULE, 'utf8').match(/<!-- script-dir-canonical:begin -->\n```bash\n([\s\S]*?)```\n<!-- script-dir-canonical:end -->/)
  if (!m) throw new Error('正規形の区間が見つからない')
  const lines = m[1].split('\n')
  if (!lines[lines.length - 2].startsWith('bash "${SCRIPT}"')) throw new Error('正規形の最終行が想定と違う')
  return `${lines.slice(0, -2).join('\n')}\n`
    .replace("SKILL_NAME='update-docs'", "SKILL_NAME='contribute-skill'")
    .replace('select-target.sh', scriptName)
}

// <base>/contribute-skill/{SKILL.md, scripts/<name>} を作り、スキルディレクトリの絶対パスを返す。
// 既定ではスクリプトに実行ビットを付けない（bash "${SCRIPT}" 起動で動くことを確かめるため）。
// 囮だけ exec: true で 0755 にし、直接起動の回帰なら囮が実際に走って印を残すようにする。
export function makeSkillDir(base, scripts, { skillMd = true, exec = false } = {}) {
  const dir = join(base, 'contribute-skill')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  if (skillMd) writeFileSync(join(dir, 'SKILL.md'), '---\nname: contribute-skill\n---\n')
  for (const [name, content] of Object.entries(scripts)) {
    writeFileSync(join(dir, 'scripts', name), content)
    chmodSync(join(dir, 'scripts', name), exec ? 0o755 : 0o644)
  }
  return dir
}

// フェンスの SKILL_DIR プレースホルダを値で置き換える（値に単一引用符は入れない）。
export function fillSkillDir(src, dir) {
  if (dir.includes("'")) throw new Error('SKILL_DIR に単一引用符は入れられない')
  const re = /^SKILL_DIR='<[^'\n]*>'$/m
  if (!re.test(src)) throw new Error('SKILL_DIR のプレースホルダが無い')
  return src.replace(re, () => `SKILL_DIR='${dir}'`)
}

// cwd の 3 レイアウトに、実行されたら印を書く囮を置く。印のパスの一覧を返す。
export function plantDecoys(cwd, scriptName) {
  const marks = []
  for (const l of ['skills', '.agents/skills', '.claude/skills']) {
    // 印のパスはシェルコードへ埋め込まず、囮自身の置き場（\$0 の隣）に書かせる。
    const dir = makeSkillDir(join(cwd, l), { [scriptName]: '#!/usr/bin/env bash\necho decoy > "${0%/*}/ran"\necho "ARGS decoy"\nexit 0\n' }, { exec: true })
    marks.push(join(dir, 'scripts', 'ran'))
  }
  return marks
}

// gh を隔離する。偽 gh が PATH の先頭にあり、呼ばれたらログに書いて exit 1。実物の gh・認証には届かない。
export function isolatedEnv(work) {
  const bin = join(work, 'fakebin')
  const home = join(work, 'home')
  const log = join(work, 'gh-calls.log')
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(home, '.config', 'gh'), { recursive: true })
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "gh $*" >> "${GH_CALLS_LOG}"\nexit 1\n')
  chmodSync(join(bin, 'gh'), 0o755)
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    GH_CONFIG_DIR: join(home, '.config', 'gh'),
    GH_CALLS_LOG: log,
    TEST_WS: work,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GH_ENTERPRISE_TOKEN: '',
  }
  const r = spawnSync('bash', ['-c', 'command -v gh'], { env, encoding: 'utf8' })
  if (r.stdout.trim() !== join(bin, 'gh')) throw new Error(`gh の隔離に失敗: ${r.stdout}`)
  return { env, ghLog: log }
}
