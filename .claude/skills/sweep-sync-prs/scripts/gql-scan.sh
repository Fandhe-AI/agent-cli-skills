#!/bin/bash
# gql-scan.sh: sweep-sync-prs の棚卸しと鮮度判定を GraphQL の一括取得（エイリアス）で行う読み取り専用スクリプト。
# 使い方: gql-scan.sh scan | fresh | prs（入出力は references/api-budget.md「8」と SKILL.md Step 1）。
#   scan  stdin: リポ名（改行区切り）。stdout: リポごとの NDJSON（status は ok / unknown）。
#   fresh stdin: scan の NDJSON。stdout: "リポ名<TAB>判定" の行（最新 / 古い / 判定不能 / skillPath欠落 / 上流なし / スキル未導入 / 対象スキルなし）。
#   prs   stdin: "リポ名<TAB>PR 番号"。stdout: PR ごとの NDJSON（status は ok / unknown）。
# 契約: query だけを発行する。取得失敗・部分エラー・打ち切りは判定不能として出し、0 件・最新に倒さない。
#       問い合わせ本文に値を埋め込まず GraphQL 変数で渡す。各問い合わせの rateLimit は stderr へ出す。
# 終了コード: 0 は処理完了（判定不能の行を含み得る）、2 は使い方の誤り。分類は gql-classify.jq。

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OWNER="Fandhe-AI"
BATCH_SCAN=15
BATCH_UP=20
BATCH_PRS=20

SCAN_FRAG='lock: object(expression:"HEAD:skills-lock.json"){__typename ... on Blob{text isTruncated isBinary}} agents: object(expression:"HEAD:.agents/skills"){__typename ... on Tree{entries{name type oid}}} claude: object(expression:"HEAD:.claude/skills"){__typename ... on Tree{entries{name type oid}}} pullRequests(states:OPEN,first:100){totalCount pageInfo{hasNextPage} nodes{number headRefName title}}'
UP_FRAG='p: object(expression:$e__I__){__typename ... on Tree{entries{name type oid}}}'
PR_FRAG='pullRequest(number:$k__I__){headRefOid mergeStateStatus autoMergeRequest{enabledAt} reviewThreads(first:100){totalCount pageInfo{hasNextPage} nodes{isResolved}} commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage} nodes{__typename ... on CheckRun{name status conclusion} ... on StatusContext{context state}}}}}}}}'

TMP=""
cleanup() { [ -z "$TMP" ] || rm -rf "$TMP"; }
trap cleanup EXIT

valid_repo() {
  case "$1" in ''|.|..|*[!A-Za-z0-9._-]*) return 1 ;; esac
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

emit_unknown() {
  jq -nc --arg r "$1" --arg w "$2" '{repo: $r, status: "unknown", reason: $w}'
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
    for n in "${SCAN_BATCH[@]}"; do emit_unknown "$n" "分類の内部エラー"; done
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
      emit_unknown "$n" "不正なリポジトリ名（gh を呼ばない）"
    fi
  done
  [ "${#SCAN_BATCH[@]}" -eq 0 ] || scan_flush
}

# ---- fresh ----
UP_BATCH=()
up_flush() {
  local decl='$o:String!' sel='' i=0 k src parent rn out frag
  local args=(-f "o=$OWNER")
  local keys=""
  for k in "${UP_BATCH[@]}"; do
    src="${k%%$'\t'*}"
    parent="${k#*$'\t'}"
    rn="${src#Fandhe-AI/}"
    frag="${UP_FRAG//__I__/$i}"
    decl="$decl,\$n$i:String!,\$e$i:String!"
    sel="$sel u$i: repository(owner:\$o,name:\$n$i){$frag}"
    args+=(-f "n$i=$rn" -f "e$i=HEAD:$parent")
    i=$((i + 1))
  done
  keys="$(printf '%s\n' "${UP_BATCH[@]}" | jq -R 'split("\t") | {src: .[0], parent: .[1]}' | jq -sc .)"
  gql_call "query($decl){rateLimit{cost remaining resetAt}$sel}" "${args[@]}"
  out="$(printf '%s' "$GQL_BODY" | jq -c -R -s -L "$SCRIPT_DIR" --argjson keys "$keys" --arg code "$GQL_CODE" \
    'include "gql-classify"; upstream_rows($keys; $code)')" || out=""
  if [ -n "$out" ]; then
    printf '%s\n' "$out" >>"$TMP/ups.ndjson"
  else
    printf '%s\n' "$keys" | jq -c '.[] | . + {err: true, reason: "分類の内部エラー"}' >>"$TMP/ups.ndjson"
  fi
  UP_BATCH=()
}

cmd_fresh() {
  TMP="$(mktemp -d)" || { echo "mktemp に失敗" >&2; exit 1; }
  cat >"$TMP/rows.ndjson"
  : >"$TMP/ups.ndjson"
  local k
  while IFS= read -r k; do
    [ -n "$k" ] || continue
    UP_BATCH+=("$k")
    [ "${#UP_BATCH[@]}" -lt "$BATCH_UP" ] || up_flush
  done < <(jq -r -s -L "$SCRIPT_DIR" 'include "gql-classify"; needed[] | [.src, .parent] | @tsv' "$TMP/rows.ndjson")
  [ "${#UP_BATCH[@]}" -eq 0 ] || up_flush
  jq -r -s -L "$SCRIPT_DIR" --slurpfile ups "$TMP/ups.ndjson" 'include "gql-classify"; fresh_lines($ups)' "$TMP/rows.ndjson"
}

# ---- prs ----
PR_BATCH=()
prs_flush() {
  local decl='$o:String!' sel='' i=0 k repo num out frag keys
  local args=(-f "o=$OWNER")
  for k in "${PR_BATCH[@]}"; do
    repo="${k%%$'\t'*}"
    num="${k#*$'\t'}"
    frag="${PR_FRAG//__I__/$i}"
    decl="$decl,\$n$i:String!,\$k$i:Int!"
    sel="$sel p$i: repository(owner:\$o,name:\$n$i){$frag}"
    args+=(-f "n$i=$repo" -F "k$i=$num")
    i=$((i + 1))
  done
  keys="$(printf '%s\n' "${PR_BATCH[@]}" | jq -R 'split("\t") | {repo: .[0], number: (.[1] | tonumber)}' | jq -sc .)"
  gql_call "query($decl){rateLimit{cost remaining resetAt}$sel}" "${args[@]}"
  out="$(printf '%s' "$GQL_BODY" | jq -c -R -s -L "$SCRIPT_DIR" --argjson keys "$keys" --arg code "$GQL_CODE" \
    'include "gql-classify"; pr_rows($keys; $code)')" || out=""
  if [ -n "$out" ]; then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$keys" | jq -c '.[] | . + {status: "unknown", reason: "分類の内部エラー"}'
  fi
  PR_BATCH=()
}

cmd_prs() {
  local repo num
  while IFS=$'\t' read -r repo num || [ -n "$repo" ]; do
    num="${num%$'\r'}"
    [ -n "$repo" ] || continue
    if valid_repo "$repo" && case "$num" in ''|*[!0-9]*) false ;; *) true ;; esac; then
      PR_BATCH+=("$repo"$'\t'"$num")
      [ "${#PR_BATCH[@]}" -lt "$BATCH_PRS" ] || prs_flush
    else
      jq -nc --arg r "$repo" --arg n "$num" '{repo: $r, number: $n, status: "unknown", reason: "不正なリポジトリ名または PR 番号（gh を呼ばない）"}'
    fi
  done
  [ "${#PR_BATCH[@]}" -eq 0 ] || prs_flush
}

case "${1:-}" in
  scan) cmd_scan ;;
  fresh) cmd_fresh ;;
  prs) cmd_prs ;;
  *) echo "使い方: gql-scan.sh scan|fresh|prs（stdin から入力）" >&2; exit 2 ;;
esac
