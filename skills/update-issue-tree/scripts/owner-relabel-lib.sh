#!/usr/bin/env bash
# owner-relabel-lib.sh — issue 本文の `## 前提` 節を読み書きする純粋関数（source 専用）
#
# 呼び出し元: apply-owner-relabel.sh（Step 7.5。owner:human の除去を前提の追記と対にする）。
# 役割: 1) 本文に `- #N` の前提が宣言済みかの判定（orl_declared）、2) 宣言が無い番号だけを
#       `## 前提` 節へ追記した本文の生成（orl_add）。どちらも本文ファイルを読み、gh・ネットワーク・
#       時刻・sleep を使わない。実時間で待たずに表の単体テストができるよう、判定を gh から分離した。
#
# 節の扱い（implement-issue-tree の依存宣言の抽出〔declared-deps.sh〕より厳しい側にだけずれる。
#   ここで「宣言済み」と判定した番号は、declared-deps.sh のフィルタが必ず依存として抽出する。逆は成り立たない）:
#   - 見出しは行全体が `## 前提` のときだけ節とみなす（`## 前提条件` などは別の節）。
#   - コードフェンス（行頭 3 字以内の ``` と ~~~。情報文字列にバッククォートを含む ``` も開始）と、
#     複数行にまたがる HTML コメント（<!-- … -->）の内側の行は、見出しにも前提にも数えない。
#     同じ行で閉じるコメントは通常の本文として扱う。`-->` の後ろに続く `<!--` は次のコメントの開始として読む。
#     declared-deps.sh はコメントを知らず、コメント内の見出しで節を閉じ、コメント内のフェンスで以降を隠す。
#     この関数がコメントとして読み飛ばすと節の範囲が食い違うので、複数行コメントの中（開始行と終了行を含む）に
#     見出しの行かフェンス開始の行があれば、判定せず止める（戻り値 4）。
#   - 節は次の見出し（レベル問わず）の手前までで、宣言は行頭の箇条書き `- #N` だけを数える。
#     行頭のインデントは 3 字以内で、番号の直後は空白・行末・`)`・`,` のどれか（`- #5abc`・`- #5.1` は宣言でない）。
#     `#12` は `#123` と区別する。「関連」「参考」「任意」等を含む行は依存から除外されるため数えない。
#   - 次の 3 つは、実際の依存抽出が拾う番号でも宣言に数えない（数えないだけなので、足りなければ独立した
#     `- #N` を追記し、読み直しでは依存として確認できる）。
#     1) 継続行を伴う項目。直後の行が、空行・`>` 始まり・見出し・フェンス・箇条書きのどれでもなければ継続行
#        （字下げの有無を問わない。依存抽出がブロックの継続として扱う行）。依存抽出は継続行を結合して
#        コードスパンを除いてから行ごとに除外語を判定する（実測では継続行の除外語は項目の行を落とさない）が、
#        結合の規則が変わっても宣言済みが依存でなくならないよう、継続行を伴う項目は宣言に数えない。
#     2) バッククォートを含む項目の行。依存抽出はコードスパン（`…`）を取り除いてから除外語を判定するため、
#        `no`x`t` のように取り除いた結果が除外語になる行を、生の行の照合では見つけられない。
#     3) 大文字小文字を同一視する照合（jq の (?i)）で ASCII の除外語に一致しうる非 ASCII 字
#        （ſ・ß・ẞ・ケルビン記号〔U+212A〕・fi 等の合字。Unicode の case folding で ASCII の字に
#        畳み込まれる 11 字）を含む行。
#   - `## 前提` が複数ある本文・閉じていないフェンス・閉じていない <!--・複数行コメント内の見出しとフェンス開始・
#     LF を伴わない CR は、書き込み先や行の区切りを決められないので何もせず止める。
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
#                                         4: 構造の不整合（フェンス・<!-- の閉じ忘れ・複数行コメント内の見出しとフェンス開始・`## 前提` の重複・LF を伴わない CR）/
#                                         2: 番号の並びが空・awk 本体が空（宣言済みとは決して返さない）
#   orl_add <body_file> "<n> <n>…"        0: 追記後の本文を stdout へ出す / 4: 構造の不整合（出力なし）
#   orl_missing <body_file> "<n> <n>…"    宣言が無い番号を空白区切りで stdout へ出す（4 は同上）

IFS= read -r -d '' ORL_AWK <<'AWK' || true
function rtrim(s) { sub(/[ \t]+$/, "", s); return s }
# Unicode の case folding で ASCII の字（列）に畳み込まれる 11 字（ß ſ ẞ ケルビン記号 U+212A ﬀ ﬁ ﬂ ﬃ ﬄ ﬅ ﬆ）の UTF-8。
# 依存抽出の jq は (?i) でこれらを ASCII と同一視し、`ſee also` を除外語として扱う。tolower（C ロケール）では
# 畳み込まれないので、含む行は除外語がありうるとして扱う。
function foldy(s) {
  return (s ~ "\303\237|\305\277|\341\272\236|\342\204\252|\357\254\200|\357\254\201|\357\254\202|\357\254\203|\357\254\204|\357\254\205|\357\254\206")
}
function negline(s,    l) {
  if (foldy(s)) return 1
  l = tolower(s)
  if (s ~ /関連|参考|参照|任意|なし|不要/) return 1
  if (l ~ /(^|[^a-z])(related|see also|optional|none|no longer|not|never|unnecessary)([^a-z]|$)/) return 1
  if (l ~ /n't/) return 1
  return 0
}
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
      pat = "^ ? ? ?[-*+][ \t]+#" num "([ \t,)]|$)"
      for (i = h + 1; i < e; i++) {
        if (F[i] || C[i] || A[i] !~ pat || negline(A[i])) continue
        if (index(A[i], "`") > 0) continue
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

# awk 本体が空（read の失敗等）のまま走らせると何も判定しないので、成功を返す前に失敗にする
orl_run() {
  [[ -n "${ORL_AWK:-}" ]] || { echo "ORL_AWK が空" >&2; return 2; }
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
