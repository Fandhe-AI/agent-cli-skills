#!/usr/bin/env bash
# apply-owner-relabel.sh — owner:human の除去を適用する（1 issue 1 回の呼び出し。前提を追記する経路と、追記しない経路）
#
# 呼び出し元: skills/update-issue-tree/SKILL.md Step 7.5。ユーザーが対象を提示された後に明示の返答で
#            承認した issue だけを渡す（承認の取得は SKILL.md の責務で、このスクリプトは承認を判断しない。
#            実行側では承認の有無を検査できない）。承認の対象と実行時の本文が同じであることだけを、
#            本文のハッシュ（--expect-body-sha256）で束縛する。
# 役割: 誤って付いた owner:human を外す。経路は排他の 2 つで、ちょうど一方を指定する。
#   --prereq <n>[,<n>…]   人の作業の結果を入力に使う issue。人の結果が出る前にエージェントが実装して
#                         しまわないよう、前提（人手 issue への依存）を本文へ書いてからラベルを外す。
#                         順序は 1 プロセスの中で固定する:
#         1. 対象の本文を取得し、承認時のハッシュと照合し、前提の宣言が無い番号を確認する。前提が待機対象
#            （open で owner:human か owner:joint）か completed で閉じた issue で、依存として効くこと（対象の祖先でない・対象と前提が --root の
#            ルートの下にある・前提の Phase が対象の Phase と同じか前・前提の本文が対象を参照していない）を確かめ、
#            効かなければ止める（exit 11）
#         2. 編集の直前に本文を再取得し、取得時と一致しなければ止める（並行編集の検知）
#         3. `## 前提` 節へ追記して本文を書く（既存の行は 1 行も削らない・宣言済みの番号は足さない）
#         4. 本文を読み直し、書いた本文（CR の有無と末尾の改行の差を除く）と一致し全前提が宣言されていることを確認する
#         5. 確認できた場合にだけ owner:human を外し、（除去の gh issue edit が非ゼロでも）読み直してラベルが外れたこと・
#            本文が確認済みの本文（4 で確認した本文。CR の有無と末尾の改行の差を除く）のままであること・全前提が
#            宣言されていることを確認する
#         6. 5 の読み直しで本文が違えば owner:human を付け直し、付いたことを読み直して確かめてから exit 5 で止める
#            （成功扱いにしない）。5 の取得とラベルの解析が失敗したときは、短い間隔（OWNER_RELABEL_RETRY_WAIT 秒。
#            既定 1。0〜99 の整数）をあけて 1 回だけ再試行し、それでも確認できなければ同じ付け直しを試みて exit 9 で止める。
#            付け直せない・付いたことを確認できないときは、どちらも exit 10（ラベルが外れたまま）。読み直すとラベルが
#            残って見えるときは、除去の gh issue edit の終了コードによらず、同じ間隔をあけてもう 1 回だけ取り直してから判定する
#            （外れていれば上の確認へ進み、残っていれば除去が非ゼロなら exit 8・0 なら exit 9、取得・判定できなければ
#            付け直して exit 9）
#       2〜4 のどれかが失敗したときは 5 へ進まず非ゼロで止める。前提が宣言済みなら本文は書かない。
#         前提の待機の検査（1 の「待機対象」）はラベルを外すときだけ行う。ラベルが既に無く前提も宣言済みの再実行は、
#         前提がその後に closed になっていても unchanged で終える。ハッシュの照合は、ラベルを外すときは本文由来の
#         判定（前提の待機・依存宣言の件数の上界）より先に行い、承認後に本文が変わっていればまず exit 5 にする。
#   --no-prereq-needed    受け入れ条件に人の行為が無く、人の作業の結果も入力に使わない issue。本文は
#                         編集せず（ハッシュの照合と依存宣言の件数の上界のためにだけ取得する）、open の issue であること・
#                         PR でないこと・owner:human があること・本文の依存宣言が上限を超ええないこと・--root のルート自身か
#                         その配下であることを確かめてラベルだけを外し、
#                         （除去が非ゼロでも）読み直して、外れたことと本文のハッシュが承認時と一致することを確認する
#                         （不一致なら上の 6 と同じく付け直して exit 5）。
#                         ラベルが既に無ければ本文のハッシュだけを承認時と照合し、一致すれば何も書かず unchanged、
#                         違えば付け直さずに exit 5（owner:joint だけなら exit 2）。
#                         使ってよいかの判定（入力に人の結果が無いか）は SKILL.md Step 2 の責務で、
#                         このスクリプトは判定しない。迷う場合は維持へ倒す。
#
# 承認の束縛（--expect-body-sha256）:
#   --dry-run は stdout の最終行に body_sha256=<64 桁の小文字 16 進> を出す（取得した本文を `jq -j` で
#   取り出した逐語のバイト列の SHA-256）。--dry-run に --expect-body-sha256 を併せて渡すと、同じ照合を
#   --dry-run でも行い、不一致なら exit 5（Step 2 が判定に使った本文のハッシュを渡し、判定と承認の本文を一致させる）。
#   --dry-run 以外では --expect-body-sha256 が必須で、書き込みや
#   ラベル除去の前に現在の本文のハッシュと比べ、不一致なら何も変更せず exit 5。--prereq でラベルが既に無く前提も
#   宣言済み（変更するものが無い）なら、書き込みでは照合せず unchanged で終わる（--dry-run は照合する）。前提の追記に
#   成功した後の本文は承認時と違うのが正常で、ここで照合すると承認済みの計画の再実行が止まるため。--no-prereq-needed は
#   本文を変えないので、ラベルが既に無くても照合する（不一致は付け直さずに exit 5）。
#   exit 8 の後に再実行する場合: 再実行の前に実際のラベルを確かめる（除去が遅れて反映され、外れていることがある）。
#   --prereq で本文を編集済みなら本文が変わっているので exit 5 になる。
#   その場合は --dry-run・提案・承認からやり直す（古いハッシュを流用しない）。本文を編集していない
#   exit 8（--no-prereq-needed、前提が宣言済みの --prereq）は同じ承認のまま再実行できる。
#
# 残余リスク（実装では防げない）:
#   issue の更新 API に条件付き更新（ETag・If-Match 等）が無いため、--prereq の編集直前の再取得での照合（上の 2）と
#   gh issue edit の間に入った第三者の編集は検知できず、その編集は上書きされる（上書き後の本文は 4 の読み直しでも書いた本文と一致する）。
#   除去後の再確認（上の 5・6）が検知できるのは、除去後の取得時点の本文が確認済みの本文（--prereq は 4 で確認した本文、
#   --no-prereq-needed は承認時の本文）と違う場合だけで、書き込み直前の競合は検知できず、除去後の取得より後の編集も防げない。
#   同じツリーで implement-issue-tree が動いていると、依存の抽出のあとに skipLabels を取得する間にこのスクリプトが
#   前提を足してラベルを外した issue は、そのランから前提もラベルも見えず、前提を待たずに実装されうる。実行中のランは
#   このスクリプトから検知できないので、SKILL.md Step 7.5 の実行条件（同じツリーのランが動いていないこと）で防ぐ。
#   承認から適用までの間にツリーの本文が編集されると、承認時に無かった推移的な循環が生まれうる（例: 対象 T の前提 Q が
#   X を待つ計画で、承認後に X の本文が T を依存に挙げる。T の本文のハッシュ・Phase の順・Q から T への直接の参照の検査は
#   どれも通る）。このスクリプトは適用時に依存の全体を辿り直さないので、その循環は検知できず、ラベルを外した後に
#   implement-issue-tree が循環を解くときに T の前提の辺を外し、人の結果を待たず着手しうる。SKILL.md Step 7.5 が、承認の
#   直後に適用し、その間に同じツリーの本文の編集・ランを並行させないこと、適用後に implement-issue-tree の
#   dryRun: true で異常（足した宣言が消えた・open の前提が対象外ラベルで待っていない・前提が completed 以外で閉じた・依存を無視するログ等）を探すことで補う
#   （dryRun は対象から前提への辺を返さないので、辺が残っていることの確認にはならない）。
#   --children を渡さない呼び出し（--prereq を含む）は子を取得せず、対象を取得したときの sub_issues_summary.total だけを見る
#   （1 以上は exit 14、項目が無い・形が違えば exit 13）。どちらの確認も、確認とラベルの除去の間の子の変化は検知できない
#   （除去後に子は取り直さない）。前提が待機対象であることの確認も取得した時点のもので、その後の変化は検知できない。
#   循環の検査は直接の循環（前提の本文が対象を指す）と祖先と Phase の順だけで、推移的な循環（前提 → 別の issue → 対象、前提の子孫が
#   対象を指す等）は辿らない。phaseGate の待機を含む形も辿らない: 対象 T の前提 Q が、Q の Phase より前の Phase にある X を
#   phaseGate で待ち、X の本文が T を依存に挙げていると、T → Q → X → T の循環になり、ゲートの辺（Q → X）が保護されるので
#   前提の辺（T → Q）が外れうる。どれも SKILL.md Step 2 の判定（前提が待つ issue に phaseGate の待機を含めて辿る）で提案のみにする。
#   --root のルートが、implement-issue-tree を実際に起動するときの parent と同じかは、このスクリプトから検査できない。ランを
#   別の issue（部分木の issue やルートの親）から起動すると Phase の単位が変わり、この判定と一致しない。SKILL.md は Step 1 の
#   ルートを Step 2 の --dry-run と Step 7.5 の適用の両方へ渡す。
#
# 対象外（変えない）:
#   - 外すラベルは owner:human だけ。owner:joint は付け外しせず、owner:joint だけが付いた issue は
#     何も変更せず exit 2 で止める（分割の提案は SKILL.md Step 2 の責務）。
#   - issue の題名と本文は非信頼データ。シェルへ展開せず、ファイル経由（jq -j → awk → --body-file）で
#     だけ扱い、標準出力・標準エラーへ出さない。
#
# 使い方:
#   apply-owner-relabel.sh --issue <n> --root <n> (--prereq <n>[,<n>…] | --no-prereq-needed [--children <n>[:human][:joint][,<n>[:human][:joint]…]])
#                          (--expect-body-sha256 <hex> | --dry-run) [--repo <owner/name>]
#   --children は子を持つ issue（受け入れ条件が子の完了の集約だけの親）を --no-prereq-needed で外すときの、承認時の
#   子の集合（番号のカンマ区切り。承認時に owner:human を持っていた子は `:human`、owner:joint を持っていた子は `:joint` を
#   この順で付ける〔両方なら `<番号>:human:joint`〕。対象自身と番号の重複は不可。--prereq とは併用できない。誤りは API 呼び出し前に
#   exit 1）。渡すと、本文のハッシュの照合の後・ラベルを外す前（--dry-run でも）に
#   対象の sub_issues を全ページ取り直し、件数が対象の sub_issues_summary.total と同じで、子の全件（closed を含む）が同じ
#   リポジトリにあり、子の集合と owner:human・owner:joint を持つ子の集合が承認時と一致する（並びの順は問わない）ことを確かめる。
#   確かめられなければ何も書かずに exit 13 / 14。ラベルが既に無い呼び出しは子を確かめない。
#   子を持つ issue の owner:human は --prereq では外せない（外すラベルがあれば、前提の取得より前に exit 14）。
#   --issue / --root / --prereq は正整数（^[1-9][0-9]*$）。--prereq は前提にする issue の番号で、対象自身は指定できない。
#   --root はツリーのルート（SKILL.md Step 1 で確定したルート）の番号で、両経路・--dry-run でも必須（欠落・空・値の無い
#   --root は API 呼び出し前に exit 1）。--no-prereq-needed では、ラベルを外す前（--dry-run でも。本文の
#   ハッシュの照合の後）に parent_issue_url を辿り（同じリポジトリの親だけ）、対象がルート自身かその配下であることだけを
#   確かめる（Phase は判定しない。ラベルが既に無い呼び出しは確かめない）。
#   --prereq と --no-prereq-needed はちょうど一方が必須（両方・どちらも無しは API 呼び出し前に exit 1）。
#   --repo は --issue と --prereq の所在リポジトリ（owner/name。各要素は . と .. だけにできない）。
#   省略時は実行の頭で `gh repo view` により 1 度だけ解決し、API パスと gh issue edit の --repo に同じ値を使う。
#   応答の number と repository_url が対象と一致しなければ exit 2（読み直しでの不一致は、その段の終了コード）。
#   --repo を明示した場合は空の値も検証する（空はカレントのリポジトリへ倒さず exit 1。値の無い --repo も exit 1）。
#   --prereq では対象と前提の parent_issue_url を辿って祖先を求める（同じリポジトリの親だけ。最大 40 段。--root の
#   ルートに着いたらそれより上は辿らない）。対象と前提のどちらも祖先の連なりにルートがあることを求め、ルート直下の
#   祖先（自身がルート直下なら自身）を Phase とし、ルートの sub_issues の並び（全ページ。同じリポジトリの要素だけ）で
#   前提の Phase が対象の Phase と同じか前であることを確かめる。祖先の連なりにルートが無い前提（ツリー外の前提）は
#   exit 11 で止める。同じランの Phase の順で効くかをこのスクリプトで確かめられないためで、人の作業はツリー内に置く
#   運用である。ツリー外の前提が要るときは、前提の issue をツリーに入れてから再判定する。
#   --dry-run は取得・検証（--prereq では本文の生成まで）を行い、書き込みをしない。--expect-body-sha256 を
#   併せて渡した場合はそれも照合する。
#
# 終了コード（stdout の `result=` 行は result=<applied|unchanged|dry-run> issue=<n> prereqs=<a,b|none> body=<…> label=<…>。
#   --no-prereq-needed では prereqs=none・body=unchanged。--dry-run では続けて最終行に body_sha256=<hex>）:
#   0 成功（unchanged は本文もラベルも既に目的の状態）
#   1 引数エラー（API 呼び出し前。経路の指定が 0 個または 2 個、--root・--expect-body-sha256 の欠落・形式不正、
#     --children の形式不正・対象自身・番号の重複・--prereq との併用を含む）
#   2 前提不備（gh / jq / sha256 の計算手段の不在・未認証・取得失敗・repo と番号の不一致・PR・open でない・
#     前提にする issue が無い・ラベルの形式の異常・owner:human が無く前提も未宣言
#     〔--no-prereq-needed では owner:joint だけが付いている〕・対象の祖先を確定できない〔親が別リポジトリ・
#     parent_issue_url の形式の違い・親の取得失敗・親の連なりの循環・40 段超〕・前提の祖先の取得失敗・ルートの
#     sub_issues の取得失敗と応答の形式の違い・前提の本文を判定できない・--prereq で対象の題名が文字列でない）。
#     何も書き込まない
#   3 追記後の本文が上限を超える。65,536 文字を超える、または追記後の本文（編集が要らなければ現在の本文。--no-prereq-needed
#     では現在の本文）の依存宣言が 100 件を超えうる（implement-issue-tree は 1 issue の依存宣言が 100 件を超えるとツリー全体の
#     ランを止める。件数は実際の抽出を下回らない上界で、依存でない番号・タスク ID の言及も数える。NUL を含む本文は数えられない
#     ものとして止める）。何も書き込まない
#   4 本文の構造の不整合（コードフェンス・HTML コメントが閉じていない・`## 前提` が複数・LF を伴わない CR・NUL）。
#     何も書き込まない
#   5 本文が承認時と違う（ハッシュ不一致。--no-prereq-needed でラベルが既に無いときも照合し、付け直さない）、または
#     並行編集を検知。何も書き込まない。ただし除去後の再確認で本文の
#     不一致を検知した場合は、owner:human を付け直し、付いたことを読み直して確認したうえで止まる（その間に外す除去は
#     済んでいるので、ラベルは元の状態に戻っている。本文は編集済みのことがある）
#   6 本文の編集に失敗（ラベルは外していない。本文の実状態を確認する）
#   7 読み直しで前提を確認できなかった・書いた本文と一致しない（本文は編集済みのことがある。ラベルは外していない）
#   8 ラベルの除去に失敗し、取り直して owner:human が残っていることを確かめた（残って見えたら OWNER_RELABEL_RETRY_WAIT 秒
#     あけてもう 1 回だけ取り直し、2 回とも残っていた。--prereq で編集済みなら本文は変わっている。再実行の前に実際の
#     ラベルを確かめ、上の再実行の扱いに従う）。除去が非ゼロでも外れていれば（2 回目の取り直しで外れた場合を含む）
#     成功時と同じ確認へ進み（不一致は exit 5）、取り直せなければ付け直して exit 9（付け直せなければ exit 10）
#   9 除去が成功扱いなのに除去後も owner:human が残っている（残って見えたら OWNER_RELABEL_RETRY_WAIT 秒あけてもう 1 回
#     だけ取り直し、2 回とも残っていた。付け直しは試みない。遅れて外れていることがあるので、再実行の前に実際の
#     ラベルを確かめる）、または除去後の確認の取得・判定が 1 回の再試行でも失敗し（残って見えた後の 2 回目の
#     取り直しの失敗を含む）、本文を確認できないので owner:human を付け直した（付いたことは確認済み。本文は未確認。
#     ラベルと本文の実状態を確認し、--dry-run・提案・承認からやり直す）
#  10 除去後の再確認で本文の不一致を検知した、または除去後の確認ができなかったが、owner:human を付け直せなかった・
#     付いたことを確認できなかった（ラベルが外れたままのことがある。直ちに手で付け直す。本文は出力しない）
#  11 前提が依存として効かない。前提が対象の祖先（implement-issue-tree は祖先への依存を無視する）、対象が --root の
#     ルート自身（ルートは並びの外で子孫の完了を待つので Phase の順で確かめられない。祖先を辿る前に止める）、前提の Phase が対象の
#     Phase より後ろ（phaseGate: true のランは後ろの Phase から前の Phase へ待機の辺を足して保護し、循環を解くときに
#     前提の辺の方を外す。phaseGate を使わないランでも同じに扱う）、Phase の順を確定できない（対象か前提の祖先の
#     連なりに --root のルートが無い〔ツリー外の前提を含む〕・前提の祖先の構造が異常・Phase がルートの一覧に無い）、前提が待機対象でも
#     完了済みでもない（open で owner:human も owner:joint も付いていない、または closed で state_reason が completed でない。
#     not_planned・duplicate・理由なしで閉じた前提は人の結果が出たと言えないので、ラベルを維持する）、または前提の本文が
#     対象を参照している（`#` の後の 0 埋めを許す対象の番号・対象の題名のタスク ID・同じ親の下での「前の工程」「前段」。
#     コードスパンを取り除くとつながる形〔`#` と番号の間・ID や語の途中にコードスパンがある〕も含む。
#     対象 → 前提 → 対象の循環になり、implement-issue-tree が依存の辺を外しうる）。何も書き込まない。適用せず提案のみにする。
#     参照は依存かどうかを問わず止める（「結果は #<対象> で使う」のような依存でない言及でも止まる。fail-closed）。
#     使うには前提の本文から対象への言及を除くか、ラベルを残す。後ろの Phase の前提は、人の作業の issue を対象と同じか
#     前の Phase へ移すか、ラベルを残す。ツリー外の前提は、前提の issue をツリーに入れてから再判定する。
#     --no-prereq-needed では、対象が --root のルート自身でもその配下でもない（何も書き込まない。適用せず提案のみにする）
#  12 （このスクリプトは返さない）SKILL.md Step 7.5 のフェンス自身の失敗（このスクリプトが 3 レイアウトのどれにも
#     見つからない、または前提の番号が同じ計画の対象に入っている）。何も起動していない。計画の要素の形式の誤り
#     （改行を含む）は引数エラーと同じ exit 1
#  13 子の全件を確かめられない（両経路）。対象の sub_issues_summary.total が無い・形が違う、または --children を渡した呼び出しで
#     子（sub_issues）を取得できない・応答の形が違う（JSON の文書が 1 つの配列でないものを含む）・件数が total と違う・
#     10 ページを超える・解析のコマンドが失敗した。何も書き込まない。本文のハッシュと子の集合が承認時のままなら、同じ承認の
#     まま再実行できる
#  14 子が承認時と違う（両経路）。--children を渡した呼び出しで、子の集合（増えた・減った・入れ替わった）か owner:human・owner:joint を
#     持つ子の集合（付いた・外れた。closed の子を含む）が違う、または子に別リポジトリの issue がある。または子を持つ issue
#     （total が 1 以上）に --children を渡していない（--prereq を含む）。何も書き込まない。--dry-run・提案・承認からやり直す
#
# このスクリプトは単体実行用であり source しない。待機（sleep）は除去後の確認の再試行と、除去後にラベルが残って
# 見えたときの取り直しだけで、1 回の実行で合わせて最大 2 回（1 回の待ちは OWNER_RELABEL_RETRY_WAIT 秒。既定の 1 秒なら
# 合わせて最大 2 秒）。
set -euo pipefail

MAX_BODY=65536
# implement-issue-tree は 1 issue の依存宣言がこの件数を超えるとツリー全体のランを止める
MAX_DEPS=100
LABEL='owner:human'
# 除去後の確認を再試行するまでの待ち秒（テストは 0 にして実時間で待たない）
RETRY_WAIT="${OWNER_RELABEL_RETRY_WAIT:-1}"

die() {
  local code="$1"
  shift
  echo "エラー: $*" >&2
  exit "${code}"
}

usage() {
  echo "使い方: apply-owner-relabel.sh --issue <n> --root <n> (--prereq <n>[,<n>…] | --no-prereq-needed [--children <n>[:human][:joint][,<n>[:human][:joint]…]]) (--expect-body-sha256 <hex> | --dry-run) [--repo <owner/name>]" >&2
}

# ---- 引数検証（API 未実行） ----
ISSUE="" ROOT_ARG="" PREREQ_ARG="" REPO="" HAVE_REPO=0 DRY=0 HAVE_PREREQ=0 NO_PREREQ=0 EXPECT="" HAVE_EXPECT=0
CHILDREN_ARG="" HAVE_CHILDREN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY=1
      shift
      ;;
    --no-prereq-needed)
      NO_PREREQ=1
      shift
      ;;
    --issue | --root | --prereq | --repo | --expect-body-sha256 | --children)
      [[ $# -ge 2 ]] || {
        usage
        die 1 "$1 に値がない"
      }
      case "$1" in
        --issue) ISSUE="$2" ;;
        --root) ROOT_ARG="$2" ;;
        --prereq)
          PREREQ_ARG="$2"
          HAVE_PREREQ=1
          ;;
        --repo)
          REPO="$2"
          HAVE_REPO=1
          ;;
        --expect-body-sha256)
          EXPECT="$2"
          HAVE_EXPECT=1
          ;;
        --children)
          CHILDREN_ARG="$2"
          HAVE_CHILDREN=1
          ;;
      esac
      shift 2
      ;;
    *)
      usage
      die 1 "未知の引数: $1"
      ;;
  esac
done

[[ "${ISSUE}" =~ ^[1-9][0-9]*$ ]] || die 1 "--issue は正整数で指定する"
[[ "${ROOT_ARG}" =~ ^[1-9][0-9]*$ ]] || die 1 "--root は正整数で指定する（SKILL.md Step 1 で確定したルートの番号。省略できない）"
ROOT="${ROOT_ARG}"
if [[ "${HAVE_PREREQ}" -eq 1 && "${NO_PREREQ}" -eq 1 ]]; then
  usage
  die 1 "--prereq と --no-prereq-needed は同時に指定できない"
fi
if [[ "${HAVE_PREREQ}" -eq 0 && "${NO_PREREQ}" -eq 0 ]]; then
  usage
  die 1 "--prereq か --no-prereq-needed のどちらか一方が必須"
fi
if [[ "${HAVE_PREREQ}" -eq 1 ]]; then
  [[ -n "${PREREQ_ARG}" ]] || die 1 "--prereq は 1 件以上の番号が必要"
  [[ "${PREREQ_ARG}" =~ ^[1-9][0-9]*(,[1-9][0-9]*)*$ ]] || die 1 "--prereq は正整数のカンマ区切りで指定する"
fi
# --children は子を持つ issue（集約の親）を --no-prereq-needed で外すときの、承認時の子の集合と owner:human・owner:joint の印
if [[ "${HAVE_CHILDREN}" -eq 1 ]]; then
  [[ "${NO_PREREQ}" -eq 1 ]] || die 1 "--children は --no-prereq-needed とだけ併用できる"
  [[ "${CHILDREN_ARG}" =~ ^[1-9][0-9]*(:human)?(:joint)?(,[1-9][0-9]*(:human)?(:joint)?)*$ ]] \
    || die 1 "--children は <番号>[:human][:joint] のカンマ区切りで指定する（1 件以上。印はこの順）"
  # 番号の重複（印の食い違いを含む）は承認の書き誤りなので、まとめずに止める
  CHILD_SEEN=","
  IFS=',' read -r -a CHILD_LIST <<< "${CHILDREN_ARG}"
  for c in "${CHILD_LIST[@]}"; do
    c="${c%%:*}"
    [[ "${c}" != "${ISSUE}" ]] || die 1 "--children に対象自身（#${ISSUE}）は指定できない"
    case "${CHILD_SEEN}" in
      *",${c},"*) die 1 "--children に同じ番号（#${c}）が 2 回以上ある" ;;
    esac
    CHILD_SEEN="${CHILD_SEEN}${c},"
  done
fi
# owner/name 形式で、各要素が . と .. だけではないこと（API パスの正規化で別の場所を指すのを防ぐ）。
# 明示された --repo は空でも検証する（空を省略と同じに扱うと、カレントのリポジトリへ倒れて別リポジトリの
# 同番号・同じ本文の issue を変えうる。本文のハッシュはリポジトリを含まない）
valid_repo() {
  local o n
  [[ "$1" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || return 1
  o="${1%%/*}"
  n="${1#*/}"
  [[ "${o}" != "." && "${o}" != ".." && "${n}" != "." && "${n}" != ".." ]]
}
if [[ "${HAVE_REPO}" -eq 1 ]]; then
  valid_repo "${REPO}" || die 1 "--repo は owner/name 形式で指定する（各要素は . と .. だけにできない）"
fi
if [[ "${HAVE_EXPECT}" -eq 1 ]]; then
  [[ "${EXPECT}" =~ ^[0-9a-f]{64}$ ]] || die 1 "--expect-body-sha256 は 64 桁の小文字 16 進で指定する"
fi
if [[ "${HAVE_EXPECT}" -eq 0 && "${DRY}" -eq 0 ]]; then
  usage
  die 1 "--dry-run 以外では --expect-body-sha256 が必須（--dry-run の body_sha256 を渡す）"
fi

# 重複を除いて空白区切りにする（順序は指定順）。対象自身は前提にできない。
PREREQS=""
SEEN=","
PREREQ_LIST=()
if [[ "${HAVE_PREREQ}" -eq 1 ]]; then
  IFS=',' read -r -a PREREQ_LIST <<< "${PREREQ_ARG}"
fi
for p in ${PREREQ_LIST[@]+"${PREREQ_LIST[@]}"}; do
  [[ "${p}" != "${ISSUE}" ]] || die 1 "--prereq に対象自身（#${ISSUE}）は指定できない"
  case "${SEEN}" in
    *",${p},"*) continue ;;
  esac
  SEEN="${SEEN}${p},"
  PREREQS="${PREREQS}${PREREQS:+ }${p}"
done
PREREQS_CSV="${PREREQS// /,}"
[[ "${NO_PREREQ}" -eq 0 ]] || PREREQS_CSV="none"

[[ "${RETRY_WAIT}" =~ ^[0-9]{1,2}$ ]] || die 1 "OWNER_RELABEL_RETRY_WAIT は 0〜99 の整数（秒）で指定する"

# ---- 前提確認 ----
command -v gh > /dev/null 2>&1 || die 2 "gh が見つからない"
command -v jq > /dev/null 2>&1 || die 2 "jq が見つからない"
gh auth status > /dev/null 2>&1 || die 2 "gh が未認証（gh auth login）"

# 本文の解析関数は、このスクリプト自身の実体位置から兄弟として解決する（導入形態によらず対で組み合う）。
unset CDPATH
SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd -P) || die 2 "スクリプトの位置を解決できない"
[[ -f "${SCRIPT_DIR}/owner-relabel-lib.sh" ]] || die 2 "owner-relabel-lib.sh が見つからない"
# shellcheck source=owner-relabel-lib.sh
source "${SCRIPT_DIR}/owner-relabel-lib.sh" || die 2 "owner-relabel-lib.sh を読み込めない"

WORK=$(mktemp -d) || die 2 "一時ディレクトリを作成できない"
trap 'rm -rf "${WORK}"' EXIT

# 対象リポジトリは実行の頭で 1 度だけ決め、API パスと gh issue edit の両方に同じ値を使う
if [[ "${HAVE_REPO}" -eq 0 ]]; then
  REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2> /dev/null) || die 2 "対象リポジトリを解決できない（--repo を指定する）"
  valid_repo "${REPO}" || die 2 "解決したリポジトリ名の形式が不正"
fi
API_BASE="repos/${REPO}/issues"
# gh issue edit に渡す --repo（gh の環境変数 GH_REPO と同じ名前を避ける）
GH_REPO_ARGS=(--repo "${REPO}")

# fetch_issue <n> <出力先 JSON>。応答が対象の issue（number と repository_url が一致）であることまで確かめる。
fetch_issue() {
  gh api "${API_BASE}/$1" > "$2" 2> /dev/null || return 1
  jq -e --argjson n "$1" --arg r "${REPO}" \
    'type == "object" and .number == $n and ((.repository_url // "") | ascii_downcase | endswith("/repos/" + ($r | ascii_downcase)))' \
    "$2" > /dev/null 2>&1
}

# body_of <JSON> <出力先>。本文は末尾改行・CR を含め逐語でファイルへ出す（コマンド置換を介さない）。
body_of() {
  jq -j '.body // ""' "$1" > "$2"
}

# sha256_of <ファイル>。64 桁の小文字 16 進だけを出す。計算手段が無い・出力が不正なら失敗する。
sha256_of() {
  local out
  if command -v shasum > /dev/null 2>&1; then
    out=$(shasum -a 256 < "$1") || return 1
  elif command -v sha256sum > /dev/null 2>&1; then
    out=$(sha256sum < "$1") || return 1
  else
    return 1
  fi
  out="${out%% *}"
  [[ "${out}" =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s' "${out}"
}

# label_present <JSON> [<ラベル名>]。結果は LP（1: 有 / 0: 無）。ラベル名の省略時は owner:human。
# labels が配列でない・JSON が不正など jq が異常終了したときは LP を決めず 2 を返す（「無し」にしない）。
LP=0
label_present() {
  local rc=0
  jq -e --arg l "${2:-${LABEL}}" \
    '(.labels | if type == "array" then . else error("labels is not an array") end) | [.[] | (if type == "object" then .name else . end)] | index($l) != null' \
    "$1" > /dev/null 2>&1 || rc=$?
  case "${rc}" in
    0) LP=1 ;;
    1) LP=0 ;;
    *) return 2 ;;
  esac
  return 0
}

# same_normalized <a> <b>。書いた本文と読み直した本文の照合に使う。同じ API を読み直す update-root-body.sh の
# norm_to（nocr）と同じ正規化（CR をすべて除き、末尾の LF の連なりを除く）で比べ、GitHub 側の改行の正規化だけを許す。
# 承認時のハッシュの照合と、API 読み取り同士の並行編集の検知（cmp）は、この正規化を使わず厳密に一致を見る。
same_normalized() {
  jq -Rj -s 'gsub("\r"; "") | sub("\n+\\z"; "")' "$1" > "${WORK}/norm_a.txt" 2> /dev/null || return 1
  jq -Rj -s 'gsub("\r"; "") | sub("\n+\\z"; "")' "$2" > "${WORK}/norm_b.txt" 2> /dev/null || return 1
  cmp -s "${WORK}/norm_a.txt" "${WORK}/norm_b.txt"
}

# 除去後の確認で、本文の不一致を検知した（exit 5）、または取得・判定ができなかった（exit 9）とき。owner:human を付け直し、
# 付いたことを読み直して確かめてから、引数の終了コードで止める。付け直せない・付いたことを確認できないときは exit 10
# （ラベルが外れたままのことがある）。本文は出力しない。
relabel_and_die() {
  local code="$1" why="$2" t5="${WORK}/target5.json"
  gh issue edit "${ISSUE}" "${GH_REPO_ARGS[@]}" --add-label "${LABEL}" > /dev/null \
    || die 10 "${why}。${LABEL} の付け直しに失敗した。ラベルが外れたままになっている。直ちに手で付け直す"
  fetch_issue "${ISSUE}" "${t5}" || die 10 "${why}。付け直し後の確認を取得できない。ラベルが外れたままの可能性がある。実状態を確認し、必要なら手で付け直す"
  label_present "${t5}" || die 10 "${why}。付け直し後のラベルを判定できない。ラベルが外れたままの可能性がある。実状態を確認し、必要なら手で付け直す"
  [[ "${LP}" -eq 1 ]] || die 10 "${why}。付け直したが ${LABEL} が付いていない。ラベルが外れたままになっている。直ちに手で付け直す"
  die "${code}" "${why}。${LABEL} を付け直し、付いたことを確認した。ラベルと本文の実状態を確認し、--dry-run・提案・承認からやり直す"
}

# 除去後の確認の取得。取得とラベルの解析を 1 組として、失敗したら短い間隔で 1 回だけ再試行する（一時的な失敗だけで
# 付け直しへ進まない）。結果は第 1 引数のファイルと LP。
fetch_after_removal() {
  fetch_issue "${ISSUE}" "$1" && label_present "$1" && return 0
  sleep "${RETRY_WAIT}"
  fetch_issue "${ISSUE}" "$1" && label_present "$1"
}

# remove_and_check <除去の失敗時の文言> <除去後の確認の出力先 JSON>。owner:human を外し、除去の終了コードに
# かかわらず対象を取り直してラベルの実状態で判定する（GitHub 側で除去が反映された後に通信が切れると、gh issue edit は
# 非ゼロでもラベルは外れている。非ゼロだけで exit 8 にすると、除去後の本文の照合と付け直しを飛ばしてしまう）。
# 残って見えたときは、除去の終了コードによらず短い間隔をあけてもう 1 回だけ取り直す（反映が遅れて残って見えるだけの
# ことがある。0 で返った除去もすぐには反映されないことがある）。
#   外れている → 戻る（呼び出し側が成功時と同じく本文を確かめる。不一致なら付け直して exit 5）
#   2 回とも残っている → 除去が非ゼロなら exit 8（ラベルは残っている）、ゼロなら exit 9（付け直さない）
#   取り直し・判定ができない → owner:human を付け直して exit 9（付け直せなければ exit 10）
remove_and_check() {
  local fail_msg="$1" out="$2" rm_rc=0
  gh issue edit "${ISSUE}" "${GH_REPO_ARGS[@]}" --remove-label "${LABEL}" > /dev/null || rm_rc=$?
  if ! fetch_after_removal "${out}"; then
    if [[ "${rm_rc}" -ne 0 ]]; then
      relabel_and_die 9 "ラベルの除去が非ゼロ（${rm_rc}）で終わり、実状態の確認も 1 回の再試行で取得・判定できない"
    fi
    relabel_and_die 9 "除去後の確認を 1 回の再試行でも取得・判定できない"
  fi
  [[ "${LP}" -eq 1 ]] || return 0
  # 取り直すとラベルが残って見える。待ちは fetch_after_removal の再試行と合わせて最大 2 回。取り直しは別の
  # ファイルへ取り、成功したときだけ差し替える（gh api の失敗で out を切り詰めない）。
  local how="除去は成功扱い"
  [[ "${rm_rc}" -eq 0 ]] || how="ラベルの除去が非ゼロ（${rm_rc}）で終わり"
  sleep "${RETRY_WAIT}"
  if ! fetch_issue "${ISSUE}" "${WORK}/recheck.json" || ! label_present "${WORK}/recheck.json"; then
    relabel_and_die 9 "${how}で、取り直すと残って見えたが、もう 1 回の取り直しを取得・判定できない"
  fi
  if [[ "${LP}" -eq 1 ]]; then
    [[ "${rm_rc}" -eq 0 ]] \
      || die 8 "${fail_msg}（2 回取り直して ${LABEL} が残っていることを確認した。再実行の前に実際のラベルを確かめる）"
    die 9 "除去は成功扱いなのに、2 回取り直しても ${LABEL} が残っている。付け直さない。遅れて外れていることがあるので、再実行の前に実際のラベルを確かめる"
  fi
  mv -f "${WORK}/recheck.json" "${out}"
  return 0
}

BODY_SHA=""
emit() {
  echo "result=$1 issue=${ISSUE} prereqs=${PREREQS_CSV} body=$2 label=$3"
  if [[ "$1" == "dry-run" ]]; then
    echo "body_sha256=${BODY_SHA}"
  fi
}

# 承認時のハッシュと現在の本文のハッシュを比べる。--dry-run で期待値が無ければ照合しない。
check_hash() {
  [[ "${HAVE_EXPECT}" -eq 1 ]] || return 0
  [[ "$1" == "${EXPECT}" ]] || die 5 "本文が承認時から変わっている（ハッシュ不一致）。何も変更しない。--dry-run・提案・承認からやり直す"
}

# deps_bound_or_die <本文のファイル> <文脈>。依存宣言の件数の上界が MAX_DEPS を超えうる・数えられないなら exit 3（何も書かない）。
# ラベルを外すと対象が着手可能になり、implement-issue-tree は依存宣言が多すぎる issue でツリー全体のランを止めるため、両経路で呼ぶ。
deps_bound_or_die() {
  local bound
  bound=$(orl_deps_bound "$1") || die 3 "本文の依存宣言の件数を数えられない（NUL を含む等）。何も書かない"
  [[ "${bound}" =~ ^[0-9]+$ ]] || die 3 "本文の依存宣言の件数を数えられない。何も書かない"
  [[ "${bound}" -le "${MAX_DEPS}" ]] \
    || die 3 "$2の依存宣言が上限 ${MAX_DEPS} 件を超えうる（依存になりうる番号・タスク ID 等が ${bound} 件）。何も書かない"
}

# subs_len <sub_issues の応答> <true|false>。応答が JSON の文書 1 つの配列で、各要素の番号が正整数（true なら repository_url と
# labels の形も）であることを確かめ、件数を出す。文書が複数の応答を通すと、件数を数えられずページの途中で打ち切ってしまう。
subs_len() {
  local n
  n=$(jq -ser --argjson full "$2" 'if length == 1 and (.[0] | type) == "array" and all(.[0][]; type == "object" and (.number | type) == "number" and .number >= 1
      and .number == (.number | floor) and (($full | not) or ((.repository_url | type) == "string" and (.labels | type) == "array"
      and all(.labels[]; type == "object" and (.name | type) == "string"))))
    then .[0] | length else error("bad sub_issues") end' "$1" 2> /dev/null) || return 1
  [[ "${n}" =~ ^[0-9]+$ ]] || return 1
  printf '%s' "${n}"
}

# children_total <対象の JSON>。sub_issues_summary.total を TOTAL に入れる（API 呼び出しは増やさない）。無い・null・形が違えば
# 子の有無を確かめられないので exit 13（子が無い扱いにしない）。
TOTAL=""
children_total() {
  TOTAL=$(jq -er '.sub_issues_summary.total | if type == "number" and . >= 0 and . == floor then . else error("bad total") end' "$1" 2> /dev/null) || TOTAL=""
  [[ "${TOTAL}" =~ ^[0-9]+$ ]] \
    || die 13 "#${ISSUE} の sub_issues_summary が無いか形式が違う。子の有無を確かめられないので外さない。何も変更しない"
}

# verify_children。--children を渡したときだけ、ラベルを外す前（--dry-run でも）に呼ぶ。書き込みはしない。
# 対象の sub_issues を全ページ取り直し（state で絞らない。closed の子も数える）、`番号[:human][:joint]` の集合として承認時の
# --children と比べる。承認後に子が増えた・減った・入れ替わった・子の owner:human か owner:joint が付いた・外れた場合に、承認時の
# 判定（子の完了の集約だけ。owner:joint だけの子は owner:human の確認から外す）のまま親のラベルを外さないため。
# 終了コードの使い分けは冒頭コメントの 13・14。
verify_children() {
  local page=1 cj len n rc=0 got="${WORK}/children_got.txt" have="${WORK}/children_have.txt" want="${WORK}/children_want.txt"
  children_total "${T1}"
  : > "${got}"
  while :; do
    cj="${WORK}/children_${page}.json"
    gh api "${API_BASE}/${ISSUE}/sub_issues?per_page=100&page=${page}" > "${cj}" 2> /dev/null \
      || die 13 "#${ISSUE} の子（sub_issues）を取得できない。子の全件を確かめられないので外さない。何も変更しない"
    len=$(subs_len "${cj}" true) \
      || die 13 "#${ISSUE} の子（sub_issues）の応答の形式が違う。子の全件を確かめられないので外さない。何も変更しない"
    # 1 行 1 件で「番号」に owner:human なら「:human」、owner:joint なら「:joint」をこの順で付け、別リポジトリの子は「other」を書く
    # （題名・本文は読まない）
    jq -r --arg r "${REPO}" --arg l "${LABEL}" '.[]
        | if (.repository_url | ascii_downcase | endswith("/repos/" + ($r | ascii_downcase)) | not) then "other"
          else [.labels[].name] as $n | (.number | tostring) + (if ($n | index($l)) != null then ":human" else "" end)
            + (if ($n | index("owner:joint")) != null then ":joint" else "" end) end' \
      "${cj}" >> "${got}" 2> /dev/null || die 13 "#${ISSUE} の子（sub_issues）を読めない。外さない。何も変更しない"
    [[ "${len}" -ge 100 ]] || break
    page=$((page + 1))
    [[ "${page}" -le 10 ]] || die 13 "#${ISSUE} の子（sub_issues）が 10 ページを超え、全件を確かめられない。外さない。何も変更しない"
  done
  awk '$0 == "other" { bad = 1 } END { exit bad }' "${got}" || rc=$?
  case "${rc}" in
    0) ;;
    1) die 14 "#${ISSUE} の子に別リポジトリの issue がある。子の全件を確かめられないので外さない。何も変更しない。--dry-run・提案・承認からやり直す" ;;
    *) die 13 "#${ISSUE} の子のリポジトリを判定できない。外さない。何も変更しない" ;;
  esac
  LC_ALL=C sort -u "${got}" > "${have}" || die 13 "#${ISSUE} の子の番号を並べられない。外さない。何も変更しない"
  tr ',' '\n' <<< "${CHILDREN_ARG}" | LC_ALL=C sort -u > "${want}" || die 13 "承認時の子の番号を並べられない。外さない。何も変更しない"
  # 重複を除いた件数で比べる（ページを送る間に並びが変わると、同じ子が 2 回出て別の子を取りこぼす）
  n=$(awk 'END { print NR }' "${have}") || die 13 "#${ISSUE} の子の件数を数えられない。外さない。何も変更しない"
  [[ "${n}" == "${TOTAL}" ]] \
    || die 13 "#${ISSUE} の取得した子の件数（${n}）が sub_issues_summary.total（${TOTAL}）と違う。子の全件を確かめられないので外さない。何も変更しない"
  cmp -s "${have}" "${want}" \
    || die 14 "#${ISSUE} の子の集合か、${LABEL}・owner:joint を持つ子の集合が承認時（--children）と違う（子が増えた・減った・入れ替わった、子の ${LABEL} か owner:joint が付いた・外れた）。外さない。何も変更しない。--dry-run・提案・承認からやり直す"
}

# no_children_or_die <対象の JSON>。--children を渡さない呼び出し（--prereq を含む）でラベルを外す前に呼ぶ。取得済みの応答の
# sub_issues_summary.total だけを見て、1 以上なら子を持つ issue なので、子を確かめないまま外さず exit 14。
no_children_or_die() {
  local why="--children（承認時の子の集合）が渡されていない（承認後に子が増えたことがある）"
  [[ "${NO_PREREQ}" -eq 1 ]] || why="前提を追記する経路（--prereq）では子を確かめられない（承認後に子が増えたことがある）"
  children_total "$1"
  [[ "${TOTAL}" == "0" ]] || die 14 "#${ISSUE} は子を持つが、${why}。外さない。何も変更しない。--dry-run・提案・承認からやり直す"
}

# parent_of <JSON>。親の番号を出す（親なしは空）。応答の repository_url の下の issue でない・形式が違うときは失敗する。
parent_of() {
  jq -er '(.parent_issue_url // null) as $u | ((.repository_url // "") | ascii_downcase) as $r
    | if $u == null then ""
      elif ($u | type) == "string" and $r != ""
        and ($u | ascii_downcase | startswith($r + "/issues/"))
        and ($u | test("/issues/[1-9][0-9]*\\z")) then ($u | capture("/issues/(?<n>[1-9][0-9]*)\\z") | .n)
      else error("bad parent") end' "$1" 2> /dev/null
}
# 祖先の深さの上限（Phase 親・ルートを含む実際のツリーの段数より十分に大きい）
MAX_DEPTH=40
# walk_ancestors <起点の番号> <起点の JSON>。親を辿り、ANC に祖先を近い順の空白区切りで入れる（親なしは空）。
# --root のルートに着いたらそこで止める（ルートより上はツリーの外で、取得の失敗や別リポジトリの親で判定を止めない）。
# ルートに着かなければ最上位まで辿る（呼び出し側が「ルートの下に無い」として止める）。
# 返り値: 0 確定 / 2 祖先の取得失敗 / 3 構造の異常（親が別リポジトリ・parent_issue_url の形式の違い・循環・深すぎる）。
# 失敗の理由は ANC_WHY（題名・本文は含めない）。取得した祖先は WORK に置き、対象と前提で同じ祖先を取り直さない。
ANC="" ANC_WHY=""
walk_ancestors() {
  local start="$1" cur="$2" par depth=0 seen=","
  ANC="" ANC_WHY=""
  while :; do
    par=$(parent_of "${cur}") || {
      ANC_WHY="親が別リポジトリにある、または parent_issue_url の形式が違う"
      return 3
    }
    [[ -n "${par}" ]] || return 0
    if [[ "${par}" == "${start}" || "${seen}" == *",${par},"* ]]; then
      ANC_WHY="親の連なりが循環している"
      return 3
    fi
    depth=$((depth + 1))
    if [[ "${depth}" -gt "${MAX_DEPTH}" ]]; then
      ANC_WHY="親の連なりが ${MAX_DEPTH} 段を超える"
      return 3
    fi
    seen="${seen}${par},"
    ANC="${ANC}${ANC:+ }${par}"
    [[ "${par}" != "${ROOT}" ]] || return 0
    cur="${WORK}/ancestor_${par}.json"
    if [[ ! -f "${cur}" ]]; then
      fetch_issue "${par}" "${cur}" || {
        rm -f "${cur}"
        ANC_WHY="祖先 #${par} を取得できない"
        return 2
      }
    fi
  done
}

# ---- 対象の取得 ----
T1="${WORK}/target1.json"
fetch_issue "${ISSUE}" "${T1}" || die 2 "#${ISSUE} を取得できない、または repo / 番号が一致しない"
if jq -e '.pull_request != null' "${T1}" > /dev/null 2>&1; then
  die 2 "#${ISSUE} は PR であり issue ではない"
fi
jq -e '.state == "open"' "${T1}" > /dev/null 2>&1 || die 2 "#${ISSUE} は open ではない"
BODY1="${WORK}/body1.md"
body_of "${T1}" "${BODY1}" || die 2 "#${ISSUE} の本文を取り出せない"
BODY_SHA=$(sha256_of "${BODY1}") || die 2 "本文のハッシュを計算できない（shasum / sha256sum が無い）"
label_present "${T1}" || die 2 "#${ISSUE} のラベルを判定できない（応答の形式が不正）"
HAS_HUMAN="${LP}"

# ---- --no-prereq-needed: 本文は編集せず、ラベルだけを外す ----
if [[ "${NO_PREREQ}" -eq 1 ]]; then
  if [[ "${HAS_HUMAN}" -eq 0 ]]; then
    label_present "${T1}" 'owner:joint' || die 2 "#${ISSUE} のラベルを判定できない（応答の形式が不正）"
    if [[ "${LP}" -eq 1 ]]; then
      die 2 "#${ISSUE} に ${LABEL} が付いていない（owner:joint は自動で外さない。分割は提案のみ）。何も変更しない"
    fi
    # ラベルが既に無くても本文は照合する（exit 8 の後に遅れて外れた等。本文が承認時と違うまま unchanged で終えると、
    # 承認していない本文の issue を見過ごす）。不一致なら付け直さずに止める（外した経緯をこのスクリプトは知らない）。
    if [[ "${HAVE_EXPECT}" -eq 1 && "${BODY_SHA}" != "${EXPECT}" ]]; then
      die 5 "#${ISSUE} の ${LABEL} は既に外れているが、本文が承認時から変わっている（ハッシュ不一致）。付け直さない。何も変更しない。ラベルと本文の実状態を確かめ、--dry-run・提案・承認からやり直す"
    fi
    if [[ "${DRY}" -eq 1 ]]; then
      emit dry-run unchanged absent
    else
      emit unchanged unchanged absent
    fi
    exit 0
  fi
  check_hash "${BODY_SHA}"
  # 本文は編集しないが、外すと対象が着手可能になるので依存宣言の件数の上界を確かめる（承認時の本文。ハッシュの照合の後）
  deps_bound_or_die "${BODY1}" "本文"
  # 承認したツリー（--root）の対象であること。ルート自身は親を辿らない（ルートより上はツリーの外）
  if [[ "${ISSUE}" != "${ROOT}" ]]; then
    rc=0
    walk_ancestors "${ISSUE}" "${T1}" || rc=$?
    [[ "${rc}" -eq 0 ]] || die 2 "#${ISSUE} の祖先を確定できない（${ANC_WHY}）。何も変更しない"
    [[ " ${ANC} " == *" ${ROOT} "* ]] \
      || die 11 "対象 #${ISSUE} は --root のルート #${ROOT} 自身でもその配下でもない。外さない。何も変更しない。適用せず提案のみにする"
  fi
  if [[ "${HAVE_CHILDREN}" -eq 1 ]]; then
    verify_children
  else
    no_children_or_die "${T1}"
  fi
  if [[ "${DRY}" -eq 1 ]]; then
    emit dry-run unchanged would-remove
    exit 0
  fi
  T4="${WORK}/target4.json"
  remove_and_check "ラベルの除去に失敗した。本文は触れていない。同じ承認のまま再実行できる" "${T4}"
  # 本文に触れていないので、承認時のハッシュのままであること（除去の間に本文が変わっていれば付け直す）
  BODY4="${WORK}/body4.md"
  body_of "${T4}" "${BODY4}" || relabel_and_die 5 "除去後の本文を取り出せない"
  READ_SHA4=$(sha256_of "${BODY4}") || relabel_and_die 5 "除去後の本文のハッシュを計算できない"
  [[ "${READ_SHA4}" == "${BODY_SHA}" ]] || relabel_and_die 5 "除去後の本文が承認時から変わっている"
  emit applied unchanged removed
  exit 0
fi

# 子を持つ issue は、前提の取得より前に止める（この経路では子を確かめられない）
[[ "${HAS_HUMAN}" -eq 0 ]] || no_children_or_die "${T1}"

# ラベルを外すとき（書き込みがあるとき）は、本文由来の判定（前提の待機・依存宣言の上界）より先にハッシュを照合する。
# 承認後に本文が変わっていれば、それらの判定結果ではなくまず exit 5 にする。ラベルが既に無い呼び出しは、書き込みでは
# 照合せず（下の unchanged の分岐）、--dry-run では下の分岐で照合する。
[[ "${HAS_HUMAN}" -eq 0 ]] || check_hash "${BODY_SHA}"

# 前提にする issue は実在する issue でなければならない（番号の打ち間違いで存在しない前提を書かない）。
for p in ${PREREQS}; do
  PJ="${WORK}/prereq_${p}.json"
  fetch_issue "${p}" "${PJ}" || die 2 "前提にする #${p} を取得できない"
  if jq -e '.pull_request != null' "${PJ}" > /dev/null 2>&1; then
    die 2 "前提にする #${p} は PR であり issue ではない"
  fi
  # 前提は人の結果を待っている issue（open で owner:human か owner:joint）か、人の結果が出た issue（closed で state_reason が
  # completed）に限る。待つ相手の居ない前提を書いてラベルを外すと、対象がすぐ着手される。completed 以外で閉じた前提
  # （not_planned・duplicate・理由なし等）は成果物が無いことがあるので止める（成果物の有無そのものは判定しない。SKILL.md Step 2 の責務）。
  # completed の前提も宣言する（implement-issue-tree は closed の依存を待たない。再び開かれれば待つ）。
  # この検査はラベルを外すときだけ行う（既に外れていて前提も宣言済みの再実行は、前提がその後に closed になっていても
  # unchanged で終える）
  if [[ "${HAS_HUMAN}" -eq 1 ]]; then
    if ! jq -e '.state == "open"' "${PJ}" > /dev/null 2>&1; then
      jq -e '.state == "closed" and .state_reason == "completed"' "${PJ}" > /dev/null 2>&1 \
        || die 11 "前提にする #${p} は open でも、completed で閉じた issue でもない（not_planned・duplicate 等は人の結果が出たと言えない）。ラベルを維持する。適用せず提案のみにする"
      continue
    fi
    label_present "${PJ}" || die 2 "前提にする #${p} のラベルを判定できない（応答の形式が不正）"
    if [[ "${LP}" -eq 0 ]]; then
      label_present "${PJ}" 'owner:joint' || die 2 "前提にする #${p} のラベルを判定できない（応答の形式が不正）"
      [[ "${LP}" -eq 1 ]] || die 11 "前提にする #${p} に ${LABEL} も owner:joint も付いていない（人の結果を待つ対象でない）。適用せず提案のみにする"
    fi
  fi
done

# ---- 前提が依存として効くか（効かない前提を書いてラベルを外すと、人の結果を待たずに実装される） ----
# implement-issue-tree は祖先への dependsOn を無視し、循環を作る dependsOn の辺を外す（祖先は子孫の完了を待つ木の辺を持つ）。
# 祖先は対象の parent_issue_url を辿って求め、確定できなければ止める（exit 2）。祖先・対象を参照する前提は exit 11。

# 対象がルート自身なら、前提の Phase をルートの並びで比べられない（ルートは並びの外で、子孫の完了を待つ）。祖先を辿る前に
# 止める（ルートより上の取得の失敗や別リポジトリの親を、前提不備の exit 2 にしない）
[[ "${ISSUE}" != "${ROOT}" ]] \
  || die 11 "対象 #${ISSUE} は --root のルート #${ROOT} 自身。ルート自身には前提を足さない（Phase の順で前提が効くかを確かめられない）。適用せず提案のみにする"
rc=0
walk_ancestors "${ISSUE}" "${T1}" || rc=$?
[[ "${rc}" -eq 0 ]] || die 2 "#${ISSUE} の祖先を確定できない（${ANC_WHY}）。何も書かない"
TARGET_ANC="${ANC}"
ANCESTORS=",${TARGET_ANC// /,},"
for p in ${PREREQS}; do
  case "${ANCESTORS}" in
    *",${p},"*) die 11 "前提にする #${p} は対象 #${ISSUE} の祖先。implement-issue-tree は祖先への依存を無視するので、前提として効かない。適用せず提案のみにする" ;;
  esac
done

# ---- 前提が Phase ゲートで外れないか（後ろの Phase の前提は、implement-issue-tree の phaseGate で外される） ----
# phaseGate: true のランは、ルート直下の単位（Phase 親か子を持たない issue）を sub_issues の並び順に直列化し、
# 後ろの単位の部分木の全ノードから前の単位の子孫へ待機の辺を足す。循環を解くときはこの辺を保護し、本文由来の
# dependsOn の辺を外す（skills/implement-issue-tree/SKILL.md の「引数」表の phaseGate の行）。対象（前の Phase）が
# 前提（後ろの Phase）を待つと、前提 → 対象のゲートの辺と循環になり、足した前提の方が外れて、ラベルを外した対象が
# 人の結果を待たずに着手される。そこで前提の Phase が対象の Phase と同じか前の場合だけ適用し、後ろなら exit 11。
# phaseGate を使わないランでも同じに扱う（実行時の引数はここから見えない）。
# ルートは --root の番号（SKILL.md Step 1 で確定したルート）、Phase は「祖先の連なりでそのルートの直下にある祖先（自身が
# ルート直下なら自身）」とする。対象の最上位の祖先をルートとみなさない（ルートがさらに別の issue の sub-issue だと、
# Phase を 1 段上で判定して後ろの Phase の前提を通してしまう）。Phase の順を確定できない（対象か前提の祖先の連なりに
# ルートが無い・前提の祖先の構造が異常・Phase がルートの一覧に無い）ときも exit 11（fail-closed で提案のみ）。
# 取得の失敗・応答の形式の違いは exit 2。

# phase_of <自身の番号> <祖先の空白区切り（近い順）>。祖先の連なりにルートがあれば、PHASE にルート直下の祖先（自身が
# ルート直下なら自身）を入れて 0 を返す。無ければ（ルートの下に無い）PHASE を空にして 1 を返す。
PHASE=""
phase_of() {
  local prev="$1" a
  PHASE=""
  for a in $2; do
    if [[ "${a}" == "${ROOT}" ]]; then
      PHASE="${prev}"
      return 0
    fi
    prev="${a}"
  done
  return 1
}
phase_of "${ISSUE}" "${TARGET_ANC}" \
  || die 11 "対象 #${ISSUE} の祖先の連なりにルート #${ROOT} が無く（ルートの下に無い）、Phase を確定できない。Phase ゲートで前提が外れないと確かめられないので、適用せず提案のみにする"
TARGET_PHASE="${PHASE}"

# ルートの sub_issues を全ページ取得し、同じリポジトリの要素の番号を並び順に 1 行 1 件で書く（state で絞らない。
# ランは closed の単位も並びに数える）。GitHub の sub-issue は親ごとに 100 件までなので、10 ページで打ち切る。
ROOT_SUBS="${WORK}/root_subs.txt"
: > "${ROOT_SUBS}"
page=1
while :; do
  SJ="${WORK}/root_subs_${page}.json"
  gh api "${API_BASE}/${ROOT}/sub_issues?per_page=100&page=${page}" > "${SJ}" 2> /dev/null \
    || die 2 "ルート #${ROOT} の sub_issues を取得できない（Phase の順を確定できない）。何も書かない"
  len=$(subs_len "${SJ}" false) \
    || die 2 "ルート #${ROOT} の sub_issues の応答の形式が違う（Phase の順を確定できない）。何も書かない"
  jq -r --arg r "${REPO}" '.[] | select((.repository_url // "") | ascii_downcase | endswith("/repos/" + ($r | ascii_downcase))) | .number' \
    "${SJ}" >> "${ROOT_SUBS}" 2> /dev/null || die 2 "ルート #${ROOT} の sub_issues を読めない。何も書かない"
  [[ "${len}" -ge 100 ]] || break
  page=$((page + 1))
  [[ "${page}" -le 10 ]] || die 11 "ルート #${ROOT} の sub_issues が 10 ページを超え、Phase の順を確定できない。適用せず提案のみにする"
done
# pos_of <番号>。ルートの並びでの位置（1 始まり）。無ければ空。
pos_of() {
  awk -v n="$1" '$0 == n { print NR; exit }' "${ROOT_SUBS}"
}
TARGET_POS=$(pos_of "${TARGET_PHASE}")
[[ -n "${TARGET_POS}" ]] || die 11 "対象 #${ISSUE} の Phase #${TARGET_PHASE} がルート #${ROOT} の sub_issues に無く、Phase の順を確定できない。適用せず提案のみにする"
for p in ${PREREQS}; do
  rc=0
  walk_ancestors "${p}" "${WORK}/prereq_${p}.json" || rc=$?
  case "${rc}" in
    0) ;;
    2) die 2 "前提にする #${p} の祖先を確定できない（${ANC_WHY}）。何も書かない" ;;
    *) die 11 "前提にする #${p} の Phase を確定できない（${ANC_WHY}）。適用せず提案のみにする" ;;
  esac
  # ツリー外の前提は止める: 同じランの Phase の順で効くかをここで確かめられない。人の作業はツリー内に置く運用で、
  # ツリー外の前提が要るときは、その issue をツリーに入れてから再判定する
  phase_of "${p}" "${ANC}" \
    || die 11 "前提にする #${p} の祖先の連なりにルート #${ROOT} が無く（ツリー外）、Phase の順を確定できない。前提の issue をツリーに入れてから再判定する。適用せず提案のみにする"
  ppos=$(pos_of "${PHASE}")
  [[ -n "${ppos}" ]] || die 11 "前提にする #${p} の Phase #${PHASE} がルート #${ROOT} の sub_issues に無く、Phase の順を確定できない。適用せず提案のみにする"
  [[ "${ppos}" -le "${TARGET_POS}" ]] || die 11 "前提にする #${p} は対象 #${ISSUE} より後ろの Phase にある（ルート #${ROOT} の並びで #${PHASE} が #${TARGET_PHASE} より後ろ）。implement-issue-tree の phaseGate では前提の辺が外されるので、前提として効かない。適用せず提案のみにする"
done

# 前提の本文が対象を参照していれば、対象 → 前提 → 対象の循環になりうる（循環の辺は外されうる）。
# lib の宣言判定（許可リストで狭い）ではなく、依存抽出より広い条件で拾う: `#` の後の 0 埋めを許す対象の番号、
# 対象の題名のタスク ID（兄弟のタスク ID 参照）、同じ親の下での「前の工程」「前段」（直前の兄弟への参照）。依存抽出はコードスパンを
# 取り除いて前後をつないでから読むので、取り除いた後に初めて成り立つ形も拾う（判定は lib の orl_refers）。
# 結果は理由の種類だけ（題名・本文は出さない）。jq の異常終了は判定できないので止める。
# 対象の題名は文字列でなければ止める（空の題名として扱うと、タスク ID を照合しないまま前提を書く）
jq -e '.title | type == "string"' "${T1}" > /dev/null 2>&1 \
  || die 2 "#${ISSUE} の題名が文字列でない（応答の形式が不正）。タスク ID を照合できないので何も書かない"
for p in ${PREREQS}; do
  rc=0
  why=$(orl_refers "${WORK}/prereq_${p}.json" "${T1}" "${ISSUE}") || rc=$?
  [[ "${rc}" -eq 0 ]] || die 2 "前提にする #${p} の本文を判定できない（jq 終了コード ${rc}）。何も書かない"
  case "${why}" in
    none) ;;
    ref) die 11 "前提にする #${p} の本文が対象 #${ISSUE} を参照している。循環になり依存が外されうるので、前提として効かない。適用せず提案のみにする" ;;
    task-id) die 11 "前提にする #${p} の本文に対象 #${ISSUE} の題名のタスク ID がある。循環になり依存が外されうるので、前提として効かない。適用せず提案のみにする" ;;
    prev-step) die 11 "前提にする #${p} は対象 #${ISSUE} と同じ親の下にあり、本文が前の工程を参照している。循環になり依存が外されうるので、前提として効かない。適用せず提案のみにする" ;;
    *) die 2 "前提にする #${p} の判定結果が想定外。何も書かない" ;;
  esac
done

# ---- 追記が要るかの判定 ----
rc=0
orl_declared "${BODY1}" "${PREREQS}" || rc=$?
case "${rc}" in
  0) NEED_EDIT=0 ;;
  1) NEED_EDIT=1 ;;
  4) exit 4 ;;
  *) die 2 "本文の解析に失敗した（exit ${rc}）" ;;
esac

if [[ "${HAS_HUMAN}" -eq 0 ]]; then
  if [[ "${NEED_EDIT}" -eq 1 ]]; then
    die 2 "#${ISSUE} に ${LABEL} が付いていない（owner:joint は自動で外さない。分割は提案のみ）。前提も未宣言のため何も変更しない"
  fi
  # ラベルも前提も目的の状態。書くものが無いので、書き込みでは照合せず終える（--dry-run は照合する）
  if [[ "${DRY}" -eq 1 ]]; then
    check_hash "${BODY_SHA}"
    emit dry-run unchanged absent
  else
    emit unchanged unchanged absent
  fi
  exit 0
fi

OUT_FILE="${WORK}/new-body.md"
if [[ "${NEED_EDIT}" -eq 1 ]]; then
  rc=0
  orl_add "${BODY1}" "${PREREQS}" > "${OUT_FILE}" || rc=$?
  [[ "${rc}" -eq 0 ]] || die 4 "追記後の本文を生成できない（exit ${rc}）"
  WRITE_LEN=$(jq -Rs 'length' "${OUT_FILE}") || die 3 "本文の長さを計測できない"
  [[ "${WRITE_LEN}" -le "${MAX_BODY}" ]] || die 3 "追記後の本文が ${MAX_BODY} 文字を超える（${WRITE_LEN} 文字）。編集しない"
fi
if [[ "${NEED_EDIT}" -eq 1 ]]; then
  deps_bound_or_die "${OUT_FILE}" "追記後の本文"
else
  deps_bound_or_die "${BODY1}" "本文"
fi

if [[ "${DRY}" -eq 1 ]]; then
  emit dry-run "$([[ "${NEED_EDIT}" -eq 1 ]] && echo would-edit || echo unchanged)" would-remove
  exit 0
fi

# ---- 1. 前提の追記 ----
if [[ "${NEED_EDIT}" -eq 1 ]]; then
  # 条件付き更新が API に無いため、取得時点の本文と一致する場合に限って書く（厳密一致）。
  T2="${WORK}/target2.json"
  BODY2="${WORK}/body2.md"
  fetch_issue "${ISSUE}" "${T2}" || die 5 "編集直前の再取得に失敗した。編集しない"
  body_of "${T2}" "${BODY2}" || die 5 "編集直前の本文を取り出せない。編集しない"
  cmp -s "${BODY1}" "${BODY2}" || die 5 "取得後に本文が変更された（並行編集）。編集しない。--dry-run・提案・承認からやり直す"
  gh issue edit "${ISSUE}" "${GH_REPO_ARGS[@]}" --body-file "${OUT_FILE}" > /dev/null \
    || die 6 "本文の編集に失敗した。ラベルは外していない。本文の実状態を確認する"
fi

# ---- 2. 読み直して確認する（確認できなければラベルに触れない） ----
T3="${WORK}/target3.json"
BODY3="${WORK}/body3.md"
fetch_issue "${ISSUE}" "${T3}" || die 7 "読み直しに失敗した。前提を確認できないためラベルは外していない"
body_of "${T3}" "${BODY3}" || die 7 "読み直した本文を取り出せない。ラベルは外していない"
rc=0
orl_declared "${BODY3}" "${PREREQS}" || rc=$?
[[ "${rc}" -eq 0 ]] || die 7 "読み直した本文で前提 (${PREREQS_CSV}) を確認できない（exit ${rc}）。ラベルは外していない"
if [[ "${NEED_EDIT}" -eq 1 ]]; then
  # 前提が宣言されているだけでなく、書いた本文そのものであること（他の変更が混ざっていない）
  same_normalized "${OUT_FILE}" "${BODY3}" || die 7 "読み直した本文が書いた本文と一致しない。ラベルは外していない。本文の実状態を確認する"
else
  # 書いていないので、本文は承認時のままであること
  READ_SHA=$(sha256_of "${BODY3}") || die 7 "読み直した本文のハッシュを計算できない。ラベルは外していない"
  [[ "${READ_SHA}" == "${BODY_SHA}" ]] || die 5 "読み直した本文が承認時から変わっている。ラベルは外していない。--dry-run・提案・承認からやり直す"
fi

# ---- 3. ラベルの除去 ----
BODY_STATE=$([[ "${NEED_EDIT}" -eq 1 ]] && echo edited || echo unchanged)
label_present "${T3}" || die 7 "読み直したラベルを判定できない。ラベルは外していない"
if [[ "${LP}" -eq 0 ]]; then
  if [[ "${NEED_EDIT}" -eq 1 ]]; then
    emit applied "${BODY_STATE}" absent
  else
    emit unchanged "${BODY_STATE}" absent
  fi
  exit 0
fi

if [[ "${NEED_EDIT}" -eq 1 ]]; then
  REMOVE_FAIL_MSG="ラベルの除去に失敗した。本文は編集済みで前提を確認済み。再実行は --dry-run・提案・承認からやり直す"
else
  REMOVE_FAIL_MSG="ラベルの除去に失敗した。本文は触れていない。同じ承認のまま再実行できる"
fi
T4="${WORK}/target4.json"
remove_and_check "${REMOVE_FAIL_MSG}" "${T4}"

# ---- 4. 除去後の本文の再確認（確認済みの本文のままで、全前提が宣言されていること。違えば付け直す） ----
BODY4="${WORK}/body4.md"
body_of "${T4}" "${BODY4}" || relabel_and_die 5 "除去後の本文を取り出せない"
same_normalized "${BODY3}" "${BODY4}" || relabel_and_die 5 "除去後の本文が確認済みの本文と一致しない"
rc=0
orl_declared "${BODY4}" "${PREREQS}" || rc=$?
[[ "${rc}" -eq 0 ]] || relabel_and_die 5 "除去後の本文で前提 (${PREREQS_CSV}) を確認できない（exit ${rc}）"

emit applied "${BODY_STATE}" removed
