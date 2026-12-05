#!/bin/bash
# guards-scan.sh: setup-repo-guards の読み取り（実在確認・ruleset 一覧・マージ設定・3 軸スイープ・classic BP の有無）を
# GraphQL のエイリアス一括取得で行う読み取り専用スクリプト。
# 使い方: guards-scan.sh scan | rate <core|graphql> <最小残量>
#   scan  stdin: owner/repo（改行区切り）。stdout: リポごとの NDJSON（status は ok / unknown / limit）。
#   rate  stdout: 1 行。待つ秒数（残量が最小未満）・0（足りる）・unknown（読めない）。
# 契約: query だけを発行する。取得失敗・部分エラー・打ち切り・null は unknown / limit とし、clean・0 件に倒さない。
#       問い合わせ本文に値を埋め込まず GraphQL 変数で渡す。各問い合わせの rateLimit は stderr へ出す。
#       実効ルール（rules/branches）・ruleset の詳細と書き込み・退避は REST のままで、このスクリプトは扱わない。
# 終了コード: 0 は処理完了（unknown / limit の行を含み得る）、2 は使い方の誤り。分類は guards-classify.jq。

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BATCH=10

FRAG='nameWithOwner isPrivate isArchived viewerPermission isFork forkingAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge autoMergeAllowed defaultBranchRef{name branchProtectionRule{id}} rulesets(first:100,includeParents:true){pageInfo{hasNextPage} nodes{databaseId name target enforcement source{__typename} bypassActors(first:1){totalCount} rules(first:100){pageInfo{hasNextPage} nodes{type parameters{... on RequiredStatusChecksParameters{strictRequiredStatusChecksPolicy requiredStatusChecks{context integrationId}}}}}}}'

# Step 0 と同じ許可形式（owner/repo。先頭 - ・余分な /・. と .. を拒否）
valid_repo() {
  local owner name
  case "$1" in ''|-*|*[!A-Za-z0-9._/-]*|*/*/*) return 1 ;; */*) ;; *) return 1 ;; esac
  owner="${1%%/*}"
  name="${1#*/}"
  case "$owner" in ''|*[!A-Za-z0-9-]*) return 1 ;; esac
  case "$name" in ''|.|..) return 1 ;; esac
  return 0
}

GQL_CODE=""; GQL_BODY=""; GQL_RAW=""
# 終了コードでは分岐しない（部分データでも exit 1 で本文が出る）。
gql_call() {
  local q="$1"
  shift
  GQL_RAW="$(gh api graphql -i -f query="$q" "$@" 2>/dev/null)"
  GQL_CODE="$(printf '%s\n' "$GQL_RAW" | awk 'NR==1{print $2}')"
  GQL_BODY="$(printf '%s\n' "$GQL_RAW" | awk 'f{print} /^\r?$/{f=1}')"
  printf '%s' "$GQL_BODY" | jq -r '.data.rateLimit? // empty | "rateLimit cost=\(.cost) remaining=\(.remaining) resetAt=\(.resetAt)"' >&2 2>/dev/null || true
}

emit_unknown() {
  jq -nc --arg r "$1" --arg w "$2" '{repo: $r, status: "unknown", reason: $w}'
}

BATCH_REPOS=()
flush() {
  local decl='' sel='' i=0 n out repos_json ra
  local args=()
  for n in "${BATCH_REPOS[@]}"; do
    decl="${decl:+$decl,}\$o$i:String!,\$n$i:String!"
    sel="$sel r$i: repository(owner:\$o$i,name:\$n$i){$FRAG}"
    args+=(-f "o$i=${n%%/*}" -f "n$i=${n#*/}")
    i=$((i + 1))
  done
  gql_call "query($decl){rateLimit{cost remaining resetAt}$sel}" "${args[@]}"
  repos_json="$(printf '%s\n' "${BATCH_REPOS[@]}" | jq -R . | jq -sc .)"
  out="$(printf '%s' "$GQL_BODY" | jq -c -R -s -L "$SCRIPT_DIR" --argjson repos "$repos_json" --arg code "$GQL_CODE" \
    'include "guards-classify"; scan_rows($repos; $code)')" || out=""
  if [ -n "$out" ]; then
    # 403 / 429 で retry-after が読めるときは limit に寄せ、wait（秒）を付ける
    ra="$(printf '%s\n' "$GQL_RAW" | awk 'tolower($1)=="retry-after:"{gsub(/\r/,"",$2); print $2; exit}')"
    case "$GQL_CODE" in
      403|429)
        case "$ra" in
          ''|*[!0-9]*) ;;
          *) out="$(printf '%s\n' "$out" | jq -c --arg w "$ra" 'if .status == "unknown" then .status = "limit" | .wait = ($w | tonumber) else . end')" ;;
        esac ;;
    esac
    printf '%s\n' "$out"
  else
    for n in "${BATCH_REPOS[@]}"; do emit_unknown "$n" "分類の内部エラー"; done
  fi
  BATCH_REPOS=()
}

cmd_scan() {
  local n
  while IFS= read -r n || [ -n "$n" ]; do
    n="${n%$'\r'}"
    [ -n "$n" ] || continue
    if valid_repo "$n"; then
      BATCH_REPOS+=("$n")
      [ "${#BATCH_REPOS[@]}" -lt "$BATCH" ] || flush
    else
      emit_unknown "$n" "不正なリポジトリ名（gh を呼ばない）"
    fi
  done
  [ "${#BATCH_REPOS[@]}" -eq 0 ] || flush
}

cmd_rate() {
  local res="$1" min="$2" rem reset now wait
  if [ "$res" = core ]; then
    # rate_limit は core を消費しない
    GQL_BODY="$(gh api rate_limit 2>/dev/null)"
    rem="$(printf '%s' "$GQL_BODY" | jq -r '.resources.core.remaining | select(type == "number")' 2>/dev/null)"
    reset="$(printf '%s' "$GQL_BODY" | jq -r '.resources.core.reset | select(type == "number")' 2>/dev/null)"
  else
    GQL_BODY="$(gh api graphql -f query='query{rateLimit{remaining resetAt}}' 2>/dev/null)"
    rem="$(printf '%s' "$GQL_BODY" | jq -r '.data.rateLimit.remaining | select(type == "number")' 2>/dev/null)"
    reset="$(printf '%s' "$GQL_BODY" | jq -r '.data.rateLimit.resetAt | select(type == "string") | fromdateiso8601' 2>/dev/null)"
  fi
  case "$rem" in ''|*[!0-9]*) echo unknown; return 0 ;; esac
  if [ "$rem" -ge "$min" ]; then echo 0; return 0; fi
  case "$reset" in ''|*[!0-9]*) echo unknown; return 0 ;; esac
  now="$(date +%s)"
  wait=$((reset - now))
  [ "$wait" -ge 30 ] || wait=30
  echo "$wait"
}

usage() { echo "使い方: guards-scan.sh scan | rate <core|graphql> <最小残量>" >&2; exit 2; }

case "${1:-}" in
  scan) [ "$#" -eq 1 ] || usage; cmd_scan ;;
  rate)
    [ "$#" -eq 3 ] || usage
    case "$2" in core|graphql) ;; *) usage ;; esac
    case "$3" in ''|*[!0-9]*) usage ;; esac
    cmd_rate "$2" "$3" ;;
  *) usage ;;
esac
