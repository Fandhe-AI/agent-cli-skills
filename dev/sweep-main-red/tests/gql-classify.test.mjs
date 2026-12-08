// gql-classify.jq の回帰テスト: main-red-issue の管理対象の判定（目印・作成者・ラベル）と、HEAD の push run による状態の判定。
// 取得失敗・打ち切りが判定不能に倒れ、0 件・緑に数えないこと。
import test from "node:test";
import assert from "node:assert/strict";
import { jq, M, K_F, K_U, BY, issueNode, repoVal, suite, refVal } from "./lib.mjs";

const lit = (v) => JSON.stringify(v);
const raw = (v) => lit(typeof v === "string" ? v : JSON.stringify(v));
const scanRows = (body, repos = ["x"], code = "200") => jq(`${raw(body)} | scan_rows(${lit(repos)}; ${lit(code)})`);
const runRows = (body, keys = [{ repo: "x", branch: "main" }], code = "200") => jq(`${raw(body)} | run_rows(${lit(keys)}; ${lit(code)})`);
const judge = (scan, runs) => jq(`${lit(scan)} | judge(${lit(runs)})`);
const info = (node, id = "123") => jq(`${lit(node)} | issue_info(${lit(id)})`)[0];

test("label_id: main-red:<数字 1〜15 桁> だけを ID にする（大文字小文字は区別しない）", () => {
  const cases = [["main-red:123", "123"], ["Main-Red:42", "42"], ["main-red:" + "9".repeat(15), "9".repeat(15)],
    ["main-red:" + "9".repeat(16), null], ["main-red:", null], ["main-red:12a", null], ["xmain-red:1", null],
    ["main-red:1 ", null], ["main-red-notify", null], [null, null]];
  for (const [name, want] of cases) assert.equal(jq(`${lit(name)} | label_id`)[0], want, String(name));
});

// 上流 main-red-issue/tests/cases-marker.inc の形。どれも管理対象にしない。
const notManaged = {
  "2 行目": `x\n${M(123)}\n${K_F}\n${BY}\nx`,
  "空行の後": `\n${M(123)}\n${K_F}\n${BY}\nx`,
  "末尾の行": `x\n${K_F}\n${BY}\n${M(123)}`,
  "引用": `> ${M(123)}\n> ${K_F}\n> ${BY}\nx`,
  "引用（空白なし）": `>${M(123)}\n${K_F}\n${BY}\nx`,
  "コードブロック": "```\n" + `${M(123)}\n${K_F}\n${BY}\n` + "```",
  "インデントのコード": `    ${M(123)}\n${K_F}\n${BY}\nx`,
  "前に文字": `x${M(123)}\n${K_F}\n${BY}\nx`,
  "後に文字": `${M(123)} x\n${K_F}\n${BY}\nx`,
  "前に空白": ` ${M(123)}\n${K_F}\n${BY}\nx`,
  "2 回続く": `${M(123)}${M(123)}\n${K_F}\n${BY}\nx`,
  "別の workflow の ID": `${M(1234)}\n${K_F}\n${BY}\nx`,
  "ID の前方一致": `${M(12)}\n${K_F}\n${BY}\nx`,
  "本文なし": null,
};
for (const [name, body] of Object.entries(notManaged)) {
  test(`issue_info: 目印が ${name} なら管理対象にしない`, () => {
    const r = info(issueNode({ body }));
    assert.equal(r.managed, false);
    assert.match(r.why, /目印と一致しない/);
  });
}

test("issue_info: 作成者が github-actions[bot] でなければ管理対象にしない", () => {
  for (const author of [{ __typename: "User", login: "github-actions" }, { __typename: "Bot", login: "other" }, null]) {
    const r = info(issueNode({ author }));
    assert.equal(r.managed, false);
    assert.match(r.why, /作成者/);
  }
});

test("issue_info: 種別は先頭のメタデータからだけ読む（\\r\\n も読む）", () => {
  const kind = (body) => info(issueNode({ body })).kind;
  assert.equal(kind(`${M(123)}\n${K_F}\nx`), "failure");
  assert.equal(kind(`${M(123)}\r\n${K_U}\r\nx\r\n追記`), "unverified");
  assert.equal(kind(`${M(123)}\n<!-- main-red-by:777-1 -->\n${K_F}\nx`), "failure");
  for (const b of [`${M(123)}\n${K_U}\nx\n${K_F}`, `${M(123)}\nx\n${K_F}`, `${M(123)}\n\n${K_F}`, `${M(123)}\n> ${K_F}`, `${M(123)}\n${K_F} x`]) {
    assert.notEqual(kind(b), "failure", b);
  }
  assert.equal(kind(`${M(123)}\nx`), "none");
});

test("issue_info: 題名から監視ブランチを読む。読めない形は null", () => {
  const br = (title) => info(issueNode({ title })).branch;
  assert.equal(br("main の CI が失敗: CI"), "main");
  assert.equal(br("release/1.0 の CI が検証されないまま終了: Build (x)"), "release/1.0");
  for (const t of ["main の CI が成功: CI", "main CI が失敗: CI", "../x の CI が失敗: CI", "/main の CI が失敗: CI",
    "a b の CI が失敗: CI", "main\t の CI が失敗: CI", null]) assert.equal(br(t), null, String(t));
});

test("issue_info: 通知時の run の ID は本文の「- 実行:」の行から読む（参考値）。本文そのものは出さない", () => {
  const r = info(issueNode());
  assert.equal(r.notifiedRunId, "777");
  assert.equal(r.body, undefined);
  assert.equal(info(issueNode({ body: `${M(123)}\n${K_F}\n- 実行: https://example.com/actions/runs/5` })).notifiedRunId, null);
});

test("issue_info: 題名の制御文字は出さない", () => {
  assert.equal(info(issueNode({ title: "main の CI が失敗: C\tI" })).title, "(不正な値)");
});

test("scan_rows: 正常。main-red: の形でないラベルは捨て、ID ごとに目印を照合する", () => {
  const v = repoVal([issueNode()]);
  v.labels.nodes.push({ name: "main-red:other", issues: { pageInfo: { hasNextPage: false }, nodes: [issueNode({ number: 9 })] } });
  v.labels.nodes.push({ name: "main-red:999", issues: { pageInfo: { hasNextPage: false }, nodes: [issueNode({ number: 10 })] } });
  const [r] = scanRows({ data: { r0: v } });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.labels, ["123", "999"]);
  assert.deepEqual(r.issues.map((i) => [i.number, i.workflowId, i.managed]), [[5, "123", true], [10, "999", false]]);
  assert.equal(r.truncated, false);
});

test("scan_rows: ラベル・issue の打ち切りは truncated", () => {
  const a = repoVal(); a.labels.pageInfo.hasNextPage = true;
  const b = repoVal(); b.labels.nodes[0].issues.pageInfo.hasNextPage = true;
  const c = repoVal(); c.labels.nodes[0].issues = null;
  for (const v of [a, b, c]) assert.equal(scanRows({ data: { r0: v } })[0].truncated, true);
});

test("scan_rows: バッチ全体の失敗・path の無い error・RATE_LIMITED・JSON でない応答は全リポ判定不能", () => {
  const cases = [
    [{ data: { r0: repoVal() } }, "403"],
    [{ data: { r0: repoVal() } }, ""],
    ["<html>", "200"],
    [{ errors: [{ message: "x" }] }, "200"],
    [{ data: { r0: repoVal() }, errors: [{ message: "x" }] }, "200"],
    [{ data: { r0: repoVal() }, errors: [{ type: "RATE_LIMITED", path: ["r0"] }] }, "200"],
  ];
  for (const [body, code] of cases) {
    const rows = scanRows(body, ["a", "b"], code);
    assert.deepEqual(rows.map((x) => x.status), ["unknown", "unknown"], JSON.stringify([body, code]));
  }
});

test("scan_rows: path 付き error・null・labels が無いリポだけ判定不能", () => {
  const rows = scanRows({ data: { r0: null, r1: repoVal(), r2: { defaultBranchRef: null, labels: null } }, errors: [{ type: "NOT_FOUND", path: ["r0"] }] }, ["a", "b", "c"]);
  assert.deepEqual(rows.map((x) => x.status), ["unknown", "ok", "unknown"]);
});

test("scan_rows: ラベルが無いリポは issue 0 件の ok（取得失敗と区別する）", () => {
  const [r] = scanRows({ data: { r0: { defaultBranchRef: { name: "main" }, labels: { pageInfo: { hasNextPage: false }, nodes: [] } } } });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.issues, []);
});

test("run_targets: 管理対象でブランチを読めた issue だけ、(リポ, ブランチ) の重複なし", () => {
  const rows = [
    { repo: "a", status: "ok", issues: [{ managed: true, branch: "main" }, { managed: true, branch: "main" }, { managed: false, branch: "main" }, { managed: true, branch: null }] },
    { repo: "b", status: "unknown" },
    { repo: "c", status: "ok", issues: [{ managed: false, branch: "dev" }] },
  ];
  assert.deepEqual(jq(`${lit(rows)} | run_targets`)[0], [{ repo: "a", branch: "main" }]);
});

test("run_rows: 正常・ブランチが無い・コミットでない・エラーは判定不能", () => {
  const keys = [{ repo: "a", branch: "main" }, { repo: "b", branch: "gone" }, { repo: "c", branch: "main" }, { repo: "d", branch: "main" }];
  const rows = runRows({
    data: { b0: refVal([suite(), { status: "COMPLETED", conclusion: "SUCCESS", workflowRun: null, checkRuns: null }]), b1: { ref: null },
      b2: { ref: { target: { __typename: "Tag" } } }, b3: null },
    errors: [{ type: "FORBIDDEN", path: ["b3"] }],
  }, keys);
  assert.deepEqual(rows.map((r) => [r.repo, r.status, r.reason ?? null]),
    [["a", "ok", null], ["b", "unknown", "ブランチが無い"], ["c", "unknown", "HEAD がコミットでない"], ["d", "unknown", "取得エラー"]]);
  assert.deepEqual(rows[0].suites, [{ workflowId: "123", workflowName: "CI", runId: "900", event: "push", branch: "main", status: "COMPLETED", conclusion: "FAILURE", failing: ["test (macos-latest)"], failingTruncated: false }]);
  assert.deepEqual(runRows({ data: {} }, keys.slice(0, 1), "502").map((r) => r.status), ["unknown"]);
});

const scanOk = (issues) => [{ repo: "a", status: "ok", issues, truncated: false }];
const iss = (o = {}) => ({ number: 5, workflowId: "123", managed: true, kind: "failure", branch: "main", notifiedRunId: "777", ...o });
const runOk = (suites, o = {}) => ({ repo: "a", branch: "main", status: "ok", head: "h", suites, suitesTruncated: false, ...o });
const s = (o = {}) => ({ workflowId: "123", workflowName: "CI", runId: "900", event: "push", branch: "main", status: "COMPLETED", conclusion: "FAILURE", failing: [], failingTruncated: false, ...o });
const state = (suites, o = {}) => judge(scanOk([iss()]), [runOk(suites, o)])[0];

test("judge: HEAD の push run の結論で状態を決める", () => {
  assert.equal(state([s({ conclusion: "SUCCESS" })]).state, "緑・close 待ち");
  assert.equal(state([s({ status: "IN_PROGRESS", conclusion: null })]).state, "実行中");
  assert.equal(state([s({ status: "QUEUED", conclusion: null })]).state, "実行中");
  const f = state([s({ failing: ["test (macos-latest)", "test (windows-latest)", "ci-complete"] })]);
  assert.equal(f.state, "失敗");
  assert.deepEqual(f.os, ["macos", "windows"]);
  for (const c of ["CANCELLED", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "STALE", "NEUTRAL", "SKIPPED", "未知"]) {
    const u = state([s({ conclusion: c })]);
    assert.equal(u.state, "未検証", c);
    assert.equal(u.conclusion, c);
  }
  for (const c of [null, ""]) assert.equal(state([s({ conclusion: c })]).state, "判定不能");
});

test("judge: 別の workflow・push 以外の run は数えない。push run が無ければ「HEAD に run なし」（緑にしない）", () => {
  assert.equal(state([s({ workflowId: "999", conclusion: "SUCCESS" })]).state, "HEAD に run なし");
  assert.equal(state([s({ event: "workflow_dispatch", conclusion: "SUCCESS" })]).state, "HEAD に run なし");
  assert.equal(state([]).state, "HEAD に run なし");
});

test("judge: 同じ sha の別ブランチの push run は数えない", () => {
  assert.equal(state([s({ runId: "1000", branch: "release/1.0", conclusion: "SUCCESS" }), s({ runId: "999" })]).state, "失敗");
  assert.equal(state([s({ branch: "release/1.0", conclusion: "SUCCESS" })]).state, "HEAD に run なし");
  assert.equal(state([s({ branch: null, conclusion: "SUCCESS" })]).state, "HEAD に run なし");
});

test("judge: 同じ workflow の push run が複数あれば run ID が最大のもの", () => {
  assert.equal(state([s({ runId: "1000", conclusion: "SUCCESS" }), s({ runId: "999" })]).state, "緑・close 待ち");
  assert.equal(state([s({ runId: "1000" }), s({ runId: "999", conclusion: "SUCCESS" })]).state, "失敗");
});

test("judge: run ID の無い suite は数えない（他の判定を止めない）", () => {
  assert.equal(state([s({ runId: null, conclusion: "FAILURE" }), s({ runId: "901", conclusion: "SUCCESS" })]).state, "緑・close 待ち");
  assert.equal(state([s({ runId: null })]).state, "HEAD に run なし");
  const two = judge([{ repo: "a", status: "ok", issues: [iss()], truncated: false }, { repo: "b", status: "ok", issues: [iss()], truncated: false }],
    [runOk([s({ runId: null })]), { ...runOk([s({ conclusion: "SUCCESS" })]), repo: "b" }]);
  assert.deepEqual(two.map((x) => [x.repo, x.state]), [["a", "HEAD に run なし"], ["b", "緑・close 待ち"]]);
});

test("judge: 緑なら通知の run（workflow_run）の結論を手がかりに出す", () => {
  const g = state([s({ conclusion: "SUCCESS" }), s({ workflowId: "55", workflowName: "main-red-notify", event: "workflow_run", conclusion: "FAILURE" })]);
  assert.deepEqual(g.notify, ["main-red-notify=FAILURE"]);
});

test("judge: 判定不能に倒す（打ち切り・run の取得失敗・ブランチ不明・リポの取得失敗）", () => {
  assert.equal(state([s({ conclusion: "SUCCESS" })], { suitesTruncated: true }).state, "判定不能");
  assert.equal(judge(scanOk([iss()]), [{ repo: "a", branch: "main", status: "unknown", reason: "取得エラー" }])[0].state, "判定不能");
  assert.equal(judge(scanOk([iss()]), [])[0].reason, "run を取得していない");
  assert.equal(judge(scanOk([iss({ branch: null })]), [])[0].state, "判定不能");
  assert.deepEqual(judge([{ repo: "a", status: "unknown", reason: "取得エラー" }], []).map((x) => x.state), ["判定不能"]);
  const t = judge([{ repo: "a", status: "ok", issues: [], truncated: true }], []);
  assert.deepEqual(t.map((x) => [x.number, x.state]), [[null, "判定不能"]]);
});

test("judge: 管理対象外は状態を判定せず理由だけ出す", () => {
  const r = judge(scanOk([iss({ managed: false, why: "作成者が github-actions[bot] でない" })]), [runOk([s({ conclusion: "SUCCESS" })])])[0];
  assert.equal(r.state, "管理対象外");
});

test("judge_lines: TSV 1 行。制御文字を含む値は出さない", () => {
  const scan = scanOk([iss()]);
  const lines = jq(`${lit(scan)} | judge_lines(${lit([runOk([s({ failing: ["a\tb", "c"] })])])}) | [.]`)[0];
  assert.equal(lines.length, 1);
  const cols = lines[0].split("\t");
  assert.equal(cols.length, 6);
  assert.deepEqual(cols.slice(0, 5), ["a", "#5", "失敗", "123", "900"]);
  assert.equal(cols[5], "(不正な値)");
});

test("issue_rows: state を返す。null・エラー・バッチの失敗は判定不能", () => {
  const keys = [{ repo: "a", number: 1 }, { repo: "b", number: 2 }, { repo: "c", number: 3 }];
  const rows = jq(`${raw({ data: { i0: { issue: { state: "CLOSED", stateReason: "COMPLETED", closedAt: "t" } }, i1: { issue: null }, i2: null }, errors: [{ path: ["i2"] }] })} | issue_rows(${lit(keys)}; "200")`);
  assert.deepEqual(rows.map((r) => [r.status, r.state ?? null]), [["ok", "CLOSED"], ["unknown", null], ["unknown", null]]);
  assert.deepEqual(jq(`${raw("")} | issue_rows(${lit(keys)}; "429")`).map((r) => r.status), ["unknown", "unknown", "unknown"]);
});

