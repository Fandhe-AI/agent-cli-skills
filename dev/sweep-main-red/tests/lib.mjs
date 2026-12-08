// テスト共通: 偽 gh（PATH の先頭）と canned 応答の組み立て。実物の gh・認証・ネットワークには届かない。
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../../..");
export const SKILL_DIR = join(ROOT, ".claude/skills/sweep-main-red");
export const SCRIPTS = join(SKILL_DIR, "scripts");
export const SCAN = join(SCRIPTS, "gql-scan.sh");

const dirs = [];
process.on("exit", () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

export function tmp(prefix = "sweep-red-") {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const FAKE = `#!/bin/bash
d="$FAKE_DIR"
n=$(cat "$d/count" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$d/count"
printf '%s\\0' "$@" > "$d/args.$n"
[ -f "$d/resp.$n" ] || { echo "canned 応答なし" >&2; exit 1; }
cat "$d/resp.$n"
exit "$(cat "$d/rc.$n" 2>/dev/null || echo 0)"
`;

export function http(code, body) {
  return `HTTP/2.0 ${code} X\r\ncontent-type: application/json\r\n\r\n${typeof body === "string" ? body : JSON.stringify(body)}\n`;
}

// resps: [{code, body, rc}] を呼び出し順に返す偽 gh を用意する。
export function sandbox(resps) {
  const root = tmp();
  const bin = join(root, "bin");
  const fd = join(root, "fake");
  mkdirSync(bin);
  mkdirSync(fd);
  writeFileSync(join(bin, "gh"), FAKE);
  chmodSync(join(bin, "gh"), 0o755);
  resps.forEach((r, i) => {
    writeFileSync(join(fd, `resp.${i + 1}`), http(r.code ?? 200, r.body));
    if (r.rc) writeFileSync(join(fd, `rc.${i + 1}`), String(r.rc));
  });
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: fd, GH_TOKEN: "", GITHUB_TOKEN: "", GH_CONFIG_DIR: join(root, "ghcfg"), HOME: root };
  return {
    root,
    env,
    run(args, input, bash = "bash") {
      return spawnSync(bash, [SCAN, ...args], { input, env, encoding: "utf8" });
    },
    count() { return existsSync(join(fd, "count")) ? Number(readFileSync(join(fd, "count"), "utf8")) : 0; },
    args(n) { return readFileSync(join(fd, `args.${n}`), "utf8").split("\0").slice(0, -1); },
  };
}

export const nd = (s) => s.split("\n").filter(Boolean).map((l) => JSON.parse(l));

// gql-classify.jq の関数を -n で評価する。$in は JSON で渡す（--argjson）。
export function jq(filter, input = null) {
  const args = ["-c", "-L", SCRIPTS];
  if (input === null) args.push("-n");
  args.push(`include "gql-classify"; ${filter}`);
  const r = spawnSync("jq", args, { encoding: "utf8", input: input === null ? undefined : input });
  if (r.status !== 0) throw new Error(`jq 失敗: ${r.stderr}`);
  return r.stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

// 実行できる bash（/bin/bash 3.2 と PATH の bash）。
export const bashes = ["/bin/bash", "bash"].filter((b) => spawnSync(b, ["-c", "true"]).status === 0);

// 応答の部品
export const M = (id) => `<!-- main-red-issue:${id} -->`;
export const K_F = "<!-- main-red-kind:failure -->";
export const K_U = "<!-- main-red-kind:unverified -->";
export const BY = "<!-- main-red-by:9001-1 -->";
export const bot = { __typename: "Bot", login: "github-actions" };
export function issueNode(o = {}) {
  return {
    number: 5, title: "main の CI が失敗: CI", createdAt: "2026-12-01T00:00:00Z", author: bot,
    body: `${M("123")}\n${K_F}\n${BY}\n本文\n\n- 実行: https://github.com/Fandhe-AI/example/actions/runs/777\n`, ...o,
  };
}
export function repoVal(issues = [issueNode()], o = {}) {
  return {
    defaultBranchRef: { name: "main" },
    labels: { pageInfo: { hasNextPage: false }, nodes: [{ name: "main-red:123", issues: { pageInfo: { hasNextPage: false }, nodes: issues } }] },
    ...o,
  };
}
export function suite(o = {}) {
  return {
    status: "COMPLETED", conclusion: "FAILURE", branch: { name: "main" },
    workflowRun: { databaseId: 900, event: "push", workflow: { databaseId: 123, name: "CI" } },
    checkRuns: { pageInfo: { hasNextPage: false }, nodes: [{ name: "test (macos-latest)" }] }, ...o,
  };
}
export function refVal(suites = [suite()], o = {}) {
  return { ref: { target: { __typename: "Commit", oid: "a".repeat(40), committedDate: "2026-12-01T00:00:00Z",
    checkSuites: { pageInfo: { hasNextPage: false }, nodes: suites } } }, ...o };
}
