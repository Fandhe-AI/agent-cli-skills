#!/usr/bin/env bash
# owner-relabel-lib.sh — issue 本文の `## 前提` 節を読み書きする純粋関数（source 専用）
#
# 呼び出し元: apply-owner-relabel.sh（Step 7.5。owner:human の除去を前提の追記と対にする）。
# 役割: 1) 本文に `- #N` の前提が宣言済みかの判定（orl_declared）、2) 宣言が無い番号だけを
#       `## 前提` 節へ追記した本文の生成（orl_add）、3) 本文の依存宣言の件数の上界（orl_deps_bound）、4) 前提の本文が対象を参照しうるか
#       （orl_refers。直接の循環の検査で、取得済みの JSON を jq で読む）。どれも本文ファイルを読み、gh・ネットワーク・
#       時刻・sleep を使わない。実時間で待たずに表の単体テストができるよう、判定を gh から分離した。
#
# 節の扱い（宣言の判定は許可リスト方式。ここで「宣言済み」と判定した番号は、implement-issue-tree の依存抽出
#   〔declared-deps.sh〕のフィルタが必ず依存として抽出する。逆は成り立たない）:
#   - 見出しは行全体が `## 前提` のときだけ節とみなす（`## 前提条件` などは別の節）。
#   - コードフェンス（行頭 3 字以内の ``` と ~~~。情報文字列にバッククォートを含む ``` も開始）と、
#     複数行にまたがる HTML コメント（<!-- … -->）の内側の行は、見出しにも前提にも数えない。
#     同じ行で閉じるコメントは通常の本文として扱う。`-->` の後ろに続く `<!--` は次のコメントの開始として読む。
#     declared-deps.sh はコメントを知らず、コメント内の見出しで節を閉じ、コメント内のフェンスで以降を隠す。
#     この関数がコメントとして読み飛ばすと節の範囲が食い違うので、複数行コメントの中（開始行と終了行を含む）に
#     見出しの行かフェンス開始の行があれば、判定せず止める（戻り値 4）。
#   - 節は次の見出し（レベル問わず）の手前までで、宣言に数えるのは次の形の行だけ（許可リスト）:
#     行頭 3 字以内の空白 + `-` / `*` / `+` + 空白 + `#N` + 行末までの空白。番号以外の文字がある行は
#     全部数えない（除外語・コードスパン・大文字小文字の畳み込み・`#N` の直後に続く英字などを、個別に
#     追わない。数えない行があっても、足りない番号は独立した `- #N` を追記するので前提は必ず宣言される）。
#     番号は前方一致で照合しない（短い番号を、それで始まる長い番号の宣言と取り違えない）。
#     直後の行が継続行になる項目も数えない。直後の行が、空行・`>` 始まり・見出し・
#     フェンス・箇条書きのどれでもなければ継続行（字下げの有無を問わない。依存抽出がブロックの継続として扱う行）。
#   - `## 前提` が複数ある本文・閉じていないフェンス・閉じていない <!--・複数行コメント内の見出しとフェンス開始・
#     LF を伴わない CR（本文の末尾の CR を含む）・NUL は、書き込み先や行の区切りを決められないので何もせず止める（NUL は BSD awk が行をそこで
#     切り捨てるため。NUL と CR 以外の制御文字は awk も依存抽出もただの字として読むので止めず、その行は番号以外の
#     文字がある行として宣言に数えない。差分テストで制御文字を差し込んだ本文を通して固定している）。
#   - 既存の行は 1 行も削らない。追記は節の最後の非空行の直後（節が無ければ本文の末尾）に限る。
#   - 本文が CRLF なら追記行も CRLF にする。
#
# 契約: どの関数も exit せず、source 元のシェル状態を壊さないため set -e / set -u / trap を置かない。
#       二重 source は無害。番号の並びは空白区切りの文字列で受け取り、検証は呼び出し側が済ませている前提。
# ロケール: awk は必ず LC_ALL=C で呼ぶ。macOS の awk（BSD awk 20200816）は UTF-8 ロケールで非 ASCII を含む
#       文字列の `==` を照合順序で比べ、`## 前提` と `## 概要` を等しいと判定する（実測）。C ロケールなら
#       バイト単位の比較になり、見出しの照合が正しく働く（テストは `## 概要` を含む本文で固定している）。
# 互換: macOS（BSD userland・bash 3.2・BSD awk）と Linux（GNU）。連想配列・mapfile・gawk 拡張を使わない。
#       bash 3.2 は $( ... ) の中のヒアドキュメントに引用符・括弧があると構文を誤読するので、read -d '' で読む。
#
# 戻り値:
#   orl_declared <body_file> "<n> <n>…"   0: 節があり全番号が宣言済み / 1: 未宣言あり（節なしを含む）/
#                                         4: 構造の不整合（フェンス・<!-- の閉じ忘れ・複数行コメント内の見出しとフェンス開始・`## 前提` の重複・LF を伴わない CR・NUL）/
#                                         2: 番号の並びが空・awk 本体が空・本文のファイルを読めない（宣言済みとは決して返さない）
#   orl_add <body_file> "<n> <n>…"        0: 追記後の本文を stdout へ出す / 4: 構造の不整合（出力なし）
#   orl_missing <body_file> "<n> <n>…"    宣言が無い番号を空白区切りで stdout へ出す（4 は同上）
#   orl_deps_bound <body_file>            依存抽出が本文から取り出しうる件数の上界を stdout へ出す / 非ゼロ: 数えられない（NUL を含む本文を含む。出力なし）
#   orl_refers <prereq_json> <target_json> <target_number> 前提の本文が対象を参照しうるかの理由（ref・task-id・prev-step・none）を stdout へ出す / 非ゼロ: 判定できない

IFS= read -r -d '' ORL_AWK <<'AWK' || true
function rtrim(s) { sub(/[ \t]+$/, "", s); return s }
# 行頭のインデント（3 字以内の空白）を除いた先頭が見出しの印か
function isheading(s,    t, k, c) {
  t = s
  sub(/^ ? ? ?/, "", t)
  k = 0
  while (substr(t, k + 1, 1) == "#") k++
  if (k < 1 || k > 6) return 0
  c = substr(t, k + 1, 1)
  return (c == "" || c == " " || c == "\t")
}
# 行頭（3 字以内のインデントの後）に同じ字（` か ~）が何字続くか。declared-deps.sh の fenceof と同じ見方で、
# 3 以上ならフェンス行（開始。情報文字列のバッククォートの有無は問わない）
function fencerun(s,    t, c, r) {
  t = s
  sub(/^ ? ? ?/, "", t)
  c = substr(t, 1, 1)
  r = 0
  if (c == "`" || c == "~") {
    while (substr(t, r + 1, 1) == c) r++
  }
  return r
}
# 直前の箇条書きの継続行になる行か。declared-deps.sh のブロックの切り方に合わせる:
# 空行・`>` 始まり（3 字以内のインデントの後）・見出し・フェンス・箇条書きの行はブロックを閉じ、それ以外は継続。
function continues(s,    t) {
  if (rtrim(s) == "") return 0
  if (isheading(s) || fencerun(s) >= 3) return 0
  t = s
  sub(/^ ? ? ?/, "", t)
  if (substr(t, 1, 1) == ">") return 0
  if (s ~ /^[ \t]*([-*+]|[0-9]+[.)])[ \t]/) return 0
  return 1
}
{ n++; L[n] = $0; A[n] = $0; sub(/\r$/, "", A[n]) }
END {
  # 空の番号の並びは「宣言済み」の空虚な真になるので失敗にする
  cnt = split(ENVIRON["ORL_NUMS"], NUM, " ")
  if (cnt == 0) { print "前提の番号の並びが空" > "/dev/stderr"; exit 2 }

  # LF を伴わない CR（行末の CR は CRLF の一部として許す）は行の区切りを決められない
  for (i = 1; i <= n; i++) {
    if (index(A[i], "\r") > 0) { print "LF を伴わない CR がある。行の区切りを判定できない" > "/dev/stderr"; exit 4 }
  }

  # フェンス（F）と複数行の HTML コメント（C）を 1 回の走査で決める
  infence = 0; incom = 0
  for (i = 1; i <= n; i++) {
    F[i] = 0; C[i] = 0
    s = A[i]
    if (!incom) {
      t = s
      sub(/^ ? ? ?/, "", t)
      c = substr(t, 1, 1)
      run = fencerun(s)
      if (!infence) {
        if (run >= 3) { infence = 1; fch = c; flen = run; F[i] = 1 }
      } else {
        F[i] = 1
        # 閉じは declared-deps.sh と同じく、同じ字で長さが足り、行の残りが ` ~ と空白だけ
        if (c == fch && run >= flen && substr(t, run + 1) ~ /^[`~]*[ \t]*$/) infence = 0
      }
      if (F[i]) continue
    } else {
      C[i] = 1
      q = index(s, "-->")
      if (q == 0) {
        if (isheading(A[i]) || fencerun(A[i]) >= 3) { print "複数行の HTML コメント内に見出しかフェンス開始の行がある。節の範囲を判定できない" > "/dev/stderr"; exit 4 }
        continue
      }
      incom = 0
      s = substr(s, q + 3)
    }
    # コメントの開閉を左から数える（`-->` の後ろの `<!--` も拾う）。行末で開いたままならその行からコメント扱い
    while (1) {
      p = index(s, "<!--")
      if (p == 0) break
      s = substr(s, p + 4)
      q = index(s, "-->")
      if (q == 0) { incom = 1; C[i] = 1; break }
      s = substr(s, q + 3)
    }
    if (C[i] && (isheading(A[i]) || fencerun(A[i]) >= 3)) { print "複数行の HTML コメント内に見出しかフェンス開始の行がある。節の範囲を判定できない" > "/dev/stderr"; exit 4 }
  }
  if (infence) { print "コードフェンスが閉じていない。`## 前提` の位置を判定できない" > "/dev/stderr"; exit 4 }
  if (incom) { print "HTML コメント（<!--）が閉じていない。本文の構造を判定できない" > "/dev/stderr"; exit 4 }

  h = 0; hc = 0
  for (i = 1; i <= n; i++) {
    if (!F[i] && !C[i] && rtrim(A[i]) == "## 前提") { hc++; if (!h) h = i }
  }
  if (hc > 1) { print "`## 前提` の見出しが複数ある。書き込み先を決められない" > "/dev/stderr"; exit 4 }

  e = n + 1
  if (h) {
    for (i = h + 1; i <= n; i++) {
      if (!F[i] && !C[i] && isheading(A[i])) { e = i; break }
    }
  }

  nmiss = 0
  for (q = 1; q <= cnt; q++) {
    num = NUM[q]
    found = 0
    if (h) {
      # 許可リスト: 番号の後ろは行末までの空白だけ（CR は A で除いてある）
      pat = "^ ? ? ?[-*+][ \t]+#" num "[ \t]*$"
      for (i = h + 1; i < e; i++) {
        if (F[i] || C[i] || A[i] !~ pat) continue
        if (i + 1 < e && continues(A[i + 1])) continue
        found = 1
        break
      }
    }
    if (!found) { nmiss++; MISS[nmiss] = num }
  }

  if (mode == "missing") {
    out = ""
    for (q = 1; q <= nmiss; q++) out = out (q > 1 ? " " : "") MISS[q]
    print out
    exit 0
  }
  if (mode == "declared") exit (nmiss == 0 ? 0 : 1)

  # mode == "add"
  cr = (n > 0 && L[1] ~ /\r$/) ? "\r" : ""
  if (nmiss == 0) {
    for (i = 1; i <= n; i++) print L[i]
    exit 0
  }
  if (h) {
    k = 0
    for (i = h + 1; i < e; i++) if (rtrim(A[i]) != "") k = i
    if (k == 0) {
      for (i = 1; i <= h; i++) print L[i]
      print cr
      for (q = 1; q <= nmiss; q++) print "- #" MISS[q] cr
      for (i = h + 1; i <= n; i++) print L[i]
    } else {
      for (i = 1; i <= k; i++) print L[i]
      if (A[k] !~ /^[ \t]*[-*+][ \t]/) print cr
      for (q = 1; q <= nmiss; q++) print "- #" MISS[q] cr
      for (i = k + 1; i <= n; i++) print L[i]
    }
  } else {
    for (i = 1; i <= n; i++) print L[i]
    if (n > 0 && rtrim(A[n]) != "") print cr
    print "## 前提" cr
    print cr
    for (q = 1; q <= nmiss; q++) print "- #" MISS[q] cr
  }
}
AWK

# awk 本体が空（read の失敗等）のまま走らせると何も判定しないので、成功を返す前に失敗にする。
# NUL を含む本文は awk に渡さず 4 で止める。macOS の BSD awk は行を NUL で切り捨てる（`- #5\0 related` を `- #5` と読む）が、
# 依存抽出は NUL の後ろも読むので、宣言済みと判定した番号が依存にならない本文ができる（片方向の保証が破れる）。
# read -d '' は区切りの NUL を見つけたときだけ 0 を返す（bash 3.2 と 5 で同じ・fork しない）。
# 本文の最後のバイトが CR（LF が続かない単独 CR）の本文も awk に渡さず 4 で止める。awk はレコード末尾の LF を外してから
# CR を落とすので、最後の単独 CR は CRLF の CR と区別できず、追記の経路ではその後ろに LF を補って本文を書き換える。
orl_run() {
  local _nul_head
  [[ -n "${ORL_AWK:-}" ]] || { echo "ORL_AWK が空" >&2; return 2; }
  [[ -f "$2" && -r "$2" ]] || { echo "本文のファイルを読めない" >&2; return 2; }
  if IFS= read -r -d '' _nul_head < "$2"; then
    echo "本文に NUL がある。awk と依存抽出で行の読みが食い違うので判定しない" >&2
    return 4
  fi
  # NUL が無ければ _nul_head は本文の全体（IFS= なので末尾の改行も残る）。末尾だけを見る
  if [[ "${_nul_head}" == *$'\r' ]]; then
    echo "本文の末尾が LF を伴わない CR。CRLF の CR と区別できないので判定しない" >&2
    return 4
  fi
  LC_ALL=C ORL_NUMS="$3" awk -v mode="$1" "${ORL_AWK}" "$2"
}

orl_declared() {
  orl_run declared "$1" "$2"
}

orl_missing() {
  orl_run missing "$1" "$2"
}

orl_add() {
  orl_run add "$1" "$2"
}

# 依存抽出（implement-issue-tree の declared-deps.sh）が取り出しうる件数の上界。依存の形・除外語・フェンス・コメントは見ずに広く
# 数えるので、実際の抽出件数を下回らない。数えるのは次の 3 つ（番号と ID は同じものを 1 件とする）:
#   - `#` と数字
#   - 兄弟のタスク ID の形（英大文字で始まり `-数字` が続く語。前後に英数字・`_`・`-` が続くものは別の語）
#   - 「前の工程」「前段」（直前の兄弟 1 件。「程」か「段」の字があれば 1 件と数える）
# 依存抽出は番号と ID を読む前にコードスパンを取り除いて前後をつなぐ（`#` とコードスパンと数字は #数字 になる）ので、
# バッククォートに接する `#` と番号は、同じ形でも 1 つずつ数える。バッククォートを含む語は、`-` の後に数字かバッククォートが
# 続く箇所の数だけ数える（組にならないバッククォートは残って ID の切れ目になり、1 つの語から ID が 2 件以上出うる。ID は必ず
# `-数字` を持つ）。awk は C ロケールで読み、字はバイト列で照合する。NUL を含む本文は数えずに失敗する（BSD awk は行を NUL で
# 切り捨てて後ろを数え落とすが、依存抽出は NUL の後ろも読む。orl_run と同じ見方）。
orl_deps_bound() {
  local _nul_head
  [[ -f "$1" && -r "$1" ]] || return 2
  if IFS= read -r -d '' _nul_head < "$1"; then
    echo "本文に NUL がある。依存宣言の件数を数えられない" >&2
    return 4
  fi
  # shellcheck disable=SC2016  # awk の本体。シェルに展開させない
  LC_ALL=C awk '
    {
      if (index($0, "程") || index($0, "段")) prev = 1
      s = $0
      gsub(/[^#0-9`]+/, " ", s)
      gsub(/#/, " #", s)
      k = split(s, T, " ")
      for (i = 1; i <= k; i++) {
        if (T[i] ~ /^#[0-9]*`/) loose++
        else if (T[i] ~ /^#[0-9]+$/) seen[T[i]] = 1
      }
      s = $0
      gsub(/[^A-Za-z0-9_`-]+/, " ", s)
      k = split(s, T, " ")
      for (i = 1; i <= k; i++) {
        if (index(T[i], "`")) loose += gsub(/-[0-9`]/, "&", T[i])
        else if (T[i] ~ /^[A-Z][A-Z0-9]*(-[0-9]+)+$/) seen[T[i]] = 1
      }
    }
    END {
      n = loose + prev
      for (t in seen) n++
      print n
    }' "$1"
}

# 前提の本文が対象を参照しうるか（直接の循環の検査）。orl_refers <前提の JSON> <対象の JSON> <対象の番号>。依存抽出より広く拾い、理由の種類だけを
# stdout へ出す（ref・task-id・prev-step・none。題名・本文は出さない）。本文・題名が文字列でない・番号が正整数でない・jq の異常終了は
# 非ゼロ（判定できない）。対象の番号は応答の number ではなく呼び出し側が検証した値を受け取る（応答が 5.0 だと tostring が "5.0" になり #5 を見落とす）。
#   ref       `#` の後の 0 埋めを許す対象の番号
#   task-id   対象の題名のタスク ID
#   prev-step 同じ親の下での「前の工程」「前段」（直前の兄弟への参照）
# 依存抽出はブロックごとにコードスパン（同じ長さのバッククォートの組）を取り除き、前後をつないでから読む（declared-deps の stripcode）。
# ブロックの切り方と組の作り方はここでは再現せず、取り除いた後に初めて成り立つ形を、生の本文の必要条件で広く拾う。取り除かれる
# 範囲は行をまたがない限りバッククォートで始まりバッククォートで終わるので、つながった形は生の本文に「形の真の接頭辞 + `」と
# 「` + 形の真の接尾辞」を必ず持つ（番号は `#`・0 埋め・番号の頭の桁の直後のバッククォート）。orl_deps_bound がバッククォートに
# 接する番号と ID を 1 つずつ数えるのと同じ見方で、実際の抽出を下回らないことは差分テストが実フィルタで確かめる。
orl_refers() {
  [[ "${3:-}" =~ ^[1-9][0-9]*$ ]] || return 2
  jq -er --argjson t "$3" --slurpfile tj "$2" '
    (.body // "") as $b | ($b | type) as $bt
    | if $bt != "string" then error("body is not a string") else . end
    | $tj[0].title as $tt
    | if ($tt | type) != "string" then error("title is not a string") else . end
    | (.parent_issue_url // null) as $pp | ($tj[0].parent_issue_url // null) as $tp
    | ($t | tostring) as $d
    | def joined($p): [range(1; $p | length)] as $k
        | any($k[]; . as $i | $b | contains($p[0:$i] + "`")) and any($k[]; . as $i | $b | contains("`" + $p[$i:]));
      def found($p): ($b | contains($p)) or joined($p);
    if ($b | test("#0*" + $d + "([^0-9]|\\z)")) or ($b | test("#0*(?:" + ([range(0; $d | length) as $i | $d[0:$i]] | join("|")) + ")`"))
      then "ref"
    elif ([$tt | scan("[A-Z][A-Z0-9]{0,19}(?:-[0-9]{1,6}){1,4}")] | any(.[]; found(.))) then "task-id"
    elif $pp != null and $pp == $tp and (found("前の工程") or found("前工程") or found("前段")) then "prev-step"
    else "none" end' "$1" 2> /dev/null
}
