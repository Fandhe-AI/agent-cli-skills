#!/usr/bin/env bash
# スキル本文のツール中立性の静的検査（本リポジトリ専用）。
#
# 役割: skills/*/SKILL.md と skills/*/references/**/*.md が、特定の CLI
#   （Claude Code）にしか無い前提を書いていないかを検査する。
#   3 リポ共通の統一版 check-skill-structure.sh とは別に持ち、そちらは変えない。
# 検査内容:
#   1. 検出語（固定文字列）の混入。Claude Code 固有のツール名・変数・生成表記
#      （Agent ツール・Bash ツール・isolation: "worktree" 等）、特定ツールを主語にした
#      「Claude が」「Claude は」（「Claude Code が／は」には一致しない）と、
#      <root>/.claude/agents/**/*.md の frontmatter name: の値（委譲先の固有名）、
#      Explore Agent。固有名は語として一致させる（部分一致では拾わない）。
#   2. 各対象スキルの SKILL.md に「sandbox 環境での実行」を含む見出しがあること。
#   3. コードフェンスの中に、作業ディレクトリ相対の同梱スクリプトの探索
#      （skills/<名>/scripts/・.agents/skills/<名>/scripts/・.claude/skills/<名>/scripts/）が
#      あること（script-layout-search）。作業中の checkout にある同名ファイルが優先され、
#      信頼済みのスキルを別の場所から読んでいても checkout のコードが実行されるため。
#      照合付きの探索かを機械的に判定できないので、cwd 相対パスの出現そのものを検出する。
#      正しい書き方は SKILL.md のディレクトリ基準（.claude/rules/tool-neutral-skills.md）。
#      許可リスト（tool-neutral-script-layout-pending.txt。1 行 =「issue番号|ファイル|ブロックの指紋|行の内容」）に
#      ファイル・コードブロック全体の指紋・行の内容（前後の空白を除く）のすべてが一致する出現だけを pending に数え、
#      それ以外の出現は violations に数える（移行中のスキルに新しい出現が混ざっても止まる）。
#      スキルが存在するのに一致しない許可行は stale として violations に数える
#      （直した issue が自分の行を外す）。別の一覧は環境変数 TOOL_NEUTRAL_PENDING_FILE で指す。
# 境界: 節の中身の妥当性は見ない（レビューで見る）。除外スキルは検査しない。
# 許可: 行内に <!-- tool-neutral: allow --> がある行は違反に数えず allowed に数える。
# 出力: 違反ごとに「<相対パス>:<行>: <検出語>」、欠落ごとに「<相対パス>: missing sandbox section」、
#   一致ごとに「<相対パス>:<行>: script-layout-search」（許可リストにあれば末尾に
#   「(pending #<番号>)」）、stale ごとに「<相対パス>: stale script-layout allowlist (#<番号>)」、
#   最後に TOOL_NEUTRAL_RESULT violations=<N> missing_sandbox=<M> allowed=<K> pending=<P>。
# 終了コード: 既定（警告モード）は 0。--strict は N+M >= 1 で 1。
#   使い方の誤りと、grep / find / awk 自体の失敗は 2（検出なしに倒さない = fail-closed）。
# 前提: bash 3.2（macOS）と bash 5 の両方で動く。追加依存は grep・awk・find・sort のみ。
#
# 使い方: bash .github/scripts/check-tool-neutral.sh [--strict] [<リポジトリのルート>]
set -uo pipefail

# -w の語境界を日本語の直前直後でも安定させるため、バイト単位で照合する。
export LC_ALL=C

# 規約の適用外（Claude Code 専用）の 3 件だけを外す。init/update-codex・opencode は
# 自分の対象ツール名を書いてよいだけで、Claude Code 専用の記述の禁止と sandbox 節の必須は
# 適用されるため検査する（.claude/rules/tool-neutral-skills.md「適用範囲と例外」）。
EXCLUDED="implement-issue-tree init-claude update-claude"
MARKER='<!-- tool-neutral: allow -->'
# script-layout-search の許可リスト（1 行 =「issue番号|ファイル|ブロックの指紋|行の内容」。内容は前後の空白を除く。指紋はコードブロック全体の内容から決まり、違反の出力の「(block <指紋>)」で分かる）。
# 兄弟 issue が自分の行だけを消すので、1 出現ごとに 1 行にする（コンフリクトを避ける）。
PENDING_FILE="${TOOL_NEUTRAL_PENDING_FILE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/tool-neutral-script-layout-pending.txt}"
[ -f "${PENDING_FILE}" ] || { echo "check-tool-neutral: 許可リストが無い: ${PENDING_FILE}" >&2; exit 2; }
SCRIPT_LAYOUT_PENDING="$(cat "${PENDING_FILE}")" || { echo "check-tool-neutral: 許可リストを読めない" >&2; exit 2; }
# 行末の CR だけを正規化する（走査側の行も行末の CR だけを外す。行の途中の CR は内容として残す）。
SCRIPT_LAYOUT_PENDING="$(printf '%s\n' "${SCRIPT_LAYOUT_PENDING}" | sed 's/'"$(printf '\r')"'$//')" || { echo "check-tool-neutral: 許可リストの正規化に失敗" >&2; exit 2; }

# 許可行を pissue / ppath / phash / ptext へ分ける。先頭 3 区切りだけで分け、4 番目（行の内容）は
# 行末まで残す（IFS の read だと内容末尾の「|」が落ちる）。
split_pending() {
  local rest="$1"
  pissue="${rest%%|*}"
  if [ "${pissue}" = "${rest}" ]; then ppath=""; phash=""; ptext=""; return 0; fi
  rest="${rest#*|}"; ppath="${rest%%|*}"
  if [ "${ppath}" = "${rest}" ]; then phash=""; ptext=""; return 0; fi
  rest="${rest#*|}"; phash="${rest%%|*}"
  if [ "${phash}" = "${rest}" ]; then ptext=""; return 0; fi
  ptext="${rest#*|}"
}
TAB="$(printf '\t')"
NL='
'

die() {
  echo "check-tool-neutral: $*" >&2
  exit 2
}

# ファイルの bs〜be 行（CR 除去後）の SHA-256（16 進 64 桁）。衝突耐性のある指紋で許可済みブロックを結び付ける。
block_sha256() {
  local sum
  if command -v shasum >/dev/null 2>&1; then
    sum="$(sed -n "${2},${3}p" "$1" | awk '{ sub(/\r$/, ""); print }' | shasum -a 256)" || return 1
  else
    sum="$(sed -n "${2},${3}p" "$1" | awk '{ sub(/\r$/, ""); print }' | sha256sum)" || return 1
  fi
  printf '%s' "${sum%% *}"
}

strict=0
root_arg=""
for arg in "$@"; do
  case "${arg}" in
    --strict) strict=1 ;;
    -*) die "不明なオプション: ${arg}" ;;
    *)
      [ -z "${root_arg}" ] || die "ルートは 1 つだけ指定する"
      root_arg="${arg}"
      ;;
  esac
done

# ルートの解決: 引数 > カレント（skills/ があれば）> スクリプト位置の ../..
if [ -n "${root_arg}" ]; then
  [ -d "${root_arg}" ] || die "ルートが存在しない: ${root_arg}"
  root="$(cd "${root_arg}" && pwd)" || die "ルートへ移動できない: ${root_arg}"
elif [ -d skills ]; then
  root="$(pwd)"
else
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)" || die "ルートを解決できない"
fi
[ -d "${root}/skills" ] || die "skills/ が無い: ${root}"
cd "${root}" || die "ルートへ移動できない"

# --- 検出語の一覧を作る ---
# 形式: 「F<TAB>語」= 固定文字列の部分一致、「W<TAB>語」= 語として一致。
terms=""
add_term() { terms="${terms}$1${TAB}$2${NL}"; }
for t in 'Agent ツール' 'subagent_type' 'AskUserQuestion' 'ExitPlanMode' '$ARGUMENTS' '${CLAUDE_' \
  'Co-Authored-By: Claude' 'Generated with [Claude Code]' \
  'isolation: "worktree"' 'Bash ツール' 'Claude が' 'Claude は'; do
  add_term F "${t}"
done
add_term W 'Explore Agent'

# 委譲先の固有名: frontmatter（先頭の --- から次の ---）の name: の値だけを拾う。
if [ -d .claude/agents ]; then
  agent_files="$(find .claude/agents -type f -name '*.md' | sort)" || die "find .claude/agents が失敗"
  while IFS= read -r f; do
    [ -n "${f}" ] || continue
    names="$(awk '
      NR == 1 { if ($0 != "---") exit; infm = 1; next }
      infm && $0 == "---" { exit }
      infm && /^name:/ {
        v = $0; sub(/^name:[ \t]*/, "", v); gsub(/["\047\r]/, "", v); sub(/[ \t]+$/, "", v)
        if (v != "") print v
      }' "${f}")" || die "awk が失敗: ${f}"
    while IFS= read -r n; do
      [ -n "${n}" ] && add_term W "${n}"
    done <<EOT_NAMES
${names}
EOT_NAMES
  done <<EOT_AGENTS
${agent_files}
EOT_AGENTS
fi

# --- 対象ファイルの検査 ---
violations=0
missing=0
used_pending="${NL}"   # 消費済みの許可行の番号（1 行 1 出現）。
allowed_lines="${NL}"   # 許可された行の「ファイル:行」。同じ行の複数語は 1 件に数える。
allowed=0
pending=0
out=""

skill_dirs="$(find skills -mindepth 1 -maxdepth 1 -type d | sort)" || die "find skills が失敗"
while IFS= read -r dir; do
  [ -n "${dir}" ] || continue
  skill="${dir#skills/}"
  case " ${EXCLUDED} " in *" ${skill} "*) continue ;; esac
  [ -f "${dir}/SKILL.md" ] || continue

  files="${dir}/SKILL.md"
  if [ -d "${dir}/references" ]; then
    refs="$(find "${dir}/references" -type f -name '*.md' | sort)" || die "find ${dir}/references が失敗"
    [ -z "${refs}" ] || files="${files}${NL}${refs}"
  fi

  # sandbox 見出し: grep の終了コードは 0（あり）/ 1（なし）のみ正常。
  rc=0
  grep -Eq '^#+ .*sandbox 環境での実行' "${dir}/SKILL.md" || rc=$?
  if [ "${rc}" -eq 1 ]; then
    out="${out}${dir}/SKILL.md: missing sandbox section${NL}"
    missing=$((missing + 1))
  elif [ "${rc}" -ne 0 ]; then
    die "sandbox 見出しの grep が exit ${rc}: ${dir}/SKILL.md"
  fi

  while IFS= read -r file; do
    [ -n "${file}" ] || continue
    # コードフェンスの中の cwd 相対な同梱スクリプトの探索（行番号と行の内容を得る）。
    # 開始フェンスの記号と長さを覚え、同じ記号で同じ長さ以上の閉じ行でだけ抜ける。
    # 閉じ忘れたフェンスはファイル末尾まで中として扱う（検出が増える側に倒す）。
    layout_lines="$(awk '
      function indent(s,   i, w, c) {
        w = 0
        for (i = 1; i <= length(s); i++) {
          c = substr(s, i, 1)
          if (c == " ") w++
          else if (c == "\t") w += 4
          else break
        }
        return w
      }
      function colwidth(s,   i, w) {
        w = 0
        for (i = 1; i <= length(s); i++) w += (substr(s, i, 1) == "\t") ? 4 : 1
        return w
      }
      # 先頭から w 桁分の空白（タブは 4 桁）を外す。
      function strip_cols(s, w,   i, c, ch) {
        i = 1; c = 0
        while (i <= length(s) && c < w) {
          ch = substr(s, i, 1)
          if (ch == " ") c++
          else if (ch == "\t") c += 4
          else break
          i++
        }
        return substr(s, i)
      }
      # 引用（> ）とリスト項目（- * + 1. 1)）の先頭記号を出現順に外し、
      # 外したコンテナを順に ct（q = 引用・l = リスト）・cw（リストの内容幅）・nc へ積む。
      # 各コンテナの記号は、その時点の残りで字下げ 0〜3 桁のときだけ記号として扱う
      # （4 桁以上は字下げコードブロック）。呼び出し時点の積み（nc）へ追記する。
      function open_body(s,   m, rest, k, len) {
        while (1) {
          if (indent(s) > 3) break
          if (match(s, /^[ \t]*>[ \t]?/)) {
            nc++; ct[nc] = "q"; cw[nc] = 0; s = substr(s, RLENGTH + 1)
          } else if (match(s, /^[ \t]*([-*+]|[0-9]+[.)])([ \t]|$)/)) {
            m = RLENGTH
            rest = substr(s, m + 1)
            k = 0
            if (rest !~ /^[ \t]*$/) {
              len = 0
              while (substr(rest, len + 1, 1) ~ /[ \t]/) len++
              if (len <= 3) k = len
            }
            nc++; ct[nc] = "l"; cw[nc] = colwidth(substr(s, 1, m + k))
            s = substr(s, m + k + 1)
          } else break
        }
        return s
      }
      # 積んだコンテナを開いたときと同じ順序で 1 行へ当てて外す。
      # 引用の記号が無い・リストの字下げが足りない行は、そのコンテナが終わった行（gone = 1）。
      # 終わったコンテナ以降は積みから外し、そこまで外した残りを返す。
      function walk(s,   i) {
        gone = 0
        for (i = 1; i <= nc; i++) {
          if (ct[i] == "q") {
            if (match(s, /^[ \t]*>[ \t]?/)) s = substr(s, RLENGTH + 1)
            else { gone = 1; nc = i - 1; return s }
          } else if (s !~ /^[ \t]*$/) {
            if (indent(s) < cw[i]) { gone = 1; nc = i - 1; return s }
            s = strip_cols(s, cw[i])
          }
        }
        return s
      }
      # ブロック（開始行から閉じ行の直前まで）の範囲 bs..be を各行に付けて出す。
      # 内容の指紋（SHA-256）は呼び出し側が範囲から計算し、許可リストをブロックへ結び付ける。
      function flush(endline,   i) {
        for (i = 1; i <= nh; i++) print hl[i] "\t" bs "\t" endline "\t" ht[i]
        nh = 0
      }
      { line = $0; sub(/\r$/, "", line) }
      infence { body = walk(line); if (gone) { flush(NR - 1); infence = 0 } }
      !infence {
        # HTML コメントのブロックの中ではフェンス記号を数えない（--> を含む行で終わる）。
        if (inhtml) { if (index(line, "-->") > 0) inhtml = 0; next }
        # 直前の行までのコンテナを引き継いで続きの行として外し、そのうえで新しい記号を積む。
        body = walk(line)
        body = open_body(body)
        if (indent(body) <= 3 && body ~ /^[ \t]*<!--/) {
          hr = body; sub(/^[ \t]*<!--/, "", hr)
          if (index(hr, "-->") == 0) inhtml = 1
          next
        }
        # 開始フェンスもコンテナを除いた位置で字下げ 0〜3 桁だけ（閉じ行と同じ規則）。
        if (indent(body) <= 3 && match(body, /^[ \t]*(```+|~~~+)/)) {
          run = substr(body, RSTART, RLENGTH); gsub(/[ \t]/, "", run)
          rest = substr(body, RSTART + RLENGTH)
          # バッククォートのフェンスは情報文字列にバッククォートを含められない（同じ行で閉じるインラインコード）。
          if (substr(run, 1, 1) == "`" && index(rest, "`") > 0) next
          fch = substr(run, 1, 1); flen = length(run); infence = 1; nh = 0; bs = NR
          next
        }
      }
      infence {
        # 閉じフェンスは同じコンテナ内で字下げが 0〜3 桁の行だけ。
        if (indent(body) <= 3 && match(body, /^[ \t]*(```+|~~~+)[ \t]*$/)) {
          run = substr(body, RSTART, RLENGTH); gsub(/[ \t]/, "", run)
          if (substr(run, 1, 1) == fch && length(run) >= flen) { flush(NR - 1); infence = 0; next }
        }
      }
      infence {
        # 1 行に対象パスが複数あれば、一致ごとに 1 出現として数える。
        n = 0; s = line
        while (match(s, /(^|[[:space:]"\047=(;&|`<>])(\.\/)?(\.agents\/|\.claude\/)?skills\/[a-z0-9][a-z0-9-]*\/scripts\//)) {
          n++; s = "\001" substr(s, RSTART + RLENGTH)
        }
        if (n > 0) {
          t = line; sub(/^[ \t]+/, "", t); sub(/[ \t]+$/, "", t)
          for (j = 0; j < n; j++) { nh++; hl[nh] = NR; ht[nh] = t }
        }
      }
      END { if (infence) flush(NR) }
    ' "${file}")" || die "awk が失敗: ${file}"
    while IFS="${TAB}" read -r ln bstart bend ltext; do
      [ -n "${ln}" ] || continue
      lhash="$(block_sha256 "${file}" "${bstart}" "${bend}")" || die "指紋の計算に失敗: ${file}"
      pending_issue=""
      pidx=0
      while IFS= read -r pline; do
        split_pending "${pline}"
        pidx=$((pidx + 1))
        [ -n "${pissue}" ] || continue
        # 許可行 1 行は 1 出現だけを消費する（使用済みの行は再利用しない）。
        case "${used_pending}" in *"${NL}${pidx}${NL}"*) continue ;; esac
        if [ "${ppath}" = "${file}" ] && [ "${phash}" = "${lhash}" ] && [ "${ptext}" = "${ltext}" ]; then
          pending_issue="${pissue}"
          used_pending="${used_pending}${pidx}${NL}"
          break
        fi
      done <<EOT_PENDING
${SCRIPT_LAYOUT_PENDING}
EOT_PENDING
      if [ -n "${pending_issue}" ]; then
        out="${out}${file}:${ln}: script-layout-search (pending #${pending_issue})${NL}"
        pending=$((pending + 1))
      else
        out="${out}${file}:${ln}: script-layout-search (block ${lhash})${NL}"
        violations=$((violations + 1))
      fi
    done <<EOT_LAYOUT
${layout_lines}
EOT_LAYOUT
    while IFS="${TAB}" read -r kind term; do
      [ -n "${term}" ] || continue
      opts="-nF"
      [ "${kind}" = "W" ] && opts="-nFw"
      rc=0
      hits="$(grep "${opts}" -e "${term}" "${file}")" || rc=$?
      if [ "${rc}" -eq 1 ]; then
        continue
      elif [ "${rc}" -ne 0 ]; then
        die "grep が exit ${rc}: ${file}"
      fi
      while IFS= read -r hit; do
        [ -n "${hit}" ] || continue
        lineno="${hit%%:*}"
        text="${hit#*:}"
        case "${text}" in
          *"${MARKER}"*)
            case "${allowed_lines}" in
              *"${NL}${file}:${lineno}${NL}"*) ;;
              *)
                allowed_lines="${allowed_lines}${file}:${lineno}${NL}"
                allowed=$((allowed + 1))
                ;;
            esac
            ;;
          *)
            out="${out}${file}:${lineno}: ${term}${NL}"
            violations=$((violations + 1))
            ;;
        esac
      done <<EOT_HITS
${hits}
EOT_HITS
    done <<EOT_TERMS
${terms}
EOT_TERMS
  done <<EOT_FILES
${files}
EOT_FILES

  # 許可リストにあるのに一致が無い行 = 直したのに行を外し忘れている。
  pidx=0
  while IFS= read -r pline; do
    split_pending "${pline}"
    pidx=$((pidx + 1))
    [ -n "${pissue}" ] || continue
    case "${ppath}" in "skills/${skill}/"*) ;; *) continue ;; esac
    case "${used_pending}" in
      *"${NL}${pidx}${NL}"*) ;;
      *)
        out="${out}${ppath}: stale script-layout allowlist (#${pissue})${NL}"
        violations=$((violations + 1))
        ;;
    esac
  done <<EOT_STALE
${SCRIPT_LAYOUT_PENDING}
EOT_STALE
done <<EOT_DIRS
${skill_dirs}
EOT_DIRS

printf '%s' "${out}"
echo "TOOL_NEUTRAL_RESULT violations=${violations} missing_sandbox=${missing} allowed=${allowed} pending=${pending}"

if [ "${strict}" -eq 1 ] && [ $((violations + missing)) -ge 1 ]; then
  exit 1
fi
exit 0
