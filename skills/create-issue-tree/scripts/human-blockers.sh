#!/usr/bin/env bash
# human-blockers.sh — ツリーの open な人手 issue ごとに、close すると進む issue の数と未完了の前提を数える（読み取り専用）
#
# 呼び出し元: skills/create-issue-tree/SKILL.md Step 7（完了レポートの人の作業の表）。
# 役割: 数え方は以前、SKILL.md の文章の手順としてエージェントが gh と jq を組み立てて数えていた。依存の読み方が
#       implement-issue-tree とずれる余地と、取得の失敗を「依存なし」と取り違える余地があったため、スクリプトへ移した。
#
# 使い方: human-blockers.sh --root <n> --repo <host>/<owner>/<repo>
#   --root  ルート issue 番号（正整数）
#   --repo  対象リポジトリ。Step 5 の状態ファイルのヘッダの repo と同じ形（host は名前と任意のポート）
#
# 数え方:
#   1. ツリー: ルートの sub_issues を全ページ・再帰で読み（closed の issue の下も辿る）、repository_url が対象リポジトリの
#      要素だけを集める（tree-lib.sh の list_subs。別リポジトリの sub-issue は番号が同じでも別物なので、数えず、その番号で
#      子も読まない）。repository_url が無い・文字列でない要素は別リポジトリと確かめられないので、落とさずに exit 3。
#      ルート自身は含めない。
#   2. 依存: open な issue ごとに issues/<n> を読み、implement-issue-tree の scripts/declared-deps.sh --print-filter が
#      出す jq フィルタ（兄弟のタスク ID の表なし）を gh api --jq で通した deps を使う。フィルタは書き写さず実行時に受け取る
#      （依存の読み方を implement-issue-tree と 1 か所に保つ）。本文はシェルの変数にも出力にも入れない。
#   3. 辺: deps のうち、open でツリー内の issue（自分以外）だけを辺にする。closed・ツリー外の issue は辺にせず、経由もしない。
#   4. 人手 issue: open で owner:human か owner:joint のラベル（大小を区別しない）を持つ issue。
#      advances        = その issue へ直接・間接に依存する open issue の数（重複なし・自分を除く。3 の辺だけで数える）
#      waiting_on      = その issue 自身の deps のうち open でツリー内のもの（自分を除く。昇順）
#      waiting_outside = その issue 自身の deps のうちツリー外（closed を含むツリーのどの issue でもない）で open のもの（昇順）。
#                        state は issues/<n>（--repo と同じリポジトリ。本文の #N は同じリポジトリを指す）を番号ごとに 1 回読んで
#                        確かめる。取得に失敗したら前提なしとせず exit 3。別リポジトリの参照（owner/repo#N）は依存の抽出が
#                        拾わないので対象外。ツリー外の issue は辺にしないので advances には効かない
#   宣言された依存だけを数えるので下限である（implement-issue-tree の実行時は、エージェントによる依存の抽出や phaseGate で
#   もっと多く進むことがある）。他の前提が残る後続も数えるので、close した数だけ着手できるとは限らない。
#
# 出力（stdout）: 人手 issue ごとに 1 行の JSON {"number":n,"title":"…","advances":k,"waiting_on":[…],"waiting_outside":[…]} を、
#   waiting_on と waiting_outside がどちらも空のもの → どちらかが空でないもの、その中で advances の多い順、同じなら番号の小さい順に出し、最後に
#   result=ok root=<n> open=<ツリーの open issue 数> humans=<人手 issue 数> を出す（humans=0 なら JSON の行は無い）。
#   title は tree-lib.sh の CELL で変換した題名（表のセルへそのまま入れられる）。失敗時は stdout に何も出さない。
#
# 終了コード: 0 数えた / 1 引数の誤り（gh は呼ばない）/ 2 前提不備（gh・jq が無い、tree-lib.sh を読み込めない。gh は呼ばない）/
#            3 GitHub の読み取りか jq の失敗（ツリー・issue・ツリー外の前提の取得、フィルタの適用、フィルタ・ツリー外の前提・
#              sub-issue〔repository_url が無い・文字列でない〕の応答が想定の形でない。失敗した issue を依存なし・前提なしとして
#              続けない）/
#            4 このスクリプトと同じ配布元に implement-issue-tree が無い（または --print-filter が失敗した・空を返した。
#              implement-issue-tree の lib が欠けている等。gh は呼ばない）。
#   エラーは stderr へ出す。
#
# declared-deps.sh の探し方: このスクリプトと同じ配布元の implement-issue-tree/scripts/declared-deps.sh だけを、次の順に探す。
#   最初に見つかったものだけを使う（それの --print-filter が失敗しても次の候補へ落ちずに exit 4。数えた declared-deps.sh を
#   1 つに保つ）。
#   1. このスクリプトの論理パス（$0 の dirname を symlink を解決せずに使う）の兄弟。<skills>/create-issue-tree/scripts/ の
#      <skills>/implement-issue-tree/scripts/
#   2. 物理パス（symlink を解決した場所）の兄弟
#   作業ディレクトリ側（skills/・.agents/skills/・.claude/skills/）は探さない。対象の checkout は信頼していないので、その中の
#   コードを実行しない。どちらの兄弟にも無ければ、作業ディレクトリに implement-issue-tree があっても exit 4 にする。
#
# 自衛: gh api の GET だけ。書き込みはせず、ファイルも作らない（一時ファイルも使わない）。issue の題名・本文は非信頼データで、
#       題名は CELL で変換してから出し、本文は出さない。集計のデータは標準入力で jq へ渡し、件数で伸びる値（ツリー外の前提を
#       含む）をコマンドライン引数に載せない（引数の長さの上限で jq を起動できなくならないように）。
# 互換: macOS（bash 3.2）と Linux。連想配列・mapfile を使わない。set -e は使わず、各所の `|| die` で失敗を明示処理する。
# 単体実行用であり source しない。
set -uo pipefail

die() {
  local code="$1"
  shift
  echo "エラー: $*" >&2
  exit "${code}"
}

USAGE='使い方: human-blockers.sh --root <n> --repo <host>/<owner>/<repo>'

ROOT_NUMBER=''
REPO=''
HAVE_ROOT=0
HAVE_REPO=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --root | --repo)
      [[ $# -ge 2 ]] || die 1 "$1 に値がありません。${USAGE}"
      if [[ "$1" == "--root" ]]; then
        [[ "${HAVE_ROOT}" -eq 0 ]] || die 1 "--root は 1 回だけ。${USAGE}"
        ROOT_NUMBER="$2"
        HAVE_ROOT=1
      else
        [[ "${HAVE_REPO}" -eq 0 ]] || die 1 "--repo は 1 回だけ。${USAGE}"
        REPO="$2"
        HAVE_REPO=1
      fi
      shift 2
      ;;
    *) die 1 "未知の引数: $1。${USAGE}" ;;
  esac
done
[[ "${ROOT_NUMBER}" =~ ^[1-9][0-9]*$ ]] || die 1 "--root は正整数で指定する。${USAGE}"
# host は名前と任意のポート（GHES の host:port。Step 5 のスクリプト・検証のフェンスと同じ形）
[[ "${REPO}" =~ ^[A-Za-z0-9.-]+(:[0-9]{1,5})?/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+$ ]] \
  || die 1 "--repo は <host>/<owner>/<repo> の形で指定する。${USAGE}"
HOST="${REPO%%/*}"
SLUG="${REPO#*/}"
case "${SLUG##*/}" in
  . | ..) die 1 "--repo のリポジトリ名が不正。${USAGE}" ;;
esac

command -v gh >/dev/null 2>&1 || die 2 "gh が見つかりません。"
command -v jq >/dev/null 2>&1 || die 2 "jq が見つかりません。"
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P) || die 2 "スクリプトの場所を決められません。"
# 論理パス（symlink を解決しない。cd の既定の -L と pwd の既定の -L）。混在配置では物理パスと兄弟が違う
LOGICAL_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -L) || die 2 "スクリプトの場所を決められません。"
# shellcheck source=tree-lib.sh
source "${SCRIPT_DIR}/tree-lib.sh" 2>/dev/null || die 2 "tree-lib.sh を読み込めません。"

# 依存の抽出フィルタは implement-issue-tree の declared-deps.sh から受け取る（書き写さない）。gh を呼ぶ前に得る。
# 探すのはこのスクリプトと同じ配布元（論理パス・物理パスの兄弟）だけで、作業ディレクトリ側は信頼しないので探さない。
# 兄弟は文字列で 2 段上げて求める（`/../..` を足すとカーネルが symlink を解決してから辿り、論理パスの兄弟にならない）
DECLARED_DEPS=''
for CANDIDATE in \
  "${LOGICAL_DIR%/*/*}/implement-issue-tree/scripts/declared-deps.sh" \
  "${SCRIPT_DIR%/*/*}/implement-issue-tree/scripts/declared-deps.sh"; do
  if [[ -f "${CANDIDATE}" ]]; then
    DECLARED_DEPS="${CANDIDATE}"
    break
  fi
done
[[ -n "${DECLARED_DEPS}" ]] \
  || die 4 "このスクリプトと同じ配布元に implement-issue-tree が無い（${LOGICAL_DIR%/*/*}/ と ${SCRIPT_DIR%/*/*}/ に implement-issue-tree/scripts/declared-deps.sh が無い。作業ディレクトリ側は探さない）。数えません。"
# 最初に見つかったものだけを使う（失敗しても次の候補へ落ちない。どの declared-deps.sh で数えたかを 1 つに保つ）
FILTER=$(bash "${DECLARED_DEPS}" --print-filter) \
  || die 4 "${DECLARED_DEPS} --print-filter が失敗しました（implement-issue-tree の lib が欠けている等）。数えません。"
[[ -n "${FILTER}" ]] || die 4 "${DECLARED_DEPS} --print-filter の出力が空です。数えません。"

# ---- 1. ツリー（ルートの子孫。対象リポジトリの要素だけ・closed の下も辿る）----
# NODES は [{number, state, title, labels（小文字）}]。SEEN は読んだ番号を空白で挟んで持つ（同じ issue を 2 度読まない）
NODES='[]'
QUEUE="${ROOT_NUMBER}"
SEEN=" ${ROOT_NUMBER} "
while [[ -n "${QUEUE}" ]]; do
  N="${QUEUE%% *}"
  if [[ "${QUEUE}" == *" "* ]]; then QUEUE="${QUEUE#* }"; else QUEUE=''; fi
  SUBS=$(list_subs "${N}" "${HOST}" "${SLUG}") || die 3 "#${N} の sub-issues を取得できません。"
  # 応答の形が想定外なら（番号・state・題名・ラベル名の型）ここで止める
  NEW=$({ printf '%s\n' "${NODES}"; printf '%s' "${SUBS}"; } | jq -c -s '.[0] + [.[1][]
      | if (.number | type) == "number" and (.state == "open" or .state == "closed") and (.title | type) == "string"
        then {number, state, title, labels: [(.labels // [])[] | .name | ascii_downcase]}
        else error("sub-issue の要素の形が想定外") end]') \
    || die 3 "#${N} の sub-issues の応答を読めません。"
  KIDS=$(printf '%s' "${SUBS}" | jq -r '.[].number') || die 3 "#${N} の sub-issues の番号を読めません。"
  for C in ${KIDS}; do
    [[ "${C}" =~ ^[1-9][0-9]*$ ]] || die 3 "#${N} の sub-issue の番号が正整数ではありません。"
    case "${SEEN}" in *" ${C} "*) continue ;; esac
    SEEN="${SEEN}${C} "
    QUEUE="${QUEUE:+${QUEUE} }${C}"
  done
  NODES="${NEW}"
done
NODES=$(printf '%s' "${NODES}" | jq -c 'unique_by(.number)') || die 3 "ツリーの集約に失敗しました。"

# ---- 2. 依存（open な issue ごとに implement-issue-tree のフィルタを通す）----
OPEN_NUMS=$(printf '%s' "${NODES}" | jq -r '.[] | select(.state == "open") | .number') \
  || die 3 "open な issue の番号を読めません。"
DEPS=''
for N in ${OPEN_NUMS}; do
  OUT=$(gh api --hostname "${HOST}" "repos/${SLUG}/issues/${N}" --jq "${FILTER}") \
    || die 3 "#${N} の依存を取り出せません（gh か jq の失敗）。依存なしとして続けません。"
  # 出力は {number, deps, sig} の 1 件だけで、number が依頼した番号、deps が正整数の配列であること
  LINE=$(printf '%s\n' "${OUT}" | jq -c -s --argjson n "${N}" '
      if length == 1 and (.[0] | type) == "object" and .[0].number == $n and (.[0].deps | type) == "array"
          and all(.[0].deps[]; type == "number" and . == floor and . > 0)
      then {number: .[0].number, deps: .[0].deps}
      else error("依存の抽出結果の形が想定外") end') \
    || die 3 "#${N} の依存の抽出結果が想定の形ではありません。依存なしとして続けません。"
  DEPS="${DEPS}${LINE}"$'\n'
done

# 人手 issue の判定（下の 2 つの jq で共有する）
HUMAN_DEF='def human: .state == "open" and any(.labels[]; . == "owner:human" or . == "owner:joint");'

# ---- 2b. 人手 issue の前提のうちツリー外のもの（state を読む）----
# ツリー内は closed を含む NODES 全体で判定する（closed のツリー内の前提をツリー外として読まない）。番号ごとに 1 回だけ読む
# shellcheck disable=SC2016  # jq の $ 変数
OUTSIDE_NUMS=$({ printf '%s\n' "${NODES}"; printf '%s' "${DEPS}"; } | jq -r -s "${HUMAN_DEF}"'
    .[0] as $nodes | .[1:] as $deps
    | [$nodes[].number] as $all
    | [$nodes[] | select(human) | .number] as $humans
    | [$deps[] | .number as $x | select(any($humans[]; . == $x))
        | .deps[] | select(. != $x) | select(. as $d | any($all[]; . == $d) | not)]
    | unique | .[]') \
  || die 3 "ツリー外の前提の番号を読めません。"
OUTSIDE=''
for N in ${OUTSIDE_NUMS}; do
  [[ "${N}" =~ ^[1-9][0-9]*$ ]] || die 3 "ツリー外の前提の番号が正整数ではありません。"
  OUT=$(gh api --hostname "${HOST}" "repos/${SLUG}/issues/${N}" --jq '{number, state}') \
    || die 3 "ツリー外の前提 #${N} の state を取得できません。前提なしとして続けません。"
  LINE=$(printf '%s\n' "${OUT}" | jq -c -s --argjson n "${N}" '
      if length == 1 and (.[0] | type) == "object" and .[0].number == $n and (.[0].state == "open" or .[0].state == "closed")
      then {number: .[0].number, state: .[0].state}
      else error("ツリー外の前提の応答の形が想定外") end') \
    || die 3 "ツリー外の前提 #${N} の応答が想定の形ではありません。前提なしとして続けません。"
  OUTSIDE="${OUTSIDE}${LINE}"$'\n'
done
OUTSIDE_JSON=$(printf '%s' "${OUTSIDE}" | jq -c -s '.') || die 3 "ツリー外の前提の集約に失敗しました。"

# ---- 3・4. 辺と人手 issue ごとの数え上げ（1 つの jq に標準入力で渡す）----
# 入力の 1 件目が NODES、2 件目がツリー外の前提の [{number, state}]、3 件目以降が open な issue ごとの {number, deps}。
# ツリー外の前提も件数の上限が無いので --argjson（引数の長さの上限を受ける）ではなく標準入力で渡す
# shellcheck disable=SC2016  # jq の $ 変数
PROG_BODY='
  .[0] as $nodes | .[1] as $outs | .[2:] as $deps
  | ([$outs[] | select(.state == "open") | .number]) as $outopen
  | ($deps | map({key: (.number | tostring), value: .deps}) | from_entries) as $raw
  | ([$nodes[] | select(.state == "open") | .number]) as $open
  | ($open | map({key: tostring, value: true}) | from_entries) as $isopen
  # x → x の前提（open でツリー内・自分以外。昇順）
  | ($deps | map(.number as $x | {key: ($x | tostring),
      value: ([.deps[] | select(. != $x and ($isopen[tostring] == true))] | unique)}) | from_entries) as $pre
  | def succ($h):
      {set: [$h], front: [$h]}
      | until((.front | length) == 0;
          .set as $s | .front as $f
          | ([$pre | to_entries[] | select(any(.value[]; . as $v | any($f[]; . == $v))) | .key | tonumber]
              | unique | map(select(. as $y | any($s[]; . == $y) | not))) as $new
          | {set: ($s + $new), front: $new})
      | .set | map(select(. != $h)) | length;
    [$nodes[] | select(human)]
  | map({number, title: (.title | cell), advances: succ(.number),
          waiting_on: ($pre[.number | tostring] // error("open な issue の依存が無い")),
          waiting_outside: ([$raw[.number | tostring][] | select(. as $d | any($outopen[]; . == $d))] | unique)})
  | sort_by([(if (.waiting_on | length) + (.waiting_outside | length) == 0 then 0 else 1 end), -.advances, .number])
  | .[]'
RESULT=$({ printf '%s\n' "${NODES}"; printf '%s\n' "${OUTSIDE_JSON}"; printf '%s' "${DEPS}"; } \
    | jq -c -s "def cell: ${CELL}; ${HUMAN_DEF} ${PROG_BODY}") \
  || die 3 "人手 issue の数え上げに失敗しました。"
OPEN_COUNT=$(printf '%s' "${NODES}" | jq '[.[] | select(.state == "open")] | length') \
  || die 3 "open な issue の数を数えられません。"
HUMANS=0
if [[ -n "${RESULT}" ]]; then
  HUMANS=$(printf '%s\n' "${RESULT}" | grep -c '^{') || die 3 "人手 issue の行を数えられません。"
  printf '%s\n' "${RESULT}"
fi
echo "result=ok root=${ROOT_NUMBER} open=${OPEN_COUNT} humans=${HUMANS}"
