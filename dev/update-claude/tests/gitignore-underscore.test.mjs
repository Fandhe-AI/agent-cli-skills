// references/worktree-update.md の `_/` の診断・追記フェンスを、使い捨ての git リポで実行して判定を確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skillDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-claude');
const ref = readFileSync(join(skillDir, 'references', 'worktree-update.md'), 'utf8');

const fenceOf = (heading) => {
  const i = ref.indexOf(`## ${heading}\n`);
  assert.ok(i >= 0, `節 ${heading} が無い`);
  const rest = ref.slice(i);
  const m = rest.match(/```bash\n([\s\S]*?)```/);
  assert.ok(m, `${heading} に bash フェンスが無い`);
  return m[1];
};
const diagFence = fenceOf('`_/` の無視の診断');
const appendFence = fenceOf('`_/` の追記');

const run = (fence, vars) =>
  spawnSync('bash', ['-c', fence], { encoding: 'utf8', env: { ...process.env, ...vars, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', HOME: tmpdir() } });

const tmpRepos = [];
const mkRepo = (init = true) => {
  const d = mkdtempSync(join(tmpdir(), 'gi-underscore-'));
  tmpRepos.push(d);
  if (init) execFileSync('git', ['init', '-q', d]);
  return d;
};
test.after(() => { for (const d of tmpRepos) rmSync(d, { recursive: true, force: true }); });

test('(1) .gitignore が無い → 提案する', () => {
  const r = run(diagFence, { TARGET: mkRepo() });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^propose:/);
});

test('(2) .gitignore に _/ がある → 不要', () => {
  const d = mkRepo();
  writeFileSync(join(d, '.gitignore'), 'node_modules\n_/\n');
  const r = run(diagFence, { TARGET: d });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok:/);
});

test('(3) info/exclude だけで無視 → .gitignore への追補を提案する', () => {
  const d = mkRepo();
  appendFileSync(join(d, '.git', 'info', 'exclude'), '_/\n');
  const r = run(diagFence, { TARGET: d });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^propose:/);
});

test('(4) _/worktrees/ だけの無視 → _/ 全体は無視されていないので提案する', () => {
  const d = mkRepo();
  writeFileSync(join(d, '.gitignore'), '_/worktrees/\n');
  const r = run(diagFence, { TARGET: d });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^propose:/);
});

test('(4d) _/.* だけの無視（単一ファイルの無視）は _/ 全体でないので提案する', () => {
  const d = mkRepo();
  writeFileSync(join(d, '.gitignore'), '_/.*\n');
  const r = run(diagFence, { TARGET: d });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^propose:/);
});

test('(4b) 引用符を含むパスも値として扱い、シェル構文にならない', () => {
  const d = join(mkRepo(), "a'b;touch pwned;'");
  mkdirSync(d);
  execFileSync('git', ['init', '-q', d]);
  const r = run(diagFence, { TARGET: d });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(join(d, 'pwned')));
  assert.match(r.stdout, /^propose:/);
});

test('(4c) 環境変数が無ければ止まる', () => {
  const r = spawnSync('bash', ['-c', diagFence], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.notEqual(r.status, 0);
});

test('(5) git リポでない → 非 0 で止まる', () => {
  const r = run(diagFence, { TARGET: mkRepo(false) });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /エラー/);
});

test('(5b) 相対パス・未置換は止まる', () => {
  assert.notEqual(run(diagFence, { TARGET: 'relative/path' }).status, 0);
  assert.notEqual(run(diagFence, { TARGET: '/abs/<x>' }).status, 0);
});

test('(6) 末尾に改行が無い .gitignore へ 1 行だけ足し、既存の行を保つ', () => {
  const d = mkRepo();
  writeFileSync(join(d, '.gitignore'), 'dist\nbuild');
  const r = run(appendFence, { TARGET: d, APPROVED: 'yes' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(d, '.gitignore'), 'utf8'), 'dist\nbuild\n_/\n');
  assert.match(run(diagFence, { TARGET: d }).stdout, /^ok:/);
});

test('(6b) .gitignore が無ければ新規に作る', () => {
  const d = mkRepo();
  const r = run(appendFence, { TARGET: d, APPROVED: 'yes' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(d, '.gitignore'), 'utf8'), '_/\n');
});

test('(7) .gitignore が symlink → 書かずに止まる', () => {
  const d = mkRepo();
  const other = join(d, 'other.txt');
  writeFileSync(other, 'keep\n');
  symlinkSync(other, join(d, '.gitignore'));
  const r = run(appendFence, { TARGET: d, APPROVED: 'yes' });
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(other, 'utf8'), 'keep\n');
  assert.ok(lstatSync(join(d, '.gitignore')).isSymbolicLink());
});

test('(7b) .gitignore がディレクトリ → 書かずに止まる', () => {
  const d = mkRepo();
  mkdirSync(join(d, '.gitignore'));
  assert.notEqual(run(appendFence, { TARGET: d, APPROVED: 'yes' }).status, 0);
});

test('(8) 承認変数が yes でない → 書かない', () => {
  const d = mkRepo();
  const no = run(appendFence, { TARGET: d, APPROVED: 'no' });
  assert.equal(no.status, 0, no.stderr);
  assert.ok(!existsSync(join(d, '.gitignore')));
  const bad = run(appendFence, { TARGET: d, APPROVED: 'maybe' });
  assert.notEqual(bad.status, 0);
  assert.ok(!existsSync(join(d, '.gitignore')));
});
