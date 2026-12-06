// gql-classify.jq の分類表（null とエラーの区別・fail-closed）を行ごとに固定する。
import test from "node:test";
import assert from "node:assert/strict";
import { jq } from "./lib.mjs";

const SHA = "a".repeat(40);
const SHB = "b".repeat(40);
const q = (v) => JSON.stringify(v);
const one = (f) => jq(f)[0];

test("batch_failure: 2xx の部分データ・path 付き error は失敗にしない", () => {
  const body = q(q({ data: { r0: null }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] }));
  assert.equal(one(`${body} | batch_failure("200")`), null);
});

for (const [name, code, raw, expect] of [
  ["空本文", "200", "", "応答が JSON でない"],
  ["非 JSON", "200", "oops", "応答が JSON でない"],
  ["data なし", "200", '{"errors":[]}', "data が無い"],
  ["path なし error", "200", '{"data":{},"errors":[{"type":"X"}]}', "path の無い error"],
  ["RATE_LIMITED", "200", '{"data":{},"errors":[{"type":"RATE_LIMITED","path":["r0"]}]}', "RATE_LIMITED"],
  ["403", "403", '{"data":{}}', "HTTP 403"],
  ["429", "429", '{"data":{}}', "HTTP 429"],
  ["503", "503", "", "HTTP 503"],
  ["status 空", "", "", "HTTP ?"],
]) {
  test(`batch_failure: ${name}`, () => {
    assert.equal(one(`${q(raw)} | batch_failure(${q(code)})`), expect);
  });
}

test("alias_errors: path[0] のエイリアスだけを集める", () => {
  const b = { errors: [{ path: ["r1"] }, { path: ["r1", "lock"] }, { path: ["r0"] }] };
  assert.deepEqual(one(`${q(b)} | alias_errors`), ["r0", "r1"]);
});

test("lock_state: 行ごとの分類", () => {
  const ok = { __typename: "Blob", text: '{"skills":{"a":{}}}', isTruncated: false, isBinary: false };
  assert.equal(one(`null | lock_state | .state`), "none");
  assert.equal(one(`${q(ok)} | lock_state | .state`), "ok");
  for (const bad of [
    { __typename: "Tree" },
    { ...ok, isTruncated: true },
    { ...ok, isBinary: true },
    { ...ok, text: null },
    { ...ok, text: "not json" },
    { ...ok, text: '{"skills":[]}' },
    { ...ok, text: '{"x":1}' },
  ]) assert.equal(one(`${q(bad)} | lock_state | .state`), "unknown", JSON.stringify(bad));
});

test("lock_rows: Fandhe-AI 由来だけを許可リストで検証する", () => {
  const skills = {
    good: { source: "Fandhe-AI/up", skillPath: "skills/good/SKILL.md" },
    ext: { source: "other/up", skillPath: "skills/ext/SKILL.md" },
    "bad name": { source: "Fandhe-AI/up", skillPath: "skills/x/SKILL.md" },
    dots: { source: "Fandhe-AI/up", skillPath: "skills/../x/SKILL.md" },
    abs: { source: "Fandhe-AI/up", skillPath: "/skills/x" },
    dbl: { source: "Fandhe-AI/up", skillPath: "skills//x" },
    badsrc: { source: "Fandhe-AI/a b", skillPath: "skills/x" },
    nopath: { source: "Fandhe-AI/up" },
    num: { source: "Fandhe-AI/up", skillPath: 5 },
  };
  const rows = Object.fromEntries(one(`${q(skills)} | lock_rows`).map((r) => [r.name, r]));
  assert.equal(rows.ext, undefined);
  assert.equal(rows.good.ok, true);
  assert.equal(rows.nopath.ok, true);
  assert.equal(rows.nopath.sp, "");
  for (const n of ["bad name", "dots", "abs", "dbl", "badsrc", "num"]) assert.equal(rows[n].ok, false, n);
});

test("tree_lookup: 親・entries の分類", () => {
  const tree = (entries) => ({ __typename: "Tree", entries });
  const t = (parent) => one(`${q(parent)} | tree_lookup("x")`);
  assert.equal(t(null), "404");
  assert.equal(t({ __typename: "Blob" }), "unknown notree");
  assert.equal(t(tree([])), "404");
  assert.equal(t(tree([{ name: "y", type: "tree", oid: SHA }])), "404");
  assert.equal(t(tree([{ name: "x", type: "tree", oid: SHA }])), SHA);
  assert.equal(t(tree([{ name: "x", type: "tree", oid: "zz" }])), "unknown oid");
  assert.equal(t(tree([{ name: "x", type: "blob", mode: 40960, oid: SHA }])), "unknown type");
  assert.equal(t(tree([{ name: "x", type: "commit", oid: SHA }])), "unknown type");
  assert.equal(t({ __typename: "Tree" }), "unknown notree");
});

test("up_target: skillPath の分解", () => {
  assert.deepEqual(one(`"skills/foo/SKILL.md" | up_target`), { parent: "skills", base: "foo", dir: "skills/foo" });
  assert.deepEqual(one(`"foo/SKILL.md" | up_target`), { parent: "", base: "foo", dir: "foo" });
  assert.equal(one(`"SKILL.md" | up_target`), null);
});

test("is_sync_pr: head 前方一致とタイトル一致の和集合", () => {
  assert.equal(one(`{headRefName:"chore/skills-update-20261201",title:"x"} | is_sync_pr`), true);
  assert.equal(one(`{headRefName:"feat/x",title:"chore: エージェントスキルを最新に更新"} | is_sync_pr`), true);
  assert.equal(one(`{headRefName:"chore/submodule-update-1",title:"docs"} | is_sync_pr`), false);
});

test("is_submodule_pr: head 前方一致だけで判定し、タイトルは見ない", () => {
  assert.equal(one(`{headRefName:"chore/submodule-update-20261205",title:"x"} | is_submodule_pr`), true);
  assert.equal(one(`{headRefName:"feat/x",title:"chore: submodule を最新に更新"} | is_submodule_pr`), false);
  assert.equal(one(`{headRefName:"chore/skills-update-1",title:"エージェントスキルを最新に更新"} | is_submodule_pr`), false);
});

const scanBody = (r0) => q(JSON.stringify({ data: { r0 } }));
const okRepo = { lock: null, agents: null, claude: null, pullRequests: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [
  { number: 1, headRefName: "chore/skills-update-1", title: "a" }, { number: 2, headRefName: "feat/x", title: "b" }] } };

test("scan_rows: 正常・同期 PR だけに絞る・lock null は ok のまま", () => {
  const r = one(`${scanBody(okRepo)} | scan_rows(["a"]; "200")`);
  assert.equal(r.status, "ok");
  assert.deepEqual(r.prs.map((p) => p.number), [1]);
  assert.equal(r.prTruncated, false);
  assert.equal(r.lock, null);
});

test("scan_rows: submodule 更新 PR は subPrs に入り、prs には入らない", () => {
  const nodes = [
    { number: 1, headRefName: "chore/skills-update-1", title: "a" },
    { number: 2, headRefName: "feat/x", title: "b" },
    { number: 3, headRefName: "chore/submodule-update-20261205", title: "chore: submodule を最新に更新" },
  ];
  const repo = { ...okRepo, pullRequests: { ...okRepo.pullRequests, nodes } };
  const r = one(`${scanBody(repo)} | scan_rows(["a"]; "200")`);
  assert.deepEqual(r.prs.map((p) => p.number), [1]);
  assert.deepEqual(r.subPrs, [{ number: 3, headRefName: "chore/submodule-update-20261205", title: "chore: submodule を最新に更新" }]);
});

test("scan_rows: head が submodule 更新でタイトルが同期 PR 風でも subPrs だけに入る", () => {
  const nodes = [{ number: 4, headRefName: "chore/submodule-update-1", title: "chore: エージェントスキルを最新に更新" }];
  const repo = { ...okRepo, pullRequests: { ...okRepo.pullRequests, nodes } };
  const r = one(`${scanBody(repo)} | scan_rows(["a"]; "200")`);
  assert.deepEqual(r.prs, []);
  assert.deepEqual(r.subPrs.map((p) => p.number), [4]);
});

test("scan_rows: submodule 更新 PR だけのリポは prs が空で subPrs に出る", () => {
  const nodes = [{ number: 9, headRefName: "chore/submodule-update-1", title: "t" }];
  const repo = { ...okRepo, pullRequests: { ...okRepo.pullRequests, nodes } };
  const r = one(`${scanBody(repo)} | scan_rows(["a"]; "200")`);
  assert.deepEqual(r.prs, []);
  assert.deepEqual(r.subPrs.map((p) => p.number), [9]);
});

test("scan_rows: 同期 PR だけのリポは subPrs が空", () => {
  assert.deepEqual(one(`${scanBody(okRepo)} | scan_rows(["a"]; "200")`).subPrs, []);
});

test("scan_rows: unknown 行の形は変わらず subPrs を持たない", () => {
  const rows = jq(`${q(JSON.stringify({ data: { r0: null }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] }))} | scan_rows(["a"]; "200")`);
  assert.deepEqual(rows[0], { repo: "a", status: "unknown", reason: "取得エラー" });
});

test("scan_rows: hasNextPage は打ち切りとして報告する", () => {
  const repo = { ...okRepo, pullRequests: { ...okRepo.pullRequests, pageInfo: { hasNextPage: true } } };
  assert.equal(one(`${scanBody(repo)} | scan_rows(["a"]; "200")`).prTruncated, true);
});

test("scan_rows: alias の error・null は unknown、他リポは影響しない", () => {
  const raw = q(JSON.stringify({ data: { r0: null, r1: okRepo }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] }));
  const rows = jq(`${raw} | scan_rows(["a","b"]; "200")`);
  assert.deepEqual(rows.map((r) => r.status), ["unknown", "ok"]);
});

test("scan_rows: r<添字> が欠けた repository も unknown（0 件にしない）", () => {
  const rows = jq(`${q(JSON.stringify({ data: {} }))} | scan_rows(["a"]; "200")`);
  assert.equal(rows[0].status, "unknown");
});

test("scan_rows: バッチ全体の失敗は全リポ unknown", () => {
  const rows = jq(`"" | scan_rows(["a","b"]; "502")`);
  assert.deepEqual(rows.map((r) => r.status), ["unknown", "unknown"]);
});

const tree = (entries) => ({ __typename: "Tree", entries });
const dirE = (name, oid) => ({ name, type: "tree", oid });
const lockOf = (skills) => ({ __typename: "Blob", isTruncated: false, isBinary: false, text: JSON.stringify({ skills }) });
const skill = { source: "Fandhe-AI/up", skillPath: "skills/s/SKILL.md" };
const row = (o) => ({ repo: "d", status: "ok", lock: lockOf({ s: skill }), agents: tree([dirE("s", SHA)]), claude: null, ...o });
const up = (tr, extra) => ({ src: "Fandhe-AI/up", parent: "skills", err: false, tree: tr, ...extra });
const fresh = (rows, ups) => jq(`${q(rows)} | fresh_lines(${q(ups)})`);

test("fresh_lines: 最新・古い", () => {
  assert.deepEqual(fresh([row()], [up(tree([dirE("s", SHA)]))]), ["d\t最新 s"]);
  assert.deepEqual(fresh([row()], [up(tree([dirE("s", SHB)]))]), [`d\t古い s 上流 ${SHB.slice(0, 7)} 下流 ${SHA.slice(0, 7)}`]);
});

test("fresh_lines: 下流は .agents が 404 のときだけ .claude を見る", () => {
  const r = row({ agents: tree([]), claude: tree([dirE("s", SHA)]) });
  assert.deepEqual(fresh([r], [up(tree([dirE("s", SHA)]))]), ["d\t最新 s"]);
  const r2 = row({ agents: tree([{ name: "s", type: "blob", mode: 40960, oid: SHA }]), claude: tree([dirE("s", SHA)]) });
  assert.match(fresh([r2], [up(tree([dirE("s", SHA)]))])[0], /判定不能 s 下流 unknown type/);
});

test("fresh_lines: 下流が両方 404 は判定不能", () => {
  const r = row({ agents: null, claude: null });
  assert.match(fresh([r], [up(tree([dirE("s", SHA)]))])[0], /判定不能 s 下流 404/);
});

test("fresh_lines: 上流なし・判定不能・上流取得エラー", () => {
  assert.deepEqual(fresh([row()], [up(tree([]))]), ["d\t上流なし s Fandhe-AI/up:skills/s"]);
  assert.deepEqual(fresh([row()], [up(null)]), ["d\t上流なし s Fandhe-AI/up:skills/s"]);
  assert.match(fresh([row()], [up(tree([{ name: "s", type: "commit", oid: SHA }]))])[0], /判定不能 s 上流 unknown type/);
  assert.match(fresh([row()], [up(null, { err: true })])[0], /判定不能 s 上流 取得エラー/);
  assert.match(fresh([row()], [])[0], /判定不能 s 上流 取得エラー/);
});

test("fresh_lines: lock の状態", () => {
  assert.deepEqual(fresh([row({ lock: null })], []), ["d\tスキル未導入（lock なし）"]);
  assert.match(fresh([row({ lock: { __typename: "Tree" } })], [])[0], /^d\t判定不能: /);
  assert.deepEqual(fresh([row({ lock: lockOf({}) })], []), ["d\t対象スキルなし"]);
  assert.deepEqual(fresh([row({ lock: lockOf({ x: { source: "other/y", skillPath: "a/b" } }) })], []), ["d\t対象スキルなし"]);
  assert.deepEqual(fresh([row({ lock: lockOf({ s: { source: "Fandhe-AI/up" } }) })], []), ["d\tskillPath欠落 s Fandhe-AI/up"]);
  assert.deepEqual(fresh([row({ lock: lockOf({ s: { source: "Fandhe-AI/up", skillPath: "../x/SKILL.md" } }) })], []), ["d\t判定不能 s lock の値が不正"]);
});

test("fresh_lines: 壊れた lock エントリは判定不能（対象スキルなしにしない）", () => {
  for (const v of [null, 5, "str", [], { source: 5, skillPath: "a/b" }, { skillPath: "a/b" }]) {
    assert.deepEqual(fresh([row({ lock: lockOf({ s: v }) })], []), ["d\t判定不能 s lock の値が不正"], JSON.stringify(v));
  }
  assert.deepEqual(
    fresh([row({ lock: lockOf({ x: { source: "other/y", skillPath: "a/b" }, s: null }) })], []),
    ["d\t判定不能 s lock の値が不正"],
  );
});

test("fresh_lines: 取得に失敗したリポは判定不能（最新に倒さない）", () => {
  assert.deepEqual(fresh([{ repo: "d", status: "unknown", reason: "取得エラー" }], []), ["d\t判定不能: 取得エラー"]);
});

test("fresh_lines: タブ・改行・CR を含むキー名でも 1 行 1 判定で偽の最新行を作れない", () => {
  for (const name of ["a\t最新 s", "a\n d\t最新 s", "a\r最新", "a\u0001b", "a\u007fb"]) {
    for (const sk of [skill, { source: "Fandhe-AI/up" }, { source: 5, skillPath: "x/y" }, null]) {
      const out = fresh([row({ lock: lockOf({ [name]: sk }), agents: tree([dirE(name, SHA)]) })], [up(tree([dirE(name, SHA)]))]);
      assert.equal(out.length, 1);
      assert.match(out[0], /^d\t[^\t\r\n]*$/, JSON.stringify(out));
      assert.match(out[0], /不正な名前/);
    }
  }
});

test("needed: 上流の (src, parent) を重複なしで集める", () => {
  const rows = [row(), row({ repo: "e" }), row({ repo: "f", status: "unknown", reason: "x" })];
  assert.deepEqual(one(`${q(rows)} | needed`), [{ src: "Fandhe-AI/up", parent: "skills" }]);
});

const pr = (o = {}, ctx = []) => ({
  headRefOid: "h1", mergeStateStatus: "CLEAN", autoMergeRequest: { enabledAt: "t" },
  reviewThreads: { totalCount: 2, pageInfo: { hasNextPage: false }, nodes: [{ isResolved: true }, { isResolved: false }] },
  commits: { nodes: [{ commit: { oid: "h1", statusCheckRollup: { state: "SUCCESS", contexts: { pageInfo: { hasNextPage: false }, nodes: ctx } } } }] },
  ...o,
});
const run = (name, status, conclusion) => ({ __typename: "CheckRun", name, status, conclusion });

test("pr_summary: 失敗・pending・Bugbot・スレッド・auto-merge", () => {
  const s = one(`${q(pr({}, [run("ci", "COMPLETED", "FAILURE"), run("lint", "IN_PROGRESS", null), run("Cursor Bugbot", "COMPLETED", "SUCCESS"),
    { __typename: "StatusContext", context: "legacy", state: "PENDING" }, run("ok", "COMPLETED", "SUCCESS")]))} | pr_summary`);
  assert.deepEqual(s.failing, ["ci"]);
  assert.deepEqual(s.pending, ["lint", "legacy"]);
  assert.equal(s.unresolvedThreads, 1);
  assert.equal(s.autoMerge, true);
  assert.deepEqual(s.bugbot, { present: true, status: "COMPLETED", conclusion: "SUCCESS", onHead: true });
  assert.equal(s.truncated, false);
});

test("pr_summary: auto-merge なし・Bugbot なし", () => {
  const s = one(`${q(pr({ autoMergeRequest: null }, []))} | pr_summary`);
  assert.equal(s.autoMerge, false);
  assert.equal(s.bugbot.present, false);
});

test("pr_summary: 最新コミットが HEAD でなければ Bugbot は HEAD に対する結果なし", () => {
  const p = pr({ headRefOid: "h2" }, [run("Cursor Bugbot", "COMPLETED", "SUCCESS")]);
  const s = one(`${q(p)} | pr_summary`);
  assert.deepEqual(s.bugbot, { present: false, status: null, conclusion: null, onHead: false });
});

test("pr_summary: hasNextPage は truncated", () => {
  const p = pr({ reviewThreads: { totalCount: 150, pageInfo: { hasNextPage: true }, nodes: [] } });
  assert.equal(one(`${q(p)} | pr_summary`).truncated, true);
  const p2 = pr();
  p2.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
  assert.equal(one(`${q(p2)} | pr_summary`).truncated, true);
});

test("pr_rows: PR が null・alias error は unknown", () => {
  const raw = q(JSON.stringify({ data: { p0: { pullRequest: null }, p1: null }, errors: [{ path: ["p1"] }] }));
  const rows = jq(`${raw} | pr_rows([{repo:"a",number:1},{repo:"b",number:2}]; "200")`);
  assert.deepEqual(rows.map((r) => r.status), ["unknown", "unknown"]);
});
