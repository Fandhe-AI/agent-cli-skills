// worktree.md の同梱雛形と、worktree 関連の記述の検査。正本は skills/init-claude/assets/rules/worktree.md で、
// update-claude は自己完結のためその写しを持つ。
// このファイルは 2 スキル（dev/init-claude・dev/update-claude）でバイト同一に保つ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = dirname(fileURLToPath(import.meta.url));
const devDir = join(testsDir, '..', '..');
const skillsDir = join(devDir, '..', 'skills');
const self = basename(dirname(testsDir));
const ASSET = join('assets', 'rules', 'worktree.md');
const CANONICAL = join(skillsDir, 'init-claude', ASSET);
const TEST_FILE = join('tests', 'worktree-template.test.mjs');
const PAIRS = { 'init-claude': 'update-claude', 'update-claude': 'init-claude' };
const REF = { 'init-claude': 'references/worktree-setup.md', 'update-claude': 'references/worktree-update.md' };

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const read = (...p) => readFileSync(join(skillsDir, ...p), 'utf8');
const section = (text, heading) => {
  const m = text.match(new RegExp(`^## ${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm'));
  assert.ok(m, `節 ${heading} が無い`);
  return m[0];
};
const LIST_LINE = { 'init-claude': /^- `decide-before-ask` — /m, 'update-claude': /^- `decide-before-ask`（/m };
const ASK_INDEX = /^- 確認の前:.*`decide-before-ask`.*$/gm;
const jsonFences = (text) => [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);

test('正本の worktree.md が frontmatter の paths と本文の要点を持つ', () => {
  assert.ok(existsSync(CANONICAL), `init-claude/${ASSET}（正本）が無い`);
  const t = readFileSync(CANONICAL, 'utf8');
  const fm = t.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(fm, 'frontmatter が無い');
  assert.match(fm[1], /^paths:/m);
  for (const g of ['_/worktrees/**', '.claude/worktrees/**', '.worktreeinclude']) {
    assert.ok(fm[1].includes(`"${g}"`), `paths に ${g} が無い`);
  }
  for (const w of ['manage-worktrees', '_/worktrees/', 'audit', 'safe', 'wip', 'open-pr', 'review', '--force', 'rm -rf', 'dry-run']) {
    assert.ok(t.includes(w), `本文に ${w} が無い`);
  }
  assert.ok(!/#\d{3,}/.test(t), '雛形に Issue 番号を書かない');
  assert.ok(t.length < 3000, '常時ロードに準ずるため 3000 字未満に保つ');
});

test('update-claude の写しが正本と同一', () => {
  const copy = join(skillsDir, 'update-claude', ASSET);
  assert.ok(existsSync(copy), `update-claude/${ASSET} が無い`);
  assert.equal(sha(copy), sha(CANONICAL), 'update-claude の写しが正本 init-claude とずれている');
});

test(`${TEST_FILE} が対のスキルとバイト同一`, () => {
  const b = join(devDir, PAIRS[self], TEST_FILE);
  assert.ok(existsSync(b), `${PAIRS[self]}/${TEST_FILE} が無い`);
  assert.equal(sha(join(devDir, self, TEST_FILE)), sha(b));
});

test('WorktreeCreate / WorktreeRemove の hook を雛形に入れない', () => {
  const targets = [read('init-claude', 'SKILL.md'), read('update-claude', 'SKILL.md'), read('init-claude', REF['init-claude']), read('update-claude', REF['update-claude'])];
  for (const t of targets) {
    for (const f of jsonFences(t)) {
      assert.ok(!/WorktreeCreate|WorktreeRemove/.test(f), 'settings.json の雛形に Worktree 系 hook が入っている');
    }
  }
  assert.ok(!/WorktreeCreate|WorktreeRemove/.test(readFileSync(CANONICAL, 'utf8')));
});

test('SKILL.md が asset・references を参照し、導入一覧に manage-worktrees・dev-principles・decide-before-ask がある', () => {
  const skillMd = read(self, 'SKILL.md');
  assert.match(skillMd, /`assets\/rules\/worktree\.md`/);
  assert.ok(skillMd.includes(REF[self]), `SKILL.md に ${REF[self]} の索引が無い`);
  assert.match(skillMd, /`manage-worktrees`/);
  assert.match(skillMd, /`dev-principles`/);
  assert.match(skillMd, LIST_LINE[self], '導入一覧に decide-before-ask の行が無い');
  assert.ok(Buffer.byteLength(skillMd) <= 30000, 'SKILL.md が 30,000 バイトを超えている');
  assert.ok(skillMd.split('\n').length <= 500, 'SKILL.md が 500 行を超えている');
});

test('references が CLAUDE.md に入れる 3 行と `_/` の診断・追記フェンスを持ち、両スキルで同一', () => {
  const a = read('init-claude', REF['init-claude']);
  const b = read('update-claude', REF['update-claude']);
  for (const t of [a, b]) {
    assert.ok(t.includes('| `worktree.md` | worktree を作成・削除・棚卸しする前に必ず読む'));
    assert.ok(t.includes('- 開発原則: 設計・実装・レビュー・デバッグで判断に迷ったら、`dev-principles`'));
  }
  for (const h of ['`_/` の無視の診断', '`_/` の追記']) {
    assert.equal(section(a, h), section(b, h), `${h} が両スキルで違う`);
  }
});

test('確認の前の索引が両 references で同一の 1 行で、省かない確認を明記する', () => {
  const lines = Object.entries(REF).map(([skill, ref]) => {
    const found = read(skill, ref).match(ASK_INDEX) ?? [];
    assert.equal(found.length, 1, `${skill} の索引が 1 行でない`);
    return found[0];
  });
  assert.equal(lines[0], lines[1]);
  for (const w of ['計画承認', '安全上の確認', '手順や規約が定める確認は省かない']) {
    assert.ok(lines[0].includes(w), `索引に ${w} が無い`);
  }
});

test('update-claude の索引の検出条件が、索引と言い換えに当たり一覧の行に当たらない', () => {
  const ref = read('update-claude', REF['update-claude']);
  const m = ref.match(/`grep -n '([^'\n]*decide-before-ask[^'\n]*)' CLAUDE\.md`/);
  assert.ok(m, '診断表に decide-before-ask の grep が無い');
  const status = (input) => spawnSync('grep', ['-n', m[1]], { input }).status;
  for (const hit of [
    ref.match(ASK_INDEX)?.[0],
    '質問・確認の前に `decide-before-ask` の手順で判定する。',
  ]) {
    assert.equal(status(`${hit}\n`), 0, `当たらない: ${hit}`);
  }
  for (const miss of [
    'create-pr, decide-before-ask, dev-principles',
    '- 開発原則: 判断に迷ったら、`dev-principles` の索引から選ぶ',
  ]) {
    assert.equal(status(`${miss}\n`), 1, `当たる: ${miss}`);
  }
});

test('計画承認の既存ゲートが SKILL.md の雛形に残る', () => {
  for (const skill of Object.keys(PAIRS)) {
    assert.ok(read(skill, 'SKILL.md').includes('implement-issue は計画承認後に実装'), `${skill} の SessionStart の雛形`);
  }
  assert.ok(read('init-claude', 'SKILL.md').includes('ユーザー承認フロー'), 'init の CLAUDE.md 骨子');
});
