// verify-ai-review-wrapper.sh の回帰テスト。
// 取得した ai-review wrapper を配置前に検査する関門（allow-list・fail-closed）の契約を固定する:
// 合格は multi テンプレート（ai-review-multi.yml を呼ぶ形）の有効行と同形のみ、単一 provider 形式
// （ai-review.yml + with.provider）と with の provider・runner は不合格、1 項目ずつの変異は不合格、使い方の誤りは exit 2、
// 出力にファイル内容を含めない。YAML が文字列以外に解決する引用符なしの値（null・真偽値・数値・日付）は
// 文字列の位置ごとに拒否し、引用符で囲んだ値は文字列として許可する（Issue #710）。
// すべての検査を、実行できる bash（macOS の /bin/bash 3.2 と PATH の bash 5 等）で走らせ、結果が一致することを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../skills/setup-repo-guards/scripts/verify-ai-review-wrapper.sh');

// Fandhe-AI/actions の ai-review/templates/ai-review.multi.yml の有効行と同形。
// テンプレートでは with: がコメントアウトされているため、ここでは任意の with（コメント・skip-branch-prefixes・
// post-feedback-runner）を足した形を合格の基準にする（with を省いた形は accepted と上流 fixture で固定する）
const MULTI_USES = 'Fandhe-AI/actions/.github/workflows/ai-review-multi.yml@latest';
const SINGLE_USES = 'Fandhe-AI/actions/.github/workflows/ai-review.yml@latest';
const JOB = '  ai-review:\n';
const USES_LINE = `    uses: ${MULTI_USES}\n`;
const PERMS = '    permissions:\n      contents: read\n      pull-requests: write\n';
const WITH = '    with:\n';
const PFR = 'post-feedback-runner: ubuntu-latest';
const GOOD = `# コメント
name: AI PR review

on:
  pull_request:
    types: [opened, synchronize, reopened]
    branches: [main]

concurrency:
  group: ai-review-\${{ github.ref }}
  cancel-in-progress: true

permissions:
  contents: read

jobs:
  ai-review:
    uses: ${MULTI_USES}
    permissions:
      contents: read
      pull-requests: write
    with:
      # collaborators-only: false
      skip-branch-prefixes: chore/skills-update-,chore/submodule-update-
      ${PFR}
`;

// 切り替え前の単一 provider 形式（ai-review.single.yml 同形。ジョブ ID codex・with.provider）。multi を正とした後は不合格
const OLD_SINGLE = `name: AI PR review

on:
  pull_request:
    types: [opened, synchronize, reopened]
    branches: [main]

concurrency:
  group: ai-review-\${{ github.ref }}
  cancel-in-progress: true

permissions:
  contents: read

jobs:
  codex:
    uses: ${SINGLE_USES}
    permissions:
      contents: read
      pull-requests: write
    with:
      provider: codex
      skip-branch-prefixes: chore/skills-update-,chore/submodule-update-
      ${PFR}
`;

// 実行できる bash の一覧（実体パスで重複除去）。macOS では /bin/bash（3.2）と Homebrew の bash が両方あり得る。
// PATH の bash（既定 bash）も含める。どれも見つからなければ PATH の bash を 1 つだけ返す。
// このスキルは単独で vendoring されるため、他スキルのテストヘルパーは import せず複製する
function availableBashes() {
  const seen = new Set();
  const out = [];
  const onPath = spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
  for (const p of ['/bin/bash', '/usr/bin/bash', '/opt/homebrew/bin/bash', '/usr/local/bin/bash', onPath]) {
    if (!p || !existsSync(p)) continue;
    const real = realpathSync(p);
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(p);
  }
  if (out.length === 0) out.push('bash');
  return out;
}
const BASHES = availableBashes();

function runBash(bash, file, args) {
  const r = spawnSync(bash, [SCRIPT, ...(args ?? [file])], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

// 全 bash で実行し、終了コードと出力が一致することを確かめて返す（bash のバージョン差による判定のずれを検出する）
function verify(content, args, bashes = BASHES) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-wrapper-'));
  try {
    const f = join(dir, 'ai-review.yml');
    if (content !== undefined) writeFileSync(f, content);
    const results = bashes.map((b) => ({ bash: b, ...runBash(b, f, args) }));
    const [first, ...rest] = results;
    for (const r of rest) {
      assert.ok(r.code === first.code && r.out === first.out,
        `bash 間で結果が食い違う: ${first.bash} は exit ${first.code}、${r.bash} は exit ${r.code}\n--- ${first.bash}\n${first.out}\n--- ${r.bash}\n${r.out}`);
    }
    return { code: first.code, out: first.out };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('検査を走らせる bash の一覧（macOS では /bin/bash 3.2 と PATH の bash を含む）', (t) => {
  t.diagnostic(BASHES.map((b) => `${b}: ${spawnSync(b, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]}`).join(' / '));
  assert.ok(BASHES.length >= 1);
});

test('実テンプレート同形・コメント追加・空行追加は合格する', () => {
  assert.equal(verify(GOOD).code, 0);
  assert.equal(verify('# 追加コメント\n\n' + GOOD + '\n\n# 末尾\n').code, 0);
});

// with 配下に追加した 1 行を GOOD の with: の直後へ差し込む
const addWith = (s, line) => s.replace(WITH, `${WITH}      ${line}\n`);
const withLine = (line) => addWith(GOOD, line);
const replaceTypes = (v) => GOOD.replace('[opened, synchronize, reopened]', v);
const replaceBranches = (v) => GOOD.replace('[main]', v);

test('旧パスのカスタム prompt を保持する prompt-path 指定は合格する', () => {
  const s = withLine('prompt-path: .github/ai-review/prompt.md');
  assert.notEqual(s, GOOD);
  assert.equal(verify(s).code, 0);
});

test('安全値の collaborators-only・block-priorities は合格する', () => {
  const s = withLine('collaborators-only: true\n      block-priorities: P0,P1,P2');
  assert.equal(verify(s).code, 0);
  const q = withLine('block-priorities: "P0, P1"');
  assert.equal(verify(q).code, 0);
});

const accepted = {
  'with を省略（上流テンプレートと同じく with: をコメントアウト）': GOOD.replace(/    with:\n[\s\S]*$/, '    # with:\n    #   skip-branch-prefixes: x\n'),
  'with の子がコメントの後ろに 1 件だけ': GOOD.replace('      skip-branch-prefixes: chore/skills-update-,chore/submodule-update-\n', ''),
  'types の空白なし [opened,synchronize,reopened]': replaceTypes('[opened,synchronize,reopened]'),
  'types の括弧内外の余分な空白': replaceTypes('[ opened ,  synchronize , reopened ]'),
  'types に ready_for_review を追加': replaceTypes('[opened, synchronize, reopened, ready_for_review]'),
  'types の順序違い': replaceTypes('[reopened, opened, synchronize]'),
  'branches が複数': replaceBranches('[main, release/1.0]'),
  'branches の空白なし': replaceBranches('[main,develop]'),
  'post-feedback-runner が別のラベル': GOOD.replace(PFR, 'post-feedback-runner: gha-pool'),
  'prompt-path': withLine('prompt-path: .github/ai-review/prompts/review.md'),
  'gate-runner': withLine('gate-runner: gha-light-public'),
  'post-feedback-runner と gate-runner がともに gha-light-public': addWith(GOOD.replace(PFR, 'post-feedback-runner: gha-light-public'), 'gate-runner: gha-light-public'),
  'gate-runner が ubuntu-latest': withLine('gate-runner: ubuntu-latest'),
  'gate-runner が引用符付き': withLine('gate-runner: "gha-light-public"'),
  'allowed-bot-actors が引用符付き': withLine('allowed-bot-actors: "dependabot[bot],renovate[bot]"'),
  'allowed-bot-actors が空白付き': withLine('allowed-bot-actors: "dependabot[bot], renovate[bot]"'),
  'collaborators-only が引用符付き true': withLine('collaborators-only: "true"'),
  'collaborators-only は意図した真偽値 true': withLine('collaborators-only: true'),
  'block-priorities が引用符なしで空白なし': withLine('block-priorities: P0,P1'),
  'skip-branch-prefixes が引用符付きでカンマ後に空白': GOOD.replace('chore/skills-update-,chore/submodule-update-', '"chore/a-, chore/b-"'),
  'skip-branch-prefixes が 1 件': GOOD.replace('chore/skills-update-,chore/submodule-update-', 'chore/skills-update-'),
  'concurrency group が別の式': GOOD.replace('ai-review-${{ github.ref }}', 'ai-review-${{ github.workflow }}-${{ github.ref }}'),
  // --- 型付き scalar に見えるが文字列になる値（#710）。引用符で囲んだ値は文字列、予約語・数値の一部だけを含む語も文字列 ---
  'post-feedback-runner が引用符付き "yes"': GOOD.replace(PFR, 'post-feedback-runner: "yes"'),
  'post-feedback-runner が引用符付き \'null\'': GOOD.replace(PFR, "post-feedback-runner: 'null'"),
  'prompt-path が引用符付き "1.5"': withLine('prompt-path: "1.5"'),
  'skip-branch-prefixes が引用符付き "2024"': GOOD.replace('chore/skills-update-,chore/submodule-update-', '"2024"'),
  'skip-branch-prefixes が数字を含む列挙': GOOD.replace('chore/skills-update-,chore/submodule-update-', '2024,2025'),
  'concurrency group が引用符付き "1.5"': GOOD.replace('ai-review-${{ github.ref }}', '"1.5"'),
  'トップの name が引用符付き "null"': GOOD.replace('name: AI PR review', 'name: "null"'),
  'ジョブの name が引用符付き "123"': GOOD.replace('    uses:', '    name: "123"\n    uses:'),
  'ジョブの name が数字を含む語': GOOD.replace('    uses:', '    name: Review 2\n    uses:'),
  'トップの name が予約語で始まる語': GOOD.replace('name: AI PR review', 'name: Yes we review'),
  'branches が数字・予約語を含む語': replaceBranches('[1.0.0, v1, 2026-10-24-hotfix, nullable, on-call, yesterday, 0x1G, 1e3x]'),
};
test('accepted の各ケースは GOOD から実際に変わっている（置換の空振りで素通しにしない）', () => {
  const same = Object.entries(accepted).filter(([, c]) => c === GOOD).map(([n]) => n);
  assert.deepEqual(same, []);
});
for (const [name, content] of Object.entries(accepted)) {
  test(`合格: ${name}`, () => {
    const r = verify(content);
    assert.equal(r.code, 0, r.out);
  });
}

test('合格: リポジトリ自身の .github/workflows/ai-review.yml（全 bash）', (t) => {
  const f = resolve(dirname(SCRIPT), '../../../.github/workflows/ai-review.yml');
  if (!existsSync(f)) return t.skip('このリポジトリ外（vendoring 先）では存在しない');
  const r = verify(undefined, [f]);
  assert.equal(r.code, 0, r.out);
});

// Fandhe-AI/actions@0def1cd608f581526ff5b5171adb45c77d82a179 の ai-review/templates/ai-review.multi.yml をそのまま保存した fixture。
// 最小化した GOOD ではなく、上流の実物（コメント・コメントアウトした with を含む）が合格することを固定する
// （上流テンプレートが更新されたら、固定取得の SHA とともにこの fixture も差し替える）
test('合格: 上流テンプレート ai-review.multi.yml（Fandhe-AI/actions@0def1cd6 の実物・全 bash）', () => {
  const f = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/ai-review.multi@0def1cd6.yml');
  assert.ok(readFileSync(f, 'utf8').includes(`uses: ${MULTI_USES}`));
  const r = verify(undefined, [f]);
  assert.equal(r.code, 0, r.out);
});

const mutations = {
  'uses が @main': (s) => s.replace('@latest', '@main'),
  'uses が SHA': (s) => s.replace('@latest', '@0def1cd608f581526ff5b5171adb45c77d82a179'),
  'uses が別 org': (s) => s.replace('Fandhe-AI/actions', 'evil/actions'),
  'uses がローカル参照': (s) => s.replace(/uses: .*/, 'uses: ./.github/workflows/x.yml'),
  // --- 単一 provider 形式（ai-review.yml@latest + with.provider）は multi を正とした後は不合格 ---
  'uses が ai-review.yml（単一 provider 形式）': (s) => s.replace(MULTI_USES, SINGLE_USES),
  'uses が単一形式で with に provider（旧テンプレートの呼び出し）': (s) => addWith(s.replace(MULTI_USES, SINGLE_USES), 'provider: codex'),
  '旧テンプレート全体（ジョブ ID codex・ai-review.yml・provider: codex）': () => OLD_SINGLE,
  'with に provider: codex（multi のまま）': (s) => addWith(s, 'provider: codex'),
  'with に provider: antigravity': (s) => addWith(s, 'provider: antigravity'),
  'with に provider が引用符付き': (s) => addWith(s, 'provider: "codex"'),
  'with に runner: codex': (s) => addWith(s, 'runner: codex'),
  'with に runner: self-hosted': (s) => addWith(s, 'runner: self-hosted'),
  'with に model（multi に無い入力）': (s) => addWith(s, 'model: gpt-6-astra'),
  'with に api-base-url（multi に無い入力）': (s) => addWith(s, 'api-base-url: http://llm-node:8000/v1'),
  'with に reasoning-effort（multi に無い入力）': (s) => addWith(s, 'reasoning-effort: medium'),
  'with に reviewer-id（multi に無い入力）': (s) => addWith(s, 'reviewer-id: local-llm'),
  'with に reviewer-name（multi に無い入力）': (s) => addWith(s, 'reviewer-name: Local LLM'),
  'with に max-diff-bytes（multi に無い入力）': (s) => addWith(s, 'max-diff-bytes: 600000'),
  'with に schema-path（multi の入力だが許可リスト未登録）': (s) => addWith(s, 'schema-path: .github/ai-review/review-schema.json'),
  'with の gate-runner が空': (s) => addWith(s, 'gate-runner:'),
  'with の gate-runner が内部空白': (s) => addWith(s, 'gate-runner: gha-light public'),
  'with の gate-runner が式': (s) => addWith(s, 'gate-runner: ${{ vars.X }}'),
  'with の gate-runner がフロー配列': (s) => addWith(s, 'gate-runner: [gha-light-public]'),
  'with の gate-runner が JSON 配列': (s) => addWith(s, "gate-runner: '[\"self-hosted\",\"x\"]'"),
  'with の gate-runner の引用符が閉じていない': (s) => addWith(s, 'gate-runner: "gha-light-public'),
  'with の gate-runner が ": " を含む': (s) => addWith(s, 'gate-runner: gha: light'),
  'with の gate-runner が block scalar': (s) => addWith(s, 'gate-runner: |'),
  'with の gate-runner が null（型付き scalar）': (s) => addWith(s, 'gate-runner: null'),
  'with に gate-runner-label（許可キーに似た未登録キー）': (s) => addWith(s, 'gate-runner-label: gha-light-public'),
  'with に gate_runner（アンダースコア）': (s) => addWith(s, 'gate_runner: gha-light-public'),
  'with に runner-label': (s) => addWith(s, 'runner-label: gha-light-public'),
  'with の gate-runner の重複': (s) => addWith(addWith(s, 'gate-runner: gha-light-public'), 'gate-runner: ubuntu-latest'),
  'secrets の API_KEY（multi は secret を受け取らない）': (s) => s + '    secrets:\n      API_KEY: ${{ secrets.OPENAI_API_KEY }}\n',
  'ジョブ ID が codex': (s) => s.replace(JOB, '  codex:\n'),
  'ジョブ ID が予約語で始まる語（nullable）': (s) => s.replace(JOB, '  nullable:\n'),
  'ジョブ ID が ai-review-gate': (s) => s.replace(JOB, '  ai-review-gate:\n'),
  // --- with は任意だが、書くなら子キーが要る（子なしの with は YAML で null） ---
  'with が空（子キーなし・ファイル末尾）': (s) => s.replace(/    with:\n[\s\S]*$/, WITH),
  'with の子がコメントだけ': (s) => s.replace(/    with:\n[\s\S]*$/, `${WITH}      # skip-branch-prefixes: x\n`),
  'with が空のまま permissions が続く': (s) => s.replace(/    with:\n[\s\S]*$/, '').replace(PERMS, WITH + PERMS),
  'uses を with 配下へ移動': (s) => addWith(s.replace(USES_LINE, ''), `uses: ${MULTI_USES}`),
  'with キーがジョブ直下': (s) => s.replace(`      ${PFR}\n`, '').replace(WITH, `    ${PFR}\n${WITH}`),
  'permissions がジョブ直下より深い': (s) => s.replace(PERMS, '    with:\n      permissions:\n        contents: read\n        pull-requests: write\n'),
  'on ブロック削除': (s) => s.replace(/on:\n  pull_request:\n    types: .*\n    branches: .*\n\n/, ''),
  'on はあるが pull_request なし': (s) => s.replace(/  pull_request:\n    types: .*\n    branches: .*\n/, ''),
  'uses が 2 件': (s) => s + '  second:\n' + USES_LINE,
  'pull_request_target': (s) => s.replace('pull_request:', 'pull_request_target:'),
  'on 配下に pull_request_review': (s) => s.replace('on:\n', 'on:\n  pull_request_review:\n'),
  'on 配下に delete': (s) => s.replace('on:\n', 'on:\n  delete:\n'),
  'トップレベル permissions 欠落': (s) => s.replace('permissions:\n  contents: read\n\njobs:', 'jobs:'),
  'ジョブ側 permissions 欠落': (s) => s.replace(PERMS, ''),
  'ジョブ側 pull-requests: write 欠落': (s) => s.replace('      pull-requests: write\n', ''),
  'concurrency 配下の任意キー': (s) => s.replace('  cancel-in-progress: true\n', '  cancel-in-progress: true\n  extra: x\n'),
  'workflow_run 追加': (s) => s.replace('on:\n', 'on:\n  workflow_run:\n'),
  'run 追加': (s) => s + '    run: echo hi\n',
  'steps 追加': (s) => s + '    steps:\n',
  'env 追加': (s) => s + '    env:\n',
  'secrets: inherit': (s) => s + '    secrets: inherit\n',
  'contents: write': (s) => s.replace('permissions:\n  contents: read', 'permissions:\n  contents: write'),
  'ジョブ側 id-token: write': (s) => s.replace('      pull-requests: write\n', '      pull-requests: write\n      id-token: write\n'),
  'permissions: write-all': (s) => s.replace('permissions:\n  contents: read', 'permissions: write-all'),
  '未知キー': (s) => s + '      unknown-key: x\n',
  'block scalar': (s) => s.replace(PFR, 'post-feedback-runner: |'),
  'CR を含む': (s) => s.replace(PFR, `${PFR}\r`),
  'jobs: の再出現': (s) => s + '\njobs:\n',
  'トップレベル on の重複': (s) => s + '\non:\n  pull_request:\n',
  'トップレベル name の重複': (s) => s + '\nname: x\n',
  'トップレベル permissions の重複': (s) => s + '\npermissions:\n  contents: read\n',
  'ジョブ ID の重複': (s) => s + JOB,
  'ジョブ直下 with の重複': (s) => s + '    with:\n      prompt-path: x\n',
  'with キーの重複': (s) => s + '      post-feedback-runner: gha-pool\n',
  'ジョブ側 permissions の重複': (s) => s + PERMS,
  'permissions 内キーの重複': (s) => s.replace('      pull-requests: write\n', '      pull-requests: write\n      pull-requests: write\n'),
  'concurrency の重複': (s) => s + '\nconcurrency:\n  group: x\n',
  // --- Issue #710: concurrency は任意だが、あるなら group が必須（PR #707 thread PRRT_kwDORuXFg86vr1N1） ---
  'concurrency の group 欠落（cancel-in-progress のみ）': (s) => s.replace('  group: ai-review-${{ github.ref }}\n', ''),
  'concurrency が空（子なし）': (s) => s.replace('  group: ai-review-${{ github.ref }}\n  cancel-in-progress: true\n', ''),
  'concurrency の group の値が空': (s) => s.replace('group: ai-review-${{ github.ref }}', 'group:'),
  // --- Issue #710: branches の要素が YAML で文字列以外になる値（PR #707 thread PRRT_kwDORuXFg86vr1N_） ---
  'branches が [null]': (s) => s.replace('[main]', '[null]'),
  'branches が [true]': (s) => s.replace('[main]', '[true]'),
  'branches の 2 要素目が [main, null]': (s) => s.replace('[main]', '[main, null]'),
  'branches の要素が引用符付き（["1.0"]。引用符つき要素は未対応で拒否のまま）': (s) => s.replace('[main]', '["1.0"]'),
  'ジョブ ID が null:': (s) => s.replace(JOB, '  null:\n'),
  'ジョブ ID が true:': (s) => s.replace(JOB, '  true:\n'),
  'ジョブ ID が yes:': (s) => s.replace(JOB, '  yes:\n'),
  'collaborators-only: false': (s) => addWith(s, 'collaborators-only: false'),
  'collaborators-only が任意値': (s) => addWith(s, 'collaborators-only: maybe'),
  'block-priorities: P3': (s) => addWith(s, 'block-priorities: P3'),
  'block-priorities に P1 欠落': (s) => addWith(s, 'block-priorities: P0'),
  'block-priorities の内部空白 P 1': (s) => addWith(s, "block-priorities: 'P0,P 1'"),
  'block-priorities の空要素': (s) => addWith(s, 'block-priorities: P0,,P1'),
  'block-priorities に P0 欠落': (s) => addWith(s, 'block-priorities: P1,P2'),
  'permissions の子キーが親+4 のインデント': (s) => s.replace('      contents: read\n      pull-requests: write\n', '      contents: read\n        pull-requests: write\n'),
  'permissions の子キーが親+1 のインデント': (s) => s.replace('      contents: read\n      pull-requests: write\n', '     contents: read\n     pull-requests: write\n'),
  'uses と permissions が別ジョブ': (s) => s.replace(PERMS, '') + '  other:\n' + PERMS,
  'types が closed のみ': (s) => s.replace('[opened, synchronize, reopened]', '[closed]'),
  'types に reopened 欠落': (s) => s.replace('[opened, synchronize, reopened]', '[opened, synchronize]'),
  // --- 値の文法（PR #707 の指摘 vpkrK・vpt-U と、同類型の退行防止）。旧 provider 行の検査は post-feedback-runner 行へ移した ---
  'with の値に ": "（ubuntu: broken）': (s) => s.replace(PFR, 'post-feedback-runner: ubuntu: broken'),
  'with の値の末尾が ":"': (s) => s.replace(PFR, `${PFR}:`),
  'with の値の引用符が閉じていない': (s) => s.replace(PFR, 'post-feedback-runner: "ubuntu-latest'),
  'with の値の引用符が食い違う': (s) => s.replace(PFR, 'post-feedback-runner: "ubuntu-latest\''),
  'with の値に行末コメント': (s) => s.replace(PFR, `${PFR} # x`),
  'with の値がフロー mapping': (s) => s.replace(PFR, 'post-feedback-runner: {a: b}'),
  'with の値がフロー配列': (s) => s.replace(PFR, 'post-feedback-runner: [ubuntu-latest]'),
  'with の値が anchor': (s) => s.replace(PFR, 'post-feedback-runner: &a ubuntu-latest'),
  'with の値が alias': (s) => s.replace(PFR, 'post-feedback-runner: *a'),
  'with の値が tag': (s) => s.replace(PFR, 'post-feedback-runner: !!str ubuntu-latest'),
  'with の値が空': (s) => s.replace(PFR, 'post-feedback-runner:'),
  'with の値が引用符の中に ": "': (s) => s.replace(PFR, 'post-feedback-runner: "ubuntu: broken"'),
  'with の値が内部空白': (s) => s.replace(PFR, 'post-feedback-runner: ubuntu latest'),
  'with のキーの後にコロンの直後が空白でない': (s) => s.replace(PFR, 'post-feedback-runner:ubuntu-latest'),
  'with のキーとコロンの間に空白': (s) => s.replace(PFR, 'post-feedback-runner : ubuntu-latest'),
  'post-feedback-runner が JSON 配列（許可リスト外）': (s) => s.replace(PFR, "post-feedback-runner: '[\"self-hosted\",\"x\"]'"),
  'post-feedback-runner が式': (s) => s.replace(PFR, 'post-feedback-runner: ${{ vars.X }}'),
  'prompt-path が親ディレクトリを辿る': (s) => addWith(s, 'prompt-path: ../../etc/passwd'),
  'prompt-path が絶対パス': (s) => addWith(s, 'prompt-path: /etc/passwd'),
  'skip-branch-prefixes の引用符なしでカンマ後に空白': (s) => s.replace('chore/skills-update-,chore/submodule-update-', 'a, b'),
  'skip-branch-prefixes の要素内部の空白': (s) => s.replace('chore/skills-update-,chore/submodule-update-', '"a b,c"'),
  'skip-branch-prefixes の空要素': (s) => s.replace('chore/skills-update-,chore/submodule-update-', 'a,,b'),
  'skip-branch-prefixes に ": "': (s) => s.replace('chore/skills-update-,chore/submodule-update-', 'a: b'),
  'allowed-bot-actors に許可外の記号': (s) => addWith(s, 'allowed-bot-actors: "a;b"'),
  'allowed-bot-actors の要素内部の空白': (s) => addWith(s, 'allowed-bot-actors: "dependabot[bot],ren ovate[bot]"'),
  'collaborators-only が引用符付き false': (s) => addWith(s, 'collaborators-only: "false"'),
  'types の要素内部の空白（synchron ize）': (s) => s.replace('[opened, synchronize, reopened]', '[opened, synchron ize, reopened]'),
  'types の要素内部の空白（op ened）': (s) => s.replace('[opened, synchronize, reopened]', '[op ened, synchronize, reopened]'),
  'types が空配列': (s) => s.replace('[opened, synchronize, reopened]', '[]'),
  'types の末尾カンマ': (s) => s.replace('[opened, synchronize, reopened]', '[opened, synchronize, reopened,]'),
  'types の空要素': (s) => s.replace('[opened, synchronize, reopened]', '[opened,, synchronize, reopened]'),
  'types の重複要素': (s) => s.replace('[opened, synchronize, reopened]', '[opened, opened, synchronize, reopened]'),
  'types に許可外のイベント': (s) => s.replace('[opened, synchronize, reopened]', '[opened, synchronize, reopened, closed]'),
  'types の要素が引用符付き': (s) => s.replace('[opened, synchronize, reopened]', '["opened", synchronize, reopened]'),
  'types の要素が部分一致（openedx）': (s) => s.replace('[opened, synchronize, reopened]', '[openedx, synchronize, reopened]'),
  'types が配列でない': (s) => s.replace('[opened, synchronize, reopened]', 'opened'),
  'types の閉じ括弧なし': (s) => s.replace('[opened, synchronize, reopened]', '[opened, synchronize, reopened'),
  'types の括弧が入れ子': (s) => s.replace('[opened, synchronize, reopened]', '[[opened], synchronize, reopened]'),
  'types の後ろに余計な文字': (s) => s.replace('[opened, synchronize, reopened]', '[opened, synchronize, reopened] x'),
  'types が pull_request の外': (s) => s.replace('  pull_request:\n    types: [opened, synchronize, reopened]\n', '    types: [opened, synchronize, reopened]\n  pull_request:\n'),
  'branches の要素内部の空白': (s) => s.replace('[main]', '[ma in]'),
  'branches の空要素': (s) => s.replace('[main]', '[main,,dev]'),
  'branches の末尾カンマ': (s) => s.replace('[main]', '[main,]'),
  'branches が空配列': (s) => s.replace('[main]', '[]'),
  'branches に ": "': (s) => s.replace('[main]', '[a: b]'),
  'branches の要素が alias 始まり': (s) => s.replace('[main]', '[*main]'),
  'branches の重複': (s) => s.replace('[main]', '[main, main]'),
  'name の値に ": "': (s) => s.replace('name: AI PR review', 'name: AI: PR review'),
  'name の値に行末コメント': (s) => s.replace('name: AI PR review', 'name: AI PR review # x'),
  'name が anchor': (s) => s.replace('name: AI PR review', 'name: &a AI'),
  'name が flow mapping': (s) => s.replace('name: AI PR review', 'name: {a: b}'),
  'concurrency group の値に ": "': (s) => s.replace('group: ai-review-${{ github.ref }}', 'group: a: b'),
  'concurrency group が許可外の式': (s) => s.replace('github.ref', 'secrets.X'),
  'concurrency group の式が閉じていない': (s) => s.replace('${{ github.ref }}', '${{ github.ref'),
  'ジョブ ID が数字始まり': (s) => s.replace(JOB, '  1ai-review:\n'),
  'ジョブの name に ": "': (s) => s.replace('    uses:', '    name: a: b\n    uses:'),
  // --- ジョブ構造（PR #707 の指摘 vrYoY: 設定行はジョブ ID より後・ジョブ内でのみ受理する） ---
  'ジョブ ID の行を末尾へ移動': (s) => s.replace(JOB, '') + JOB,
  'ジョブ ID の行をジョブ設定の途中へ移動': (s) => s.replace(JOB, '').replace(WITH, JOB + WITH),
  'ジョブ ID より前の permissions': (s) => s.replace(JOB, PERMS + JOB).replace(JOB + USES_LINE + PERMS, JOB + USES_LINE),
  'ジョブ ID より前の uses': (s) => s.replace(JOB + USES_LINE, USES_LINE + JOB),
  'ジョブ ID より前の with': (s) => s.replace(JOB, `${WITH}      prompt-path: x\n${JOB}`),
  'ジョブが空': (s) => s.replace(/  ai-review:\n[\s\S]*$/, JOB),
  'jobs が空': (s) => s.replace(/jobs:\n[\s\S]*$/, 'jobs:\n'),
  'uses が 2 ジョブに分散（uses のないジョブ）': (s) => s.replace(USES_LINE, '') + '  second:\n' + USES_LINE,
  'ジョブが uses を持たない（権限だけ）': (s) => s.replace(USES_LINE, ''),
  'jobs より前のジョブキー': (s) => s.replace('jobs:\n', USES_LINE + 'jobs:\n').replace(JOB + USES_LINE, JOB),
  'トップレベル name の後ろにジョブのキー': (s) => s.replace('name: AI PR review\n', '') + 'name: tail\n    permissions:\n      contents: read\n',
  'トップレベル name の後ろに on の子': (s) => s.replace('name: AI PR review\n', 'name: AI PR review\n  pull_request:\n'),
  'jobs の後ろのトップレベル name の下にジョブ ID': (s) => s.replace('name: AI PR review\n', '') + 'name: tail\n  other:\n',
  'on より前に pull_request': (s) => s.replace('on:\n', '  pull_request:\non:\n'),
  'concurrency の外の group': (s) => s.replace('concurrency:\n', '').replace('  group:', '    group:'),
  'with 値にコマンド置換風の文字': (s) => s.replace(PFR, `${PFR}; rm -rf /`),
};

for (const [name, mutate] of Object.entries(mutations)) {
  test(`不合格: ${name}`, () => {
    const m = mutate(GOOD);
    assert.notEqual(m, GOOD, '変異が GOOD を変えていない（置換の空振り）');
    const r = verify(m);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /NG/);
  });
}

test('不合格の理由: 単一 provider 形式・provider・runner・ジョブ ID・空の with は、それぞれ名前のある理由で落ちる', () => {
  const cases = [
    [mutations['uses が ai-review.yml（単一 provider 形式）'](GOOD), /単一 provider 形式/],
    [OLD_SINGLE, /with に provider は書かない/],
    [OLD_SINGLE, /ジョブ ID が ai-review でない/],
    [mutations['with に provider: codex（multi のまま）'](GOOD), /with に provider は書かない/],
    [mutations['with に runner: codex'](GOOD), /with に runner は書かない/],
    [mutations['ジョブ ID が codex'](GOOD), /ジョブ ID が ai-review でない/],
    [mutations['with が空（子キーなし・ファイル末尾）'](GOOD), /with に子キーが無い/],
    [mutations['with が空のまま permissions が続く'](GOOD), /with に子キーが無い/],
    [mutations['secrets の API_KEY（multi は secret を受け取らない）'](GOOD), /secrets は不要/],
  ];
  for (const [content, re] of cases) {
    const r = verify(content);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
  }
});

// --- Issue #710: 型付き scalar × 文字列の位置 の直積 ---
// 引用符なしで書くと YAML が文字列以外（null・真偽値・数値・日付）に解決する値を、文字列でなければならない
// すべての位置で拒否する。位置ごとに個別の指摘が連鎖していた（branches → group → name → with → ジョブ ID）ため、
// 1 つの表で位置と値の全組を固定する。YAML 1.1 と 1.2 の和集合を拒否し、どちらかの方言で文字列にならない値は残さない。
// 値の一覧（拒否する形の表）は scripts/verify-ai-review-wrapper.sh の is_typed_plain_scalar のコメントと対応させる
const TYPED_SCALARS = [
  'null', 'Null', 'NULL', '~',
  'true', 'True', 'TRUE', 'false', 'False', 'FALSE',
  'yes', 'Yes', 'YES', 'no', 'No', 'NO', 'on', 'On', 'ON', 'off', 'Off', 'OFF', 'y', 'Y', 'n', 'N',
  '1', '0', '+1', '-1', '1_000', '0777', '0x1F', '0o17', '0b101',
  '1.5', '.5', '1.', '-1.5', '1.5e3', '1e3', '1E+3', '.inf', '.Inf', '.INF', '-.inf', '.nan', '.NaN', '.NAN',
  '2026-10-24', '2026-1-5',
  '=', '<<',
];
const TYPED_SLOTS = {
  'branches の要素': (v) => replaceBranches(`[${v}]`),
  'branches の 2 要素目': (v) => replaceBranches(`[main, ${v}]`),
  'concurrency.group': (v) => GOOD.replace('ai-review-${{ github.ref }}', v),
  'トップの name': (v) => GOOD.replace('name: AI PR review', `name: ${v}`),
  'ジョブの name': (v) => GOOD.replace('    uses:', `    name: ${v}\n    uses:`),
  'ジョブ ID': (v) => GOOD.replace(JOB, `  ${v}:\n`),
  'with.post-feedback-runner': (v) => GOOD.replace(PFR, `post-feedback-runner: ${v}`),
  'with.gate-runner': (v) => withLine(`gate-runner: ${v}`),
  'with.prompt-path': (v) => withLine(`prompt-path: ${v}`),
  'with.skip-branch-prefixes': (v) => GOOD.replace('chore/skills-update-,chore/submodule-update-', v),
  'with.allowed-bot-actors': (v) => withLine(`allowed-bot-actors: ${v}`),
  'with.block-priorities': (v) => withLine(`block-priorities: ${v}`),
};
// 各位置の文法だけなら受理される値（型の拒否が効いていることを理由メッセージで確かめる対象）。
// 先頭が英数字・_ ・. で、英数字・_ ・. ・- だけの値。ジョブ ID は先頭が英字・_ の値のみ
const GRAMMAR_SAFE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const NO_DOT_SLOTS = new Set(['with.allowed-bot-actors', 'with.block-priorities']);
for (const [slot, build] of Object.entries(TYPED_SLOTS)) {
  test(`不合格: ${slot} に型付き scalar（${TYPED_SCALARS.length} 値）`, () => {
    const failures = [];
    for (const v of TYPED_SCALARS) {
      assert.notEqual(build(v), GOOD, `${slot} の置換が空振りしている`);
      const r = verify(build(v));
      if (r.code !== 1 || !/NG/.test(r.out)) failures.push(`${v} → exit ${r.code}`);
      // 位置の文法だけなら通る値は、型の拒否の理由で落ちていること（文法の偶然に頼らない）
      const reasonable = GRAMMAR_SAFE.test(v) && !(slot === 'ジョブ ID' && !/^[A-Za-z_]/.test(v)) && !(NO_DOT_SLOTS.has(slot) && v.includes('.'));
      if (reasonable && slot !== 'with.block-priorities' && !/文字列以外/.test(r.out)) failures.push(`${v} → 型の拒否ではない理由で不合格: ${r.out.trim().split('\n')[0]}`);
    }
    assert.deepEqual(failures, []);
  });
}

// 引用符で囲めば文字列なので、同じ値でも合格する対照（引用符を受け付けない branches の要素は含めない）
const QUOTABLE_SLOTS = ['concurrency.group', 'トップの name', 'ジョブの name', 'with.post-feedback-runner', 'with.gate-runner', 'with.prompt-path', 'with.skip-branch-prefixes'];
for (const slot of QUOTABLE_SLOTS) {
  test(`合格（対照）: ${slot} は同じ値でも引用符で囲めば文字列`, () => {
    const safe = TYPED_SCALARS.filter((v) => GRAMMAR_SAFE.test(v) && !(slot === 'with.prompt-path' && v.includes('..')));
    const failures = [];
    for (const v of safe) {
      for (const q of ['"', "'"]) {
        const r = verify(TYPED_SLOTS[slot](`${q}${v}${q}`));
        if (r.code !== 0) failures.push(`${q}${v}${q} → exit ${r.code}: ${r.out.trim().split('\n')[0]}`);
      }
    }
    assert.deepEqual(failures, []);
  });
}

test('不合格: concurrency に group が無い形は子の構成によらず拒否し、concurrency 自体の省略は合格する', () => {
  const noConc = GOOD.replace(/concurrency:\n  group: .*\n  cancel-in-progress: true\n\n/, '');
  assert.notEqual(noConc, GOOD);
  assert.equal(verify(noConc).code, 0);   // concurrency は任意
  for (const body of ['', '  cancel-in-progress: true\n', '  cancel-in-progress: false\n']) {
    const r = verify(GOOD.replace(/concurrency:\n  group: .*\n  cancel-in-progress: true\n/, `concurrency:\n${body}`));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /concurrency/);
  }
  const grouped = verify(GOOD.replace('  cancel-in-progress: true\n', ''));
  assert.equal(grouped.code, 0, grouped.out);   // group だけなら合格
});

// 行ベースの検査器と YAML の意味のずれを機械的に確かめる安全網。GOOD の構造行を移動・削除・複製・
// インデント変更した変異のうち、検査器が合格にしたものを実際の YAML パーサで読み、
// jobs.<id>.uses と permissions などが期待の構造であることを確認する。
// パーサ（python3 + PyYAML）が無い環境では skip する（新規依存は追加しない）。
const PYTHON_CHECK = `
import json, sys
try:
    import yaml
except Exception:
    print(json.dumps({"skip": "PyYAML なし"})); sys.exit(0)
EXPECTED = "Fandhe-AI/actions/.github/workflows/ai-review-multi.yml@latest"
# ai-review-multi.yml の inputs のうち検査器が許可するもの。provider・runner は multi が持つため含めない
WITH_KEYS = {"block-priorities","collaborators-only","allowed-bot-actors","skip-branch-prefixes","post-feedback-runner","gate-runner","prompt-path"}
def check(text):
    try:
        doc = yaml.safe_load(text)
    except Exception as e:
        return "YAML として読めない: " + str(e)[:80]
    if not isinstance(doc, dict): return "トップがマップでない"
    on = doc.get("on", doc.get(True))
    extra = set(map(str, doc.keys())) - {"name","on","True","concurrency","permissions","jobs"}
    if extra: return "トップレベルに余計なキー: %s" % sorted(extra)
    if doc.get("permissions") != {"contents": "read"}: return "トップレベル permissions が期待と違う"
    if not isinstance(on, dict) or set(on.keys()) != {"pull_request"}: return "on が pull_request のみでない"
    pr = on["pull_request"] if on["pull_request"] is not None else {}   # 子なし = 既定のイベント
    if not isinstance(pr, dict): return "pull_request がマップでない"
    if set(pr.keys()) - {"types","branches"}: return "pull_request の子が余計"
    if "types" in pr:
        if not isinstance(pr["types"], list) or not {"opened","synchronize","reopened"} <= set(pr["types"]) or len(set(pr["types"])) != len(pr["types"]): return "types が期待と違う"
    if "branches" in pr:
        if not isinstance(pr["branches"], list) or not all(isinstance(b, str) and b and " " not in b for b in pr["branches"]): return "branches が期待と違う"
    if "name" in doc and not isinstance(doc["name"], str): return "name が文字列でない"
    if "concurrency" in doc:
        c = doc["concurrency"]
        if not isinstance(c, dict) or not isinstance(c.get("group"), str) or not c["group"]: return "concurrency に文字列の group がない"
        if set(c.keys()) - {"group","cancel-in-progress"}: return "concurrency に余計なキー"
        if "cancel-in-progress" in c and not isinstance(c["cancel-in-progress"], bool): return "cancel-in-progress が真偽値でない"
    jobs = doc.get("jobs")
    if not isinstance(jobs, dict) or len(jobs) != 1: return "jobs がちょうど 1 件でない"
    (jid, job), = jobs.items()
    if not isinstance(jid, str): return "ジョブ ID が文字列でない"
    if jid != "ai-review": return "ジョブ ID が ai-review でない"
    if not isinstance(job, dict): return "ジョブがマップでない"
    if "name" in job and not isinstance(job["name"], str): return "ジョブの name が文字列でない"
    if job.get("uses") != EXPECTED: return "jobs.<id>.uses が期待と違う"
    if job.get("permissions") != {"contents": "read", "pull-requests": "write"}: return "ジョブ permissions が期待と違う"
    if set(job.keys()) - {"name","uses","permissions","with"}: return "ジョブに余計なキー"
    if "with" in job and (not isinstance(job["with"], dict) or not job["with"]): return "with が空（null）またはマップでない"
    w = job.get("with", {})
    if set(w.keys()) - WITH_KEYS: return "with に許可外のキー（provider・runner を含む）"
    for k, v in w.items():
        if k == "collaborators-only":
            if v is not True and v != "true": return "collaborators-only が true でない"
        elif not isinstance(v, str): return "with.%s が文字列でない" % k
    if "collaborators-only" in w and w["collaborators-only"] is not True and w["collaborators-only"] != "true": return "collaborators-only が true でない"
    return None
cases = json.load(sys.stdin)
print(json.dumps([check(c) for c in cases]))
`;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function structuralMutants(base, count, seed = 705) {
  const rnd = mulberry32(seed);
  const lines = base.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const out = [];
  const pick = () => Math.floor(rnd() * lines.length);
  for (let i = 0; i < count; i++) {
    const ls = lines.slice();
    const steps = 1 + Math.floor(rnd() * 2);
    for (let k = 0; k < steps; k++) {
      const a = Math.min(pick(), ls.length - 1);
      const kind = Math.floor(rnd() * 4);
      if (kind === 0) { // 移動
        const [l] = ls.splice(a, 1);
        ls.splice(Math.floor(rnd() * (ls.length + 1)), 0, l);
      } else if (kind === 1) { // 削除
        ls.splice(a, 1);
      } else if (kind === 2) { // 複製
        ls.splice(Math.floor(rnd() * (ls.length + 1)), 0, ls[a]);
      } else { // インデント変更
        ls[a] = rnd() < 0.5 ? '  ' + ls[a] : ls[a].replace(/^ {1,2}/, '');
      }
      if (ls.length === 0) ls.push('');
    }
    out.push(ls.join('\n') + '\n');
  }
  return out;
}

test('検査器が合格にした変異は YAML パーサで読んでも期待の構造になる（行ベースと YAML の意味のずれの検出）', (t) => {
  const probe = spawnSync('python3', ['-I', '-c', PYTHON_CHECK], { input: '[]', encoding: 'utf8' });
  if (probe.status !== 0) return t.skip('python3 を実行できない');
  const probed = JSON.parse(probe.stdout);
  if (!Array.isArray(probed)) return t.skip(probed.skip);

  // 値の変異（型付き scalar を各位置へ・引用符つきの対照）は、ここで検査器が合格にしたものを oracle が
  // str として読み直す。構造だけを動かす変異では [null] のような値の型の穴を一度も見られなかった（#710）
  const ORACLE_VALUES = ['null', '~', 'true', 'yes', 'on', '1', '1_000', '0x1F', '0o17', '1.5', '.inf', '2026-10-24'];   // 全値は上の直積テストで検査済み。ここは oracle の代表値
  const valueMutants = [];
  for (const build of Object.values(TYPED_SLOTS)) {
    for (const v of ORACLE_VALUES) valueMutants.push(build(v), build(`"${v}"`));
  }
  const candidates = [GOOD, ...Object.values(accepted), ...valueMutants, ...structuralMutants(GOOD, Number(process.env.FUZZ_COUNT ?? 400), Number(process.env.FUZZ_SEED ?? 705))];
  // 候補ごとに bash を順繰りに 1 つだけ使う（全 bash での一致は他のテストが固定済み。ここは件数が多く時間がかかるため）
  const passed = candidates.filter((c, i) => verify(c, undefined, [BASHES[i % BASHES.length]]).code === 0);
  // 値の変異のうち合格したものは引用符つきの文字列だけで、型付き scalar の素の値は 1 件も残らない
  assert.ok(passed.some((c) => /: "(yes|null|1\.5)"/.test(c)), '引用符つきの対照が合格に含まれない');
  assert.ok(passed.length >= Object.keys(accepted).length + 1, '合格ケースが少なすぎる');
  const r = spawnSync('python3', ['-I', '-c', PYTHON_CHECK], { input: JSON.stringify(passed), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const results = JSON.parse(r.stdout);
  const bad = results.map((m, i) => (m === null ? null : `${m}\n---\n${passed[i]}`)).filter(Boolean);
  assert.equal(bad.length, 0, `検査器が合格にしたが YAML の意味が期待と違う ${bad.length} 件:\n${bad.slice(0, 3).join('\n=====\n')}`);
});

test('oracle 自体の自己テスト: 型付き scalar と group 欠落を YAML パーサの側でも検出できる（oracle が素通しになっていない）', (t) => {
  const probe = spawnSync('python3', ['-I', '-c', PYTHON_CHECK], { input: '[]', encoding: 'utf8' });
  if (probe.status !== 0) return t.skip('python3 を実行できない');
  if (!Array.isArray(JSON.parse(probe.stdout))) return t.skip('PyYAML なし');
  const bad = [
    replaceBranches('[null]'), replaceBranches('[true]'), replaceBranches('[2026-10-24]'),
    GOOD.replace('  group: ai-review-${{ github.ref }}\n', ''),
    GOOD.replace('name: AI PR review', 'name: on'),
    GOOD.replace('ai-review-${{ github.ref }}', '1.5'),
    GOOD.replace(JOB, '  null:\n'),
    withLine('prompt-path: yes'),
    withLine('allowed-bot-actors: null'),
    GOOD.replace(JOB, '  codex:\n'),
    withLine('provider: codex'),
    withLine('runner: codex'),
    GOOD.replace(/    with:\n[\s\S]*$/, WITH),
    GOOD.replace(MULTI_USES, SINGLE_USES),
    OLD_SINGLE,
  ];
  const r = spawnSync('python3', ['-I', '-c', PYTHON_CHECK], { input: JSON.stringify([GOOD, ...bad]), encoding: 'utf8' });
  const res = JSON.parse(r.stdout);
  assert.equal(res[0], null, `GOOD は oracle も合格: ${res[0]}`);
  res.slice(1).forEach((m, i) => assert.notEqual(m, null, `oracle が見逃した: ${bad[i]}`));
});

test('不合格: 空ファイルと HTTP エラー JSON（uses 0 件）', () => {
  assert.equal(verify('').code, 1);
  assert.equal(verify('{"message":"Not Found","status":"404"}\n').code, 1);
});

test('使い方の誤りは exit 2', () => {
  assert.equal(verify(undefined, []).code, 2);
  assert.equal(verify(undefined, ['/nonexistent/path']).code, 2);
  assert.equal(verify(undefined, [tmpdir()]).code, 2);
});

test('出力にファイル内容（注入文字列）を含めない', () => {
  const secret = 'SECRET_MARKER_12345';
  const r = verify(GOOD + `      ${secret}: x\n`);
  assert.equal(r.code, 1);
  assert.ok(!r.out.includes(secret));
});
