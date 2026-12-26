// init / update の Codex・OpenCode 4 スキルで、導入対象のスキル一覧と `_/` の無視の診断がそろっていることを確かめる。
// 診断フェンスの実行は dev/update-claude/tests/gitignore-underscore.test.mjs が担い、ここは写しの一致を見る。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skillsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills');
const SKILLS = ['init-codex', 'update-codex', 'init-opencode', 'update-opencode'];
const EXPECTED = ['create-commit', 'create-pr', 'create-issue', 'implement-issue', 'implement-issue-tree',
  'implement-review', 'implement-review-pr', 'update-docs', 'comment-code', 'manage-worktrees', 'dev-principles',
  'decide-before-ask'];

const read = (...p) => readFileSync(join(skillsDir, ...p), 'utf8');
const docs = (skill) => ['SKILL.md', ...readdirSync(join(skillsDir, skill, 'references')).map((f) => `references/${f}`)]
  .map((f) => [f, read(skill, f)]);
const section = (text, heading) => {
  const i = text.indexOf(`## ${heading}\n`);
  assert.ok(i >= 0, `節 ${heading} が無い`);
  const rest = text.slice(i);
  const end = rest.indexOf('\n## ', 3);
  return (end < 0 ? rest : rest.slice(0, end)).trimEnd();
};

for (const skill of SKILLS) {
  test(`${skill}: スキル一覧がすべて ${EXPECTED.length} 件でそろう`, () => {
    let found = 0;
    for (const [f, text] of docs(skill)) {
      const lists = [
        ...[...text.matchAll(/for s in (create-commit[\s\S]*?); do/g)].map((m) => m[1]),
        ...[...text.matchAll(/^known_skills=" (.*) "$/gm)].map((m) => m[1]),
      ];
      for (const l of lists) {
        found += 1;
        assert.deepEqual(l.replace(/\\\n/g, ' ').trim().split(/\s+/), EXPECTED, `${skill}/${f}`);
      }
      for (const m of text.matchAll(/(?<![0-9])(9|11|12) ?(?:件|スキル)/g)) {
        assert.equal(Number(m[1]), EXPECTED.length, `${skill}/${f} に古い件数が残る`);
      }
    }
    assert.ok(found > 0, `${skill} に一覧が無い`);
  });

  test(`${skill}: AGENTS.md 雛形のスキル一覧が導入対象とそろう`, () => {
    const lines = read(skill, 'assets', 'agents-md-block.md').split('\n').filter((l) => l.startsWith('- 使えるスキルは '));
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].replace(/^.*配下: /, '').replace(/。$/, '').split(' / '), EXPECTED);
  });

  test(`${skill}: SKILL.md が 30,000 バイト・500 行以下で、診断の references を指す`, () => {
    const md = read(skill, 'SKILL.md');
    assert.ok(Buffer.byteLength(md) <= 30000);
    assert.ok(md.split('\n').length <= 500);
    assert.ok(md.includes('references/ignore-underscore.md'));
  });

  test(`${skill}: \`_/\` の診断が init-claude と同一で、追記フェンスは Codex だけが持つ`, () => {
    const canonical = read('init-claude', 'references', 'worktree-setup.md');
    const ref = read(skill, 'references', 'ignore-underscore.md');
    const diag = '`_/` の無視の診断';
    assert.equal(section(ref, diag), section(canonical, diag));
    if (skill.endsWith('-codex')) {
      assert.equal(section(ref, '`_/` の追記'), section(canonical, '`_/` の追記'));
    } else {
      assert.ok(!ref.includes('## `_/` の追記'));
    }
    for (const [f, text] of docs(skill)) {
      assert.ok(!text.includes('check-ignore -q _/worktrees/probe'), `${skill}/${f} に単一の探査が残る`);
    }
  });
}
