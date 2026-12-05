# snapshot-synth.jq — 旧来の REST 形フィクスチャ（prview・check-runs・status・statuses・reviews・graphql の threads）から、
# observe-pr.sh が使う PrObserveSnapshot の GraphQL 応答を 1 ページで合成する（gh-observe-stub.mjs が使う。ファイル名が *.test.mjs に一致しないため node --test に拾われない）。
# 入力: --slurpfile で crt（check-runs-total の total_count だけのフィクスチャ。check-runs が無いときはその件数ぶんの成功 check-run を作る）・pv（prview の応答）・cr（check-runs の各ページ）・st（status / statuses の各ページ）・rv（reviews の各ページ）・th（graphql の threads の応答）
def up: if type == "string" then ascii_upcase else . end;
def author($l): if ($l | type) == "string" and ($l | endswith("[bot]")) then {__typename: "Bot", login: ($l | rtrimstr("[bot]"))} elif $l == null then null else {__typename: "User", login: $l} end;
# prview のフィクスチャが無いテスト（threads など）は、固定の head の PR とみなす
($pv[0] // {headRefOid: ([range(20) | "a1"] | join(""))}) as $p
| ([$cr[] | (.check_runs // [])[]] | if length == 0 and ($crt | length) > 0 then [range(0; $crt[0].total_count) | {id: (1000 + .), name: "dummy\(.)", status: "completed", conclusion: "success", app: {id: 1, slug: "github-actions"}}] else . end) as $runs
| [$st[] | (if type == "array" then .[] else (.statuses // [])[] end)] as $sts
| [$rv[] | (if type == "array" then .[] else empty end)] as $revs
| ($th[0].data.repository.pullRequest.reviewThreads // {nodes: [], pageInfo: {hasNextPage: false, endCursor: null}}) as $thr
| if ($th[0].errors // null) != null then $th[0] else {data: {repository: {pullRequest: {
    state: ($p.state // "OPEN"), headRefOid: $p.headRefOid, mergeable: ($p.mergeable // "UNKNOWN"),
    headRefName: ($p.headRefName // null), baseRefName: ($p.baseRefName // null), isCrossRepository: ($p.isCrossRepository // false),
    commits: {nodes: [{commit: {oid: $p.headRefOid, statusCheckRollup: (if $wc == 1 then {contexts: {pageInfo: {hasNextPage: false, endCursor: null}, nodes:
        ([$runs[] | {__typename: "CheckRun", databaseId: .id, name: .name, status: (.status | up), conclusion: (.conclusion | up),
                      checkSuite: {databaseId: (.check_suite.id // null), app: (if .app == null then null else {databaseId: .app.id, slug: .app.slug} end)}}]
          + [$sts[] | {__typename: "StatusContext", context: .context, state: (.state | up), createdAt: (.created_at // ((.id // 0) | tostring | ("0000000000000000" + .) | .[-16:]))}])}} else null end)}}]},
    reviews: {pageInfo: {hasNextPage: false, endCursor: null},
              nodes: [$revs[] | {author: author(.user.login), state: .state, commit: {oid: .commit_id}}]},
    reviewThreads: $thr
  }}}} end
