---
description: セキュリティチェックリスト。OWASP Top 10・秘密情報・インジェクション・SSRF・フック回避。未解決ならマージ/PR をブロック。
applies_to: create-pr, implement-issue, implement-review, implement-review-pr, security-auditor
---

# セキュリティチェックリスト

原文・長い例は `docs/rules/security/` の `owasp-table`・`secret-detection`・`command-injection-examples`・`ssrf-denylist`・`hook-bypass`・`summary-sections`（各 `.md`）。

## OWASP Top 10 観点

A01 `gh` / `git` の権限スコープ／A02 トークンの平文ログ・コミット／A03 シェルへの外部入力のクォート／A04 最小権限（Agent の tools 等）／A05 デフォルト認証情報・デバッグ出力の残留／A06 外部スクリプトの無検証実行／A07 `gh auth` の状態・期限／A08 スクリプト・設定の改ざん検知／A09 エラー・失敗の報告／A10 SSRF（`WebFetch` のドメイン制限）

## ハードコード秘密情報

対象: `.env` 系ファイルの混入、`GITHUB_TOKEN`・`GH_TOKEN`・API キーの直書き、`password=`・`secret=`・`token=` 等への代入、認証情報入りの接続文字列・JWT、構造化ファイル（`*.tf`・k8s manifest 等）の実値。

検出は `skills/create-commit/SKILL.md` Step 2 (a) と同じ ERE で、追加行だけを対象にする。**マッチ行は出力せず `grep -c` の件数と終了コードだけで判定する。終了コード 2 以上は「検出なし」ではなく検査失敗として中止する（fail-closed）。** 検出側・除外側を既知サンプルで自己テストしてから走らせ、基準パスはリポジトリのトップに固定する（全文は `secret-detection.md`）。

**パターン照合は網羅的ではない**ので、何も検出しなくても staged 差分の追加行を目視レビューする（Step 2 (b)）。発見したら**コミット・PR 作成を中止**してユーザーに警告する。報告では一致した行や値を出力・転載せず、件数・ファイル名・`ファイル:行`だけを示す（目視で読んだ値もコミット・PR 本文へ書かない）。

## コマンドインジェクション・SSRF・フック回避

- `gh`・`git`・シェルへ外部入力を渡すときは `"${var}"` でクォートし、そのまま展開せず、シングルクォートを含む文字列は HEREDOC（`<<'EOF'`）で渡す。
- `WebFetch` は許可ドメインを明示し、ユーザー入力の URL をそのまま渡さない。内部・特殊用途アドレス（RFC 1918・loopback・link-local・IPv6 ULA・クラウドメタデータ）を、ホスト名の字面だけでなく**名前解決後の IP とリダイレクト先**にも適用して拒否する。
- `git commit --no-verify`・`git push --no-verify` はいかなる理由でも禁止。失敗時は原因を調査・修正して再実行する（`./conventional-commits.md`）。

## 問題発見時のアクション

| 重大度 | アクション |
|--------|-----------|
| 高（秘密情報露出・インジェクション） | 即座に中止。ユーザーに警告して修正を要求 |
| 中（設定ミス・権限過剰） | ユーザーに警告。修正確認後に再試行 |
| 低（ログ不足・改善提案） | レポートに記載して続行 |

セキュリティ問題が**未解決**の場合、PR 作成・マージをブロックする。
