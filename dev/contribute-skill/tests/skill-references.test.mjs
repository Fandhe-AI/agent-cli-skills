// SKILL.md の安全弁（Step 1・2 のフェンスと注意事項の禁止文）が本文に残り、references が実在することを固定する回帰テスト。
//
// Step 1（引数検証・パス解決）と Step 2（Fandhe-AI 以外への push を拒む安全弁）のフェンスは SKILL.md 本文に置く。
// references だけに置くと、読まなければ検査が実行されず安全弁が黙って抜けるため、
// (a) 索引のリンク先の実在、(b) 本文の各フェンスの構文（bash -n）、(c) 安全弁の中核の文字列、
// (d) スクリプトの判定との一致、(e) 注意事項の禁止文、(f) references 側のフェンスの構文を見る。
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
const section = (from, to) => md.slice(md.indexOf(from), md.indexOf(to));
const step1 = section('### Step 1', '### Step 2');
const step2 = section('### Step 2', '### Step 3');
const notes = section('## 注意事項', '## ユーザーへの確認と承認');

test('SKILL.md の索引が指す references が全て実在する', () => {
  const names = [...new Set([...md.matchAll(/`references\/([A-Za-z0-9._-]+\.md)`/g)].map((m) => m[1]))];
  assert.ok(names.length >= 4, `索引の項目が少ない: ${names.length}`);
  for (const n of names) assert.ok(existsSync(resolve(SKILL_DIR, 'references', n)), `${n} が無い`);
});

test('索引は copy-internals.md を Step 5 の実行前に必ず読む旨で案内する', () => {
  const row = md.split('\n').find((l) => l.includes('`references/copy-internals.md`'));
  assert.ok(row && row.includes('必ず読む'), row);
});

test('Step 1・Step 2 の本文に実行するフェンスがちょうど 1 本ずつある', () => {
  assert.equal(bashFences(step1).length, 1);
  assert.equal(bashFences(step2).length, 1);
  assert.ok(step1.includes('必ず実行する') && step1.includes('fail-closed'));
  assert.ok(step2.includes('必ず実行し') && step2.includes('fail-closed'));
});

test('本文の全フェンスと references の全フェンスが bash の構文として読める', () => {
  const targets = [['SKILL.md', md], ...['skill-resolution.md', 'upstream-validation.md', 'copy-internals.md'].map((f) => [f, ref(f)])];
  let n = 0;
  for (const [name, text] of targets) {
    for (const code of bashFences(text)) {
      const r = spawnSync('bash', ['-n'], { input: code, encoding: 'utf8' });
      assert.equal(r.status, 0, `${name}: ${r.stderr}`);
      n += 1;
    }
  }
  assert.ok(n >= 8, `フェンス数が少ない: ${n}`);
});

test('Step 2 の安全弁（Fandhe-AI 完全一致・.git 正規化後の検証・sourceType）が本文にあり、スクリプトと同じ判定', () => {
  const sh = readFileSync(resolve(SKILL_DIR, 'scripts/skills-contribute.sh'), 'utf8');
  const re = '^Fandhe-AI/[A-Za-z0-9._-]+$';
  assert.ok(step2.includes(`=~ ${re} ]]`), 'フェンスに repo の完全一致が無い');
  assert.ok(sh.includes(`=~ ${re} ]]`), 'スクリプトに repo の完全一致が無い');
  assert.ok(step2.indexOf('REPO_SLUG="${REPO_SLUG%.git}"') < step2.indexOf(`=~ ${re}`), '.git の正規化が検証より後ろにある');
  assert.ok(/\.\|\.\.\)/.test(step2), '. / .. の拒否が無い');
  assert.ok(step2.includes('"${SOURCE_TYPE}" != "github"'), 'sourceType の検査が無い');
  assert.ok(step2.includes('skills-lock.json を解析できません'), 'lock 解析失敗の中止が無い');
  assert.ok(step2.includes('未登録、または source がありません'), '未登録・source 欠落の中止が無い');
});

test('Step 1 の経路判定（symlink 境界・3 パスの許可リスト・複数配置の中止）が本文にある', () => {
  assert.ok(step1.includes('assert_no_symlink_components()'));
  assert.ok(step1.includes('"skills/${SKILL_NAME}"|".agents/skills/${SKILL_NAME}"|".claude/skills/${SKILL_NAME}"'));
  assert.ok(step1.includes('have_skills + have_agents + have_claude > 1'));
  assert.ok(step1.includes('LOCAL_SKILL_DIR の経路に symlink が含まれています'));
  assert.ok(step1.includes('=~ ^[a-z][a-z0-9-]+$'));
  assert.ok(step1.indexOf('=~ ^[a-z][a-z0-9-]+$') < step1.indexOf('assert_no_symlink_components()'), 'kebab-case 検証がパス解決より後ろにある');
});

test('references に安全弁のフェンスを二重に置かない（正本は本文）', () => {
  for (const f of ['skill-resolution.md', 'upstream-validation.md']) {
    const t = ref(f);
    assert.ok(!t.includes('assert_no_symlink_components()'), f);
    assert.ok(!t.includes('=~ ^Fandhe-AI/'), f);
  }
});

test('注意事項に禁止文（skillPath の dirname を使わない・rm -rf はスクリプト経由のみ）が残っている', () => {
  assert.ok(notes.includes('`skillPath` の dirname を `UPSTREAM_SKILL_PATH` に採用してはならない'));
  assert.ok(notes.includes('`rm -rf` 前に `UPSTREAM_SKILL_PATH` が `skills/<name>`・`.agents/skills/<name>`・`.claude/skills/<name>` のいずれかであることを case 文で検証し'));
  assert.ok(notes.includes('断片コマンドの個別打鍵で検証を省略しない'));
  assert.ok(notes.includes('前方一致ではなく'));
});
