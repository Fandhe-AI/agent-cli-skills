#!/bin/bash
# gql-scan.sh: sweep-main-red の棚卸しを GraphQL の一括取得（エイリアス）で行う読み取り専用スクリプト。
# 使い方: gql-scan.sh scan | runs | judge <runs の出力> | issues（入出力は SKILL.md Step 1）。
#   scan   stdin: リポ名（改行区切り）。stdout: リポごとの NDJSON（main-red:<ID> ラベルの open issue と管理対象の判定）。
#   runs   stdin: scan の NDJSON。stdout: (リポ, 監視ブランチ) ごとの NDJSON（HEAD の check suite と失敗した check run）。
#   judge  stdin: scan の NDJSON、引数: runs の出力のファイル。stdout: issue ごとの判定行（TSV）。gh を呼ばない。
#   issues stdin: "リポ名<TAB>issue 番号"。stdout: issue ごとの NDJSON（state・closedAt）。
# 契約: query だけを発行する。取得失敗・部分エラー・打ち切りは判定不能として出し、0 件・緑に倒さない。
#       問い合わせ本文に値を埋め込まず GraphQL 変数で渡す。各問い合わせの rateLimit は stderr へ出す。
# 終了コード: 0 は処理完了（判定不能の行を含み得る）、1 は judge の入力の誤り、2 は使い方の誤り。分類は gql-classify.jq。

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OWNER="Fandhe-AI"
BATCH_SCAN=15
BATCH_RUNS=10
BATCH_ISSUES=20

SCAN_FRAG='defaultBranchRef{name} labels(first:20,query:"main-red:"){pageInfo{hasNextPage} nodes{name issues(states:OPEN,first:20){pageInfo{hasNextPage} nodes{number title createdAt body author{__typename login}}}}}'
RUN_FRAG='ref(qualifiedName:$q__I__){target{__typename ... on Commit{oid committedDate checkSuites(first:50){pageInfo{hasNextPage} nodes{status conclusion branch{name} workflowRun{databaseId event workflow{databaseId name}} checkRuns(first:30,filterBy:{conclusions:[FAILURE,TIMED_OUT,CANCELLED,STARTUP_FAILURE,ACTION_REQUIRED,STALE]}){pageInfo{hasNextPage} nodes{name}}}}}}}'
ISSUE_FRAG='issue(number:$k__I__){state stateReason closedAt}'

valid_repo() {
  case "$1" in '' | . | .. | *[!A-Za-z0-9._-]*) return 1 ;; esac
  return 0
}

# 監視ブランチ名。gql-classify.jq の title_branch と同じ文字集合に限る（/ 始まり・終わり・.. ・// は拒否）。
valid_branch() {
  case "$1" in '' | /* | */ | *..* | *//* | *[!A-Za-z0-9._/-]*) return 1 ;; esac
  return 0
}

# GQL_CODE（HTTP status）と GQL_BODY（本文）を設定する。終了コードでは分岐しない（部分データでも exit 1 で本文が出る）。
gql_call() {
  local q="$1" raw
  shift
  raw="$(gh api graphql -i -f query="$q" "$@" 2>/dev/null)"
  GQL_CODE="$(printf '%s\n' "$raw" | awk 'NR==1{print $2}')"
  GQL_BODY="$(printf '%s\n' "$raw" | awk 'f{print} /^\r?$/{f=1}')"
  printf '%s' "$GQL_BODY" | jq -r '.data.rateLimit? // empty | "rateLimit cost=\(.cost) remaining=\(.remaining) resetAt=\(.resetAt)"' >&2 2>/dev/null || true
}

json_array() {
  printf '%s\n' "$@" | jq -R . | jq -sc .
}

# ---- scan ----
SCAN_BATCH=()
scan_flush() {
  local decl='$o:String!' sel='' i=0 n out repos_json
  local args=(-f "o=$OWNER")
  for n in "${SCAN_BATCH[@]}"; do
    decl="$decl,\$n$i:String!"
    sel="$sel r$i: repository(owner:\$o,name:\$n$i){$SCAN_FRAG}"
    args+=(-f "n$i=$n")
    i=$((i + 1))
  done
  gql_call "query($decl){rateLimit{cost remaining resetAt}$sel}" "${args[@]}"
  repos_json="$(json_array "${SCAN_BATCH[@]}")"
  out="$(printf '%s' "$GQL_BODY" | jq -c -R -s -L "$SCRIPT_DIR" --argjson repos "$repos_json" --arg code "$GQL_CODE" \
    'include "gql-classify"; scan_rows($repos; $code)')" || out=""
  if [ -n "$out" ]; then
    printf '%s\n' "$out"
  else
    for n in "${SCAN_BATCH[@]}"; do jq -nc --arg r "$n" '{repo: $r, status: "unknown", reason: "分類の内部エラー"}'; done
  fi
  SCAN_BATCH=()
}

cmd_scan() {
  local n
  while IFS= read -r n || [ -n "$n" ]; do
    n="${n%$'\r'}"
    [ -n "$n" ] || continue
    if valid_repo "$n"; then
      SCAN_BATCH+=("$n")
      [ "${#SCAN_BATCH[@]}" -lt "$BATCH_SCAN" ] || scan_flush
    else
      jq -nc --arg r "$n" '{repo: $r, status: "unknown", reason: "不正なリポジトリ名（gh を呼ばない）"}'
    fi
  done
  [ "${#SCAN_BATCH[@]}" -eq 0 ] || scan_flush
}

# ---- runs ----
RUN_BATCH=()
runs_flush() {
  local decl='$o:String!' sel='' i=0 k repo br out frag keys
  local args=(-f "o=$OWNER")
  for k in "${RUN_BATCH[@]}"; do
    repo="${k%%$'\t'*}"
    br="${k#*$'\t'}"
    frag="${RUN_FRAG//__I__/$i}"
    decl="$decl,\$n$i:String!,\$q$i:String!"
    sel="$sel b$i: repository(owner:\$o,name:\$n$i){$frag}"
    args+=(-f "n$i=$repo" -f "q$i=refs/heads/$br")
    i=$((i + 1))
  done
  keys="$(printf '%s\n' "${RUN_BATCH[@]}" | jq -R 'split("\t") | {repo: .[0], branch: .[1]}' | jq -sc .)"
  gql_call "query($decl){rateLimit{cost remaining resetAt}$sel}" "${args[@]}"
  out="$(printf '%s' "$GQL_BODY" | jq -c -R -s -L "$SCRIPT_DIR" --argjson keys "$keys" --arg code "$GQL_CODE" \
    'include "gql-classify"; run_rows($keys; $code)')" || out=""
  if [ -n "$out" ]; then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$keys" | jq -c '.[] | . + {status: "unknown", reason: "分類の内部エラー"}'
  fi
  RUN_BATCH=()
}

cmd_runs() {
  local repo br
  while IFS=$'\t' read -r repo br; do
    [ -n "$repo" ] || continue
    if valid_repo "$repo" && valid_branch "$br"; then
      RUN_BATCH+=("$repo"$'\t'"$br")
      [ "${#RUN_BATCH[@]}" -lt "$BATCH_RUNS" ] || runs_flush
    else
      jq -nc --arg r "$repo" --arg b "$br" '{repo: $r, branch: $b, status: "unknown", reason: "不正なリポジトリ名またはブランチ名（gh を呼ばない）"}'
    fi
  done < <(jq -r -s -L "$SCRIPT_DIR" 'include "gql-classify"; run_targets[] | [.repo, .branch] | @tsv')
  [ "${#RUN_BATCH[@]}" -eq 0 ] || runs_flush
}

# ---- judge ----
cmd_judge() {
  local runs="${1:-}"
  [ -n "$runs" ] && [ -f "$runs" ] || { echo "judge: runs の出力ファイルを引数に渡す" >&2; exit 1; }
  jq -r -s -L "$SCRIPT_DIR" --slurpfile runs "$runs" 'include "gql-classify"; judge_lines($runs)' \
    || { echo "judge: 入力を解析できない（判定不能）" >&2; exit 1; }
}

# ---- issues ----
ISSUE_BATCH=()
issues_flush() {
  local decl='$o:String!' sel='' i=0 k repo num out frag keys
  local args=(-f "o=$OWNER")
  for k in "${ISSUE_BATCH[@]}"; do
    repo="${k%%$'\t'*}"
    num="${k#*$'\t'}"
    frag="${ISSUE_FRAG//__I__/$i}"
    decl="$decl,\$n$i:String!,\$k$i:Int!"
    sel="$sel i$i: repository(owner:\$o,name:\$n$i){$frag}"
    args+=(-f "n$i=$repo" -F "k$i=$num")
    i=$((i + 1))
  done
  keys="$(printf '%s\n' "${ISSUE_BATCH[@]}" | jq -R 'split("\t") | {repo: .[0], number: (.[1] | tonumber)}' | jq -sc .)"
  gql_call "query($decl){rateLimit{cost remaining resetAt}$sel}" "${args[@]}"
  out="$(printf '%s' "$GQL_BODY" | jq -c -R -s -L "$SCRIPT_DIR" --argjson keys "$keys" --arg code "$GQL_CODE" \
    'include "gql-classify"; issue_rows($keys; $code)')" || out=""
  if [ -n "$out" ]; then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$keys" | jq -c '.[] | . + {status: "unknown", reason: "分類の内部エラー"}'
  fi
  ISSUE_BATCH=()
}

cmd_issues() {
  local repo num
  while IFS=$'\t' read -r repo num || [ -n "$repo" ]; do
    num="${num%$'\r'}"
    [ -n "$repo" ] || continue
    if valid_repo "$repo" && case "$num" in '' | 0* | *[!0-9]*) false ;; *) true ;; esac; then
      ISSUE_BATCH+=("$repo"$'\t'"$num")
      [ "${#ISSUE_BATCH[@]}" -lt "$BATCH_ISSUES" ] || issues_flush
    else
      jq -nc --arg r "$repo" --arg n "$num" '{repo: $r, number: $n, status: "unknown", reason: "不正なリポジトリ名または issue 番号（gh を呼ばない）"}'
    fi
  done
  [ "${#ISSUE_BATCH[@]}" -eq 0 ] || issues_flush
}

case "${1:-}" in
  scan) cmd_scan ;;
  runs) cmd_runs ;;
  judge) cmd_judge "${2:-}" ;;
  issues) cmd_issues ;;
  *)
    echo "使い方: gql-scan.sh scan|runs|issues（stdin から入力）/ judge <runs の出力>（stdin に scan の出力）" >&2
    exit 2
    ;;
esac
