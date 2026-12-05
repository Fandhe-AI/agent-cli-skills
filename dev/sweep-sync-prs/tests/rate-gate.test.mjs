// sweep-sync-prs の残量ゲート・rate limit 判定・保護ゲート・条件付き取得の回帰テスト（#1071）。
// api-budget.md と SKILL.md の関数定義をそのまま抜き出し、偽 gh（PATH 先頭）で bash 3.2 と PATH の bash で実行する。
// 実時間では待たない（rl_kind の now は引数で固定）。実物の gh は呼ばない。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const skillDir = join(root, ".claude", "skills", "sweep-sync-prs");
const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf8");
const budgetMd = readFileSync(join(skillDir, "references", "api-budget.md"), "utf8");

function extractFn(md, name) {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`${name}() {`));
  assert.notEqual(start, -1, `関数 ${name} が見つからない`);
  const end = lines.findIndex((l, i) => i > start && l === "}");
  assert.notEqual(end, -1, `関数 ${name} の終端が見つからない`);
  return lines.slice(start, end + 1).join("\n");
}
const fnSource = [
  extractFn(budgetMd, "rate_wait_secs"),
  extractFn(budgetMd, "rl_kind"),
  extractFn(budgetMd, "cond_get"),
  extractFn(skillMd, "protect_gate"),
].join("\n");

const bashes = ["/bin/bash", "bash"].filter((b) => spawnSync(b, ["-c", "true"]).status === 0);

const FAKE_GH = `#!/bin/sh
echo "$*" >> "$FAKE_DIR/calls.log"
case "$1 $2" in
  "api rate_limit") cat "$FAKE_DIR/rate_limit.out" 2>/dev/null; exit "$(cat "$FAKE_DIR/rate_limit.rc" 2>/dev/null || echo 0)" ;;
  "repo view") [ -f "$FAKE_DIR/repo_view.fail" ] && exit 1; cat "$FAKE_DIR/repo_view.out"; exit 0 ;;
  "api -i") cat "$FAKE_DIR/response.out" 2>/dev/null; exit "$(cat "$FAKE_DIR/response.rc" 2>/dev/null || echo 0)" ;;
esac
exit 99
`;

function sandbox({ response, rc = 0, repoView = "main\n", repoViewFail = false, rateLimit, rateLimitRc = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-gate-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(dir, "fns.sh"), fnSource);
  if (response !== undefined) writeFileSync(join(dir, "response.out"), response);
  writeFileSync(join(dir, "response.rc"), String(rc));
  writeFileSync(join(dir, "repo_view.out"), repoView);
  if (repoViewFail) writeFileSync(join(dir, "repo_view.fail"), "");
  if (rateLimit !== undefined) writeFileSync(join(dir, "rate_limit.out"), rateLimit);
  writeFileSync(join(dir, "rate_limit.rc"), String(rateLimitRc));
  const run = (bash, script, stdin = "") => {
    const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: dir, GH_TOKEN: "", GH_CONFIG_DIR: join(dir, "ghcfg"), HOME: dir };
    const guard = `[ "$(command -v gh)" = "${bin}/gh" ] || { echo "REAL GH"; exit 97; }`;
    const r = spawnSync(bash, ["-c", `${guard}\nsource "${dir}/fns.sh"\n${script}`], { env, input: stdin, encoding: "utf8" });
    assert.notEqual(r.status, 97, "偽 gh が PATH の先頭にない");
    return { out: r.stdout.trim(), status: r.status };
  };
  const calls = () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8") : "");
  return { run, calls, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function resp(status, headers, body = "") {
  return `HTTP/2.0 ${status}\r\n${headers.join("\r\n")}${headers.length ? "\r\n" : ""}\r\n${body}`;
}

function each(name, fn) {
  for (const bash of bashes) test(`${name} [${bash}]`, () => fn(bash));
}

function withBox(opts, fn) {
  const s = sandbox(opts);
  try { return fn(s); } finally { s.cleanup(); }
}

each("rate_wait_secs: 残量が閾値を割ると待つ", (bash) => {
  withBox({ rateLimit: "499 120\n" }, (s) => assert.equal(s.run(bash, "rate_wait_secs core 500").out, "125"));
});

each("rate_wait_secs: 十分・境界は 0、リセット済みは下限 30", (bash) => {
  withBox({ rateLimit: "5000 120\n" }, (s) => assert.equal(s.run(bash, "rate_wait_secs core 500").out, "0"));
  withBox({ rateLimit: "500 120\n" }, (s) => assert.equal(s.run(bash, "rate_wait_secs core 500").out, "0"));
  withBox({ rateLimit: "10 -50\n" }, (s) => assert.equal(s.run(bash, "rate_wait_secs core 500").out, "30"));
});

each("rate_wait_secs: 読み取り失敗・数字でない値は unknown", (bash) => {
  withBox({ rateLimit: "", rateLimitRc: 1 }, (s) => assert.equal(s.run(bash, "rate_wait_secs core 500").out, "unknown"));
  withBox({ rateLimit: "abc 10\n" }, (s) => assert.equal(s.run(bash, "rate_wait_secs core 500").out, "unknown"));
  withBox({ rateLimit: "5000 10\n" }, (s) => assert.equal(s.run(bash, "rate_wait_secs core x").out, "unknown"));
});

each("rl_kind: 403 と remaining 0（大文字混在）は limit、429 の retry-after、本文の secondary", (bash) => {
  withBox({}, (s) => {
    const primary = resp("403 Forbidden", ["X-Ratelimit-Remaining: 0", "X-RateLimit-Reset: 1100"], '{"message":"API rate limit exceeded"}');
    assert.equal(s.run(bash, "rl_kind 1000", primary).out, "limit 105");
    assert.equal(s.run(bash, "rl_kind 1000", resp("429 Too Many Requests", ["Retry-After: 120"])).out, "limit 120");
    assert.equal(s.run(bash, "rl_kind 1000", resp("403 Forbidden", [], '{"message":"You have exceeded a secondary rate limit"}')).out, "limit 60");
    assert.equal(s.run(bash, "rl_kind 1000", resp("403 Forbidden", ["Retry-After: 9999"])).out, "limit 3600");
    assert.equal(s.run(bash, "rl_kind 1000", resp("403 Forbidden", ["X-RateLimit-Remaining: 0", "X-RateLimit-Reset: 900"])).out, "limit 30");
  });
});

each("rl_kind: 権限不足の 403・404・200 は none", (bash) => {
  withBox({}, (s) => {
    assert.equal(s.run(bash, "rl_kind 1000", resp("403 Forbidden", ["X-RateLimit-Remaining: 4000"], '{"message":"Resource not accessible"}')).out, "none");
    assert.equal(s.run(bash, "rl_kind 1000", resp("404 Not Found", [])).out, "none");
    assert.equal(s.run(bash, "rl_kind 1000", resp("200 OK", ["X-RateLimit-Remaining: 0"])).out, "none");
  });
});

each("protect_gate: rate limit の 403 は判定不能（fail でも pass でもない）", (bash) => {
  withBox({ response: resp("403 Forbidden", ["X-Ratelimit-Remaining: 0", "X-Ratelimit-Reset: 4102444800"], "{}"), rc: 1 }, (s) => {
    assert.match(s.run(bash, "protect_gate repo-a").out, /^limit \d+$/);
  });
});

each("protect_gate: 429 は limit、権限不足の 403 は unknown 403", (bash) => {
  withBox({ response: resp("429 Too Many Requests", ["Retry-After: 120"]), rc: 1 }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "limit 120"));
  withBox({ response: resp("403 Forbidden", [], '{"message":"Must have admin"}'), rc: 1 }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown 403"));
});

each("protect_gate: 200 の fail と pass", (bash) => {
  withBox({ response: resp("200 OK", [], "[]") }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "fail checks=0 threadRes=false"));
  const rules = JSON.stringify([
    { type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } },
    { type: "pull_request", parameters: { required_review_thread_resolution: true } },
  ]);
  withBox({ response: resp("200 OK", [], rules) }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "pass"));
  const onlyChecks = JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } }]);
  withBox({ response: resp("200 OK", [], onlyChecks) }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "fail checks=1 threadRes=false"));
});

each("protect_gate: 本文の崩れ・404・5xx は unknown", (bash) => {
  withBox({ response: resp("200 OK", [], "not json") }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown parse"));
  withBox({ response: resp("200 OK", [], '{"message":"x"}') }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown parse"));
  withBox({ response: resp("404 Not Found", []), rc: 1 }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown 404"));
  withBox({ response: resp("502 Bad Gateway", []), rc: 1 }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown 502"));
  withBox({ response: "", rc: 1 }, (s) => assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown ?"));
});

each("protect_gate: gh repo view の失敗では rules/branches を呼ばない", (bash) => {
  withBox({ repoViewFail: true, response: resp("200 OK", [], "[]") }, (s) => {
    assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown repo-view");
    assert.ok(!s.calls().includes("api -i"), "rules/branches を呼んでいる");
  });
  withBox({ repoView: "\n", response: resp("200 OK", [], "[]") }, (s) => {
    assert.equal(s.run(bash, "protect_gate repo-a").out, "unknown default-branch");
    assert.ok(!s.calls().includes("api -i"));
  });
});

each("protect_gate: ブランチ名は URL エンコードして渡す", (bash) => {
  withBox({ repoView: "release/1.0\n", response: resp("200 OK", [], "[]") }, (s) => {
    s.run(bash, "protect_gate repo-a");
    assert.match(s.calls(), /rules\/branches\/release%2F1\.0/);
  });
});

each("cond_get: 304・200・limit・不正な etag", (bash) => {
  withBox({ response: resp("304 Not Modified", ['Etag: W/"abc"']), rc: 1 }, (s) => {
    assert.equal(s.run(bash, "cond_get repos/Fandhe-AI/x/pulls/1 'W/\"abc\"'").out, "304");
    assert.match(s.calls(), /-H If-None-Match: W\/"abc"/);
  });
  withBox({ response: resp("200 OK", ['Etag: "new1"'], '{"a":1}') }, (s) => {
    assert.equal(s.run(bash, "cond_get repos/Fandhe-AI/x/pulls/1").out, '200 "new1"\n{"a":1}');
    assert.ok(!s.calls().includes("If-None-Match"));
  });
  withBox({ response: resp("403 Forbidden", ["Retry-After: 30"]), rc: 1 }, (s) => {
    assert.equal(s.run(bash, "cond_get repos/Fandhe-AI/x/pulls/1").out, "limit 30");
  });
  withBox({ response: resp("200 OK", ["Etag: e"], "{}") }, (s) => {
    s.run(bash, "cond_get repos/Fandhe-AI/x/pulls/1 \"$(printf 'a\\nb')\"");
    assert.ok(!s.calls().includes("If-None-Match"), "改行入りの etag を付けている");
    s.run(bash, "cond_get repos/Fandhe-AI/x/pulls/1 'a b'");
    assert.ok(!s.calls().includes("If-None-Match"), "空白入りの etag を付けている");
  });
});

each("cond_get: repos/ 以外・空白入りの path は gh を呼ばない", (bash) => {
  withBox({ response: resp("200 OK", [], "{}") }, (s) => {
    assert.equal(s.run(bash, "cond_get user").out, "unknown path");
    assert.equal(s.run(bash, "cond_get 'repos/a b'").out, "unknown path");
    assert.equal(s.calls(), "");
  });
});

test("文書の契約: fail だけが不通過で、判定不能は不通過に数えない", () => {
  assert.match(skillMd, /「保護ゲートを通らない」のは `fail` だけ/);
  assert.match(skillMd, /`limit` と `unknown` は「判定不能」で、不通過とは数えず/);
  assert.match(skillMd, /判定不能のリポにも dispatch とマージ系操作はしない/);
});
