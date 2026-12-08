// gql-scan.sh を偽 gh で実行する。値が変数で渡ること・不正な値で gh を呼ばないこと・失敗が判定不能に倒れること・
// /bin/bash 3.2 と PATH の bash で同じ結果になること。
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandbox, nd, bashes, repoVal, refVal, suite, issueNode } from "./lib.mjs";

const queryOf = (a) => a[a.indexOf("-f", a.indexOf("graphql")) + 1];

test("偽 gh が PATH の先頭にあり、実物の認証は空", () => {
  const sb = sandbox([]);
  const r = spawnSync("bash", ["-c", "command -v gh; echo \"[$GH_TOKEN]\""], { env: sb.env, encoding: "utf8" });
  assert.match(r.stdout, /sweep-red-.*\/bin\/gh\n\[\]/);
});

for (const bash of bashes) {
  test(`scan: 正常・問い合わせ本文に値を埋め込まない（${bash}）`, () => {
    const sb = sandbox([{ body: { data: { r0: repoVal(), r1: repoVal([]) } } }]);
    const r = sb.run(["scan"], "alpha.repo\nbeta_repo\n", bash);
    assert.equal(r.status, 0, r.stderr);
    const rows = nd(r.stdout);
    assert.deepEqual(rows.map((x) => [x.repo, x.status, x.issues.length]), [["alpha.repo", "ok", 1], ["beta_repo", "ok", 0]]);
    assert.equal(sb.count(), 1);
    const a = sb.args(1);
    const q = queryOf(a);
    assert.ok(q.startsWith("query=query("));
    assert.ok(!q.includes("alpha") && !q.includes("beta_repo"));
    assert.ok(a.includes("n0=alpha.repo") && a.includes("n1=beta_repo") && a.includes("o=Fandhe-AI"));
    assert.ok(!r.stdout.includes("main-red-issue:"), "本文を出さない");
  });

  test(`scan: 不正なリポ名は gh を呼ばずに判定不能（${bash}）`, () => {
    const sb = sandbox([]);
    const rows = nd(sb.run(["scan"], "a b\n$(id)\n..\n", bash).stdout);
    assert.deepEqual(rows.map((x) => x.status), ["unknown", "unknown", "unknown"]);
    assert.equal(sb.count(), 0);
  });

  test(`scan: バッチ全体の失敗（403）は全リポ判定不能・部分エラーは該当リポだけ（${bash}）`, () => {
    const sb = sandbox([{ code: 403, body: { message: "rate limit" }, rc: 1 }]);
    assert.deepEqual(nd(sb.run(["scan"], "a\nb\n", bash).stdout).map((x) => x.status), ["unknown", "unknown"]);
    const sb2 = sandbox([{ body: { data: { r0: null, r1: repoVal() }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] }, rc: 1 }]);
    assert.deepEqual(nd(sb2.run(["scan"], "gone\nhere\n", bash).stdout).map((x) => x.status), ["unknown", "ok"]);
  });

  test(`runs → judge: 管理対象の issue のブランチだけを問い合わせ、ブランチは変数で渡す（${bash}）`, () => {
    const scanBody = { data: { r0: repoVal([issueNode(), issueNode({ number: 6, author: { __typename: "User", login: "someone" } })]) } };
    const sb = sandbox([{ body: scanBody }, { body: { data: { b0: refVal([suite()]) } } }]);
    const scan = sb.run(["scan"], "a\n", bash).stdout;
    const runs = sb.run(["runs"], scan, bash);
    assert.equal(runs.status, 0, runs.stderr);
    assert.equal(sb.count(), 2);
    const a = sb.args(2);
    assert.ok(!queryOf(a).includes("refs/heads/main"));
    assert.ok(a.includes("q0=refs/heads/main") && a.includes("n0=a"));
    const f = join(sb.root, "runs.ndjson");
    writeFileSync(f, runs.stdout);
    const j = sb.run(["judge", f], scan, bash);
    assert.equal(j.status, 0, j.stderr);
    assert.deepEqual(j.stdout.trim().split("\n").map((l) => l.split("\t").slice(0, 5)),
      [["a", "#5", "失敗", "123", "900"], ["a", "#6", "管理対象外", "123", "-"]]);
    assert.equal(sb.count(), 2, "judge は gh を呼ばない");
  });

  test(`runs: 不正なブランチ名は gh を呼ばずに判定不能（${bash}）`, () => {
    const sb = sandbox([]);
    const scan = JSON.stringify({ repo: "a", status: "ok", issues: [{ managed: true, branch: "x;rm" }], truncated: false });
    const rows = nd(sb.run(["runs"], scan + "\n", bash).stdout);
    assert.deepEqual(rows.map((x) => x.status), ["unknown"]);
    assert.equal(sb.count(), 0);
  });

  test(`issues: 番号は -F（数値）で渡す。不正な番号は gh を呼ばない（${bash}）`, () => {
    const sb = sandbox([{ body: { data: { i0: { issue: { state: "CLOSED", stateReason: "COMPLETED", closedAt: "t" } } } } }]);
    const rows = nd(sb.run(["issues"], "a\t12\nb\t0\nc\tx\n", bash).stdout);
    assert.deepEqual(rows.map((x) => [x.repo, x.status]), [["b", "unknown"], ["c", "unknown"], ["a", "ok"]]);
    assert.equal(sb.count(), 1);
    const a = sb.args(1);
    assert.equal(a[a.indexOf("k0=12") - 1], "-F");
  });
}

test("scan: 16 リポは 15 + 1 の 2 回の問い合わせ", () => {
  const d = {}; for (let i = 0; i < 15; i++) d[`r${i}`] = repoVal([]);
  const sb = sandbox([{ body: { data: d } }, { body: { data: { r0: repoVal([]) } } }]);
  const names = Array.from({ length: 16 }, (_, i) => `r${i}`).join("\n");
  const rows = nd(sb.run(["scan"], names).stdout);
  assert.equal(rows.length, 16);
  assert.ok(rows.every((x) => x.status === "ok"));
  assert.equal(sb.count(), 2);
});

test("runs: 応答を得られなければ判定不能（緑にしない）", () => {
  const sb = sandbox([{ code: 502, body: "", rc: 1 }]);
  const scan = JSON.stringify({ repo: "a", status: "ok", issues: [{ managed: true, branch: "main" }], truncated: false });
  const rows = nd(sb.run(["runs"], scan + "\n").stdout);
  assert.deepEqual(rows.map((x) => [x.status, x.reason]), [["unknown", "バッチ全体の失敗: HTTP 502"]]);
});

test("judge: runs のファイルが無ければ exit 1、引数が無い・不明なサブコマンドは exit 2", () => {
  const sb = sandbox([]);
  assert.equal(sb.run(["judge"], "").status, 1);
  assert.equal(sb.run(["judge", "/nonexistent"], "").status, 1);
  assert.equal(sb.run([], "").status, 2);
  assert.equal(sb.run(["fresh"], "").status, 2);
  assert.equal(sb.count(), 0);
});
