// context-budget.md の同梱雛形の検査。正本は skills/init-claude/assets/rules/context-budget.md で、
// update-claude は自己完結のためその写しを持つ。
// このファイルは 2 スキル（dev/init-claude・dev/update-claude）でバイト同一に保つ。
// - 正本の内容を sha256 と長さで固定する（意図しない書き換えを検出する）
// - update-claude の写しが正本と同一
// - SKILL.md と references から雛形の場所を参照している
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = dirname(fileURLToPath(import.meta.url));
const devDir = join(testsDir, '..', '..');
const skillsDir = join(testsDir, '..', '..', '..', 'skills');
const self = basename(dirname(testsDir));
const ASSET = join('assets', 'rules', 'context-budget.md');
const CANONICAL = join(skillsDir, 'init-claude', ASSET);
const TEST_FILE = join('tests', 'context-budget-asset.test.mjs');
const PAIRS = { 'init-claude': 'update-claude', 'update-claude': 'init-claude' };
const REFERENCE = { 'init-claude': 'references/rule-templates.md', 'update-claude': 'references/rules-update.md' };
// 正本 skills/init-claude/assets/rules/context-budget.md の値。正本を変えたら、この 2 つの定数も更新する。
const TEMPLATE_SHA256 = '713ca581b82da5e38922764a1950a94d23f9de95a679538a451cb9dbe52b1284';
const TEMPLATE_BYTES = 2945;

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

test('正本の context-budget.md が固定した sha256 と長さに一致する', () => {
  assert.ok(existsSync(CANONICAL), `init-claude/${ASSET}（正本）が無い`);
  assert.equal(readFileSync(CANONICAL).length, TEMPLATE_BYTES, 'バイト数が固定値と違う（正本を変えたなら定数も更新する）');
  assert.equal(sha(CANONICAL), TEMPLATE_SHA256, '内容が固定値と違う（正本を変えたなら定数も更新する）');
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

test('SKILL.md と references が同梱の雛形を参照している', () => {
  const skillMd = readFileSync(join(skillsDir, self, 'SKILL.md'), 'utf8');
  const ref = readFileSync(join(skillsDir, self, REFERENCE[self]), 'utf8');
  assert.match(skillMd, /`assets\/rules\/context-budget\.md`/);
  assert.ok(skillMd.includes(REFERENCE[self]), `SKILL.md に ${REFERENCE[self]} の索引が無い`);
  assert.match(ref, /`assets\/rules\/context-budget\.md`/);
  assert.match(ref, /cmp "\$\{SRC\}" "\$\{DST\}"/);
});
