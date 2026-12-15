---
description: Conventional Commits 規約の正本。type 一覧・subject 制約・Breaking Change・pre-commit フック必須を定める。
---

# Conventional Commits 規約

形式は `type(scope): subject`（任意で body・footer）。scope は任意の小文字のモジュール名。scope・body・footer の書き方とコミット実行パターンは `docs/rules/conventional-commits/details.md`。

| type | 用途 |
|------|------|
| `feat` / `fix` | 新機能 / バグ修正 |
| `docs` / `test` | ドキュメントのみ / テストの追加・修正 |
| `refactor` / `perf` | 機能変更なしの整理 / パフォーマンス改善 |
| `style` | 空白・フォーマット等のみ |
| `build` / `ci` | ビルド・外部依存 / CI 設定 |
| `chore` | 補助ツール等の変更 |

## subject 制約

- **72 文字以下**、命令形・現在形（「追加する」「追加」）、日本語可、末尾にピリオド不要

## Breaking Change

`type!`（例: `feat!: 認証 API の仕様を変更`）か、body の `BREAKING CHANGE:` フッターで表す。両方書いてもよい。

## pre-commit フック

**`--no-verify` の使用は絶対に禁止**。フックが失敗したら原因を調査・修正して再コミットする。フック回避はセキュリティ・品質チェックの迂回になるため認めない（`./security.md`）。

コミットは HEREDOC（`<<'EOF'`）で渡す。footer は任意（`Co-Authored-By:`・`Refs #<issue>`。`docs/rules/conventional-commits/details.md`）。
