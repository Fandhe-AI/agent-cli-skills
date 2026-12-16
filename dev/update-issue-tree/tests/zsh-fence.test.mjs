// zsh-fence.test.mjs — SKILL.md のスクリプトを起動するフェンスが zsh でも代入で落ちないことの回帰テスト。
//
// zsh では status が読み取り専用の特殊変数で、フェンスの中の `status=0` はその場で
// 「read-only variable: status」になりシェルが終わる（終了コード 1。呼んだスクリプトの終了コードが消える）。
// 対話シェルが zsh の環境ではフェンスが zsh で実行されうるので、終了コードの退避は rc に置く。
// あわせて、Step 3 / Step 4 が source する reassign-lib.sh は zsh で BASH_SOURCE が空になり、
// declare -p の属性が `typeset -g -a` と複数のフィールドに分かれる。どちらも zsh で確かめる。
//
// 起動は `zsh -f`（利用者の rc を読ませない）。PATH の先頭には「呼ばれたら記録して exit 99」する偽 gh を置き、
// 実物の gh には届かないようにする。zsh が無い環境では skip する。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync, chmodSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'
import { fillSkillDir } from './lib/skill-dir.mjs'
import { skillText } from './lib/skill-text.mjs'

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-issue-tree')
// フェンスは references/ へ移してあるので、ポインタ行の参照先を展開した文書から引く
const MD = skillText()
const FENCES = [...MD.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1])

const which = spawnSync('/bin/sh', ['-c', 'command -v zsh'], { encoding: 'utf8' })
const ZSH = which.status === 0 ? which.stdout.trim() : ''
const skip = ZSH === '' ? 'zsh が無い' : false

const only = (key) => FENCES.filter((f) => f.includes(key))

// [名前, フェンス, 前置き（Step 1〜7 の成果物に相当する変数だけ）, 置くスクリプト]
const CASES = [
  ['Step 3（付け替え）', only('reassign_one')[0], 'REASSIGN_PLAN=("123 1 2")\nORPHAN_PLAN=()\n', 'reassign'],
  ['Step 4（孤児の再配置）', only('reassign_one')[1], 'REASSIGN_PLAN=()\nORPHAN_PLAN=("456 3")\n', 'reassign'],
  ['Step 7.5（owner ラベルの適用）', only('/scripts/apply-owner-relabel.sh"')[0], '', 'apply-owner-relabel.sh'],
  ['Step 8（ルート本文）', only('/scripts/update-root-body.sh"')[0],
    'export ROOT_NUMBER=1 GRANULARITY=2h REASSIGNED_COUNT=0 ORPHAN_COUNT=0 LABEL_SYNC_COUNT=0 NEW_PHASE_COUNT=0 SPLIT_COUNT=0\n',
    'update-root-body.sh'],
]

function sandbox(kind, code) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'uit-zsh-')))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> "${join(dir, 'gh.log')}"\nexit 99\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  // #948: スクリプトは作業ディレクトリ（dir/work）の外の SKILL_DIR（dir/trusted/update-issue-tree）に置く
  const skillDir = join(dir, 'trusted', 'update-issue-tree')
  const sd = join(skillDir, 'scripts')
  mkdirSync(sd, { recursive: true })
  mkdirSync(join(dir, 'work'))
  writeFileSync(join(skillDir, 'SKILL.md'), '# stub\n')
  const stub = `echo result=stub\nexit ${code}\n`
  if (kind === 'reassign') {
    copyFileSync(join(SKILL_DIR, 'scripts', 'reassign-lib.sh'), join(sd, 'reassign-lib.sh'))
    writeFileSync(join(sd, 'reassign-sub-issue.sh'), stub)
  } else {
    writeFileSync(join(sd, kind), stub)
  }
  return { dir, bin, skillDir }
}

// Step 7.5 の番号・前提・sha256 のプレースホルダ（--dry-run になる値）。ほかのフェンスには無いので何もしない
const fillArgs = (f) => f
  .replace(/^ISSUE_NUMBER='<[^'\n]*>'$/m, "ISSUE_NUMBER='10'")
  .replace(/^PREREQ_LIST='<[^'\n]*>'$/m, "PREREQ_LIST='20,21'")
  .replace(/^APPROVED_SHA='<[^'\n]*>'$/m, "APPROVED_SHA=''")

function runZsh(fence, pre, kind, code) {
  const { dir, bin, skillDir } = sandbox(kind, code)
  const r = spawnSync(ZSH, ['-f', '-c', pre + fillArgs(fillSkillDir(fence, skillDir))], {
    cwd: join(dir, 'work'),
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, GH_TOKEN: '', GITHUB_TOKEN: '', HOME: dir, WRITE_INTERVAL_SEC: '0' },
    timeout: 10000,
  })
  if (r.error) throw r.error
  return { status: r.status, stderr: r.stderr ?? '', ghCalled: existsSync(join(dir, 'gh.log')) }
}

test('zsh: 対象のフェンスがすべて抽出でき、どれも status へ代入しない', { skip }, () => {
  for (const [name, fence] of CASES) {
    assert.equal(typeof fence, 'string', `${name}: フェンスが見つからない`)
    assert.doesNotMatch(fence, /(^|[^A-Za-z0-9_])status=/m, `${name}: zsh では status が読み取り専用`)
  }
})

test('zsh: フェンスがスクリプトの終了コードをそのまま返す（0 と 7。代入・ライブラリの読み込みで落ちない）', { skip }, () => {
  for (const [name, fence, pre, kind] of CASES) {
    for (const code of [0, 7]) {
      const r = runZsh(fence, pre, kind, code)
      assert.doesNotMatch(r.stderr, /read-only variable/, `${name} exit ${code}: ${r.stderr}`)
      assert.doesNotMatch(r.stderr, /添字配列ではない|が存在しない|位置を解決できない/, `${name} exit ${code}: ${r.stderr}`)
      assert.equal(r.status, code, `${name} exit ${code}: ${r.stderr}`)
      assert.equal(r.ghCalled, false, `${name}: gh を呼ばない`)
    }
  }
})

test('zsh: 退避の変数を status に戻すと read-only variable で落ちる（このテストが退行を拾える対照）', { skip }, () => {
  const [name, fence, pre, kind] = CASES.find(([n]) => n.startsWith('Step 8'))
  assert.ok(fence.includes('rc=0\n'), name)
  const r = runZsh(fence.replace('rc=0\n', 'status=0\n'), pre, kind, 0)
  assert.match(r.stderr, /read-only variable: status/, r.stderr)
  assert.notEqual(r.status, 0)
})
