# guards-classify.jq: guards-scan.sh が使う GraphQL 応答の分類・正規化フィルタ（include 専用の純粋関数）。
# 取得失敗・部分エラー・打ち切り・null は unknown / limit に倒し、0 件・clean・BP なしと読まない（fail-closed）。
# sweep の各要素は ruleset-policy.md 手順 A の出力と同じキー・値の形（enum は小文字）。
# 使い方: jq -L <このディレクトリ> 'include "guards-classify"; ...'

# 入力は生の応答本文。バッチ全体の失敗なら {kind, reason}、そうでなければ null。
def batch_failure($code):
  (try fromjson catch null) as $b
  | if ($code | test("^2[0-9][0-9]$") | not) then {kind: "unknown", reason: "HTTP \(if $code == "" then "?" else $code end)"}
    elif ($b | type) != "object" then {kind: "unknown", reason: "応答が JSON でない"}
    elif ([$b.errors[]? | select(.type == "RATE_LIMITED")] | length) > 0 then {kind: "limit", reason: "RATE_LIMITED"}
    elif ($b.data | type) != "object" then {kind: "unknown", reason: "data が無い"}
    elif ([$b.errors[]? | select(((.path | type) != "array") or ((.path | length) == 0))] | length) > 0 then {kind: "unknown", reason: "path の無い error"}
    else null end;

def alias_errors:
  [.errors[]? | .path[0] | select(type == "string")] | unique;

def lc: if type == "string" then ascii_downcase else . end;

# 入力は rulesets.nodes の 1 要素（source が Repository のもの）。
def sweep_row:
  [.rules.nodes[]? | select(.type == "REQUIRED_STATUS_CHECKS") | .parameters] as $ps
  | [$ps[] | .requiredStatusChecks[]?] as $cs
  | {
      name: .name,
      enforcement: (.enforcement | lc),
      bypass: .bypassActors.totalCount,
      strict: ($ps | map(.strictRequiredStatusChecksPolicy) | first),
      total: ($cs | length),
      unbound: [$cs[] | select(.integrationId == null) | .context]
    };

# 入力は 1 リポジトリの data。unknown の理由（無ければ null）。
# 配列・pageInfo の欠落や null は 0 件と読まず unknown にする。
def branch_repo_rulesets:
  [.rulesets.nodes[] | select(type == "object" and .target == "BRANCH" and .source.__typename == "Repository")];

def repo_problem:
  if type != "object" then "取得エラー"
  elif (.nameWithOwner | type) != "string" then "リポジトリを取得できない"
  elif (.rulesets | type) != "object" then "rulesets を取得できない"
  elif (.rulesets.nodes | type) != "array" then "rulesets.nodes を取得できない"
  elif ([.rulesets.nodes[] | select(type != "object")] | length) > 0 then "rulesets の要素が不正"
  elif (.rulesets.pageInfo.hasNextPage | type) != "boolean" then "rulesets の pageInfo を取得できない"
  elif .rulesets.pageInfo.hasNextPage == true then "rulesets が打ち切られた"
  elif (.defaultBranchRef | type) != "object" then "既定ブランチを取得できない"
  elif ([branch_repo_rulesets[]
    | select((.rules | type) != "object"
      or (.rules.nodes | type) != "array"
      or (.rules.pageInfo.hasNextPage | type) != "boolean"
      or .rules.pageInfo.hasNextPage == true)] | length) > 0 then "rules が取得できないか打ち切られた"
  elif ([branch_repo_rulesets[]
    | select((.bypassActors.totalCount | type) != "number")] | length) > 0 then "bypassActors を取得できない（権限不足の可能性）"
  else null end;

# 入力は 1 リポジトリの data（repo_problem が null のもの）。
def ok_row($r):
  . as $x
  | {
      repo: $r, status: "ok",
      preflight: {
        full_name: $x.nameWithOwner, private: $x.isPrivate, archived: $x.isArchived,
        admin: (if $x.viewerPermission == null then null else $x.viewerPermission == "ADMIN" end), default_branch: $x.defaultBranchRef.name,
        fork: $x.isFork, allow_forking: $x.forkingAllowed
      },
      merge: {
        allow_squash_merge: $x.squashMergeAllowed, allow_merge_commit: $x.mergeCommitAllowed,
        allow_rebase_merge: $x.rebaseMergeAllowed, delete_branch_on_merge: $x.deleteBranchOnMerge,
        allow_auto_merge: $x.autoMergeAllowed
      },
      rulesets: [$x.rulesets.nodes[]? | {id: .databaseId, name, target: (.target | lc), enforcement: (.enforcement | lc), source: .source.__typename}],
      sweep: [$x.rulesets.nodes[]? | select(.target == "BRANCH" and .source.__typename == "Repository") | sweep_row],
      classic: (if $x.defaultBranchRef.branchProtectionRule != null then "present"
                elif $x.viewerPermission == "ADMIN" then "none"
                else "unknown" end),
      rest_fallback: [$x.rulesets.nodes[]? | select(.target == "BRANCH")
                      | if .source.__typename == "Organization" then {kind: "org-ruleset", id: .databaseId}
                        elif .source.__typename != "Repository" then {kind: "unknown-source", id: .databaseId, source: .source.__typename}
                        else empty end]
    };

# 入力は生の応答本文。リポジトリごとに 1 つの object を出す。
def scan_rows($repos; $code):
  . as $raw
  | batch_failure($code) as $f
  | if $f != null then ($repos[] | {repo: ., status: $f.kind, reason: "バッチ全体の失敗: \($f.reason)"})
    else
      ($raw | fromjson) as $b
      | ($b | alias_errors) as $ae
      | range(0; $repos | length) as $i
      | $repos[$i] as $r
      | $b.data["r\($i)"] as $x
      | if ($ae | index("r\($i)")) != null then {repo: $r, status: "unknown", reason: "取得エラー"}
        else ($x | repo_problem) as $p
          | if $p != null then {repo: $r, status: "unknown", reason: $p}
            else ($x | ok_row($r)) end
        end
    end;
