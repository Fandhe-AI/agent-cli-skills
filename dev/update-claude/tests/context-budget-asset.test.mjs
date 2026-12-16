// context-budget.md の同梱雛形の検査。init-claude・update-claude は自己完結のため雛形を写しで持つ。
// このファイルは 2 スキル（dev/init-claude・dev/update-claude）でバイト同一に保つ。
// - 雛形は下流へ配った downstream-context-budget.md と同じバイト列（sha256 と長さで固定）
// - init と update の写しが同一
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
const TEST_FILE = join('tests', 'context-budget-asset.test.mjs');
const PAIRS = { 'init-claude': 'update-claude', 'update-claude': 'init-claude' };
const REFERENCE = { 'init-claude': 'references/rule-templates.md', 'update-claude': 'references/rules-update.md' };
// 下流へ配った雛形 downstream-context-budget.md の値。雛形を変えるときは下流と合わせて更新する。
const TEMPLATE_SHA256 = '713ca581b82da5e38922764a1950a94d23f9de95a679538a451cb9dbe52b1284';
const TEMPLATE_BYTES = 2945;

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

test('同梱の context-budget.md が下流の雛形と同じバイト列', () => {
  const p = join(skillsDir, self, ASSET);
  assert.ok(existsSync(p), `${self}/${ASSET} が無い`);
  assert.equal(readFileSync(p).length, TEMPLATE_BYTES, 'バイト数が雛形と違う');
  assert.equal(sha(p), TEMPLATE_SHA256, '内容が雛形と違う');
});

test('init-claude と update-claude の写しが同一', () => {
  const a = join(skillsDir, self, ASSET);
  const b = join(skillsDir, PAIRS[self], ASSET);
  assert.ok(existsSync(b), `${PAIRS[self]}/${ASSET} が無い`);
  assert.equal(sha(a), sha(b), `${self} と ${PAIRS[self]} の写しがずれている`);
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
