# ハードコード秘密情報から問題発見時のアクションまでの要約節（#1258 時点）

`.claude/rules/security.md` の「ハードコード秘密情報」以降の要約節から、縮める前の（#1258 時点の）文面を逐語で移した。

## ハードコード秘密情報

チェック対象: `.env` 系ファイルの混入、`GITHUB_TOKEN`・`GH_TOKEN`・API キーの直書き、`password=`・`secret=`・
`token=` 等への代入、認証情報入りの接続文字列（`scheme://user:pass@host`）・JWT、構造化ファイル
（`config.yml`・`settings.json`・`*.tf`・k8s manifest 等）に直接書かれた実値。

検出は `skills/create-commit/SKILL.md` Step 2 (a) と同じ ERE で、追加行のみを対象にする。マッチ行は出力せず
`grep -c` の件数と終了コードだけで判定し、終了コード 2 以上は「検出なし」ではなく検査失敗として中止する
（fail-closed）。検出側・除外側を既知サンプルで自己テストしてから本検査を走らせ、基準パスはリポジトリのトップに固定する。原文は `docs/rules/security/secret-detection.md`。

**パターン照合は網羅的な検出ではない**（任意の変数名への代入・規則性の無い自社発行トークン・除外パターンに
一致する実値は拾えない）。**何も検出しなくても、staged 差分の追加行を秘密情報の観点で目視レビューする**
（`skills/create-commit/SKILL.md` Step 2 (b)）。

発見した場合は**コミット・PR 作成を中止**してユーザーに警告する。報告・確認では一致した行や値を出力・転載しない（示すのは件数・ファイル名・`ファイル:行`
だけ。値の確認はユーザーにローカルで行ってもらう）。目視で読んだ値も報告・コミット・PR 本文へ書かない。

## コマンドインジェクション

`gh`・`git`・シェルコマンドへ外部入力を渡す場合は、変数を `"${var}"` でクォートし、ユーザー入力をそのままコマンドに
展開せず、シングルクォートを含む文字列は HEREDOC（`<<'EOF'`）で渡す。例は `docs/rules/security/command-injection-examples.md`。

## SSRF（Server-Side Request Forgery）

`WebFetch` ツールを使用する場合:

- 許可ドメインを明示する（例: `github.com`・`docs.github.com`）
- ユーザー入力の URL をそのまま `WebFetch` に渡さない
- 内部ネットワーク・特殊用途アドレス（RFC 1918・loopback・link-local・IPv6 ULA・クラウドメタデータ）への
  アクセスを禁止する（一覧は `docs/rules/security/ssrf-denylist.md`）
- 拒否はホスト名の字面だけでなく、**名前解決後の IP とリダイレクト先の URL** にも適用する（DNS リバインディング対策）

## フック回避禁止

`git commit --no-verify`・`git push --no-verify` は、いかなる理由でも禁止。
失敗時は原因を調査・修正して再実行する（`.claude/rules/conventional-commits.md`・原文は `docs/rules/security/hook-bypass.md`）。

## 問題発見時のアクション

| 重大度 | アクション |
|--------|-----------|
| 高（秘密情報露出・インジェクション） | 処理を即座に中止。ユーザーに警告して修正を要求 |
| 中（設定ミス・権限過剰） | ユーザーに警告。修正確認後に再試行 |
| 低（ログ不足・改善提案） | レポートに記載して続行 |

セキュリティ問題が**未解決**の場合、PR 作成・マージをブロックする。
