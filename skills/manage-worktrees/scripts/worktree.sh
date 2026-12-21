#!/usr/bin/env bash
# worktree.sh: main worktree 直下の _/worktrees/<slug> に git worktree を作り、一覧する。
# 使い方: worktree.sh create --slug S --purpose T [--issue R] [--branch B] [--base REF] [--tool N]
#         worktree.sh list [--json]
# - 前提: git と jq が使える。bash 3.2 と 5 の両方で動く
# - 終了コード: 0 成功 / 1 拒否・停止 / 2 使い方の誤り / 3 _/ が git に無視されていない（提案のみ・何も書かない）
# 詳細: references/scripts.md
set -euo pipefail
export LC_ALL=C

die() { echo "エラー: $*" >&2; exit 1; }
usage() { echo "使い方: worktree.sh create --slug S --purpose T [--issue R] [--branch B] [--base REF] [--tool N] | list [--json]" >&2; exit 2; }

command -v git >/dev/null 2>&1 || die "git が無い"
command -v jq >/dev/null 2>&1 || die "jq が無い"

# main worktree のルート（porcelain -z の先頭エントリ）を実体のパスで返す。-z は NUL 区切りでパスを引用しない。
main_root() {
  local rec first="" n=0 bare=0
  while IFS= read -r -d '' rec; do
    if [[ "${n}" -eq 0 ]]; then first="${rec}"; fi
    n=$((n + 1))
    [[ -n "${rec}" ]] || break
    [[ "${rec}" != bare ]] || bare=1
  done < <(git worktree list --porcelain -z 2>/dev/null)
  case "${first}" in
    "worktree "*) ;;
    *) die "main worktree を解決できない（git 2.36 以上が必要）" ;;
  esac
  [[ "${bare}" -eq 0 ]] || die "bare リポジトリは対象外"
  (cd -P -- "${first#worktree }" && pwd -P) || die "main worktree のパスへ移れない"
}

# 登録済み worktree に完全一致のパスがあるかを返す（porcelain -z で比較する）。
is_registered() {
  local rec
  while IFS= read -r -d '' rec; do
    [[ "${rec}" != "worktree $2" ]] || return 0
  done < <(git -C "$1" worktree list --porcelain -z 2>/dev/null)
  return 1
}

# 制御文字を空白に置き換える。
sanitize() { printf '%s' "$1" | tr '[:cntrl:]' ' '; }

# ディレクトリが symlink でも通常ディレクトリ以外でもないことを確かめる（無ければ通す）。
check_plain_dir() {
  if [[ -L "$1" ]]; then die "$1 は symlink のため拒否する"; fi
  if [[ -e "$1" && ! -d "$1" ]]; then die "$1 はディレクトリでない"; fi
}

cmd_create() {
  local slug="" purpose="" issue="" branch="" base="HEAD" tool="unknown" have_slug=0 have_purpose=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --slug|--purpose|--issue|--branch|--base|--tool)
        [[ $# -ge 2 ]] || usage
        case "$1" in
          --slug) slug="$2"; have_slug=1 ;;
          --purpose) purpose="$2"; have_purpose=1 ;;
          --issue) issue="$2" ;;
          --branch) branch="$2" ;;
          --base) base="$2" ;;
          --tool) tool="$2" ;;
        esac
        shift 2 ;;
      *) usage ;;
    esac
  done
  [[ "${have_slug}" -eq 1 && "${have_purpose}" -eq 1 ]] || usage

  [[ "${#slug}" -ge 1 && "${#slug}" -le 64 && "${slug}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || die "slug は英小文字・数字・- だけ（64 文字以内、先頭末尾の - 不可）"
  [[ "${#purpose}" -ge 1 && "${#purpose}" -le 1500 ]] || die "purpose は 1〜500 文字（UTF-8 で 1500 バイト以内）"
  if [[ "${purpose}" =~ [[:cntrl:]] ]]; then die "purpose に制御文字は使えない"; fi
  if [[ -n "${issue}" ]]; then
    [[ "${issue}" =~ ^[0-9]+$ || "${issue}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$ ]] || die "issue は N か owner/repo#N の形式"
  fi
  [[ "${tool}" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "tool は [A-Za-z0-9._-]{1,64}"
  [[ -n "${branch}" ]] || branch="wt/${slug}"
  [[ "${branch}" != -* ]] || die "branch が - で始まる"
  git check-ref-format --branch "${branch}" >/dev/null 2>&1 || die "不正なブランチ名: ${branch}"
  [[ "${base}" != -* ]] || die "base が - で始まる"

  local root
  root="$(main_root)"
  local base_sha
  base_sha="$(git rev-parse --verify --quiet "${base}^{commit}")" || die "base を commit に解決できない: ${base}"
  if git -C "${root}" show-ref --verify --quiet "refs/heads/${branch}"; then die "ブランチが既にある: ${branch}"; fi

  local d_us="${root}/_" d_wt="${root}/_/worktrees" d_meta="${root}/_/worktrees/.meta"
  local path="${d_wt}/${slug}" meta="${d_meta}/${slug}.json"
  check_plain_dir "${d_us}"; check_plain_dir "${d_wt}"; check_plain_dir "${d_meta}"

  local rc=0
  git -C "${root}" check-ignore -q -- "_/worktrees/${slug}" 2>/dev/null || rc=$?
  if [[ "${rc}" -eq 1 ]]; then
    local ex
    ex="$(git -C "${root}" rev-parse --git-path info/exclude)" || die "info/exclude を解決できない"
    case "${ex}" in /*) ;; *) ex="${root}/${ex}" ;; esac
    {
      echo "_/ が git に無視されていない。何も書かずに止まる。"
      echo "提案: ${ex} に次の 1 行を追記してから再実行する。"
      echo "_/"
    } >&2
    exit 3
  elif [[ "${rc}" -ne 0 ]]; then
    die "check-ignore の検査に失敗した（終了コード ${rc}）"
  fi

  if [[ -e "${path}" || -L "${path}" ]]; then die "作成先が既にある: ${path}"; fi
  if [[ -e "${meta}" || -L "${meta}" ]]; then die "メタ情報が既にある: ${meta}"; fi
  if is_registered "${root}" "${path}"; then die "worktree として登録済み: ${path}"; fi

  mkdir -p -- "${d_meta}"
  check_plain_dir "${d_us}"; check_plain_dir "${d_wt}"; check_plain_dir "${d_meta}"
  local real
  real="$(cd -P -- "${d_wt}" && pwd -P)" || die "_/worktrees を解決できない"
  [[ "${real}" == "${d_wt}" ]] || die "_/worktrees の実体が範囲外: ${real}"

  git -C "${root}" worktree add -b "${branch}" -- "${path}" "${base_sha}" >&2 || die "git worktree add に失敗した"

  local created tmp
  created="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  tmp="$(mktemp "${d_meta}/.${slug}.json.XXXXXX")" || die "worktree は作成済み（${path}）。メタ情報の一時ファイルを作れない"
  if jq -n --arg slug "${slug}" --arg path "${path}" --arg purpose "${purpose}" --arg issue "${issue}" \
      --arg branch "${branch}" --arg base "${base}" --arg baseSha "${base_sha}" --arg createdAt "${created}" --arg tool "${tool}" \
      '{schemaVersion:1, slug:$slug, path:$path, purpose:$purpose, issue:(if $issue=="" then null else $issue end),
        branch:$branch, base:$base, baseSha:$baseSha, createdAt:$createdAt, createdBy:$tool}' >"${tmp}" \
      && mv -- "${tmp}" "${meta}"; then
    printf 'path=%s\nmeta=%s\n' "${path}" "${meta}"
  else
    rm -f -- "${tmp}"
    die "worktree は作成済み（${path}）だがメタ情報を書けなかった。worktree は消していない"
  fi
}

cmd_list() {
  local json=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --json) json=1; shift ;;
      *) usage ;;
    esac
  done
  local root
  root="$(main_root)"
  git -C "${root}" worktree list --porcelain -z >/dev/null || die "git worktree list に失敗した"

  local rows="" seen="" idx=0
  local p="" head="" br="" det=0 bare=0 lck=0 prn=0 have=0
  local d_wt="${root}/_/worktrees" d_meta="${root}/_/worktrees/.meta"

  flush() {
    [[ "${have}" -eq 1 ]] || return 0
    local kind flags="" slug="" purpose="" issue="" created="" by="" mp mf brs
    if [[ "${idx}" -eq 0 ]]; then kind=main; else kind=unmanaged; fi
    if [[ "${idx}" -gt 0 && "${p}" == "${d_wt}/"* && "${p#"${d_wt}/"}" != */* ]]; then
      slug="${p#"${d_wt}/"}"
      mp="${d_meta}/${slug}.json"
      seen="${seen}${slug}"$'\n'
      if [[ -f "${mp}" ]]; then
        if mf="$(jq -r 'select(type=="object") | [.path // "", (.purpose // "" | tostring), (.issue // "" | tostring), (.createdAt // "" | tostring), (.createdBy // "" | tostring)] | map(gsub("[[:cntrl:]]"; " ")) | join("\u001f")' "${mp}" 2>/dev/null)" && [[ -n "${mf}" ]]; then
          local mpath
          IFS=$'\x1f' read -r mpath purpose issue created by <<<"${mf}" || true
          if [[ "${mpath}" == "${p}" ]]; then kind=managed; else kind=invalid-meta; purpose=""; issue=""; created=""; by=""; fi
        else
          kind=invalid-meta
        fi
      fi
    fi
    [[ "${bare}" -eq 1 ]] && flags="${flags}bare,"
    [[ "${lck}" -eq 1 ]] && flags="${flags}locked,"
    [[ "${prn}" -eq 1 ]] && flags="${flags}prunable,"
    flags="${flags%,}"
    if [[ "${det}" -eq 1 || -z "${br}" ]]; then brs="(detached)"; else brs="${br}"; fi
    rows="${rows}$(sanitize "${kind}")"$'\t'"$(sanitize "${p}")"$'\t'"$(sanitize "${brs}")"$'\t'"$(sanitize "${head}")"$'\t'"${flags}"$'\t'"$(sanitize "${slug}")"$'\t'"$(sanitize "${purpose}")"$'\t'"$(sanitize "${issue}")"$'\t'"$(sanitize "${created}")"$'\t'"$(sanitize "${by}")"$'\n'
    idx=$((idx + 1))
  }

  local line
  while IFS= read -r -d '' line; do
    case "${line}" in
      "worktree "*) flush; p="${line#worktree }"; head=""; br=""; det=0; bare=0; lck=0; prn=0; have=1 ;;
      "HEAD "*) head="${line#HEAD }"; head="${head:0:12}" ;;
      "branch "*) br="${line#branch }"; br="${br#refs/heads/}" ;;
      detached) det=1 ;;
      bare) bare=1 ;;
      locked*) lck=1 ;;
      prunable*) prn=1 ;;
      "") flush; have=0 ;;
    esac
  done < <(git -C "${root}" worktree list --porcelain -z)
  flush

  if [[ -d "${d_meta}" && ! -L "${d_meta}" ]]; then
    local f s
    for f in "${d_meta}"/*.json; do
      [[ -f "${f}" ]] || continue
      s="${f##*/}"; s="${s%.json}"
      if ! grep -Fxq -- "${s}" <<<"${seen}"; then
        rows="${rows}orphan-meta"$'\t'"$(sanitize "${d_wt}/${s}")"$'\t\t\t\t'"$(sanitize "${s}")"$'\t\t\t\t\n'
      fi
    done
  fi

  if [[ "${json}" -eq 1 ]]; then
    printf '%s' "${rows}" | jq -R -s 'split("\n") | map(select(length>0) | split("\t")) | map({kind:.[0], path:.[1], branch:.[2], head:.[3], flags:.[4], slug:.[5], purpose:.[6], issue:.[7], createdAt:.[8], createdBy:.[9]})'
  else
    printf 'kind\tpath\tbranch\thead\tflags\tslug\tpurpose\tissue\tcreatedAt\tcreatedBy\n%s' "${rows}"
  fi
}

[[ $# -ge 1 ]] || usage
sub="$1"; shift
case "${sub}" in
  create) cmd_create "$@" ;;
  list) cmd_list "$@" ;;
  *) usage ;;
esac
