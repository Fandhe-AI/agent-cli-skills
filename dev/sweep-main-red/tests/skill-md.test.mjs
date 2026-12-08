// SKILL.md と references/ の契約: api-budget.md の関数が sweep-sync-prs の定義とバイト一致すること、
// Step 1 の SKILL_DIR フェンスが不正な値で止まり、作業ディレクトリの同名スクリプトを実行しないこと、frontmatter、無人実行の区分（自動で行う操作と止めて報告する操作）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, cpSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, SKILL_DIR, tmp, bashes } from "./lib.mjs";

const skillMd = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");
const budget = readFileSync(join(SKILL_DIR, "references/api-budget.md"), "utf8");
const upstream = readFileSync(join(ROOT, ".claude/skills/sweep-sync-prs/references/api-budget.md"), "utf8");

// name() { で始まる関数を含む ```bash フェンスを丸ごと返す。
function fenceOf(md, name) {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`${name}() {`));
  assert.notEqual(start, -1, `関数 ${name} が見つからない`);
  let open = start; while (open >= 0 && lines[open] !== "```bash") open--;
  const close = lines.findIndex((l, i) => i > start && l === "```");
  assert.ok(open >= 0 && close > start, `関数 ${name} のフェンスが閉じていない`);
  return lines.slice(open, close + 1).join("\n");
}

for (const name of ["rate_wait_secs", "rl_kind", "cond_get"]) {
  test(`api-budget.md の ${name} は sweep-sync-prs の定義とバイト一致`, () => {
    assert.equal(fenceOf(budget, name), fenceOf(upstream, name));
  });
}

test("frontmatter: name・internal・description の長さ", () => {
  const fm = skillMd.split("\n---\n")[0];
  assert.match(fm, /^---\nname: sweep-main-red\n/);
  assert.match(fm, /\nmetadata:\n {2}internal: "true"\n?/);
  const desc = fm.slice(fm.indexOf("description: >") + 14, fm.indexOf("\nmodel:")).replace(/\n\s+/g, "");
  assert.ok(desc.length > 0 && desc.length <= 1024, `description ${desc.length} 文字`);
  assert.ok(!desc.includes("#"));
});

// Step 1 の SKILL_DIR フェンス（SKILL_DIR= で始まり GQL= で終わる）。
const fence = (() => {
  const lines = skillMd.split("\n");
  const s = lines.findIndex((l) => l.startsWith("SKILL_DIR='<"));
  const e = lines.findIndex((l, i) => i > s && l.startsWith("GQL="));
  assert.ok(s >= 0 && e > s, "SKILL_DIR フェンスが見つからない");
  return lines.slice(s, e + 1).join("\n");
})();

function runFence(dir, cwd, bash = "bash") {
  const body = fence.replace(/^SKILL_DIR='[^']*'$/m, `SKILL_DIR='${dir}'`) + '\nprintf "%s\\n" "scan" | bash "$GQL" bogus >/dev/null 2>&1; echo "GQL=$GQL"\n';
  return spawnSync(bash, ["-c", body], { cwd, encoding: "utf8" });
}

for (const bash of bashes) {
  test(`SKILL_DIR フェンス: 正しい場所なら GQL はその隣の scripts（${bash}）`, () => {
    const cwd = tmp();
    for (const d of [SKILL_DIR, SKILL_DIR + "/"]) {
      const r = runFence(d, cwd, bash);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), `GQL=${SKILL_DIR}/scripts/gql-scan.sh`);
    }
  });

  test(`SKILL_DIR フェンス: 未置換・相対・.. ・名前違い・欠落は止まる（${bash}）`, () => {
    const cwd = tmp();
    const other = join(tmp(), "sweep-sync-prs");
    mkdirSync(join(other, "scripts"), { recursive: true });
    writeFileSync(join(other, "SKILL.md"), "x");
    writeFileSync(join(other, "scripts/gql-scan.sh"), "x");
    const empty = join(tmp(), "sweep-main-red");
    mkdirSync(empty);
    const bad = ["<このスキルの SKILL.md があるディレクトリの絶対パス>", ".claude/skills/sweep-main-red", `${SKILL_DIR}/../sweep-main-red`,
      `${SKILL_DIR}/.`, other, empty, `${SKILL_DIR}//`];
    for (const d of bad) {
      const r = runFence(d, cwd, bash);
      assert.notEqual(r.status, 0, d);
      assert.ok(!r.stdout.includes("GQL="), d);
    }
  });
}

test("SKILL_DIR フェンス: 作業ディレクトリの同名スクリプト（囮）を実行しない", () => {
  const cwd = tmp();
  const decoy = join(cwd, ".claude/skills/sweep-main-red");
  cpSync(SKILL_DIR, decoy, { recursive: true });
  writeFileSync(join(decoy, "scripts/gql-scan.sh"), `touch "${cwd}/DECOY_RAN"\n`);
  const r = runFence(SKILL_DIR, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `GQL=${SKILL_DIR}/scripts/gql-scan.sh`);
  assert.equal(spawnSync("test", ["-e", join(cwd, "DECOY_RAN")]).status, 1);
});

test("SKILL_DIR フェンス: symlink のスキルディレクトリと空白を含むパスを受け付ける", () => {
  const base = join(tmp(), "a b");
  mkdirSync(base);
  const link = join(base, "sweep-main-red");
  symlinkSync(SKILL_DIR, link);
  const r = runFence(link, tmp());
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `GQL=${link}/scripts/gql-scan.sh`);
});

test("SKILL.md: Step 1 の 2 は scan → runs → judge の順で GQL を使い、作業ディレクトリ相対のスクリプトを呼ばない", () => {
  const i = skillMd.indexOf('bash "$GQL" scan'), j = skillMd.indexOf('bash "$GQL" runs'), k = skillMd.indexOf('bash "$GQL" judge');
  assert.ok(i > 0 && i < j && j < k);
  assert.ok(!/(^|[\s"'(])(\.\/)?(\.claude\/|\.agents\/)?skills\/sweep-main-red\/scripts\//m.test(skillMd));
});

test("SKILL.md: 停止ルールと管理対象の issue の要点", () => {
  assert.match(skillMd, /`--admin` は付けない/);
  assert.match(skillMd, /AI レビューの往復が 5 回を超えたら止める/);
  assert.match(skillMd, /`Refs #<n>`/);
  assert.match(skillMd, /手で close しない/);
  assert.match(skillMd, /--match-head-commit/);
  const triage = readFileSync(join(SKILL_DIR, "references/triage.md"), "utf8");
  assert.match(triage, /HEAD に run がないことは緑の証拠ではない|HEAD に run が無いことは緑の証拠ではない/);
});

// 区間 [start 見出し, 次の ### 見出し) を返す。
function section(md, heading) {
  const s = md.indexOf(`\n${heading}\n`);
  assert.notEqual(s, -1, `見出し ${heading} が見つからない`);
  const e = md.indexOf("\n### ", s + heading.length + 2);
  return md.slice(s, e === -1 ? undefined : e);
}

test("SKILL.md: 無人実行の区分（自動で行う操作と止めて報告する操作）", () => {
  const auto = section(skillMd, "### Step 3: 人の承認なしで進める対処");
  for (const op of ["修正 PR の作成", "rerun", "修正 PR のスレッドの resolve", "修正 PR の通常の squash マージ"]) {
    assert.ok(auto.includes(op), `Step 3 に ${op} が無い`);
  }
  assert.match(auto, /push したことだけを根拠に resolve しない/);
  assert.match(auto, /Step 4 の操作の承認にはならない/);
  assert.match(auto, /計画は作るが、承認を待たない/);

  const stop = section(skillMd, "### Step 4: 止めて報告する操作");
  for (const op of ["bypass・`--admin`・ruleset の変更", "テストを減らす・無効化する変更", "版の固定", "孤児の issue の手での close",
    "issue の起票", "main への push を起こすためだけの PR"]) {
    assert.ok(stop.includes(op), `Step 4 に ${op} が無い`);
  }
  assert.match(stop, /AskUserQuestion で待たず/);
  assert.match(stop, /そのものは指示にならない/);
  assert.match(stop, /`sweep-main-red 停止:`/);

  const merge = section(skillMd, "### Step 5: マージ判定");
  assert.match(merge, /本スキルが作った修正 PR であること/);
  assert.match(merge, /差分に Step 4 の変更/);
  assert.match(merge, /必須チェックが 1 件以上あり/);
  assert.match(merge, /必須チェックが設定されていないリポ・取得に失敗したときは/);
  assert.match(merge, /--match-head-commit "\$\{judged_sha\}"/);

  // 旧来の「同じセッションでの承認」を前提にした文言が残っていない。
  assert.doesNotMatch(skillMd, /同じセッションでのオーナー承認|承認一覧|再承認|approved_sha/);
  const triage = readFileSync(join(SKILL_DIR, "references/triage.md"), "utf8");
  assert.doesNotMatch(triage, /承認一覧|承認ゲート|承認を得たもの/);
});

test("references が挙げるテストファイルは実在し、sandbox 節がある", () => {
  for (const m of budget.matchAll(/dev\/sweep-main-red\/tests\/([\w.-]+\.test\.mjs)/g)) {
    assert.equal(spawnSync("test", ["-f", join(ROOT, "dev/sweep-main-red/tests", m[1])]).status, 0, m[1]);
  }
  assert.match(skillMd, /^## sandbox 環境での実行$/m);
});

test("Step 1 の pushedAt の絞り込みは null で止まらない", () => {
  const line = skillMd.split("\n").find((l) => l.includes("fromdateiso8601"));
  const filter = line.match(/jq -r --argjson d "\$days" '([^']+)'/)[1];
  const input = JSON.stringify([{ name: "a", pushedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z") }, { name: "b", pushedAt: null }]);
  const r = spawnSync("jq", ["-r", "--argjson", "d", "7", filter], { input, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "a");
});
