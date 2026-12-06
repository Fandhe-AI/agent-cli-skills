#!/usr/bin/env bash
# sh-compare.sh [--non-sh] [--only-diff] [--hint-presence] <old.awk> <new.awk>: 2 つの comment-scan.awk で追跡済みファイルの出力を比べる（読み取り専用・手で実行する）。
# - 対象: 既定は git ls-files の *.sh と *.bash。--non-sh は TRIM_EXT のうち sh・bash 以外（I5: sh 以外の出力は変えない）
# - 比べる出力: mode=strip・hint・scan・words を 1 ファイルずつ（`./` 前置で渡す）。--hint-presence は hint の 1:行,… を 1 に丸めて比べる。除外パスは trim-lib.sh の TRIM_EXCLUDE_RE
# - 出力: 1 ファイル 1 行（パス・strip の増減行数・hint の前後・scan・words の一致）→ 差のあるファイルの diff -u → 件数の要約
# - awk の実体は環境変数 AWK_BIN（既定 awk）。LC_ALL=C で流す
# - 終了コード: 0 差分なし / 1 差分あり / 2 使い方の誤り・実行の失敗（awk の異常終了を差分なしとは扱わない）
set -u
SELF="${BASH_SOURCE[0]}"; case "${SELF}" in */*) SELF="${SELF%/*}" ;; *) SELF="." ;; esac
HERE="$(cd "${SELF}" && pwd)" || { echo "エラー: スクリプトの場所を解決できない" >&2; exit 2; }
TOP="$(cd "${HERE}" && git rev-parse --show-toplevel)" || { echo "エラー: git リポジトリ内で実行する" >&2; exit 2; }
# shellcheck source=/dev/null
source "${TOP}/skills/comment-code/scripts/trim-lib.sh" || { echo "エラー: trim-lib.sh を読めない" >&2; exit 2; }

non_sh=0; only_diff=0; presence=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --non-sh) non_sh=1; shift ;;
    --only-diff) only_diff=1; shift ;;
    --hint-presence) presence=1; shift ;;
    --) shift; break ;;
    -*) echo "エラー: 未知のオプション: $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
[ "$#" -eq 2 ] || { echo "使い方: sh-compare.sh [--non-sh] [--only-diff] [--hint-presence] <old.awk> <new.awk>" >&2; exit 2; }
abs() { [ -r "$1" ] || { echo "エラー: $1 が読めない" >&2; return 1; }; printf '%s/%s\n' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")"; }
OLD="$(abs "$1")" || exit 2
NEW="$(abs "$2")" || exit 2
AWK_BIN="${AWK_BIN:-awk}"
command -v "${AWK_BIN}" >/dev/null 2>&1 || { echo "エラー: ${AWK_BIN} が見つからない" >&2; exit 2; }

cd "${TOP}" || exit 2
tmp="$(mktemp -d "${TMPDIR:-/tmp}/sh-compare.XXXXXX")" || exit 2
trap 'rm -rf -- "${tmp}"' EXIT
trim_list_files "${tmp}/list" '.' || { echo "エラー: git ls-files か grep が失敗" >&2; exit 2; }
if [ "${non_sh}" -eq 1 ]; then pick='^(.*)\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|rb|java|kt|swift|cs|php|c|cpp|h|hpp|jq)$'; else pick='^(.*)\.(sh|bash)$'; fi
files=(); n=0
while IFS= read -r -d '' f; do
  if [[ "${f}" =~ ${pick} ]]; then files[n]="${f}"; n=$((n + 1)); fi
done < "${tmp}/list"
[ "${n}" -gt 0 ] || { echo "エラー: 対象が 0 件" >&2; exit 2; }

# 第 1 引数: awk のパス、第 2 引数: mode、第 3 引数: ファイル、第 4 引数: 出力先。
emit() { LC_ALL=C "${AWK_BIN}" -v "mode=$2" -f "$1" -- "./$3" > "$4" 2> "${tmp}/err"; }
count() { awk -v c="$2" 'substr($0, 1, 1) == c { n++ } END { print n + 0 }' "$1"; }
hintof() { if [ -s "$1" ]; then tr '\n' ',' < "$1" | sed 's/,$//'; else printf '%s' '-'; fi; }

differ=0; hunks="${tmp}/hunks"; : > "${hunks}"
printf '比較: %s -> %s（awk: %s）対象 %d ファイル\n' "${OLD}" "${NEW}" "${AWK_BIN}" "${n}"
for f in "${files[@]}"; do
  d=0; row=''
  for m in strip hint scan words; do
    emit "${OLD}" "${m}" "${f}" "${tmp}/o.${m}" || { echo "エラー: ${OLD} が失敗（${m}: ${f}）" >&2; cat "${tmp}/err" >&2; exit 2; }
    emit "${NEW}" "${m}" "${f}" "${tmp}/n.${m}" || { echo "エラー: ${NEW} が失敗（${m}: ${f}）" >&2; cat "${tmp}/err" >&2; exit 2; }
    if [ "${m}" = hint ] && [ "${presence}" -eq 1 ]; then
      for s in o n; do LC_ALL=C sed -E 's/^1:[0-9]+(,[0-9]+)*(;[0-9]+)?$/1/' "${tmp}/${s}.hint" > "${tmp}/${s}.hint1" && mv "${tmp}/${s}.hint1" "${tmp}/${s}.hint" || exit 2; done
    fi
    if cmp -s "${tmp}/o.${m}" "${tmp}/n.${m}"; then same=1; else same=0; d=1; fi
    case "${m}" in
      strip)
        if [ "${same}" -eq 1 ]; then row="strip=0"; else
          diff "${tmp}/o.strip" "${tmp}/n.strip" > "${tmp}/d.strip"
          row="strip=+$(count "${tmp}/d.strip" '>')/-$(count "${tmp}/d.strip" '<')"
        fi ;;
      hint) row="${row}  hint=$(hintof "${tmp}/o.hint")->$(hintof "${tmp}/n.hint")" ;;
      *) if [ "${same}" -eq 1 ]; then row="${row}  ${m}=same"; else row="${row}  ${m}=DIFF"; fi ;;
    esac
    if [ "${same}" -eq 0 ]; then
      { printf '\n--- %s [%s]\n' "${f}" "${m}"; diff -u "${tmp}/o.${m}" "${tmp}/n.${m}" | tail -n +3; } >> "${hunks}"
    fi
  done
  if [ "${d}" -eq 1 ]; then differ=$((differ + 1)); fi
  if [ "${d}" -eq 1 ] || [ "${only_diff}" -eq 0 ]; then printf '%s%s  %s\n' "$([ "${d}" -eq 1 ] && echo '!' || echo ' ')" "${f}" "${row}"; fi
done
if [ "${differ}" -gt 0 ]; then cat "${hunks}"; fi
printf '\n要約: 対象 %d ファイル・差分あり %d ファイル\n' "${n}" "${differ}"
[ "${differ}" -eq 0 ]
