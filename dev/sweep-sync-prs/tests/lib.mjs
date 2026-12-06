// テスト共通: 偽 gh（PATH の先頭）と canned 応答の組み立て。実物の gh・認証・ネットワークには届かない。
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const SCRIPTS = resolve(here, "../../../.claude/skills/sweep-sync-prs/scripts");
export const SCAN = join(SCRIPTS, "gql-scan.sh");

const dirs = [];
process.on("exit", () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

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
  const root = mkdtempSync(join(tmpdir(), "sweep-gql-"));
  dirs.push(root);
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
    env,
    run(args, input, bash = "bash") {
      return spawnSync(bash, [SCAN, ...args], { input, env, encoding: "utf8" });
    },
    count() { return existsSync(join(fd, "count")) ? Number(readFileSync(join(fd, "count"), "utf8")) : 0; },
    args(n) { return readFileSync(join(fd, `args.${n}`), "utf8").split("\0").slice(0, -1); },
  };
}

export const nd = (s) => s.split("\n").filter(Boolean).map((l) => JSON.parse(l));

export function jq(filter) {
  const r = spawnSync("jq", ["-c", "-L", SCRIPTS, "-n", `include "gql-classify"; ${filter}`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`jq 失敗: ${r.stderr}`);
  return r.stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
