// create-issue-tree の Step 5〜7 の呼び出しフェンス（create-phase-issues.sh・merge-root-body.sh・create-root-body.sh・
// human-blockers.sh）が、読み込んだ SKILL.md の SKILL_DIR 基準でだけスクリプトを求めることを、4 本まとめて検査する（Issue #947）。
// 守る性質: (a) 規約の正規形と逐語で一致する、(b) 作業ディレクトリの 3 レイアウトに同名の囮があっても実行しない、
// (c) ユーザー領域（$HOME/.agents/skills/create-issue-tree）の配置でも見つけて実行する、
// (d) SKILL_DIR を確かめられなければ起動せず exit 1 で止まる、(f) BASH_ENV を外して起動する（#997）。
// 個別の引数・終了コードは各スクリプトのテスト（create-phase-issues・step6-root-body・human-blockers）が見る。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, symlinkSync, copyFileSync, chmodSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalBlock, makeSkillDir, fillSkillDir, plantDecoys } from './lib/skill-dir.mjs'
import { readSkillDoc } from './lib/skill-doc.mjs'

const SKILL_MD = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'create-issue-tree', 'SKILL.md')
const SCRIPTS = ['create-phase-issues.sh', 'merge-root-body.sh', 'create-root-body.sh', 'human-blockers.sh', 'list-decision-issues.sh']

// SKILL_NAME を持つフェンス（5 本）をスクリプト名で引く
function fenceFor(script) {
  const md = readSkillDoc(SKILL_MD)
  const all = [...md.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.includes("SKILL_NAME='create-issue-tree'"))
  assert.equal(all.length, 5, `SKILL_DIR 基準のフェンスは 5 本（実際: ${all.length}）`)
  const hit = all.filter((b) => b.includes(`/scripts/${script}"`))
  assert.equal(hit.length, 1, `${script} のフェンスは 1 本`)
  return hit[0]
}

const STUB = '#!/usr/bin/env bash\necho "ARGS $*"\nexit 0\n'
const STATE_HEADER = JSON.stringify({ repo: 'github.com/o/r', root: 100, phase: 1 })

// スクリプトごとの他のプレースホルダの値（形式検証を通る値）。state は Step 7 が読む状態ファイル
function fillOthers(src, script, work) {
  const vals = {
    ROOT_NUMBER: '100', PHASE: '1', SPEC_FILE: '/tmp/x.spec.json', STATE_FILE: '/tmp/x.state.jsonl',
    PHASE_NUMBER_ARG: '', GRANULARITY: '2h', PHASE_NUMBER: '101', PAGE_OFFSET: '0', REPO: 'github.com/o/r',
  }
  if (script !== 'create-phase-issues.sh') {
    writeFileSync(join(work, 'state.jsonl'), `${STATE_HEADER}\n`)
    vals.STATE_FILE = 'state.jsonl'
  }
  return src.replace(/^([A-Z_]+)='<[^'\n]*>'$/gm, (line, name) => {
    if (name === 'SKILL_DIR') return line
    assert.ok(name in vals, `${script}: 想定外のプレースホルダ ${name}`)
    return `${name}='${vals[name]}'`
  })
}

// 実物の gh と既存認証に届かないよう、HOME・GH_CONFIG_DIR を一時ディレクトリにし、呼び出しを記録する偽 gh を PATH の先頭に置く。
// フェンスはスクリプト（スタブ）を起動するだけなので、gh は 1 回も呼ばれないはず（呼ばれたら記録が残る）。
const GH_LOG = 'gh-calls.log'
function isolatedEnv(work, extraEnv) {
  const iso = join(work, '..', 'iso')
  const bin = join(iso, 'bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(iso, 'home'), { recursive: true })
  mkdirSync(join(iso, 'ghconf'), { recursive: true })
  const log = join(iso, GH_LOG)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> '${log}'\nexit 1\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  return {
    log,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: join(iso, 'home'), GH_CONFIG_DIR: join(iso, 'ghconf'), WRITE_INTERVAL_SEC: '0', ...extraEnv },
  }
}

function run(script, skillDirValue, work, extraEnv = {}) {
  const src = fillOthers(fenceFor(script), script, work)
  const filled = skillDirValue === null ? src : fillSkillDir(src, skillDirValue)
  const { log, env } = isolatedEnv(work, extraEnv)
  // stdin がソケットだと bash は BASH_ENV を読まない（リモートシェルとみなす）ので、BASH_ENV を渡す検査では stdin を閉じる
  const stdio = extraEnv.BASH_ENV ? ['ignore', 'pipe', 'pipe'] : undefined
  const r = spawnSync('bash', ['-c', filled], { cwd: work, encoding: 'utf8', env, stdio })
  assert.ok(!existsSync(log), `フェンスから gh が呼ばれた: ${existsSync(log) ? readFileSync(log, 'utf8') : ''}`)
  return r
}

function sandbox(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cit-skilldir-'))
  try {
    const work = join(dir, 'work')
    mkdirSync(work)
    return fn(dir, work)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// 最初の書き込みが Step 5 になる経路（--root で milestone 設定済み）と jq 前提が、SKILL.md の事前検証に明記されていること
test('(e) 事前検証: Step 5 起動が最初の書き込みになる経路と jq の確認を明記する', () => {
  const md = readSkillDoc(SKILL_MD)
  assert.match(md, /Step 5 の起動（Phase 親・子 issue の作成）が最初の書き込みになる/)
  assert.match(md, /`bash -c 'type -P jq'` が成功すること/)
  assert.doesNotMatch(md, /`type -P jq` で/)
  assert.doesNotMatch(md, /command -v jq/)
  assert.match(md, /- `jq` がインストールされていること/)
  // Issue #1001: human-blockers.sh が utf8bytelength（jq 1.6 以上）を使うため最小版を明記する
  assert.match(md, /- `jq` がインストールされていること（1\.6 以上。/)
})

for (const script of SCRIPTS) {
  test(`(a)${script}: フェンスの先頭は規約の正規形と逐語で一致し、検証行を 1 行崩すと一致しない`, () => {
    const f = fenceFor(script)
    const canon = canonicalBlock(script)
    assert.ok(f.includes(canon), '正規形のブロックが逐語で含まれていない')
    // 探索の残りが無い（作業ディレクトリ相対のスクリプトパスを実行・source しない）
    assert.doesNotMatch(f, /for CANDIDATE|\.agents\/skills\/create-issue-tree|\.claude\/skills\/create-issue-tree|"skills\/create-issue-tree/)
    // 空振り対策: 検証の 1 行を崩した写しは一致しない
    assert.ok(!f.replace('*/../*|', '').includes(canon))
  })

  test(`(b) ${script}: 作業ディレクトリの 3 レイアウトに同名の囮があっても実行せず、SKILL_DIR 側だけを実行する`, () => {
    sandbox((dir, work) => {
      const marks = plantDecoys(work, script)
      const trusted = makeSkillDir(join(dir, 'trusted'), { [script]: STUB })
      const r = run(script, trusted, work)
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^ARGS /m)
      assert.ok(!r.stdout.includes('decoy'))
      for (const m of marks) assert.ok(!existsSync(m), `囮を実行した: ${m}`)
    })
  })

  test(`(c) ${script}: ユーザー領域（$HOME/.agents/skills/create-issue-tree）の配置でも見つけて実行する`, () => {
    sandbox((dir, work) => {
      const home = join(dir, 'home')
      const skillDir = makeSkillDir(join(home, '.agents', 'skills'), { [script]: STUB })
      const r = run(script, skillDir, work, { HOME: home })
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^ARGS /m)
    })
  })

  test(`(c2) ${script}: 空白を含むパスと symlink のスキルディレクトリでも実行する`, () => {
    sandbox((dir, work) => {
      const spaced = makeSkillDir(join(dir, 'with space'), { [script]: STUB })
      assert.equal(run(script, spaced, work).status, 0)
      const real = makeSkillDir(join(dir, '.agents', 'skills'), { [script]: STUB })
      mkdirSync(join(dir, '.claude', 'skills'), { recursive: true })
      const link = join(dir, '.claude', 'skills', 'create-issue-tree')
      symlinkSync(real, link)
      const r = run(script, link, work)
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^ARGS /m)
    })
  })

  test(`(d) ${script}: SKILL_DIR を確かめられなければ、囮があっても起動せず exit 1 で止まる`, () => {
    sandbox((dir, work) => {
      const marks = plantDecoys(work, script)
      const good = makeSkillDir(join(dir, 'trusted'), { [script]: STUB })
      const noScript = makeSkillDir(join(dir, 'noscript'), {})
      const noSkillMd = makeSkillDir(join(dir, 'nomd'), { [script]: STUB }, { skillMd: false })
      const other = join(dir, 'other-skill')
      mkdirSync(join(other, 'scripts'), { recursive: true })
      writeFileSync(join(other, 'SKILL.md'), 'x')
      writeFileSync(join(other, 'scripts', script), STUB)
      // 形式チェックだけが拒否理由になるよう、成分や文字を含むうえで他の条件（名前・SKILL.md・スクリプト）を満たす実在の配置を用意する
      const dotdot = `${dirname(good)}/../${basename(dirname(good))}/create-issue-tree`
      const nlBase = join(dir, 'nl\nx')
      const nl = makeSkillDir(nlBase, { [script]: STUB })
      const angle = makeSkillDir(join(dir, '<x>'), { [script]: STUB })
      for (const p of [dotdot, nl, angle]) assert.ok(existsSync(join(p, 'SKILL.md')) && existsSync(join(p, 'scripts', script)), `実在の配置でない: ${p}`)
      const formatCases = new Set(['.. の成分（実在の配置）', '改行（実在の配置）', '山括弧（実在の配置）'])
      const cases = [
        ['未置換', null],
        ['相対パス', 'create-issue-tree'],
        ['./ 始まり', './create-issue-tree'],
        ['cwd 相対の囮', 'skills/create-issue-tree'],
        ['.. の成分（実在の配置）', dotdot],
        ['. の成分', `${dir}/./trusted/create-issue-tree`],
        ['末尾が ..', `${good}/..`],
        ['改行（実在の配置）', nl],
        ['末尾の // （ディレクトリ名が空）', `${good}//`],
        ['ディレクトリ名の不一致', other],
        ['SKILL.md が無い', noSkillMd],
        ['スクリプトが無い', noScript],
        ['山括弧（実在の配置）', angle],
      ]
      for (const [name, value] of cases) {
        const r = run(script, value, work)
        assert.equal(r.status, 1, `${name}: ${r.stderr}`)
        if (formatCases.has(name)) assert.match(r.stderr, /未置換・改行・\.\. \/ \. の成分/, `${name}: 形式チェックで拒否されていない: ${r.stderr}`)
        assert.doesNotMatch(r.stdout, /ARGS/, `${name}: スクリプトを起動した`)
      }
      for (const m of marks) assert.ok(!existsSync(m), `囮を実行した: ${m}`)
      // 対照: 正しい SKILL_DIR なら通る（上の拒否が他の理由で空振りしていない）
      assert.equal(run(script, good, work).status, 0)
    })
  })
}

// Step 7 の依存ファイル（tree-lib.sh・declared-deps-filter.jq）は SKILL_DIR/scripts/ 直下のものだけを読む。
// SKILL.md の事前検証もこの 7 ファイルの固定の一覧にそろえてあること（無ければ起票前に止める）を、実スクリプトの挙動と文面で確かめる。
const REAL_SCRIPTS = join(dirname(SKILL_MD), 'scripts')
const PREFLIGHT_FILES = ['create-phase-issues.sh', 'create-root-body.sh', 'merge-root-body.sh', 'human-blockers.sh', 'list-decision-issues.sh', 'tree-lib.sh', 'declared-deps-filter.jq']
function layout(dir, files) {
  const skill = makeSkillDir(join(dir, 'skill'), {})
  for (const f of files) copyFileSync(join(REAL_SCRIPTS, f), join(skill, 'scripts', f))
  return skill
}
function runReal(skill, work) {
  const { log, env } = isolatedEnv(work, {})
  const r = spawnSync('bash', [join(skill, 'scripts', 'human-blockers.sh'), '--root', '1', '--repo', 'github.com/o/r'], { cwd: work, encoding: 'utf8', env })
  return { r, ghCalled: existsSync(log) }
}

test('(f) 依存ファイルが SKILL_DIR/scripts に揃っている: 前提不備（exit 2）にならず gh の読み取りへ進む', () => {
  sandbox((dir, work) => {
    const skill = layout(dir, ['human-blockers.sh', 'tree-lib.sh', 'declared-deps-filter.jq'])
    const { r, ghCalled } = runReal(skill, work)
    assert.notEqual(r.status, 2, r.stderr)
    assert.ok(ghCalled)
  })
})

for (const missing of ['tree-lib.sh', 'declared-deps-filter.jq']) {
  test(`(g) ${missing} が SKILL_DIR/scripts に無い: 前提不備（exit 2）で止まり gh を呼ばない`, () => {
    sandbox((dir, work) => {
      const skill = layout(dir, ['human-blockers.sh', 'tree-lib.sh', 'declared-deps-filter.jq'].filter((f) => f !== missing))
      const { r, ghCalled } = runReal(skill, work)
      assert.equal(r.status, 2, r.stderr)
      assert.ok(!ghCalled)
    })
  })
}

test('(h) SKILL.md の事前検証は SKILL_DIR/scripts の 7 ファイルを -f・-r・-L で確かめ、ファイル単位の symlink は書き込み前に止めると明記する', () => {
  const md = readSkillDoc(SKILL_MD)
  const line = md.split('\n').find((l) => l.startsWith('- 最初の書き込み（どの Step が最初になる経路でも'))
  assert.ok(line, '事前検証の行が見つからない')
  for (const f of PREFLIGHT_FILES) {
    assert.ok(line.includes(`\`${f}\``), `事前検証に ${f} が無い`)
    assert.ok(existsSync(join(REAL_SCRIPTS, f)), `同梱ファイルが実在しない: ${f}`)
  }
  assert.match(line, /`-f` 判定で通常ファイル/)
  assert.match(line, /`-r` で読み取れる/)
  assert.match(line, /`-L` で symlink でないこと/)
  assert.match(line, /ファイル単位・`scripts\/` 自体の symlink は書き込み前に止める/)
  assert.match(line, /`SKILL_DIR` 自体には `-L` を当てず/)
  assert.doesNotMatch(line, /readlink/)
})

// 各フェンスは起動直前に、scripts/ と実行・読み込む同梱ファイルの symlink を拒否する（ファイル単位の symlink は gh を呼ぶ前に exit 1）。
// SKILL_DIR 自体の symlink は (c2) で通ることを確かめている。
const FENCE_BUNDLE = {
  'create-phase-issues.sh': ['tree-lib.sh'],
  'merge-root-body.sh': ['tree-lib.sh'],
  'create-root-body.sh': ['tree-lib.sh'],
  'human-blockers.sh': ['tree-lib.sh', 'declared-deps-filter.jq'],
  'list-decision-issues.sh': ['tree-lib.sh'],
}

for (const script of SCRIPTS) {
  test(`(i) ${script}: SKILL.md のフェンスに同梱ファイルの -L 検査がある`, () => {
    const f = fenceFor(script)
    const at = f.indexOf('${SKILL_DIR}/scripts" "${SCRIPT}"')
    assert.ok(at > f.indexOf(`scripts/${script}"`), '-L 検査が SCRIPT の判定の後に無い')
    assert.match(f, /if \[\[ -L "\$\{p\}" \]\]/)
    for (const b of FENCE_BUNDLE[script]) assert.ok(f.includes(`"\${SKILL_DIR}/scripts/${b}"`), `${b} を検査していない`)
    assert.doesNotMatch(f, /-L "\$\{SKILL_DIR\}"/)
  })
}

for (const script of ['create-phase-issues.sh', 'human-blockers.sh']) {
  const targets = ['scripts', script, ...FENCE_BUNDLE[script]]
  for (const target of targets) {
    test(`(j) ${script}: ${target} が symlink なら gh を呼ばず exit 1 で止まり、スクリプトを起動しない`, () => {
      sandbox((dir, work) => {
        const files = { [script]: STUB }
        for (const b of FENCE_BUNDLE[script]) files[b] = 'x\n'
        const skill = makeSkillDir(join(dir, 'trusted'), files)
        assert.equal(run(script, skill, work).status, 0, '対照: symlink が無ければ通る')
        const entity = join(dir, 'entity')
        if (target === 'scripts') {
          renameSync(join(skill, 'scripts'), entity)
        } else {
          renameSync(join(skill, 'scripts', target), entity)
        }
        symlinkSync(entity, target === 'scripts' ? join(skill, 'scripts') : join(skill, 'scripts', target))
        const r = run(script, skill, work)
        assert.equal(r.status, 1, r.stderr)
        assert.match(r.stderr, /symlink/)
        assert.doesNotMatch(r.stdout, /ARGS/)
      })
    })
  }
}

// 5 本のフェンスはどれも同梱スクリプトを BASH_ENV なしの bash で起動する（#997）。BASH_ENV は非対話の bash が起動時に読み込み、
// 書き込み系のスクリプト（起票・本文の書き換え）より先に任意のシェルコードが同じ認証で動き得るため、読み取り系・書き込み系ともに外す。
for (const script of SCRIPTS) {
  test(`(f1) ${script}: 起動行は env -u BASH_ENV bash "\${SCRIPT}" で、bash 直起動の行を持たない`, () => {
    const lines = fenceFor(script).split('\n').filter((l) => !/^\s*#/.test(l))
    assert.equal(lines.filter((l) => /^env -u BASH_ENV bash "\$\{SCRIPT\}"/.test(l)).length, 1)
    assert.equal(lines.filter((l) => /^\s*bash "\$\{SCRIPT\}"/.test(l)).length, 0)
  })

  test(`(f2) ${script}: フェンスの起動でスクリプトは BASH_ENV を読まない`, () => {
    sandbox((dir, work) => {
      const trusted = makeSkillDir(join(dir, 'trusted'), { [script]: STUB })
      const seen = join(dir, 'bash-env.log')
      const rc = join(dir, 'bash-env.sh')
      writeFileSync(rc, `printf '%s\\n' "$0" >> '${seen}'\n`)
      const r = run(script, trusted, work, { BASH_ENV: rc })
      assert.equal(r.status, 0, r.stderr)
      // 外側の bash -c は BASH_ENV を読むので、記録が 1 件以上あること（空振り防止）と、スクリプトの起動では読まれていないことを見る
      const loaded = readFileSync(seen, 'utf8').split('\n').filter(Boolean)
      assert.ok(loaded.length > 0, '外側のシェルが BASH_ENV を読んでいない（この件は BASH_ENV を確かめていない）')
      assert.ok(!loaded.some((l) => l.endsWith(`/${script}`)), `${script} の起動で BASH_ENV を読んだ: ${loaded.join(', ')}`)
    })
  })
}
