// fake-gh.mjs: guards-scan.sh のテスト用の偽 gh と実行ヘルパー。実物の gh には届かない（PATH の先頭に偽 gh・認証変数は空・設定ディレクトリは一時）。
// 偽 gh は引数を FAKE_LOG へ 1 呼び出し 1 行で記録し、graphql は n 回目に gql_<n>、rate_limit は rate の内容をそのまま出す。
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const SKILL_DIR = join(HERE, '..', '..', '..', '..', 'skills', 'setup-repo-guards')
export const SCAN = join(SKILL_DIR, 'scripts', 'guards-scan.sh')
export const JQ = join(SKILL_DIR, 'scripts', 'guards-classify.jq')

const pathBash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
// /bin/bash（macOS は 3.2）と PATH の bash を、実体で重複を除いて回す
function uniqueBashes(paths) {
  const seen = new Set()
  const out = []
  for (const p of paths) {
    if (!p || !existsSync(p)) continue
    const real = realpathSync(p)
    if (seen.has(real)) continue
    seen.add(real)
    out.push(p)
  }
  return out.length ? out : ['bash']
}
export const BASHES = uniqueBashes(['/bin/bash', pathBash])

const GH = `#!/bin/bash
echo "$*" >>"$FAKE_LOG"
case "$*" in
  *rate_limit*) cat "$FAKE_DIR/rate" ;;
  *graphql*)
    n=$(grep -c graphql "$FAKE_LOG")
    f="$FAKE_DIR/gql_$n"
    if [ -f "$f" ]; then cat "$f"; else printf 'HTTP/2.0 502 Bad Gateway\\r\\n\\r\\n{}'; fi ;;
  *) echo "unexpected gh call: $*" >&2; exit 1 ;;
esac
`

export function http(code, body) {
  return `HTTP/2.0 ${code} X\r\nContent-Type: application/json\r\n\r\n${typeof body === 'string' ? body : JSON.stringify(body)}`
}

// gql: n 回目の graphql 呼び出しが返す生の応答の配列。rate: rate_limit の応答本文。
// 戻り値は stdout・stderr・status・calls（偽 gh の呼び出し行）。
export function run(args, { stdin = '', gql = [], rate = '{}', bash = 'bash' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'guards-scan-test-'))
  try {
    writeFileSync(join(dir, 'gh'), GH)
    chmodSync(join(dir, 'gh'), 0o755)
    gql.forEach((raw, i) => writeFileSync(join(dir, `gql_${i + 1}`), raw))
    writeFileSync(join(dir, 'rate'), rate)
    writeFileSync(join(dir, 'log'), '')
    const env = {
      PATH: `${dir}:${process.env.PATH}`, HOME: dir, GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: dir,
      FAKE_DIR: dir, FAKE_LOG: join(dir, 'log'),
    }
    const probe = spawnSync(bash, ['-c', 'command -v gh'], { env, encoding: 'utf8' })
    if (probe.stdout.trim() !== join(dir, 'gh')) throw new Error('偽 gh が PATH の先頭に無い: 実物の gh に届く恐れ')
    const r = spawnSync(bash, [SCAN, ...args], { env, input: stdin, encoding: 'utf8' })
    const calls = readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
    return { stdout: r.stdout, stderr: r.stderr, status: r.status, calls }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const rows = (out) => out.split('\n').filter(Boolean).map((l) => JSON.parse(l))

// 1 リポジトリ分の正常な GraphQL data。over で上書きする。
export function repoData(over = {}) {
  return {
    nameWithOwner: 'o/r', isPrivate: false, isArchived: false, viewerPermission: 'ADMIN', isFork: false, forkingAllowed: true,
    mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: false, deleteBranchOnMerge: true, autoMergeAllowed: true,
    defaultBranchRef: { name: 'main', branchProtectionRule: null },
    rulesets: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          databaseId: 1, name: 'main-protection', target: 'BRANCH', enforcement: 'ACTIVE', source: { __typename: 'Repository' },
          bypassActors: { totalCount: 0 },
          rules: {
            pageInfo: { hasNextPage: false },
            nodes: [
              { type: 'DELETION', parameters: null },
              { type: 'REQUIRED_STATUS_CHECKS', parameters: { strictRequiredStatusChecksPolicy: false, requiredStatusChecks: [
                { context: 'ci', integrationId: 15368 }, { context: 'legacy', integrationId: null }] } },
            ],
          },
        },
        {
          databaseId: 2, name: 'tag-protection', target: 'TAG', enforcement: 'ACTIVE', source: { __typename: 'Repository' },
          bypassActors: { totalCount: 0 }, rules: { pageInfo: { hasNextPage: false }, nodes: [] },
        },
      ],
    },
    ...over,
  }
}
