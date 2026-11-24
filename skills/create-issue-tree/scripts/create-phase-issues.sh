#!/usr/bin/env bash
# create-phase-issues.sh — 1 つの Phase の Phase 親・子 issue・sub-issue を spec（JSON）から起票し、下から順に紐付ける
#
# 呼び出し元: skills/create-issue-tree/SKILL.md Step 5（入力の spec は Step 4 でエージェントがファイル作成で書く）。
# 役割: 旧 Step 4・Step 5 は題名・本文をシェルのフェンスへ埋め込んで gh issue create していた。二重引用符では
#       `$(...)` が評価され、引用符付き heredoc でも終端と同じ行が本文にあれば後ろが実行され得た。依存は 1 件しか
#       書けず、フェンスごとにシェルが変わるため番号やフラグが渡らなかった（Issue #918）。本スクリプトは題名・本文を
#       JSON から読み、シェルで再評価せずに `--title "$t" --body-file <一時ファイル>` で渡す。
#
# 使い方: create-phase-issues.sh --root <n> --phase <N> --spec <spec.json> --state <状態ファイル>
#                                [--phase-number <n>] [--milestone <名前>]
#   --root          ルート issue 番号（正整数）
#   --phase         Phase 番号 N（数字。phase:N ラベル・feat(phase-N): 題名に使う）
#   --spec          spec のパス（下記）。開始時に 1 回だけ読み、以降は複製を使う
#   --state         状態ファイルのパス（無ければ作る）。途中で止まったら同じ spec と同じ状態ファイルで再実行する。
#                   実行中は隣に <状態ファイル>.lock（ディレクトリ）を作り、同じ状態ファイルでの並行実行を拒否する
#   --phase-number  再利用する Phase 親の番号（任意）。ルート直下の open な issue でなければ拒否する。省略時は
#                   ルート直下の open で、題名が feat(phase-N): で始まり phase:N ラベルを持つ最初の issue を再利用する
#   --milestone     付ける milestone 名（任意）。spec の milestone と両方あって値が違えば拒否する。
#                   SKILL.md はシェルへ自由文字列を埋め込まないため spec の milestone を使う
#
# spec（JSON。未知のキーは拒否）:
#   {"milestone": "<名前・任意>",
#    "phase": {"title": "feat(phase-N): …", "body": "…"},      … Phase 親を新設するときだけ使う
#    "children": [{"title", "body", "owner", "depends_on": [先行する child の添字], "depends_on_issues": [既存 issue 番号],
#                  "subs": [{"title", "body", "owner", "depends_on": [同じ親の先行 sub の添字],
#                            "depends_on_children": [親 child より前の child の添字], "depends_on_issues": […]}]}]}
#   owner は "" / "owner:human" / "owner:joint" のどれか（省略は ""）。sub を持つ child の owner は "" でなければ拒否する
#   （Issue #904。子を持つ issue に owner ラベルを付けず、sub の owner は sub ごとの値だけを使う。親から複写しない）。
#   depends_on 等の配列のキーは、省略だけを空配列とみなす（null・false 等は配列ではないとして拒否する）。
#   implement-issue-tree は親の依存を子へ継承しないため、先行する child（人手の作業等）に依存する sub は
#   depends_on_children で sub 自身に依存を持たせる。
#
# 処理順: 引数 → gh・jq → spec の全件検証 → ロック → 状態ファイルの照合 → 対象リポジトリの確定（最初の gh 呼び出し）と
#         状態ファイルのリポジトリとの照合 → 読み取り（ルート直下・Phase 親の探索と再確認）→ ラベルの確保 → 起票と紐付け。
#         spec か状態ファイルが 1 つでも不正なら gh を 1 回も呼ばずに止める。
#         起票と紐付けは下から: child を作る → その sub を spec 順に作って child へ紐付ける → child を Phase 親へ紐付ける
#         → 全 child が済んでから Phase 親をルートへ紐付ける（新設した Phase 親が子の無いまま実装候補にならないように）。
#
# 状態ファイル（JSON Lines。1 行目はヘッダ
#   {"v":2,"root":n,"phase":"N","milestone":"<確定した milestone。無ければ空>","repo":"<host>/<owner>/<repo>"}、
#   以降は作成・採用した issue を 1 件ずつ追記）:
#   {"key": "phase" | "c<i>" | "c<i>.s<j>", "number": n, "created": true|false, "spec": <作成に使った要素>,
#    "subs": <作成時の sub の件数。c<i> だけ>}
#   再実行時は記録済みの番号を再利用して作り直さない。root・phase・milestone・repo の違い、spec に無いキー（要素数が減った等）、
#   作成済み要素の内容の変更（並べ替えを含む）、作成済みの子の sub の件数の変更（葉の子に sub を足す・sub を足す・
#   減らす）は食い違いとして止める（葉で作った子は Phase 親へ紐付け済みのことがあり、後から sub を足すと sub の
#   揃わない子がルートから辿れてしまうため）。許すのは未作成の要素の変更と、children の末尾への子の追加、
#   未作成の子の sub の追加だけ。repo は別の checkout や GH_REPO の変更で別リポジトリの同じ番号の issue を
#   再利用・紐付けしないために記録する。
#
# 不変条件:
#   - 対象リポジトリは開始時に gh repo view で 1 回だけ決め、以降の gh 呼び出しはすべて --repo <host>/<owner>/<repo>
#     か `gh api --hostname <host> repos/<owner>/<repo>/…` で明示する（{owner}/{repo} の解決に頼らない）。
#   - 題名・本文はシェルで再評価しない（jq から一時ファイルへ直接書き、gh へは引数 1 つ / --body-file で渡す）。
#   - 依存は `## 前提` 節を本文の末尾に足して行頭 `- #N` で全件書く。番号は作成時に得た検証済みの番号と
#     depends_on_issues だけから組み立てる。本文のコードフェンスが閉じていない spec と、implement-issue-tree が本文から
#     依存として拾う表現（依存の見出し・`Depends on #N`・兄弟のタスク ID の完了後・前の工程 等）を持つ spec は拒否する。
#     抽出規則は implement-issue-tree の scripts/lib/declared-deps-lib.sh の写しを下の jq に持つ（同居しない配置が
#     あるので source しない。規則を変えたら両方を直す。dev/create-issue-tree/tests が実物と突き合わせる）。
#   - 再開時は状態ファイルの Phase 親を今回の読み取りで確かめ直す（閉じられた・ルートから外された親へは起票しない）。
#   - 紐付けの前に親の sub_issues（全ページ）を読み、紐付いていれば POST しない。POST が失敗しても直後に読み直して
#     紐付いていれば成功とみなす（保存後に応答が途切れた場合）。
#   - ラベル（phase:N と spec が使う owner ラベル）は最初の issue 作成より前に確保する。確保できなければ issue を作らない。
#   - 再利用する Phase 親の milestone は未設定のときだけ spec の値を設定し、別の値が付いていれば上書きしない。
#   - 一時ファイルと自分が取ったロックは成否によらず削除する（trap は mktemp・ロックより先に登録）。
#
# 終了コード: 0 完了 / 1 引数・spec・状態ファイルの不正、ロックが既にある、状態ファイルと対象リポジトリの食い違い、
#            Phase 親が不適（指定した親・状態ファイルの親が閉じている・ルート直下に無い）（この実行では GitHub へ
#            書き込んでいない）/ 2 前提不備（gh・jq が使えない）/
#            3 GitHub 操作の失敗（対象リポジトリの確定・読み取り・ラベル・作成・番号の抽出・紐付け・状態ファイルへの追記。
#              途中まで作成済みのことがあるので、同じ spec と状態ファイルで再実行する）。
# 成功時の stdout 最終行: result=created root=<n> phase=<N> phase_number=<n> children=<k>。エラーは stderr へ出す。
#
# 既知の限界: issue の作成が成功してから状態ファイルへ追記するまでの間に落ちた場合と、作成の応答から番号を
#   取り出せなかった場合は、再実行で同じ要素をもう一度作る。先に作られた issue はどこにも紐付かないまま残る
#   （ルートから辿れないので implement-issue-tree の対象にはならない。stderr に出した URL を見て閉じる）。
#   SIGKILL 等で trap が動かずに終わるとロックが残る（次の実行が exit 1 で知らせるので、実行中でないことを確かめて消す）。
#   兄弟のタスク ID の規則は、実際の兄弟の ID（既存の子・別 Phase の親を含む）ではなく ID の形全般で判定するので、
#   実物の抽出より広く拒否する（拒否された表現は言い換える）。
#
# set -e は使わない。各所の `|| die ...` で失敗を明示処理する。単体実行用であり source しない。
# bash 3.2（macOS 標準）で動くよう、連想配列・mapfile・${var,,}・flock を使わない。
set -uo pipefail

die() {
  local code="$1"
  shift
  echo "エラー: $*" >&2
  exit "${code}"
}

USAGE='使い方: create-phase-issues.sh --root <n> --phase <N> --spec <spec.json> --state <状態ファイル> [--phase-number <n>] [--milestone <名前>]'

ROOT_NUMBER=''
PHASE=''
SPEC=''
STATE=''
PHASE_NUMBER_ARG=''
MILESTONE_ARG=''
HAVE_MILESTONE_ARG=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --root | --phase | --spec | --state | --phase-number | --milestone)
      [[ $# -ge 2 ]] || die 1 "$1 に値がありません。${USAGE}"
      case "$1" in
        --root) ROOT_NUMBER="$2" ;;
        --phase) PHASE="$2" ;;
        --spec) SPEC="$2" ;;
        --state) STATE="$2" ;;
        --phase-number) PHASE_NUMBER_ARG="$2" ;;
        --milestone)
          MILESTONE_ARG="$2"
          HAVE_MILESTONE_ARG=1
          ;;
      esac
      shift 2
      ;;
    *) die 1 "未知の引数: $1。${USAGE}" ;;
  esac
done
[[ "${ROOT_NUMBER}" =~ ^[1-9][0-9]*$ ]] || die 1 "--root は正整数で指定してください。${USAGE}"
[[ "${PHASE}" =~ ^[0-9]+$ ]] || die 1 "--phase は数字で指定してください。${USAGE}"
[[ -z "${PHASE_NUMBER_ARG}" || "${PHASE_NUMBER_ARG}" =~ ^[1-9][0-9]*$ ]] \
  || die 1 "--phase-number は正整数で指定してください。"
[[ -n "${SPEC}" ]] || die 1 "--spec がありません。${USAGE}"
[[ -n "${STATE}" ]] || die 1 "--state がありません。${USAGE}"
[[ -f "${SPEC}" && -r "${SPEC}" ]] || die 1 "spec を読めません: ${SPEC}"
if [[ -e "${STATE}" ]]; then
  [[ -f "${STATE}" && -r "${STATE}" && -w "${STATE}" ]] || die 1 "状態ファイルが読み書きできる通常のファイルではありません: ${STATE}"
  [[ "${SPEC}" -ef "${STATE}" ]] && die 1 "spec と状態ファイルに同じファイルは使えません。"
else
  STATE_DIR=$(dirname "${STATE}")
  [[ -d "${STATE_DIR}" && -w "${STATE_DIR}" ]] || die 1 "状態ファイルを作るディレクトリに書けません: ${STATE_DIR}"
fi

# gh・jq の欠落は前提不備（exit 2）にする
command -v gh >/dev/null 2>&1 || die 2 "gh が見つかりません。"
command -v jq >/dev/null 2>&1 || die 2 "jq が見つかりません。"

# trap を mktemp・ロックより先に登録する（2 回目の mktemp 失敗でも作成済みファイルを削除するため）。
# ロックは自分が作った場合（LOCK_HELD=1）だけ消す（拒否された 2 本目が 1 本目のロックを消さないように）。
# INT・TERM・HUP は exit へ置き換え、EXIT の trap を通す。
# 一時ファイルの場所は雛形で明示する（macOS の mktemp は引数無しだと TMPDIR を無視して /var/folders に作り、テストが
# TMPDIR を見ても残存を検出できない）
SPEC_SNAP=''
BODY_FILE=''
LOCK_DIR="${STATE}.lock"
LOCK_HELD=0
cleanup() {
  rm -f "${SPEC_SNAP}" "${BODY_FILE}"
  if [[ "${LOCK_HELD}" == 1 ]]; then
    rm -f "${LOCK_DIR}/owner"
    rmdir "${LOCK_DIR}" 2>/dev/null
  fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
SPEC_SNAP=$(mktemp "${TMPDIR:-/tmp}/cpi.XXXXXX") || die 1 "一時ファイルを作成できません。中止します。"
BODY_FILE=$(mktemp "${TMPDIR:-/tmp}/cpi.XXXXXX") || die 1 "一時ファイルを作成できません。中止します。"

# spec は開始時に 1 回だけ読み、以降は複製を使う（実行中にファイルが書き換わっても検証済みの内容で起票する）
jq . "${SPEC}" >"${SPEC_SNAP}" 2>/dev/null || die 1 "spec を JSON として解析できません: ${SPEC}"
[[ "$(jq -s 'length' "${SPEC_SNAP}")" == 1 ]] || die 1 "spec は JSON の値を 1 つだけ持つファイルにしてください。"

# ---- jq の共通定義 ----
# fenceof・stripcode と dd* は implement-issue-tree の scripts/lib/declared-deps-lib.sh（DD_JQ_HEAD・DD_JQ_TAIL）の写し。
# そちらが本文から依存を拾う。implement-issue-tree が同居しない配置でも同じ判定をするため source せずに持つ。
# 写した部分は、名前に dd を付けたことと、表（兄弟のタスク ID）を ddme に固定したこと、依存の見出しの有無（.dep）を
# 記録することだけが違う。ddme はタスク ID の形全般（A-1 等）を 1 つの兄弟とし、前の工程も有るとみなす
# （spec の時点では兄弟の番号も、再利用する Phase 親の既存の子の ID も分からないため、拾われ得る表現を広く拒否する）。
IFS= read -r -d '' JQ_DEFS <<'JQ' || true
def fenceof: (capture("^[ ]{0,3}(?<f>\\x60{3,}|~{3,})") | .f) // null;
def stripcode: . as $s | [match("\\x60+"; "g") | {o: .offset, l: .length}] as $r
| def go($i): if $i >= ($r | length) then []
else (first(range($i + 1; $r | length) | select($r[.].l == $r[$i].l)) // null) as $j
| if $j == null then go($i + 1) else [[$r[$i].o, $r[$j].o + $r[$j].l]] + go($j + 1) end end;
go(0) as $c | reduce ($c | reverse[]) as $x ($s; .[:$x[0]] + ($s[$x[0]:$x[1]] | gsub("[^\n]"; "")) + .[$x[1]:]);
def ddrefs: [scan("#([0-9]+)") | .[0] | tonumber];
def ddrun: "(#[0-9]+(?:(?:[ \t,、/]|and|および|及び)+#[0-9]+)*)";
def ddinline: gsub("(?i)(?:\\b(?:not|no longer|never)\\b|n\\x27t)(?:[ \t]+[A-Za-z]+)?[ \t]+(?:depends on|blocked by)[ \t]*:?[ \t]*" + ddrun; "") | [scan("(?i)(?:depends on|blocked by)[ \t]*:?[ \t]*" + ddrun) | .[0] | ddrefs[]];
def ddneg: test("(?i)関連|参考|参照|任意|なし|不要|\\b(related|see also|optional|none|no longer|not|never|unnecessary)\\b|n\\x27t");
def ddlinehead: [scan("^[ \t]*(?:(?:[-*+]|[0-9]+[.)])[ \t]+)?(?:\\[[ xX]\\][ \t]+)?" + ddrun) | .[0] | ddrefs[]];
def ddidend: "(?:[^A-Za-z0-9_-]|$)";
def ddsibpat($id): "(?:前の?工程|前段)[ \t]*[（(][ \t]*" + $id + "[ \t]*[）),、]"
+ "|(?:^|[^A-Za-z0-9_-])" + $id + "[ \t]*[）)]?[ \t]*(?:の(?:結果|成果物|成果|実装|出力|内容)?を(?:踏まえ|前提|受け)|を(?:踏まえ|前提)|の(?:完了)?後|(?:完了|マージ)後|が(?:完了|マージ)(?:して|した|され))"
+ "|(?i:after|depends on|blocked by|builds on|requires)[ \t]+" + $id + ddidend;
def ddsibhead($id): "^[ \t]*(?:(?:[-*+]|[0-9]+[.)])[ \t]+)?(?:\\[[ xX]\\][ \t]+)?" + $id + ddidend;
def ddprevword: test("前の?工程(?:[ \t]*$|[ \t]*[^ \t（(])");
def ddsibrefs($me; $insec; $prev): . as $t | if ($me.s | length) == 0 or ($t | ddneg) then [] else
[$me.s[] | select(. as $e | $t | test(ddsibpat($e[0]) + (if $insec then "|" + ddsibhead($e[0]) else "" end))) | .[1]] as $hit
| $hit + (if $prev and $me.p > 0 and ($t | ddprevword) then [$me.p] else [] end) end;
def ddextract($t): (if .in and ($t | ddneg | not) then .d += ($t | ddlinehead) else . end) | .d += ($t | ddinline) | .in as $insec | .me as $me | .d += ($t | ddsibrefs($me; $insec; true));
def ddflush: if (.buf | length) == 0 then . else (.buf | join("\n") | stripcode | split("\n")) as $ls | reduce $ls[] as $t (.; ddextract($t)) | .buf = [] end;
def ddme: {s: [["[A-Z][A-Z0-9]{0,19}(?:-[0-9]{1,6}){1,4}", 1]], p: 1};
# 本文 1 つを declared-deps-lib.sh と同じ手順で走査し、閉じていないフェンス・依存の見出しの有無・拾われる依存を返す
def scanbody: split("\n")
| (reduce .[] as $raw ({in: false, fence: null, buf: [], d: [], me: ddme, dep: false};
  ($raw | sub("\r$"; "")) as $l
  | ($l | fenceof) as $f
  | if .fence != null then
    (if $f != null and ($f[0:1] == .fence[0:1]) and (($f | length) >= (.fence | length)) and ($l | test("^[ ]{0,3}[\\x60~]+[ \t]*$")) then .fence = null else . end)
  elif $f != null then ddflush | .fence = $f
  elif ($l | test("^[ ]{0,3}>")) or ($l | test("^[ \t]*$")) then ddflush
  elif ($l | test("^[ ]{0,3}#{1,6}([ \t]|$)")) then ddflush
    | .in = ($l | stripcode | test("^[ ]{0,3}#{1,6}[ \t]*(依存|依存関係|前提|Depends on|Dependencies|Blocked by)[ \t]*:?[ \t]*$"; "i"))
    | .dep = (.dep or .in)
    | .d += ($l | stripcode | ddinline)
    | .me as $me | .d += ($l | stripcode | ddsibrefs($me; false; false))
  elif ($l | test("^[ \t]*(?:[-*+]|[0-9]+[.)])[ \t]")) then ddflush | .buf = [$l]
  else .buf += [$l]
  end) | ddflush)
| {fence, dep, deps: (.d | map(select(. > 0)) | unique)};
def ctrl: explode | any(.[]; . < 32 or . == 127);
def ownerof: if has("owner") then .owner else "" end;
# 配列のキーは省略だけを空配列にする（`// []` は false・null も置き換えてしまう。値の型は spec の検証で配列に限る）
def arr($k): if has($k) then .[$k] else [] end;
def norm: {title, body, owner: ownerof, depends_on: arr("depends_on"), depends_on_children: arr("depends_on_children"), depends_on_issues: arr("depends_on_issues")};
def elem($k):
  if $k == "phase" then (.phase | {title, body})
  else ($k | capture("^c(?<i>[0-9]+)(\\.s(?<j>[0-9]+))?$")) as $c
    | if $c.j == null then (.children[$c.i | tonumber] | norm)
      else (.children[$c.i | tonumber].subs[$c.j | tonumber] | norm) end
  end;
# 子（c<i>）の sub の件数。norm は sub を比較に含めないため、状態ファイルへ別に記録して照合する
def nsubs($k): .children[$k[1:] | tonumber] | arr("subs") | length;
JQ

# ---- spec の全件検証（gh を呼ぶ前に、エラーをすべて列挙して止める）----
IFS= read -r -d '' JQ_VALIDATE <<'JQ' || true
def keyerr($p; $allowed): [keys[] | select(. as $k | any($allowed[]; . == $k) | not) | "\($p).\(.): 未知のキー"];
def chk_title($p):
  if type != "string" then ["\($p).title: 文字列ではない"]
  elif test("\\A\\s*\\z") then ["\($p).title: 空"]
  elif ctrl then ["\($p).title: 改行・制御文字を含む"]
  elif length > 256 then ["\($p).title: 256 文字を超える"]
  else [] end;
def chk_body($p):
  if type != "string" then ["\($p).body: 文字列ではない"]
  elif test("\\A\\s*\\z") then ["\($p).body: 空"]
  elif (explode | any(.[]; . == 0)) then ["\($p).body: NUL を含む"]
  elif length > 60000 then ["\($p).body: 60000 文字を超える"]
  else scanbody as $r
    | (if $r.fence != null then ["\($p).body: コードフェンス（\($r.fence)）が閉じていない"] else [] end)
    + (if $r.dep then ["\($p).body: 依存の見出し（前提・依存・Depends on 等）を本文に書かない。依存は depends_on / depends_on_children / depends_on_issues に書く"] else [] end)
    + (if ($r.deps | length) > 0 then ["\($p).body: implement-issue-tree に依存として読まれる表現がある（Depends on #N・blocked by #N・タスク ID〔A-1 等〕の完了後・after A-1・前の工程 等。コード・引用の外）。言い換え、依存は depends_on / depends_on_children / depends_on_issues に書く"] else [] end)
  end;
def chk_owner($p):
  ownerof as $o
  | if ($o | type) != "string" or (any(("", "owner:human", "owner:joint"); . == $o) | not)
    then ["\($p).owner: \"\" / \"owner:human\" / \"owner:joint\" のどれかにする"] else [] end;
# 添字の配列。数値は表記でも検査する。jq 1.7 は入力の表記を保つため、`0.0`・`1e1` は `. == floor` を通るのに tostring が
# "0.0"・"1E+1" のままで、状態ファイルのキー（c0.0）や本文（- #5.0）に表記ごと出てしまう
# （`1e0` のように整数へ正規化される表記と、表記を保たない jq 1.6 では整数として通り、出力も整数になる）
def chk_idx($p; $k; $lim; $what):
  if (has($k) | not) then []
  elif (.[$k] | type) != "array" then ["\($p).\($k): 配列ではない"]
  else [.[$k][] | select((type != "number") or ((tostring | test("^[0-9]+$")) | not) or (. >= $lim))
    | "\($p).\($k): \(tojson) は\($what)の添字ではない（整数表記でない・範囲外）"] end;
def chk_issues($p):
  if (has("depends_on_issues") | not) then []
  elif (.depends_on_issues | type) != "array" then ["\($p).depends_on_issues: 配列ではない"]
  else [.depends_on_issues[] | select((type != "number") or ((tostring | test("^[1-9][0-9]*$")) | not) or (. > 9007199254740991))
    | "\($p).depends_on_issues: \(tojson) は正整数の整数表記ではない"] end;
# $i は自分の添字、$ci は sub の親 child の添字（child では使わない）
def chk_node($p; $i; $child; $ci):
  if type != "object" then ["\($p): オブジェクトではない"]
  else keyerr($p; ["title", "body", "owner", "depends_on", "depends_on_issues"] + (if $child then ["subs"] else ["depends_on_children"] end))
    + (.title | chk_title($p)) + (.body | chk_body($p))
    + chk_owner($p) + chk_idx($p; "depends_on"; $i; "自分より前の要素（自己参照・前方参照は不可）") + chk_issues($p)
    + (if $child then [] else chk_idx($p; "depends_on_children"; $ci; "親 child より前の child") end)
    + (if $child and has("subs") then
      (if (.subs | type) != "array" then ["\($p).subs: 配列ではない"]
      else (if (.subs | length) > 0 and ownerof != "" then ["\($p).owner: sub-issue を持つ子には owner を付けない（\"\" にし、sub ごとに付ける）"] else [] end)
        + ([.subs | to_entries[] | .key as $j | .value | chk_node("\($p).subs[\($j)]"; $j; false; $i)] | add // [])
      end)
    else [] end)
  end;
if type != "object" then ["spec: オブジェクトではない"]
else keyerr("spec"; ["milestone", "phase", "children"])
  + (if has("milestone") then
    (.milestone | if type != "string" then ["milestone: 文字列ではない"]
      elif ctrl then ["milestone: 改行・制御文字を含む"] elif length > 255 then ["milestone: 255 文字を超える"] else [] end)
  else [] end)
  + (if $has_ms == "1" and has("milestone") and .milestone != $ms then ["milestone: --milestone と spec の値が違う"] else [] end)
  + (if $has_ms == "1" then ($ms | if ctrl then ["--milestone: 改行・制御文字を含む"] elif length > 255 then ["--milestone: 255 文字を超える"] else [] end) else [] end)
  + (if has("phase") then
    (.phase | if type != "object" then ["phase: オブジェクトではない"]
      else keyerr("phase"; ["title", "body"]) + (.title | chk_title("phase")) + (.body | chk_body("phase"))
        + (if (.title | type) == "string" and (.title | startswith("feat(phase-" + $phase + "):") | not)
          then ["phase.title: feat(phase-\($phase)): で始める（再実行・棚卸しで Phase 親として見つけるため）"] else [] end)
      end)
  else [] end)
  + (if (.children | type) != "array" or (.children | length) == 0 then ["children: 1 件以上の配列にする"]
  else ([.children | to_entries[] | .key as $i | .value | chk_node("children[\($i)]"; $i; true; null)] | add // []) end)
end
JQ

ERRORS=$(jq -r --arg phase "${PHASE}" --arg ms "${MILESTONE_ARG}" --arg has_ms "${HAVE_MILESTONE_ARG}" \
  "${JQ_DEFS} ${JQ_VALIDATE} | .[]" "${SPEC_SNAP}") \
  || die 1 "spec の検証に失敗しました（jq の異常終了）。gh は呼んでいません。"
if [[ -n "${ERRORS}" ]]; then
  printf '%s\n' "${ERRORS}" | sed 's/^/spec: /' >&2
  die 1 "spec が不正です（上の一覧）。gh は呼んでいません。"
fi

MILESTONE=$(jq -r --arg ms "${MILESTONE_ARG}" --arg has_ms "${HAVE_MILESTONE_ARG}" \
  'if $has_ms == "1" then $ms else (.milestone // "") end' "${SPEC_SNAP}") \
  || die 1 "milestone を読めません。"
N_CHILDREN=$(jq '.children | length' "${SPEC_SNAP}") || die 1 "children の件数を読めません。"

# ---- ロック（状態ファイルを読む前に取る）----
# 同じ状態ファイルで 2 本が並行に動くと、両方が「未作成」と読んで同じ要素を二重に作る。mkdir は既存なら失敗する
# 原子的な操作なので、状態ファイルの隣のディレクトリをロックにする（macOS に flock は無い）
if mkdir "${LOCK_DIR}" 2>/dev/null; then
  LOCK_HELD=1
  printf 'pid=%s\n' "$$" >"${LOCK_DIR}/owner" 2>/dev/null || true
elif [[ -e "${LOCK_DIR}" || -L "${LOCK_DIR}" ]]; then
  die 1 "ロック ${LOCK_DIR} が既にあります。別の実行中か、異常終了の残り。中身を確かめて消す（owner に書いた pid の実行が動いていなければ、ロックを消してから再実行する）。gh は呼んでいません。"
else
  die 1 "ロック ${LOCK_DIR} を作れません（ディレクトリに書けない等）。gh は呼んでいません。"
fi

# ---- 状態ファイルの照合（食い違いは gh を呼ぶ前に止める。リポジトリの照合は確定後に行う）----
IFS= read -r -d '' JQ_STATE <<'JQ' || true
$sp[0] as $s
| if ($st | length) == 0 then []
  else ($st[0] | if type == "object" and .v == 2 and .root == $root and .phase == $phase and (.repo | type) == "string"
      and (keys == ["milestone", "phase", "repo", "root", "v"]) then []
    else ["ヘッダが今回の --root \($root) / --phase \($phase) と一致しない、または形式（v2）が違う（別のツリー・Phase の状態ファイル）"] end)
    + ($st[0] | if type == "object" and has("milestone") and .milestone != $milestone
      then ["ヘッダの milestone \(.milestone | tojson) が今回の milestone \($milestone | tojson) と違う（作成済みの issue と milestone が混在する）"] else [] end)
    + ([$st[1:][] | select(type != "object" or (.key | type) != "string"
        or ((.key | test("^(phase|c(0|[1-9][0-9]*)(\\.s(0|[1-9][0-9]*))?)$")) | not)
        or ((.number | type) != "number") or ((.number | tostring | test("^[1-9][0-9]*$")) | not)
        or ((.created | type) != "boolean"))
      | "解析できない行: \(tojson)"])
    + ([$st[1:][] | select(type == "object") | .key] | group_by(.) | map(select(length > 1) | "同じキーが複数ある: \(.[0])"))
    + ([$st[1:][] | select(type == "object" and (.key | type) == "string" and (.key | test("^c[0-9]+(\\.s[0-9]+)?$")))
      | . as $e | ($e.key | capture("^c(?<i>[0-9]+)(\\.s(?<j>[0-9]+))?$")) as $c
      | if ($c.i | tonumber) >= ($s.children | length)
        or ($c.j != null and ($c.j | tonumber) >= ($s.children[$c.i | tonumber] | arr("subs") | length))
        then "spec に無い要素の記録: \($e.key) → #\($e.number)（要素数が減った）"
        elif $e.created and ($e.spec != ($s | elem($e.key))) then "作成済みの \($e.key)（#\($e.number)）の内容が spec と違う（並べ替え・書き換え）"
        elif $e.created and $c.j == null and ($e.subs != ($s | nsubs($e.key)))
        then "作成済みの \($e.key)（#\($e.number)）の sub の件数が記録（\($e.subs | tojson)）と spec（\($s | nsubs($e.key))）で違う（作成済みの子に sub を足す・減らすことはできない）"
        else empty end])
    + ([$st[1:][] | select(type == "object" and .key == "phase" and .created == true)
      | if ($s | has("phase") | not) then "Phase 親 #\(.number) を新設した記録があるのに spec に phase が無い"
        elif .spec != ($s | elem("phase")) then "新設した Phase 親 #\(.number) の内容が spec の phase と違う"
        else empty end])
  end
JQ

STATE_EXISTS=0
if [[ -s "${STATE}" ]]; then
  STATE_EXISTS=1
  STATE_ERRORS=$(jq -rn --slurpfile st "${STATE}" --slurpfile sp "${SPEC_SNAP}" \
    --argjson root "${ROOT_NUMBER}" --arg phase "${PHASE}" --arg milestone "${MILESTONE}" \
    "${JQ_DEFS} ${JQ_STATE} | .[]" 2>/dev/null) \
    || die 1 "状態ファイルを解析できません（途中で切れた行がないか確認する）: ${STATE}"
  if [[ -n "${STATE_ERRORS}" ]]; then
    printf '%s\n' "${STATE_ERRORS}" | sed 's/^/状態ファイル: /' >&2
    die 1 "状態ファイルが spec・引数と食い違います（上の一覧）。gh は呼んでいません。"
  fi
fi

# ---- 対象リポジトリの確定（最初の gh 呼び出し）----
# 以降の gh はすべてこの値を明示して呼ぶ。実行の途中や再実行の間に、カレントディレクトリや GH_REPO の解決が
# 変わっても別のリポジトリへ書き込まない。値は gh の応答（非信頼）なので、パスと引数へ入れる前に形式を確かめる
# （owner の _ は Enterprise Managed Users の login〔name_shortcode〕のため許す）
REPO_JSON=$(gh repo view --json nameWithOwner,url) \
  || die 3 "対象リポジトリを決められません（gh repo view が失敗）。書き込みは行っていません。"
REPO=$(printf '%s' "${REPO_JSON}" | jq -r '
  (.nameWithOwner // "") as $s
  | ([.url | strings | capture("^https://(?<h>[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?)/(?<s>[^/]+/[^/]+)$")] | .[0]) as $c
  | if ($s | type) == "string" and ($s | test("^[A-Za-z0-9]([A-Za-z0-9_-]{0,62}[A-Za-z0-9])?/[A-Za-z0-9._-]{1,100}$"))
      and ($s | test("/\\.{1,2}$") | not) and $c != null and (($c.s | ascii_downcase) == ($s | ascii_downcase))
    then "\($c.h)/\($s)" else "" end' 2>/dev/null) || REPO=''
[[ "${REPO}" =~ ^[A-Za-z0-9.:-]+/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+$ ]] \
  || die 3 "gh repo view の応答から対象リポジトリ（host/owner/repo）を読めません。書き込みは行っていません。"
REPO_HOST="${REPO%%/*}"
REPO_SLUG="${REPO#*/}"
echo "対象リポジトリ: ${REPO}"
if [[ "${STATE_EXISTS}" == 1 ]]; then
  STATE_REPO=$(jq -rs '.[0].repo' "${STATE}") || die 1 "状態ファイルのリポジトリを読めません: ${STATE}"
  # GitHub の owner・repo 名は大文字小文字を区別しない
  jq -en --arg a "${STATE_REPO}" --arg b "${REPO}" '($a | ascii_downcase) == ($b | ascii_downcase)' >/dev/null \
    || die 1 "状態ファイルは ${STATE_REPO} のもので、今回の対象リポジトリ ${REPO} と違います（別の checkout・GH_REPO の変更等）。書き込みは行っていません。状態ファイルのリポジトリで実行し直す。"
fi

# 状態ファイルから key の番号を引く。無ければ空文字
state_num() {
  [[ "${STATE_EXISTS}" == 1 ]] || return 0
  jq -rs --arg k "$1" '[.[1:][] | select(.key == $k) | .number][0] // empty' "${STATE}"
}

# 作成・採用した issue を状態ファイルへ 1 件追記する。失敗すると再実行で二重に作るので exit 3 で止める
state_add() {
  local key="$1" number="$2" created="$3"
  jq -c --arg k "${key}" --argjson n "${number}" --argjson c "${created}" \
    "${JQ_DEFS} {key: \$k, number: \$n, created: \$c} + (if \$c then {spec: elem(\$k)} else {} end)
      + (if \$c and (\$k | test(\"^c[0-9]+\$\")) then {subs: nsubs(\$k)} else {} end)" \
    "${SPEC_SNAP}" >>"${STATE}" \
    || die 3 "状態ファイルへ ${key} → #${number} を追記できません。#${number} を記録してから再実行する（そのままでは二重に作る）。"
  STATE_EXISTS=1
}

# 対象リポジトリの issue を読む（$1 = 番号）
get_issue() {
  gh api --hostname "${REPO_HOST}" "repos/${REPO_SLUG}/issues/$1"
}

# 指定 issue の sub-issues 全件（JSON 配列）をページングで取得する。失敗時は非ゼロ。
# tree-lib.sh の list_subs と同じ処理で、リポジトリを {owner}/{repo} の解決ではなく確定した値で明示する
list_subs_in_repo() {
  local n="$1" page=1 res all='[]'
  while true; do
    res=$(gh api --hostname "${REPO_HOST}" "repos/${REPO_SLUG}/issues/${n}/sub_issues?per_page=100&page=${page}") || return 1
    # 本文を含む全 JSON を --argjson の引数に載せると ARG_MAX を超え得るため、printf（組み込み）経由の stdin で jq へ渡す
    all=$({ printf '%s' "${all}"; printf '%s' "${res}"; } | jq -s '.[0] + .[1]') || return 1
    [ "$(printf '%s' "${res}" | jq 'length')" -lt 100 ] && break
    page=$((page + 1))
  done
  printf '%s' "${all}"
}

# 指定 issue の sub-issues に number が含まれるか（$1 = sub_issues の JSON、$2 = 番号）
has_sub() {
  printf '%s' "$1" | jq -e --argjson n "$2" 'any(.[]; .number == $n)' >/dev/null
}

# ---- 読み取り: ルート直下と Phase 親の決定 ----
ROOT_SUBS=$(list_subs_in_repo "${ROOT_NUMBER}") \
  || die 3 "ルート #${ROOT_NUMBER} の sub-issues を取得できません。書き込みは行っていません。"

PHASE_NUMBER=$(state_num phase)
PHASE_CREATED=0
if [[ -n "${PHASE_NUMBER}" ]]; then
  [[ -z "${PHASE_NUMBER_ARG}" || "${PHASE_NUMBER_ARG}" == "${PHASE_NUMBER}" ]] \
    || die 1 "--phase-number ${PHASE_NUMBER_ARG} が状態ファイルの Phase 親 #${PHASE_NUMBER} と違います。"
  PHASE_CREATED=$(jq -rs '[.[1:][] | select(.key == "phase") | .created][0] | if . then 1 else 0 end' "${STATE}") \
    || die 1 "状態ファイルの Phase 親の記録を読めません。"
  # 記録は前回の実行時点の判断。その後に閉じられた・ルートから外された親の下へ起票しないよう、今回の読み取りで確かめ直す。
  # ルート直下にあれば open であること。無ければ、再利用した既存の親は外されたので不可、新設した親（ルートへの紐付けは
  # 最後なので未紐付けがあり得る）は実体を読んで open であること
  ROOT_STATE=$(printf '%s' "${ROOT_SUBS}" | jq -r --argjson n "${PHASE_NUMBER}" '[.[] | select(.number == $n) | .state][0] // ""') \
    || die 3 "ルート直下の Phase 親 #${PHASE_NUMBER} を判定できません。書き込みは行っていません。"
  if [[ -n "${ROOT_STATE}" ]]; then
    [[ "${ROOT_STATE}" == open ]] \
      || die 1 "状態ファイルの Phase 親 #${PHASE_NUMBER} はルート #${ROOT_NUMBER} 直下にあるが open ではありません（${ROOT_STATE}）。書き込みは行っていません。親を開き直すか、新しい状態ファイルで起票し直す。"
  elif [[ "${PHASE_CREATED}" == 0 ]]; then
    die 1 "状態ファイルの Phase 親 #${PHASE_NUMBER}（再利用した既存の親）がルート #${ROOT_NUMBER} の直下にありません（外された）。書き込みは行っていません。"
  else
    P_JSON=$(get_issue "${PHASE_NUMBER}") \
      || die 3 "状態ファイルの Phase 親 #${PHASE_NUMBER} を読めません。書き込みは行っていません。"
    P_STATE=$(printf '%s' "${P_JSON}" | jq -r '.state // ""') \
      || die 3 "Phase 親 #${PHASE_NUMBER} の状態を読めません。書き込みは行っていません。"
    [[ "${P_STATE}" == open ]] \
      || die 1 "状態ファイルの Phase 親 #${PHASE_NUMBER}（この起票で新設した親）が open ではありません（${P_STATE:-不明}）。書き込みは行っていません。"
  fi
  echo "状態ファイルの Phase 親を使う: #${PHASE_NUMBER}"
elif [[ -n "${PHASE_NUMBER_ARG}" ]]; then
  printf '%s' "${ROOT_SUBS}" | jq -e --argjson n "${PHASE_NUMBER_ARG}" \
    'any(.[]; .number == $n and .state == "open")' >/dev/null \
    || die 1 "--phase-number #${PHASE_NUMBER_ARG} はルート #${ROOT_NUMBER} 直下の open な issue ではありません。"
  PHASE_NUMBER="${PHASE_NUMBER_ARG}"
  echo "指定された Phase 親を再利用: #${PHASE_NUMBER}"
else
  # closed な親は再利用しない（closed 親の下に open issue を残置しない運用）。phase ラベルだけでは同ラベルの
  # 一般 issue に誤マッチするため、Phase 親の題名規約（feat(phase-N): 接頭辞）でも絞り込む
  PHASE_NUMBER=$(printf '%s' "${ROOT_SUBS}" | jq -r --arg p "${PHASE}" \
    '[.[] | select(.state == "open" and ((.title // "") | startswith("feat(phase-" + $p + "):"))
      and any(.labels[]?; .name == "phase:" + $p))][0].number // empty') \
    || die 3 "ルート直下の Phase 親を判定できません。書き込みは行っていません。"
  if [[ -n "${PHASE_NUMBER}" ]]; then
    echo "既存の Phase 親を再利用: #${PHASE_NUMBER}"
  else
    [[ "$(jq 'has("phase")' "${SPEC_SNAP}")" == true ]] \
      || die 1 "ルート直下に Phase ${PHASE} の open な親が無く、新設に使う spec の phase もありません。gh への書き込みは行っていません。"
    PHASE_CREATED=1
  fi
fi
if [[ -n "${PHASE_NUMBER}" && "${PHASE_CREATED}" == 0 ]] && [[ "$(jq 'has("phase")' "${SPEC_SNAP}")" == true ]]; then
  echo "Phase 親を再利用するので spec の phase は使わない。"
fi
# 再利用する Phase 親の現在の milestone を書き込みの前に読む（付いていない場合だけ後で設定し、付いていれば変えない）
SET_PHASE_MILESTONE=0
if [[ -n "${PHASE_NUMBER}" && "${PHASE_CREATED}" == 0 && -n "${MILESTONE}" ]]; then
  PHASE_JSON=$(get_issue "${PHASE_NUMBER}") \
    || die 3 "Phase 親 #${PHASE_NUMBER} を読めません。書き込みは行っていません。"
  CUR_MS=$(printf '%s' "${PHASE_JSON}" | jq -r '.milestone.title // ""') \
    || die 3 "Phase 親 #${PHASE_NUMBER} の milestone を読めません。書き込みは行っていません。"
  if [[ -z "${CUR_MS}" ]]; then
    SET_PHASE_MILESTONE=1
  elif [[ "${CUR_MS}" != "${MILESTONE}" ]]; then
    echo "注意: Phase 親 #${PHASE_NUMBER} には別の milestone が付いているので変えない（子・sub-issue には spec の milestone を付ける）。"
  fi
fi

# ---- 書き込みの開始: 状態ファイルのヘッダ・ラベル ----
if [[ "${STATE_EXISTS}" == 0 ]]; then
  jq -cn --argjson root "${ROOT_NUMBER}" --arg phase "${PHASE}" --arg milestone "${MILESTONE}" --arg repo "${REPO}" \
    '{v: 2, root: $root, phase: $phase, milestone: $milestone, repo: $repo}' >"${STATE}" \
    || die 1 "状態ファイルを作れません: ${STATE}"
  STATE_EXISTS=1
fi
if [[ -n "${PHASE_NUMBER}" && -z "$(state_num phase)" ]]; then
  state_add phase "${PHASE_NUMBER}" false
fi

# ラベルを確保する。作成に失敗したら（既にある場合を含む）実在を読んで確かめ、無ければ失敗にする
ensure_label() {
  local name="$1" color="$2" err enc res
  if err=$(gh label create "${name}" --color "${color}" --repo "${REPO}" 2>&1 >/dev/null); then
    echo "ラベルを作成: ${name}"
    return 0
  fi
  enc=$(jq -rn --arg s "${name}" '$s | @uri') || return 1
  res=$(gh api --hostname "${REPO_HOST}" "repos/${REPO_SLUG}/labels/${enc}" 2>/dev/null) || {
    printf '%s\n' "${err}" >&2
    return 1
  }
  printf '%s' "${res}" | jq -e --arg s "${name}" '(.name // "" | ascii_downcase) == ($s | ascii_downcase)' >/dev/null || {
    printf '%s\n' "${err}" >&2
    return 1
  }
}

ensure_label "phase:${PHASE}" "0075ca" \
  || die 3 "ラベル phase:${PHASE} を確保できません。issue は作っていません。"
OWNERS=$(jq -r '[.children[] | (if has("owner") then .owner else "" end), ((if has("subs") then .subs else [] end)[] | (if has("owner") then .owner else "" end))]
  | map(select(. != "")) | unique | .[]' "${SPEC_SNAP}") || die 1 "spec の owner を読めません。"
for OWNER in ${OWNERS}; do
  case "${OWNER}" in
    owner:human) COLOR="d93f0b" ;;
    owner:joint) COLOR="fbca04" ;;
    *) die 1 "未知の owner ラベル: ${OWNER}" ;;
  esac
  # owner ラベル無しで作ると人の作業が自動実装に回るため、確保できなければ issue を作らずに止める
  ensure_label "${OWNER}" "${COLOR}" \
    || die 3 "ラベル ${OWNER} を確保できません。issue は作っていません。"
done

# 再利用する Phase 親が milestone 未設定の場合はここで揃える（新規の子だけに milestone が付く不整合を防ぐ）。
# 既に付いている milestone は上書きしない（人が付け替えた値を消さない）
if [[ "${SET_PHASE_MILESTONE}" == 1 ]]; then
  gh issue edit "${PHASE_NUMBER}" --milestone "${MILESTONE}" --repo "${REPO}" >/dev/null \
    || die 3 "Phase 親 #${PHASE_NUMBER} に milestone を設定できません。"
fi

# ---- 起票 ----
# key の issue を作る（状態ファイルに記録があれば再利用する）。結果の番号は NODE_NUMBER に入れる
# （コマンド置換で呼ぶと die がサブシェルで終わるため、戻り値は変数で返す）
NODE_NUMBER=''
create_node() {
  local key="$1" owner="$2" title deps rc out
  NODE_NUMBER=$(state_num "${key}") || die 3 "状態ファイルを読めません。"
  if [[ -n "${NODE_NUMBER}" ]]; then
    echo "作成済みを再利用: ${key} → #${NODE_NUMBER}"
    return 0
  fi
  title=$(jq -r --arg k "${key}" "${JQ_DEFS} elem(\$k).title" "${SPEC_SNAP}") || die 3 "${key} の題名を読めません。"
  # 依存の番号は状態ファイルに記録した作成済みの番号と depends_on_issues だけから組み立てる。
  # child の depends_on は先行する child（c<n>）、sub の depends_on は同じ親の先行 sub（c<i>.s<n>）、
  # sub の depends_on_children は親より前の child（c<n>）。どれも作成順で先に作られている
  deps=$(jq -c --arg k "${key}" --slurpfile st "${STATE}" "${JQ_DEFS}"'
    ([$st[1:][] | {(.key): .number}] | add // {}) as $m
    | elem($k) as $e
    | if $k == "phase" then []
      elif ($k | test("^c[0-9]+$")) then [$e.depends_on[] | $m["c" + tostring]] + $e.depends_on_issues
      else ($k | sub("[0-9]+$"; "")) as $pre
        | [$e.depends_on[] | $m[$pre + tostring]] + [$e.depends_on_children[] | $m["c" + tostring]] + $e.depends_on_issues end
    | if any(.[]; type != "number") then error("依存先の番号が状態ファイルに無い") else unique end' "${SPEC_SNAP}") \
    || die 3 "${key} の依存先の番号を組み立てられません。"
  jq -j --arg k "${key}" --argjson deps "${deps}" "${JQ_DEFS}"'
    elem($k).body as $b
    | $b + (if ($deps | length) == 0 then ""
      else (if ($b | endswith("\n")) then "\n" else "\n\n" end) + "## 前提\n\n" + ($deps | map("- #\(.)") | join("\n")) + "\n" end)' \
    "${SPEC_SNAP}" >"${BODY_FILE}" || die 3 "${key} の本文を書き出せません。"

  local -a args=(--repo "${REPO}" --title "${title}" --body-file "${BODY_FILE}" --label "phase:${PHASE}")
  [[ -n "${owner}" ]] && args+=(--label "${owner}")
  [[ -n "${MILESTONE}" ]] && args+=(--milestone "${MILESTONE}")
  rc=0
  out=$(gh issue create "${args[@]}") || rc=$?
  if [[ "${rc}" != 0 ]]; then
    printf '%s\n' "${out}" >&2
    die 3 "${key} の issue 作成が失敗しました（exit ${rc}）。作られている場合は紐付いていないので確認する。"
  fi
  # gh issue create は --json 非対応。最後の issue URL の末尾から番号を取る
  NODE_NUMBER=$(printf '%s\n' "${out}" | grep -E '/issues/[0-9]+[[:space:]]*$' | tail -n 1 | grep -oE '[0-9]+[[:space:]]*$' | tr -d '[:space:]')
  if [[ ! "${NODE_NUMBER}" =~ ^[1-9][0-9]*$ ]]; then
    printf 'gh の出力: %s\n' "${out}" >&2
    die 3 "${key} の issue 番号を取り出せません。作られた issue はどこにも紐付いていない。"
  fi
  local created=true
  state_add "${key}" "${NODE_NUMBER}" "${created}"
  echo "作成: ${key} → #${NODE_NUMBER}"
}

# child を parent の sub-issue にする。紐付け済みなら POST しない。POST 失敗後も読み直して紐付いていれば成功とする
ensure_linked() {
  local parent="$1" child="$2" subs res id
  subs=$(list_subs_in_repo "${parent}") || die 3 "#${parent} の sub-issues を取得できません。"
  if has_sub "${subs}" "${child}"; then
    echo "紐付け済み: #${child} → #${parent}"
    return 0
  fi
  # sub_issue_id は issue 番号ではなく database id（GitHub sub-issues API の仕様）
  res=$(get_issue "${child}") || die 3 "#${child} の id を取得できません。"
  id=$(printf '%s' "${res}" | jq -r '.id // empty') || die 3 "#${child} の id を読めません。"
  [[ "${id}" =~ ^[1-9][0-9]*$ ]] || die 3 "#${child} の id が正整数ではありません。"
  if gh api --hostname "${REPO_HOST}" --method POST "repos/${REPO_SLUG}/issues/${parent}/sub_issues" -F "sub_issue_id=${id}" >/dev/null; then
    echo "紐付け: #${child} → #${parent}"
    return 0
  fi
  subs=$(list_subs_in_repo "${parent}") || die 3 "#${parent} の sub-issues を取得できません（紐付けの確認）。"
  if has_sub "${subs}" "${child}"; then
    echo "紐付け: #${child} → #${parent}（POST は失敗したが紐付いていることを確認）"
    return 0
  fi
  die 3 "#${child} を #${parent} へ紐付けられません。"
}

if [[ "${PHASE_CREATED}" == 1 && -z "${PHASE_NUMBER}" ]]; then
  create_node phase ""
  PHASE_NUMBER="${NODE_NUMBER}"
fi

for ((i = 0; i < N_CHILDREN; i++)); do
  OWNER=$(jq -r --argjson i "${i}" '.children[$i] | if has("owner") then .owner else "" end' "${SPEC_SNAP}") \
    || die 3 "children[${i}] の owner を読めません。"
  create_node "c${i}" "${OWNER}"
  CHILD_NUMBER="${NODE_NUMBER}"
  N_SUBS=$(jq --argjson i "${i}" '.children[$i] | (if has("subs") then .subs else [] end) | length' "${SPEC_SNAP}") \
    || die 3 "children[${i}] の sub 件数を読めません。"
  for ((j = 0; j < N_SUBS; j++)); do
    OWNER=$(jq -r --argjson i "${i}" --argjson j "${j}" '.children[$i].subs[$j] | if has("owner") then .owner else "" end' "${SPEC_SNAP}") \
      || die 3 "children[${i}].subs[${j}] の owner を読めません。"
    create_node "c${i}.s${j}" "${OWNER}"
    ensure_linked "${CHILD_NUMBER}" "${NODE_NUMBER}"
  done
  # child はその sub がすべて紐付いてから Phase 親へ紐付ける（途中で止まった child をツリーに出さない）
  ensure_linked "${PHASE_NUMBER}" "${CHILD_NUMBER}"
done

# 新設した Phase 親は全 child が済んでから最後にルートへ紐付ける（子の無い Phase 親を実装候補にしない）
ensure_linked "${ROOT_NUMBER}" "${PHASE_NUMBER}"

echo "result=created root=${ROOT_NUMBER} phase=${PHASE} phase_number=${PHASE_NUMBER} children=${N_CHILDREN}"
