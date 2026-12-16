// update-claude の context-budget.md 旧雛形の判定と差し替え（references/rules-update.md の
// 「context-budget.md の追加と旧雛形の差し替え」節のコードブロック）を一時ディレクトリで実行する検査。
// - 過去に配った雛形（fixtures/context-budget-2945.md・2853.md）だけを旧雛形と判定し、承認後の差し替えで雛形と一致させる
// - 調整済み・symlink・最新・無しは差し替えない（差し替えのブロックは上書きせず止まる）
// - 文書に並べた過去の sha256 が fixture と一致し、現在の雛形を含まない
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = dirname(fileURLToPath(import.meta.url));
const skillDir = join(testsDir, '..', '..', '..', 'skills', 'update-claude');
const refPath = join(skillDir, 'references', 'rules-update.md');
const SRC = join(skillDir, 'assets', 'rules', 'context-budget.md');
const OLD = join(testsDir, 'fixtures', 'context-budget-2945.md');
const OLDS = [
  { path: OLD, bytes: 2945 },
  { path: join(testsDir, 'fixtures', 'context-budget-2853.md'), bytes: 2853 },
];
const HEADING = '## context-budget.md の追加と旧雛形の差し替え';

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

function section() {
  const md = readFileSync(refPath, 'utf8');
  const start = md.indexOf(`\n${HEADING}\n`);
  assert.ok(start >= 0, `${HEADING} 節が無い`);
  const rest = md.slice(start + 1);
  const next = rest.indexOf('\n## ', 1);
  return next < 0 ? rest : rest.slice(0, next);
}

// ラベル（行頭の文字列）の直後にある最初の bash ブロックを返す
function block(label) {
  const sec = section();
  const i = sec.indexOf(`\n${label}`);
  assert.ok(i >= 0, `「${label}」が無い`);
  const m = sec.slice(i).match(/\n```bash\n([\s\S]*?)\n```\n/);
  assert.ok(m, `「${label}」の後に bash ブロックが無い`);
  return m[1];
}

function fill(script, vars) {
  let out = script;
  for (const [k, v] of Object.entries(vars)) {
    const re = new RegExp(`^${k}='<[^'\\n]*>'$`, 'm');
    assert.match(out, re, `${k} のプレースホルダーが無い`);
    out = out.replace(re, `${k}='${v}'`);
  }
  assert.doesNotMatch(out, /^[A-Z_]+='<[^'\n]*>'$/m, '未置換のプレースホルダーが残る');
  return out;
}

const BASHES = ['bash', '/bin/bash'].filter((b, i) => i === 0 || existsSync(b));

function sandbox(kind) {
  const dir = mkdtempSync(join(tmpdir(), 'cb-replace-'));
  const target = join(dir, 'repo');
  const rules = join(target, '.claude', 'rules');
  mkdirSync(rules, { recursive: true });
  const f = join(rules, 'context-budget.md');
  if (kind === 'old') copyFileSync(OLD, f);
  if (kind === 'old2') copyFileSync(OLDS[1].path, f);
  if (kind === 'custom') writeFileSync(f, `${readFileSync(OLD, 'utf8')}\n## 超過の一覧\n\n- foo\n`);
  if (kind === 'latest') copyFileSync(SRC, f);
  if (kind === 'symlink') {
    copyFileSync(OLD, join(dir, 'real.md'));
    symlinkSync(join(dir, 'real.md'), f);
  }
  return { dir, target, f };
}

function run(bash, script) {
  const r = spawnSync(bash, ['-c', script], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test('文書の過去の sha256 が fixture と一致し、現在の雛形を含まない', () => {
  const sec = section();
  for (const o of OLDS) {
    assert.equal(readFileSync(o.path).length, o.bytes);
    assert.ok(sec.includes(`| \`${sha(o.path)}\` | ${o.bytes.toLocaleString('en-US')} |`), `過去の雛形の表に ${o.bytes} B 版の sha256 が無い`);
  }
  const lists = [...sec.matchAll(/^OLD_SHA256S='([0-9a-f ]+)'$/gm)].map((m) => m[1].split(' '));
  assert.equal(lists.length, 2, '診断と差し替えの両方に OLD_SHA256S が要る');
  assert.deepEqual(lists[0], lists[1], '診断と差し替えの OLD_SHA256S が一致しない');
  const table = [...sec.matchAll(/^\| `([0-9a-f]{64})` \| [0-9,]+ \|$/gm)].map((m) => m[1]);
  assert.deepEqual([...table].sort(), [...lists[0]].sort(), '過去の雛形の表と OLD_SHA256S が一致しない');
  for (const l of lists) {
    for (const o of OLDS) assert.ok(l.includes(sha(o.path)), `OLD_SHA256S に ${o.bytes} B 版の sha256 が無い`);
    assert.ok(!l.includes(sha(SRC)), 'OLD_SHA256S に現在の雛形が入っている');
  }
});

for (const bash of BASHES) {
  test(`診断の分類（${bash}）`, () => {
    const cases = { missing: /^無し: 追加を提案する$/m, old: /^旧雛形: 差し替えを提案する/m, old2: /^旧雛形: 差し替えを提案する/m, custom: /^あり（調整済み）: 上書きしない/m, latest: /^最新: /m, symlink: /^判定不能: 通常ファイルでない/m };
    for (const [kind, want] of Object.entries(cases)) {
      const s = sandbox(kind);
      try {
        const script = fill(block('診断（2-2）'), { SKILL_DIR: skillDir, TARGET: s.target });
        const r = run(bash, script);
        assert.match(r.out, want, `${kind}: ${r.out}`);
        if (kind.startsWith('old')) assert.match(r.out, /^\+\+\+ /m, '旧雛形のとき差分を出す');
      } finally {
        rmSync(s.dir, { recursive: true, force: true });
      }
    }
  });

  test(`診断は相対パス・未置換のプレースホルダーで止まる（${bash}）`, () => {
    for (const target of ['relative/repo', '/tmp/<対象>']) {
      const script = fill(block('診断（2-2）'), { SKILL_DIR: skillDir, TARGET: target });
      const r = run(bash, script);
      assert.equal(r.code, 1, r.out);
      assert.doesNotMatch(r.out, /追加を提案する/);
    }
  });

  for (const via of ['yes', 'no']) {
    test(`旧雛形だけを差し替える（VIA_TEMP=${via}・${bash}）`, () => {
      for (const kind of ['old', 'old2', 'custom', 'latest', 'symlink', 'missing']) {
        const s = sandbox(kind);
        try {
          const before = existsSync(s.f) ? readFileSync(s.f) : null;
          const script = fill(block('旧雛形の差し替え（4-2'), { SKILL_DIR: skillDir, TARGET: s.target, VIA_TEMP: via });
          const r = run(bash, script);
          if (kind.startsWith('old')) {
            assert.equal(r.code, 0, r.out);
            assert.equal(sha(s.f), sha(SRC), '差し替え後が雛形と一致しない');
            assert.ok(!existsSync(join(s.target, '_', 'dotclaude', 'rules', 'context-budget.md')), '一時の写しが残る');
          } else {
            assert.equal(r.code, 1, `${kind}: ${r.out}`);
            assert.match(r.out, /過去の雛形のままでない。上書きせず停止する/);
            if (before) assert.deepEqual(readFileSync(s.f), before, `${kind}: 内容が変わった`);
            else assert.ok(!existsSync(s.f), `${kind}: ファイルを作った`);
          }
        } finally {
          rmSync(s.dir, { recursive: true, force: true });
        }
      }
    });
  }
}
