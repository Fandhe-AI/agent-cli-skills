// skill-dir-fence.test.mjs — Issue #948・#907。update-issue-tree の SKILL.md（ポインタ行の参照先を展開した文書）で同梱スクリプトを起動する 5 本のフェンス
// （Step 3・4 は reassign-lib.sh を source、Step 7.5 は apply-owner-relabel.sh、Step 8 は update-root-body.sh、Step 9 は human-blockers.sh）が、
// 読み込んだ SKILL.md のディレクトリ（SKILL_DIR）の scripts/ だけを実行することの回帰テスト。
//
// 守る性質（規約は .claude/rules/tool-neutral-skills.md「同梱スクリプト」）:
//   - 各フェンスが規約の正規形と逐語で一致し、作業ディレクトリの 3 レイアウト探索が残っていない
//   - 作業ディレクトリに同名の囮のスクリプトがあっても実行しない（実行されたら印のファイルが作られる）
//   - ユーザー領域（-g 相当）・空白を含むパス・symlink のスキルディレクトリでも見つけて実行する
//   - SKILL_DIR を確かめられないとき（未置換・相対・改行・.. / . の成分・ディレクトリ名の不一致・欠落）は
//     スクリプトも囮も起動せず、gh を 1 回も呼ばずに exit 1 で止まる
//   - zsh でも同じ（zsh が無ければ skip）
//   - スクリプトを起動する Step 7.5・8・9 は BASH_ENV を外して起動する（#997）
// 実物の gh と認証には届かないよう、偽 gh（呼び出しを記録して exit 1）を PATH の先頭に置き、HOME・GH_CONFIG_DIR を
// 一時ディレクトリにし、トークン系とシェル起動ファイルの環境変数は渡さない。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTmp } from './lib/tmp-track.mjs'
import { skillText } from './lib/skill-text.mjs'
import { SCRIPTS_SRC, SKILL_MD, canonicalBlock, fillSkillDir, makeSkillDir, plantDecoys } from './lib/skill-dir.mjs'

const MD = readFileSync(SKILL_MD, 'utf8')
const MDX = skillText()
// フェンスは references/ へ移してあるので、参照先を展開した文書から引く（SKILL.md だけを見ると検査が外れる）
const ALL = [...MDX.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((f) => f.includes("SKILL_NAME='update-issue-tree'"))
const which = (c) => { const r = spawnSync('/bin/sh', ['-c', `command -v ${c}`], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : '' }
const ZSH = which('zsh')
const HAS_JQ = which('jq') !== ''

// [名前, フェンス, 前置き, スクリプト名, 置くスクリプト]
const REASSIGN = ALL.filter((f) => f.includes('reassign_one'))
const FENCES = [
  ['Step 3', REASSIGN[0], 'REASSIGN_PLAN=("1 2 3")\nORPHAN_PLAN=()\n', 'reassign-lib.sh'],
  ['Step 4', REASSIGN[1], 'REASSIGN_PLAN=()\nORPHAN_PLAN=("4 5")\n', 'reassign-lib.sh'],
  ['Step 7.5', ALL.find((f) => f.includes('apply-owner-relabel.sh"')), '', 'apply-owner-relabel.sh'],
  ['Step 8', ALL.find((f) => f.includes('update-root-body.sh"')),
    'export ROOT_NUMBER=1 GRANULARITY=2h REASSIGNED_COUNT=0 ORPHAN_COUNT=0 LABEL_SYNC_COUNT=0 NEW_PHASE_COUNT=0 SPLIT_COUNT=0\n', 'update-root-body.sh'],
  ['Step 9', ALL.find((f) => f.includes('human-blockers.sh"')), '', 'human-blockers.sh'],
]
const step9Fill = (f) => f.replace(/^ROOT_NUMBER='<[^'\n]*>'$/m, "ROOT_NUMBER='100'")
// Step 7.5 の番号・前提・sha256 のプレースホルダを、通る値（--dry-run）で埋める
const step75Fill = (f) => f
  .replace(/^ISSUE_NUMBER='<[^'\n]*>'$/m, "ISSUE_NUMBER='10'")
  .replace(/^PREREQ_LIST='<[^'\n]*>'$/m, "PREREQ_LIST='20,21'")
  .replace(/^APPROVED_SHA='<[^'\n]*>'$/m, "APPROVED_SHA=''")

// mode 000 のファイルを実行ユーザーが読めてしまう環境（root 等）か
function canReadDespiteMode() {
  const d = mkdtempSync(join(tmpdir(), 'uit-rd-'))
  try {
    const f = join(d, 'f')
    writeFileSync(f, 'x')
    chmodSync(f, 0o000)
    try { readFileSync(f); return true } catch { return false }
  } finally {
    chmodSync(join(d, 'f'), 0o644)
    spawnSync('rm', ['-rf', d])
  }
}

const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`
// スキルディレクトリの中身。Step 3・4 は実物の reassign-lib.sh と、呼ばれたら印を書くスタブ
function install(base, script, { name = 'update-issue-tree' } = {}) {
  const mark = join(base, `RAN-${name.replace(/\W/g, '_')}-${script}`)
  const stub = `#!/usr/bin/env bash\n: > ${shq(mark)}\necho stub-ran\nexit 0\n`
  if (script === 'reassign-lib.sh') {
    const dir = makeSkillDir(base, { 'reassign-lib.sh': { copyFrom: join(SCRIPTS_SRC, 'reassign-lib.sh') }, 'reassign-sub-issue.sh': stub }, { name })
    return { dir, mark }
  }
  return { dir: makeSkillDir(base, { [script]: stub }, { name }), mark }
}

function sandbox() {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'uit-sd-')))
  const bin = join(dir, 'bin')
  for (const d of [bin, join(dir, 'home'), join(dir, 'ghconf'), join(dir, 'work'), join(dir, 'trusted')]) mkdirSync(d)
  const log = join(dir, 'gh.log')
  // 呼ばれたら記録する。Step 9 が対象リポジトリを決める 1 回だけは答える（それ以外は失敗）
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> ${shq(log)}\nif [ "$1 $2" = "api repos/{owner}/{repo}" ]; then echo '{"full_name":"o/r","html_url":"https://github.com/o/r"}'; exit 0; fi\nexit 1\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  return { dir, bin, log, work: join(dir, 'work') }
}
const ghLog = (sb) => (existsSync(sb.log) ? readFileSync(sb.log, 'utf8').split('\n').filter(Boolean) : [])

function run(sb, [name, fence, pre], skillDirValue, { shell = ['bash', '-c'], extraEnv = {} } = {}) {
  let f = name === 'Step 9' ? step9Fill(fence) : name === 'Step 7.5' ? step75Fill(fence) : fence
  f = fillSkillDir(f, skillDirValue)
  const e = { PATH: `${sb.bin}:${process.env.PATH}`, HOME: join(sb.dir, 'home'), GH_CONFIG_DIR: join(sb.dir, 'ghconf'), GH_TOKEN: '', GITHUB_TOKEN: '', WRITE_INTERVAL_SEC: '0', ...extraEnv }
  const w = spawnSync('bash', ['-c', 'command -v gh'], { encoding: 'utf8', env: e }).stdout.trim()
  assert.equal(w, join(sb.bin, 'gh'), '偽 gh を指していない')
  // stdin がソケットだと bash は BASH_ENV を読まない（リモートシェルとみなす）ので、BASH_ENV を渡す検査では stdin を閉じる
  const stdio = extraEnv.BASH_ENV ? ['ignore', 'pipe', 'pipe'] : undefined
  const r = spawnSync(shell[0], [...shell.slice(1), pre + f], { cwd: sb.work, encoding: 'utf8', env: e, timeout: 60000, stdio })
  if (r.error) throw r.error
  return r
}

const runnable = (name) => name !== 'Step 9' || HAS_JQ

test('SKILL.md の同梱スクリプトを起動するフェンスは 5 本（Step 3・4・7.5・8・9）で、すべて抽出できる', () => {
  assert.equal(ALL.length, 5)
  for (const [name, fence] of FENCES) assert.equal(typeof fence, 'string', name)
  assert.equal(new Set(FENCES.map((x) => x[1])).size, 5)
})

test('各フェンスは規約の正規形と逐語で一致し、作業ディレクトリの 3 レイアウト探索を持たない', () => {
  for (const [name, fence, , script] of FENCES) {
    const canon = canonicalBlock(script)
    assert.ok(fence.includes(canon), `${name}: 正規形と一致しない`)
    assert.doesNotMatch(fence, /for CANDIDATE|skills\/update-issue-tree\/scripts|\.agents\/skills|\.claude\/skills/, `${name}: 探索が残っている`)
    // 対照: 検証の 1 行を崩した写しは一致しない（一致の検査が空振りしていない）
    assert.ok(!fence.includes(canon.replace('*/../*|', '')), `${name}: 崩した正規形が一致した`)
  }
})

test('Step 3・4 は REASSIGN_LIB に SCRIPT の絶対パスを入れてから source する', () => {
  for (const [name, fence] of FENCES.slice(0, 2)) assert.match(fence, /REASSIGN_LIB="\$\{SCRIPT\}"\n[\s\S]*source "\$\{REASSIGN_LIB\}" \|\| exit 1/, name)
})

for (const fx of FENCES) {
  const [name, , , script] = fx
  test(`${name}: SKILL_DIR のスクリプトだけを実行し、作業ディレクトリの囮は実行しない`, { skip: !runnable(name) && 'jq が無い' }, () => {
    const sb = sandbox()
    const decoys = plantDecoys(sb.work, ['reassign-lib.sh', 'reassign-sub-issue.sh', 'update-root-body.sh', 'human-blockers.sh', 'apply-owner-relabel.sh'])
    const { dir, mark } = install(join(sb.dir, 'trusted'), script)
    const r = run(sb, fx, dir)
    assert.equal(r.status, 0, r.stderr)
    for (const m of decoys) assert.ok(!existsSync(m), `囮を実行した: ${m}`)
    assert.ok(existsSync(mark), 'SKILL_DIR のスクリプトが実行されていない') // Step 3・4 は source したライブラリが兄弟のスタブを実行する
  })

  test(`${name}: ユーザー領域・空白を含むパス・symlink のスキルディレクトリでも見つけて実行する`, { skip: !runnable(name) && 'jq が無い' }, () => {
    for (const rel of [['home', '.agents', 'skills'], ['with space', 'x y']]) {
      const sb = sandbox()
      const base = join(sb.dir, ...rel)
      mkdirSync(base, { recursive: true })
      const { dir } = install(base, script)
      const r = run(sb, fx, dir)
      assert.equal(r.status, 0, `${rel.join('/')}: ${r.stderr}`)
    }
    const sb = sandbox()
    const real = install(join(sb.dir, 'real'), script).dir
    mkdirSync(join(sb.dir, 'link'))
    const link = join(sb.dir, 'link', 'update-issue-tree')
    symlinkSync(real, link)
    const r = run(sb, fx, link)
    assert.equal(r.status, 0, `symlink: ${r.stderr}`)
  })

  test(`${name}: 由来を確かめられない SKILL_DIR は exit 1 で止まり、スクリプトも囮も起動せず gh を呼ばない`, { skip: !runnable(name) && 'jq が無い' }, () => {
    const sb = sandbox()
    const decoys = plantDecoys(sb.work, ['reassign-lib.sh', 'reassign-sub-issue.sh', 'update-root-body.sh', 'human-blockers.sh', 'apply-owner-relabel.sh'])
    const t = join(sb.dir, 'trusted')
    const good = install(t, script)
    mkdirSync(join(t, 'x'))
    mkdirSync(join(t, '<a>'))
    install(join(t, '<a>'), script)
    install(t, script, { name: 'other' })
    const noMd = makeSkillDir(join(sb.dir, 'nomd'), { [script]: '#!/bin/sh\n' }, { skillMd: false })
    const noScript = makeSkillDir(join(sb.dir, 'noscript'), {})
    const formatMsg = /未置換・改行・\.\. \/ \. の成分|絶対パスでない/
    const cases = [
      ['未置換', '<このスキルの SKILL.md があるディレクトリの絶対パス>', /絶対パスでない/],
      ['相対パス（作業ディレクトリの囮）', 'skills/update-issue-tree', /絶対パスでない/],
      ['./ 始まり', './skills/update-issue-tree', /絶対パスでない/],
      ['.. の成分', `${t}/x/../update-issue-tree`, formatMsg],
      ['. の成分', `${t}/./update-issue-tree`, formatMsg],
      ['末尾が ..', `${good.dir}/..`, formatMsg],
      ['改行', `${good.dir}\nx`, formatMsg],
      ['山括弧', `${t}/<a>/update-issue-tree`, formatMsg],
      ['末尾が //', `${good.dir}//`, /ディレクトリ名/],
      ['ディレクトリ名の不一致', join(t, 'other'), /ディレクトリ名/],
      ['SKILL.md が無い', noMd, /update-issue-tree\/SKILL\.md が無い。停止する/],
      ['スクリプトが無い', noScript, new RegExp(`scripts/${script.replace('.', '\\.')} が無い、または読めない。停止する`)],
    ]
    for (const [label, value, msg] of cases) {
      const r = run(sb, fx, value)
      assert.equal(r.status, 1, `${label}: status=${r.status} ${r.stderr}`)
      assert.match(r.stderr, msg, label)
      assert.ok(!existsSync(good.mark), `${label}: スクリプトを実行した`)
      for (const m of decoys) assert.ok(!existsSync(m), `${label}: 囮を実行した: ${m}`)
      assert.deepEqual(ghLog(sb), [], `${label}: gh を呼んだ`)
    }
    // 対照: 正しい SKILL_DIR では通る
    assert.equal(run(sb, fx, good.dir).status, 0)
  })

  test(`${name}: スクリプトが存在しても読めなければ exit 1 で止まり gh を呼ばない`, { skip: (!runnable(name) && 'jq が無い') || (canReadDespiteMode() && '権限で読めてしまう環境（root 等）') }, () => {
    const sb = sandbox()
    const { dir, mark } = install(join(sb.dir, 'trusted'), script)
    const target = join(dir, 'scripts', script)
    chmodSync(target, 0o000)
    try {
      const r = run(sb, fx, dir)
      assert.equal(r.status, 1, `status=${r.status} ${r.stderr}`)
      assert.match(r.stderr, /が無い、または読めない。停止する/)
      assert.ok(!existsSync(mark), 'スクリプトを実行した')
      assert.deepEqual(ghLog(sb), [], 'gh を呼んだ')
    } finally {
      chmodSync(target, 0o644)
    }
  })

  test(`${name}: zsh でも SKILL_DIR のスクリプトを実行し、不備は exit 1 で止まる`, { skip: (!ZSH && 'zsh が無い') || (!runnable(name) && 'jq が無い') }, () => {
    const sb = sandbox()
    const decoys = plantDecoys(sb.work, ['reassign-lib.sh', 'reassign-sub-issue.sh', 'update-root-body.sh', 'human-blockers.sh', 'apply-owner-relabel.sh'])
    const { dir } = install(join(sb.dir, 'trusted'), script)
    const ok = run(sb, fx, dir, { shell: [ZSH, '-f', '-c'] })
    assert.equal(ok.status, 0, ok.stderr)
    assert.doesNotMatch(ok.stderr, /位置を解決できない|read-only variable/)
    for (const bad of ['skills/update-issue-tree', join(sb.dir, 'trusted', 'other')]) {
      const r = run(sb, fx, bad, { shell: [ZSH, '-f', '-c'] })
      assert.equal(r.status, 1, r.stderr)
    }
    for (const m of decoys) assert.ok(!existsSync(m), `囮を実行した: ${m}`)
    assert.deepEqual(ghLog(sb), step9Calls(name), 'gh は Step 9 の対象リポジトリの決定の 1 回だけ')
  })
}

// Step 9 は正常な実行で対象リポジトリを決める gh api を 1 回呼ぶ。ほかのフェンスは呼ばない
function step9Calls(name) { return name === 'Step 9' ? ['api repos/{owner}/{repo}'] : [] }

test('SKILL.md に「同梱スクリプトの場所」節があり、最初の GitHub 書き込みの前に止める事前検証を書いている', () => {
  // 事前検証の詳細（対象ファイルの一覧）は references/ へ移してあるので、参照先を展開した文書で見る
  const sec = MDX.slice(MDX.indexOf('## 同梱スクリプトの場所'), MDX.indexOf('## フロー'))
  assert.ok(sec.length > 0, '節が無い')
  assert.match(sec, /最初の GitHub 書き込みの前に止める/)
  for (const s of ['reassign-lib.sh', 'reassign-sub-issue.sh', 'update-root-body.sh', 'human-blockers.sh', 'apply-owner-relabel.sh']) assert.ok(sec.includes(s), `事前検証の対象に ${s} が無い`)
  assert.match(sec, /探索には戻らず/)
  for (const [n, next] of [[3, 4], [4, 5], ['7.5', 8], [8, 9], [9, 10]]) {
    const s = MDX.slice(MDX.indexOf(`### Step ${n}:`), MDX.indexOf(`### Step ${next}:`))
    assert.match(s, /同梱スクリプトの場所」節/, `Step ${n} の前置きに取得元の参照が無い`)
  }
})

// スクリプトを起動する 3 本（Step 7.5・8・9）は BASH_ENV なしの bash で起動する（#997）。BASH_ENV は非対話の bash が起動時に読み込み、
// 書き込み系（ラベル除去・ルート本文の更新）の同梱スクリプトより先に任意のシェルコードが同じ認証で動き得るため、読み取り系とそろえて外す。
// Step 3・4 は reassign-lib.sh を source するフェンスなので対象外。
for (const fx of FENCES.filter((x) => ['Step 7.5', 'Step 8', 'Step 9'].includes(x[0]))) {
  const [name, fence, , script] = fx
  test(`${name}: 起動行は env -u BASH_ENV bash で、bash 直起動の行を持たない`, () => {
    const lines = fence.split('\n').filter((l) => !/^\s*#/.test(l))
    assert.ok(lines.filter((l) => /^\s*env -u BASH_ENV bash "\$\{SCRIPT\}"/.test(l)).length >= 1)
    assert.equal(lines.filter((l) => /^\s*bash "\$\{SCRIPT\}"/.test(l)).length, 0)
  })

  test(`${name}: フェンスの起動でスクリプトは BASH_ENV を読まない`, { skip: !runnable(name) && 'jq が無い' }, () => {
    const sb = sandbox()
    const { dir } = install(join(sb.dir, 'trusted'), script)
    const seen = join(sb.dir, 'bash-env.log')
    const rc = join(sb.dir, 'bash-env.sh')
    writeFileSync(rc, `printf '%s\\n' "$0" >> '${seen}'\n`)
    const r = run(sb, fx, dir, { extraEnv: { BASH_ENV: rc } })
    assert.equal(r.status, 0, r.stderr)
    const loaded = readFileSync(seen, 'utf8').split('\n').filter(Boolean)
    assert.ok(loaded.length > 0, '外側のシェルが BASH_ENV を読んでいない（この件は BASH_ENV を確かめていない）')
    assert.ok(!loaded.some((l) => l.endsWith(`/${script}`)), `${script} の起動で BASH_ENV を読んだ: ${loaded.join(', ')}`)
  })
}
