// gql-scan.sh を偽 gh で実行する。値が変数で渡ること・失敗が判定不能に倒れること・bash 3.2 でも同じ結果になること。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { sandbox, nd } from "./lib.mjs";

const SHA = "a".repeat(40);
const tree = (entries) => ({ __typename: "Tree", entries });
const dirE = (name, oid) => ({ name, type: "tree", oid });
const lock = { __typename: "Blob", isTruncated: false, isBinary: false, text: JSON.stringify({ skills: { s: { source: "Fandhe-AI/up", skillPath: "skills/s/SKILL.md" } } }) };
const repoVal = (o = {}) => ({ lock, agents: tree([dirE("s", SHA)]), claude: null,
  pullRequests: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ number: 7, headRefName: "chore/skills-update-1", title: "t" }] }, ...o });

const bashes = ["/bin/bash", "bash"].filter((b) => b === "bash" || existsSync(b));

test("偽 gh が PATH の先頭にあり、実物の認証は空", () => {
  const sb = sandbox([]);
  const r = spawnSync("bash", ["-c", "command -v gh; echo \"[$GH_TOKEN]\""], { env: sb.env, encoding: "utf8" });
  assert.match(r.stdout, /sweep-gql-.*\/bin\/gh\n\[\]/);
});

for (const bash of bashes) {
  test(`scan: 正常・問い合わせ本文に値を埋め込まない（${bash}）`, () => {
    const sb = sandbox([{ body: { data: { r0: repoVal(), r1: repoVal() } } }]);
    const r = sb.run(["scan"], "alpha.repo\nbeta_repo\n", bash);
    assert.equal(r.status, 0, r.stderr);
    const rows = nd(r.stdout);
    assert.deepEqual(rows.map((x) => [x.repo, x.status]), [["alpha.repo", "ok"], ["beta_repo", "ok"]]);
    assert.equal(sb.count(), 1);
    const a = sb.args(1);
    const query = a[a.indexOf("-f", a.indexOf("graphql")) + 1];
    assert.ok(query.startsWith("query=query("));
    assert.ok(!query.includes("alpha") && !query.includes("beta_repo"));
    assert.ok(a.includes("n0=alpha.repo") && a.includes("n1=beta_repo"));
  });

  test(`scan: バッチ全体の失敗（403）は全リポ unknown（${bash}）`, () => {
    const sb = sandbox([{ code: 403, body: { message: "rate limit" }, rc: 1 }]);
    const rows = nd(sb.run(["scan"], "a\nb\n", bash).stdout);
    assert.deepEqual(rows.map((x) => x.status), ["unknown", "unknown"]);
  });

  test(`scan: path 付き error は該当リポだけ unknown。部分データと exit 1 でも他は出す（${bash}）`, () => {
    const sb = sandbox([{ body: { data: { r0: null, r1: repoVal() }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] }, rc: 1 }]);
    const rows = nd(sb.run(["scan"], "gone\nhere\n", bash).stdout);
    assert.deepEqual(rows.map((x) => x.status), ["unknown", "ok"]);
  });

  test(`scan: hasNextPage は prTruncated で報告する（${bash}）`, () => {
    const v = repoVal({ pullRequests: { totalCount: 150, pageInfo: { hasNextPage: true }, nodes: [] } });
    const sb = sandbox([{ body: { data: { r0: v } } }]);
    assert.equal(nd(sb.run(["scan"], "a\n", bash).stdout)[0].prTruncated, true);
  });

  test(`fresh: 最新・上流の取得は重複なし 1 回（${bash}）`, () => {
    const sb = sandbox([
      { body: { data: { r0: repoVal(), r1: repoVal() } } },
      { body: { data: { u0: { p: tree([dirE("s", SHA)]) } } } },
    ]);
    const rows = sb.run(["scan"], "a\nb\n", bash).stdout;
    const out = sb.run(["fresh"], rows, bash);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(out.stdout.trim().split("\n"), ["a\t最新 s", "b\t最新 s"]);
  });
}

test("fresh: 上流のバッチ全体の失敗は判定不能（最新に倒さない）", () => {
  const sb = sandbox([{ code: 502, body: "", rc: 1 }]);
  const rows = JSON.stringify({ repo: "a", status: "ok", lock, agents: tree([dirE("s", SHA)]), claude: null, prs: [], prTruncated: false });
  const out = sb.run(["fresh"], rows + "\n");
  assert.match(out.stdout, /^a\t判定不能 s 上流 取得エラー/);
});

test("fresh: 上流の問い合わせは変数渡し（expression も変数）", () => {
  const sb = sandbox([{ body: { data: { u0: { p: tree([]) } } } }]);
  const rows = JSON.stringify({ repo: "a", status: "ok", lock, agents: tree([dirE("s", SHA)]), claude: null, prs: [], prTruncated: false });
  const out = sb.run(["fresh"], rows + "\n");
  assert.match(out.stdout, /上流なし s Fandhe-AI\/up:skills\/s/);
  const a = sb.args(1);
  assert.ok(a.includes("e0=HEAD:skills") && a.includes("n0=up"));
  assert.ok(!a.find((x) => x.startsWith("query=")).includes("HEAD:skills"));
});

test("scan: 不正な名前では gh を 0 回呼ぶ", () => {
  const sb = sandbox([]);
  const r = sb.run(["scan"], "bad name\n../x\n$(id)\n;x\n");
  const rows = nd(r.stdout);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((x) => x.status === "unknown"));
  assert.equal(sb.count(), 0);
});

test("prs: 不正な番号・名前では gh を 0 回呼ぶ", () => {
  const sb = sandbox([]);
  const r = sb.run(["prs"], "a\t1;x\nb c\t2\na\t@file\na\t\n");
  assert.equal(nd(r.stdout).length, 4);
  assert.equal(sb.count(), 0);
});

test("prs: 20 件ずつに分け、番号は -F の変数で渡す", () => {
  const lines = Array.from({ length: 21 }, (_, i) => `r${i}\t${100 + i}`).join("\n") + "\n";
  const pr = { headRefOid: "h", mergeStateStatus: "CLEAN", autoMergeRequest: null, reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] },
    commits: { nodes: [{ commit: { oid: "h", statusCheckRollup: null } }] } };
  const d20 = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, { pullRequest: pr }]));
  const sb = sandbox([{ body: { data: d20 } }, { body: { data: { p0: { pullRequest: null } } } }]);
  const rows = nd(sb.run(["prs"], lines).stdout);
  assert.equal(rows.length, 21);
  assert.equal(sb.count(), 2);
  assert.ok(sb.args(1).includes("k0=100") && sb.args(1).includes("-F"));
  assert.equal(rows[0].status, "ok");
  assert.equal(rows[0].autoMerge, false);
  assert.equal(rows[20].status, "unknown");
});

test("使い方の誤りは exit 2", () => {
  const sb = sandbox([]);
  assert.equal(sb.run(["nope"], "").status, 2);
  assert.equal(sb.run([], "").status, 2);
});

test("スクリプトは query だけを発行する（mutation を含まない）", async () => {
  const { readFileSync } = await import("node:fs");
  const { SCAN } = await import("./lib.mjs");
  assert.ok(!/mutation|--method|-X /.test(readFileSync(SCAN, "utf8")));
});
