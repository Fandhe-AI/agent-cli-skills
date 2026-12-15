# ハードコード秘密情報の検査（原文）

`.claude/rules/security.md` の「ハードコード秘密情報」節の原文を逐語で移した（チェック対象・検出コマンド例・除外パターンと自己テスト・目視レビュー・報告時の扱い）。rule 本体はこの要点だけを持つ。

## ハードコード秘密情報

チェック対象:

- `.env`・`.env.local`・`*.env` ファイルのコミット混入
- `GITHUB_TOKEN`・`GH_TOKEN`・API キーの直書き
- パスワード・秘密鍵の変数への代入（`password=`・`secret=`・`token=` 等）
- 認証情報を埋め込んだ接続文字列（`scheme://user:pass@host`）・JWT
- 構造化ファイル（`config.yml`・`settings.json`・`*.tf`・k8s manifest 等）に直接書かれた実値

検出コマンド例（`create-commit` Step 2 と同じ正規表現。ERE で書く）:

```bash
# 追加行のみを対象にする。`grep -v '^\+\+\+'` は BRE で `\+` が量指定子と解釈される
# 実装（GNU grep / ugrep）で構文エラーになり、`|| echo "検出なし"` と組むと fail-open に
# なるため、必ず `-E` を付けて `grep -vE '^\+\+\+'` と書く。
# 鍵名は `[a-z_]*token` のように接頭辞を問わない形にする。`access_?token` 等を個別に
# 列挙すると `GITHUB_TOKEN` / `GH_TOKEN`（上のチェック対象に明記した名前）を取りこぼす
#
# マッチ行をそのまま stdout へ出すと、検出した秘密値そのものがセッションログ・レポート・
# CI ログへ流出する（検出器が漏洩経路になる）。最終段は行を出力せず `grep -c` の件数と
# 終了コードだけで判定し、内容の確認は `git diff --staged` の目視レビューに委ねる。
#
# grep の終了コードは 0（ヒットあり）/ 1（ヒットなし）/ 2 以上（構文エラー・入出力エラー等）。
# パイプ全体へ `|| true` を付けたり空値を `${hits:-0}` でゼロ扱いすると exit 2 まで
# 「検出なし」へ倒れる fail-open になるため、段ごとに終了コードを受け取り 0 / 1 のみを
# 正常とし、2 以上は「検出なし」ではなく検査自体の失敗として中止する（fail-closed）。
#
# パスの基準をリポジトリのトップに固定する。サブディレクトリで実行され diff.relative=true だと
# git diff が cwd 相対の追加行しか返さず、外側の変更を見落として「検出なし」になる（fail-open）。
TOP="$(git rev-parse --show-toplevel)" \
  || { echo "検査失敗: リポジトリのトップを取れない。検出なしと扱わず原因を調査せよ"; exit 1; }
cd "${TOP}" \
  || { echo "検査失敗: リポジトリのトップへ移動できない。検出なしと扱わず原因を調査せよ"; exit 1; }

staged_diff="$(git diff --staged --no-relative --diff-filter=ACMR)" \
  || { echo "検査失敗: git diff が異常終了（exit $?）。検出なしと扱わず原因を調査せよ"; exit 1; }

rc=0; added="$(printf '%s\n' "${staged_diff}" | grep -E '^\+')" || rc=$?
[ "${rc}" -le 1 ] || { echo "検査失敗: 追加行抽出の grep が exit ${rc}。検出なしと扱わず原因を調査せよ"; exit 1; }

rc=0; added="$(printf '%s\n' "${added}" | grep -vE '^\+\+\+')" || rc=$?
[ "${rc}" -le 1 ] || { echo "検査失敗: diff ヘッダ除外の grep が exit ${rc}。検出なしと扱わず原因を調査せよ"; exit 1; }

rc=0; hits="$(printf '%s\n' "${added}" \
  | grep -ciE '(password|passwd|secret|client_secret|api_?key|[a-z_]*token|aws_secret_access_key|private_?key)[[:space:]]*[:=][[:space:]]*[^[:space:]]{8,}')" || rc=$?
[ "${rc}" -le 1 ] || { echo "検査失敗: 秘密情報パターンの grep が exit ${rc}。検出なしと扱わず原因を調査せよ"; exit 1; }

if [ "${hits}" -gt 0 ]; then
  echo "秘密情報の可能性がある追加行を ${hits} 件検出（内容は表示しない）。git diff --staged を目視確認せよ"
else
  echo "検出なし（件数 0・grep exit ${rc}）。目視レビューへ進む"
fi

git status --short | grep -E '\.env'
```

除外パターン（`grep -vE` によるプレースホルダ・環境変数参照の除去）も同じ経路で fail-open する。
除外側が構文エラーになると、検出済みの行が消えたうえで非ゼロ終了し「検出なし」になる。
**検出側・除外側の双方を既知サンプルで自己テストしてから本検査を走らせる**（実装は
`skills/create-commit/SKILL.md` Step 2 (a)。パターンは変数へ一度だけ定義し、自己テストと
本検査で同じ文字列を共有する）。自己テストの期待値もマッチ行の出力ではなく、
**件数（`grep -c`）と終了コード**で確認する（検出ありサンプルで件数 >= 1・終了コード 0、
検出なしサンプルで件数 0・終了コード 1。マッチ行そのものを期待出力にしない）。加えて
パターンを意図的に壊した構文エラーサンプル（exit 2）で、結果が「検出なし」ではなく
「検査失敗」（中止・要調査）へ倒れることも確認する（fail-closed の実測）。

**パターン照合は網羅的な検出ではない。** 任意の変数名に代入された認証情報、値の形式に規則性が
無い自社発行トークン、除外パターンに偶然一致する実値は原理的に拾えない。したがって
**パターンが何も検出しなかった場合でも、staged 差分の追加行を秘密情報の観点で目視レビューする**
（手順の詳細は `skills/create-commit/SKILL.md` の Step 2 (b)）。

GitHub の secret scanning / push protection を有効化している場合、それは push 時点の**追加の**
防御線であり、この手順の代替にはならない（ローカルコミット時点では働かない）。

発見した場合は**コミット・PR 作成を中止**し、ユーザーに警告する。

検出結果の報告・ユーザー確認では、一致した行や値を出力・転載しない。示すのは件数・ファイル名・
行番号（`ファイル:行`）だけで、値の確認はユーザーにローカルで行ってもらう。目視レビューで読んだ値も、
報告・コミットメッセージ・PR 本文へ書かない。
