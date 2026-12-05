#!/bin/bash
# compare-rest-graphql.sh: guards-scan.sh scan の結果を、従来の REST 手順（Step 0・検証節の 4・手順 A・手順 B）の結果と突き合わせる開発用の読み取り専用ツール（配布外）。
# 使い方: compare-rest-graphql.sh <owner/repo>...
# 出力: リポごとに "MATCH <repo>" か "DIFF <repo>" と diff、続けて新旧の gh 呼び出し回数（REST / GraphQL）。差があれば終了コード 1。
# 契約: GET と query だけを発行する（PUT・PATCH・POST・DELETE は呼ばない）。org 継承 ruleset は REST の orgs/ 経路で読む。
# classic BP は有無（present / none / unknown）だけを比べる（present の詳細は SKILL.md の手順 B が REST で読む）。

SKILL_DIR="$(cd "$(dirname "$0")/../../../skills/setup-repo-guards" && pwd)"
SCAN="${SKILL_DIR}/scripts/guards-scan.sh"
[ "$#" -ge 1 ] || { echo "使い方: compare-rest-graphql.sh <owner/repo>..." >&2; exit 2; }

TMP="$(mktemp -d)" || exit 1
trap 'rm -rf "$TMP"' EXIT
REAL_GH="$(command -v gh)"
mkdir "$TMP/bin"
cat >"$TMP/bin/gh" <<EOF
#!/bin/bash
case "\$*" in *graphql*) echo graphql >>"\$GH_COUNT_LOG" ;; *) echo rest >>"\$GH_COUNT_LOG" ;; esac
exec "$REAL_GH" "\$@"
EOF
chmod +x "$TMP/bin/gh"
export GH_COUNT_LOG="$TMP/count"

rest_one() {
  local repo="$1" org="${1%%/*}" id src path db db_enc code
  gh api "repos/${repo}" --jq '{preflight: {full_name, private, archived, admin: .permissions.admin, default_branch, fork, allow_forking},
    merge: {allow_squash_merge, allow_merge_commit, allow_rebase_merge, delete_branch_on_merge, allow_auto_merge}}' >"$TMP/base.json" || return 1
  gh api --paginate --slurp "repos/${repo}/rulesets" >"$TMP/list.json" || return 1
  jq -c 'add // [] | [.[] | {id, name, target, enforcement, source: .source_type}] | sort_by(.id)' "$TMP/list.json" >"$TMP/rulesets.json"
  : >"$TMP/sweep.ndjson"
  jq -r 'add // [] | .[] | select(.target == "branch") | [(.id|tostring), .name, (.source_type // "unknown")] | @tsv' "$TMP/list.json" >"$TMP/branch-rulesets.tsv" || return 1
  while IFS=$'\t' read -r id _name src; do
    case "$src" in
      Repository) path="repos/${repo}/rulesets/${id}" ;;
      Organization) path="orgs/${org}/rulesets/${id}" ;;
      *) continue ;;
    esac
    gh api "$path" --jq '{
      name: .name, enforcement: .enforcement, bypass: (.bypass_actors | length),
      strict: ([.rules[]? | select(.type=="required_status_checks") | .parameters.strict_required_status_checks_policy] | first),
      total: ([.rules[]? | select(.type=="required_status_checks") | .parameters.required_status_checks[]?] | length),
      unbound: [.rules[]? | select(.type=="required_status_checks") | .parameters.required_status_checks[]? | select(.integration_id == null) | .context]
    }' >>"$TMP/sweep.ndjson" || return 1
  done <"$TMP/branch-rulesets.tsv"
  db="$(jq -r '.preflight.default_branch' "$TMP/base.json")"
  db_enc="$(printf '%s' "$db" | jq -sRr '@uri')"
  code="$(gh api -i "repos/${repo}/branches/${db_enc}/protection" 2>/dev/null | awk 'NR==1{print $2}')"
  case "$code" in 200) code=present ;; 404) code=none ;; *) code=unknown ;; esac
  jq -S -n --slurpfile b "$TMP/base.json" --slurpfile r "$TMP/rulesets.json" --slurpfile s "$TMP/sweep.ndjson" --arg c "$code" \
    '$b[0] + {rulesets: $r[0], sweep: ($s | sort_by(.name)), classic: $c}'
}

rc=0
: >"$TMP/count"
printf '%s\n' "$@" | PATH="$TMP/bin:$PATH" "$SCAN" scan >"$TMP/scan.ndjson" 2>/dev/null
gq_rest="$(grep -c '^rest$' "$TMP/count")"; gq_gql="$(grep -c '^graphql$' "$TMP/count")"
: >"$TMP/count"
for repo in "$@"; do
  PATH="$TMP/bin:$PATH" rest_one "$repo" >"$TMP/old.json" 2>/dev/null || { echo "REST 取得失敗 ${repo}"; rc=1; continue; }
  status="$(jq -r --arg r "$repo" 'select(.repo == $r) | .status' "$TMP/scan.ndjson")"
  if [ "$status" != ok ]; then echo "SCAN status=${status:-なし} ${repo}"; rc=1; continue; fi
  jq -S --arg r "$repo" 'select(.repo == $r) | {preflight, merge, rulesets: (.rulesets | sort_by(.id)), sweep: (.sweep | sort_by(.name)), classic}' "$TMP/scan.ndjson" >"$TMP/new.json"
  if diff "$TMP/old.json" "$TMP/new.json" >"$TMP/diff.txt"; then echo "MATCH ${repo}"; else echo "DIFF ${repo}"; cat "$TMP/diff.txt"; rc=1; fi
done
echo "gh 呼び出し 新(scan): REST=${gq_rest} GraphQL=${gq_gql} / 旧(REST 手順): REST=$(grep -c '^rest$' "$TMP/count") GraphQL=$(grep -c '^graphql$' "$TMP/count")（リポ ${#}件）"
exit "$rc"
