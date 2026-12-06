// submodule 更新 PR の文書の契約: close は承認ゲート側、prs は同期 PR のみ、subPrs を状態取得へ渡す。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
