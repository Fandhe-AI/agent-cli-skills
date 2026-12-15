// SKILL.md から references/ へ移した安全弁のフェンスが、移動先に残っていて SKILL.md から辿れることを固定する回帰テスト。
//
// Step 1（引数検証・パス解決）と Step 2（Fandhe-AI 以外への push を拒む安全弁）のフェンスは references へ移した。
// 実行するフェンスが消える・構文が壊れる・SKILL.md の索引から外れると、安全弁が黙って抜けるため、
// (a) 索引のリンク先の実在、(b) 各フェンスの構文（bash -n）、(c) 安全弁の中核の文字列、(d) スクリプトの判定との一致を見る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = resolve(HERE, '../../../skills/contribute-skill');
const md = readFileSync(resolve(SKILL_DIR, 'SKILL.md'), 'utf8');
const ref = (name) => readFileSync(resolve(SKILL_DIR, 'references', name), 'utf8');
const bashFences = (text) => [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);

test('SKILL.md の索引が指す references が全て実在する', () => {
  const names = [...new Set([...md.matchAll(/`references\/([A-Za-z0-9._-]+\.md)`/g)].map((m) => m[1]))];
  assert.ok(names.length >= 4, `索引の項目が少ない: ${names.length}`);
  for (const n of names) assert.ok(existsSync(resolve(SKILL_DIR, 'references', n)), `${n} が無い`);
});

test('Step 1・Step 2 は移動先のフェンスを名指しする', () => {
  const s1 = md.slice(md.indexOf('### Step 1'), md.indexOf('### Step 2'));
  const s2 = md.slice(md.indexOf('### Step 2'), md.indexOf('### Step 3'));
  assert.ok(s1.includes('references/skill-resolution.md'));
  assert.ok(s2.includes('references/upstream-validation.md'));
});

test('移動した全フェンスが bash の構文として読める', () => {
  for (const f of ['skill-resolution.md', 'upstream-validation.md', 'copy-internals.md']) {
    const fences = bashFences(ref(f));
    assert.ok(fences.length >= 1, `${f} にフェンスが無い`);
    for (const code of fences) {
      const r = spawnSync('bash', ['-n'], { input: code, encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    }
  }
});

test('Step 2 の安全弁（Fandhe-AI 完全一致・.git 正規化後の検証・sourceType）が移動先にあり、スクリプトと同じ判定', () => {
  const v = ref('upstream-validation.md');
  const sh = readFileSync(resolve(SKILL_DIR, 'scripts/skills-contribute.sh'), 'utf8');
  const re = '^Fandhe-AI/[A-Za-z0-9._-]+$';
  assert.ok(v.includes(`=~ ${re} ]]`), 'フェンスに repo の完全一致が無い');
  assert.ok(sh.includes(`=~ ${re} ]]`), 'スクリプトに repo の完全一致が無い');
  assert.ok(v.indexOf('REPO_SLUG="${REPO_SLUG%.git}"') < v.indexOf(`=~ ${re}`), '.git の正規化が検証より後ろにある');
  assert.ok(/\.\|\.\.\)/.test(v), '. / .. の拒否が無い');
  assert.ok(v.includes('"${SOURCE_TYPE}" != "github"'), 'sourceType の検査が無い');
  assert.ok(v.includes('skills-lock.json を解析できません'), 'lock 解析失敗の中止が無い');
});

test('Step 1 の経路判定（symlink 境界・3 パスの許可リスト・複数配置の中止）が移動先にある', () => {
  const v = ref('skill-resolution.md');
  assert.ok(v.includes('assert_no_symlink_components()'));
  assert.ok(v.includes('"skills/${SKILL_NAME}"|".agents/skills/${SKILL_NAME}"|".claude/skills/${SKILL_NAME}"'));
  assert.ok(v.includes('have_skills + have_agents + have_claude > 1'));
  assert.ok(v.includes('LOCAL_SKILL_DIR'));
});
