// submodule 更新 PR の文書の契約: close は承認ゲート側、prs は同期 PR のみ、subPrs を状態取得へ渡す。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { SCRIPTS } from "./lib.mjs";

const skillDir = join(SCRIPTS, "..");
const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf8");
const triageMd = readFileSync(join(skillDir, "references", "triage.md"), "utf8");

test("gh pr close は承認なしで進めてよい操作に入れず、Step 4 の承認対象にする", () => {
  const free = skillMd.split("\n").find((l) => l.startsWith("承認なしで進めてよい操作:"));
  assert.ok(free);
  const [allowed, gated] = free.split("。`resolveReviewThread`");
  assert.ok(!allowed.includes("gh pr close"));
  assert.match(gated, /gh pr close.*はここに含まれず/);
  assert.match(skillMd, /^- `gh pr close`\(/m);
});

test("状態取得 prs へ subPrs も渡す", () => {
  assert.match(skillMd, /\(\.prs\[\], \.subPrs\[\]\)/);
});

test("triage: 比較の向きと判定不能の扱いを書いている", () => {
  assert.match(triageMd, /^## submodule 更新 PR$/m);
  assert.match(triageMd, /compare\/<pr_sha>\.\.\.<main_sha>/);
  assert.match(triageMd, /判定不能で、マージも close もしない/);
});

test("Step 2 は subPrs を表より先に事前確認へ通し、マージに進む類型側にも条件を添える", () => {
  const step2 = skillMd.slice(skillMd.indexOf("### Step 2"), skillMd.indexOf("### Step 3"));
  const rule = step2.indexOf("表より先に「submodule 更新 PR」類型の事前確認");
  assert.ok(rule >= 0 && rule < step2.indexOf("| 症状 | 類型 |"));
  assert.match(step2, /「PR が新しい」と判定されたものだけが/);
  for (const h of ["auto-merge 欠落", "CI 失敗", "古い base・required check の固着", "Bugbot 対象外", "発火漏れ"]) {
    const i = triageMd.indexOf(`## ${h}`);
    assert.ok(i >= 0, h);
    const body = triageMd.slice(i, triageMd.indexOf("\n## ", i + 1));
    assert.match(body, /「PR が新しい」と判定されたものだけが対象/, h);
  }
});

test("triage: 変更ファイルの確認は sha の比較より前にあり、gitlink 以外の変更は判定不能", () => {
  const files = triageMd.indexOf("PR の変更が、既存 submodule の gitlink の更新だけであることを確かめる");
  const cmp = triageMd.indexOf("PR の head と既定ブランチで、各 submodule の gitlink の sha を比べる");
  assert.ok(files >= 0 && cmp > files);
  assert.match(triageMd, /これを通ったものだけが 3 以降の sha の比較へ進む/);
  assert.match(triageMd, /`\.gitmodules` 自体の変更もここで判定不能になる/);
});

test("triage の gitlink_only: gitlink の更新だけが ok、それ以外は判定不能", () => {
  const m = triageMd.match(/^( *)gitlink_only\(\) \{\n[\s\S]*?\n\1\}$/m);
  assert.ok(m);
  const fn = m[0].split("\n").map((l) => l.slice(m[1].length)).join("\n");
  const dir = mkdtempSync(join(tmpdir(), "gl-"));
  try {
    writeFileSync(join(dir, "gh"), '#!/bin/bash\n[ -z "$FAKE_FAIL" ] || exit 1\ncat "$FAKE_FILES"\n');
    chmodSync(join(dir, "gh"), 0o755);
    const A = "a".repeat(40), B = "b".repeat(40);
    const gl = (o = {}) => ({ filename: "docs", status: "modified", patch: `@@ -1 +1 @@\n-Subproject commit ${A}\n+Subproject commit ${B}`, ...o });
    const run = (list, env = {}) => {
      const f = join(dir, "files.ndjson");
      writeFileSync(f, list.map((x) => JSON.stringify(x)).join("\n") + (list.length ? "\n" : ""));
      return spawnSync("bash", ["-c", `${fn}\ngitlink_only r 1 '["docs"]'`], {
        encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, FAKE_FILES: f, ...env },
      }).stdout.trim();
    };
    const ideas889 = "@@ -1 +1 @@\n-Subproject commit bc86e4e1d0c3c7f1a2b3d4e5f60718293a4b5c6d\n+Subproject commit 297d1f0a2b3c4d5e6f708192a3b4c5d6e7f80912";
    assert.equal(run([gl({ patch: ideas889 })]), "ok");
    assert.equal(run([gl()]), "ok");
    assert.equal(run([gl(), { filename: "README.md", status: "modified", patch: "@@ -1 +1 @@\n-x\n+y" }]), "unknown content");
    assert.equal(run([gl({ filename: ".gitmodules", patch: "@@ -1 +1 @@\n-x\n+y" })]), "unknown content");
    assert.equal(run([gl({ status: "added" })]), "unknown content");
    assert.equal(run([gl({ patch: `${gl().patch}\n+extra` })]), "unknown content");
    assert.equal(run([gl({ patch: `${gl().patch}\n` })]), "ok");
    assert.equal(run([gl({ patch: `${gl().patch}\n\n` })]), "unknown content");
    assert.equal(run([gl({ patch: `@@ -1 +1 @@\n-Subproject commit ${A}\n\n+Subproject commit ${B}` })]), "unknown content");
    assert.equal(run([gl({ patch: undefined })]), "unknown content");
    assert.equal(run([]), "unknown count");
    assert.equal(run([gl()], { FAKE_FAIL: "1" }), "unknown api");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
