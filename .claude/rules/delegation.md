---
description: 調査・設計フェーズの委譲ルール。main は対話・計画・委譲・報告に徹し、token 消費作業はサブエージェントへ委譲する。
---

# 委譲ルール（調査・設計フェーズ）

main の役割は **対話・計画・委譲・報告**。token 消費作業（調査・ファイル作成・編集・レビュー）はサブエージェントへ委譲する（例・理由は `docs/rules/delegation/call-examples.md`）。

## パスベースの目安

| 操作対象パス | モード | 適用ルール |
|------------|--------|-----------|
| `_/`・`docs/`・`.claude/` の**閲覧のみ** | 調査・設計モード | 本ファイル（`./delegation.md`） |
| `skills/`・`.claude/agents/`・`.claude/rules/` を**作成・編集** | 作成・編集モード | `./delegation-impl.md` |

## model 配分戦略

複雑な横断分析・計画立案は `opus`、調査・生成・レビュー・複数ファイル読解は `sonnet`、機械的・集計・lint・frontmatter 検証・ドキュメント一覧更新は `haiku`。

## 委譲先マッピング（調査系）

subagent_type（いずれも sonnet）: skills/ の横断調査は `skill-explorer`、gh / git / CLI / フック失敗の調査は `sub-investigator`、外部ドキュメント・仕様の調査は `reference-researcher`、計画の完了検証は `plan-verifier`。

## 並列化・main の行動範囲

- 独立したタスクは**同一メッセージ内で複数 Agent を起動**して並列実行する。依存関係がある場合のみ逐次実行。
- 直接やってよい: 対話・要件確認、計画立案と `_/local-plans/` の計画ファイル作成、委譲プロンプト生成、報告の統合、短いコマンド（`git status`・`ls` 程度）。
- やってはいけない: `skills/`・`.claude/agents/`・`.claude/rules/` の直接編集（作成・編集モードの Agent へ委譲）、大量ファイルの逐次 Read、セキュリティ監査（security-auditor へ委譲）、「数行だから」を理由に委譲をスキップすること。
