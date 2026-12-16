# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Claude Code・Codex・OpenCode・Hermes Agent・Gemini CLI・Muse Code 向けの CLI ワークフロースキル集（Hermes・Gemini は一覧への読み込みだけ実測、Muse は docs のみ。セットアップスキルは Claude Code・Codex・OpenCode のみ）。コミット・PR・Issue・レビューなどの開発ワークフローを Conventional Commits 準拠で自動化する。インストールは [vercel-labs/skills](https://github.com/vercel-labs/skills) CLI を使用。

## Repository Structure

> ツリーの各行は 1〜2 行の要約に留める。スクリプト・テストの詳細は references と docs に書き、ファイル冒頭コメントは役割・契約の要約だけにする（update-docs・docs-writer も同じ）。
> 各ディレクトリの詳細（スクリプト・テストの契約）は [docs/repo-structure-details.md](docs/repo-structure-details.md)。容量の方針は `.claude/rules/context-budget.md`。

```
skills/                               -- スキル本体（各ディレクトリに SKILL.md）
  comment-code/
    references/                       -- 整理モードの手順（trim-mode.md・sh-scan.md）
    scripts/                          -- 整理モードの検査（目安超えと経緯語の列挙・コメント以外の変更が無いことの検証）
  create-commit/
  create-issue/
  create-issue-tree/
    scripts/                          -- 起票・紐付け・ルート本文の生成とマージ・人の作業の数え上げ・ツリー先読みの共通ヘルパー
  create-plan/
  create-pr/
  implement-issue/
  implement-issue-tree/
    references/                       -- 引数・opt-in テスト・自動マージ設計・復旧・信頼モデル・テスト・ランナーの詳細、SKILL.md から逐語で移した本文（skill-details.md 索引と skill-details-<主題>.md）
    prompts/                          -- 静的なプロンプト文（sha256 照合つきで run-verified.sh --prompt が出す）
    runner/                           -- Codex 版ランナー（生成物を変えずに評価し agent() だけを実装。OpenCode は未対応）
    sample/                           -- 引数例・ツリー例
    scripts/                          -- 観測・封筒つき出力・push と PR・マージ前検証・worktree 掃除・状態書き込み・生成物 .js（直接編集禁止）
  implement-review/
  implement-review-pr/
  init-claude/                        -- assets/（context-budget.md の雛形）・references/（rules の雛形）
  init-codex/
    assets/                           -- hooks・codex 設定・AGENTS.md 管理区間スクリプト
    references/                       -- 結果語彙の表・経路 B（退避と案内）・検証コマンド・ガードの限界・skills CLI の固定
  init-opencode/
    assets/                           -- opencode プラグイン・設定・共通ガード・AGENTS.md 管理区間スクリプト
    references/                       -- 配置の補足・結果語彙の表・検証コマンド・ガードの限界・skills CLI の固定
  update-docs/
    scripts/                          -- 更新対象の選択（claude / agents / none）・AGENTS.md の専用区間の追記と差し替え・構造ツリーの詳細の書く先の判定
  update-issue-tree/
    scripts/                          -- 付け替え・owner ラベル除去・ルート本文の部分更新・人手の待ち行列（写しは直接編集しない）
  update-claude/                      -- assets/（init-claude と同じ雛形）・references/（rules の追補手順）
  update-codex/
    assets/                           -- init-codex と同じ資産・hooks.json のマージ
  update-opencode/
    assets/                           -- init-opencode と同じ資産・opencode.jsonc のマージ
  setup-repo-guards/
    scripts/                          -- ai-review wrapper の配置前検査・一括適用の読み取り（GraphQL・読み取り専用）
    references/                       -- GraphQL に寄せる読み取りと REST に残すものの境界
  project-init/
  project-add-items/
  project-create-issues/
  project-view-status/
  project-update-items/
  project-sync-issues/
  project-archive-done/
  contribute-skill/
    scripts/                          -- upstream 反映スクリプト（lock 照合は fail-closed）
  sync-skills-lock/
dev/                                  -- 開発専用（配布物の外）。dev/<name>/tests/ が skills/<name>/ の node:test 回帰テスト
  comment-code/                       -- tests/（言語別の strip・scan・trim-verify・sh の文脈追跡）・tools/（手で実行する比較道具）
  contribute-skill/                   -- tests/
  implement-issue-tree/               -- scripts/（開発ファイルとビルダー）・tests/（lib・スクリプト・ホスト配線・ビルダー・ランナー）
  create-commit/                      -- tests/
  create-issue-tree/                  -- tests/（先読み・起票・ルート本文・人の作業・フェンスの自己完結性）
  create-pr/                          -- tests/（SKILL.md の静的検査）
  init-claude/                        -- tests/
  init-codex/                         -- tests/
  init-opencode/                      -- tests/
  setup-repo-guards/                  -- tests/（ai-review wrapper の検査・GraphQL 読み取り）
  sweep-sync-prs/                     -- tests/（gql-classify・gql-scan・api-budget）
  sweep-main-red/                     -- tests/（gql-classify・gql-scan・api-budget の一致）
  sync-skills-lock/                   -- tests/
  update-claude/                      -- tests/
  update-codex/                       -- tests/
  update-docs/                        -- tests/（select-target・agents-section・tree-dest・SKILL.md のフェンス）
  update-issue-tree/                  -- tests/（付け替え・ルート本文・owner 再判定・人手の待ち行列・ツリー取得）
  update-opencode/                    -- tests/
docs/rules/                           -- rule 名ごとの詳細（rules を予算内に保つため移した節。rule の索引から参照）
.claude/
  agents/
    research/
      skill-explorer.md               -- skills/ 横断調査・読み取り専用（Sonnet）
      sub-investigator.md             -- gh/git/CLI/hook 失敗調査（Sonnet）
      reference-researcher.md         -- 公式ドキュメント調査（Sonnet）
    author/
      skill-author.md                 -- skills/<name>/SKILL.md 作成編集（Sonnet）
      agent-author.md                 -- .claude/agents 作成編集（Sonnet）
      rules-author.md                 -- .claude/rules 作成編集（Sonnet）
      docs-writer.md                  -- CLAUDE.md/README 一覧・ツリー更新（Haiku）
    quality/
      skill-reviewer.md               -- SKILL.md 品質レビュー・読み取り専用（Sonnet）
      security-auditor.md             -- OWASP 監査・読み取り専用（Sonnet）
      frontmatter-linter.md           -- frontmatter/symlink 機械検証（Haiku）
      plan-verifier.md                -- 計画検証・読み取り専用（Sonnet）
  rules/
    delegation.md                     -- 委譲の原則（調査・設計フェーズ）
    delegation-impl.md                -- 委譲マッピング（作成・編集フェーズ）
    skill-authoring.md                -- スキル著作規約
    agent-authoring.md                -- エージェント著作規約
    conventional-commits.md           -- Conventional Commits 詳細規約
    security.md                       -- セキュリティチェック規約
    japanese-style.md                 -- 日本語スタイルガイド
    dotclaude-via-temp.md             -- .claude/ 操作時の一時ディレクトリルール
    description-style.md              -- description 著作スタイル
    reference-template.md             -- reference 型スキルの書式規約
    code-comment-style.md             -- コード内コメント・ドキュメンテーションコメント規約
    verification.md                   -- 完了ゲート規約（証拠なき完了宣言の禁止・5段階検証）
    debugging.md                      -- 根本原因デバッグ規約（3 回失敗でエスカレーション）
    ruleset-policy.md                 -- ブランチ ruleset 方針（strict は必ず false）
    skill-vendoring-layout.md         -- downstream のスキル配置方針（symlink / 実ディレクトリ混在を許容）
    github-actions.md                 -- GitHub Actions のキャッシュ方針
    tool-neutral-skills.md            -- 6 ツール中立のスキル本文規約
    context-budget.md                 -- context を増やさない予算規約（SKILL.md・CLAUDE.md・rules・MEMORY のサイズ）
  skills/                             -- skills/ へのシンボリックリンク（一部実ディレクトリ）
    create-skill/                     -- リポジトリ管理スキル（実ディレクトリ、sample/ に SKILL 雛形）
    create-agent/                     -- リポジトリ管理スキル（実ディレクトリ、sample/ に Agent 雛形）
    sweep-sync-prs/                   -- リポジトリ管理スキル（実ディレクトリ、references/ に判定表・API 残量ゲート、scripts/ に GraphQL 一括取得）
    sweep-main-red/                   -- リポジトリ管理スキル（実ディレクトリ、references/ に赤の類型と対処、scripts/ に GraphQL 一括取得）
    github-docs                       -- 参照スキル（symlink）
    anthropic-claude-code             -- 参照スキル（symlink）
    anthropic-claude-code-extend      -- 参照スキル（symlink）
    openai-codex                      -- 参照スキル（symlink）
    hermes-agent                      -- 参照スキル（symlink）
    google-gemini-cli                 -- 参照スキル（symlink）
    meta-muse-code                    -- 参照スキル（symlink）
    opencode-usage                    -- 参照スキル（symlink）
    opencode-build                    -- 参照スキル（symlink）
    (他 create-commit 等は skills/ への symlink)
  workflows/
    implement-issue-tree.js           -- イシューツリー自動開発 Workflow（symlink: ../../skills/implement-issue-tree/scripts/implement-issue-tree.js）
  settings.local.json                 -- ローカル権限設定（git 管理対象外）
  settings.json                       -- hooks 設定（SessionStart リマインダー）
```

## 委譲方針（必読）

main の役割は **対話・計画・委譲・報告** に徹する。token を消費する作業（調査・ファイル作成・編集・レビュー）は専門サブエージェントへ委譲する。

詳細（パスベースの切り替え・model 配分・並列化）は `.claude/rules/delegation.md` と `.claude/rules/delegation-impl.md` を参照。

## Sub-agents / Rules

サブエージェントは `.claude/agents/<category>/<name>.md`（`research/`・`quality/` は読み取り専用、`author/` は作成・編集）。一覧と model は `ls .claude/agents/*/` と各 frontmatter を参照。

ルールは `.claude/rules/*.md`（一覧は各ファイルの冒頭の `description`）。`paths:` を持つルールは該当パスの作業でだけロードされ（`tool-neutral-skills.md` は `skills/*/SKILL.md` と `skills/*/references/**` など、`skill-authoring.md` は `skills/*/SKILL.md` など）、`delegation.md`・`security.md`・`verification.md`・`debugging.md`・`conventional-commits.md`・`japanese-style.md`・`context-budget.md`（context の予算と消費を最小にする原則。SKILL.md 30 KB・CLAUDE.md 20 KB 等。詳細は `docs/context-budget.md`）は常時ロードされる。

`ruleset-policy.md` は `paths:` 付きだが、ruleset を変更する作業は（`gh api` だけの作業でも）変更の前に**必ず読む**（`setup-repo-guards` の実行、一括適用、required check 名の変更に伴う PUT を含む）。`paths:` に当たらない作業（他リポの ruleset 操作など）では自動では読まれない。`strict` は必ず false。詳細・実測記録は `docs/rules/ruleset-policy/`。

## Current Skills (28)

### 開発ワークフロー (12)

comment-code, create-commit, create-issue, create-issue-tree, create-plan, create-pr, implement-issue, implement-issue-tree, implement-review, implement-review-pr, update-docs, update-issue-tree

### GitHub Projects 管理 (7)

project-init, project-add-items, project-create-issues, project-view-status, project-update-items, project-sync-issues, project-archive-done

### エージェントセットアップ (7)

init-claude, update-claude, setup-repo-guards, init-codex, update-codex, init-opencode, update-opencode

### 上流貢献 (2)

contribute-skill, sync-skills-lock

### リポジトリ管理スキル（.claude/skills/ に配置）

create-skill, create-agent, sweep-sync-prs, sweep-main-red

管理スキルの frontmatter には `metadata.internal: "true"` を付ける（付けないと skills CLI の `--list` と `--all` に出て downstream に誤って配布されるため。新しく管理スキルを足すときも同じにする）。

### 参照スキル（.claude/skills/ に配置）

github-docs, anthropic-claude-code, anthropic-claude-code-extend, openai-codex, hermes-agent, google-gemini-cli, meta-muse-code, opencode-usage, opencode-build

## Conventions

### Conventional Commits

全スキルで `type(scope): subject` 形式を徹底。

- **Types:** feat, fix, docs, refactor, test, chore, style, build, ci, perf
- **Subject:** 72 文字以下、命令形/現在形、日本語可
- **Breaking Changes:** `!` 接尾辞 or body に `BREAKING CHANGE:`

### .claude/ ディレクトリ操作

`.claude/` 配下のファイル作成・編集は `_/dotclaude/` で一時作業し、完了後に `mv` で移動する。`rm -rf _/dotclaude` は禁止（共有ディレクトリのため `rmdir` で空ディレクトリのみ削除）。

### セキュリティレビュー

create-pr, implement-issue, implement-review, implement-review-pr で OWASP Top 10・ハードコードされた秘密情報・XSS・入力バリデーション・認証認可を必須チェック。セキュリティ問題がある場合はマージをブロック。

### ユーザー承認フロー

implement-issue は計画作成後にユーザー承認を必須とする。承認なしで実装を開始してはならない。

### 日本語出力

全スキルの出力・レポートは日本語で記述する。

## hooks

SessionStart のリマインダーは `.claude/settings.json` を参照。

## Skill Anatomy

各スキルは `skills/<name>/SKILL.md` に YAML frontmatter + 手順を記述する。`.claude/skills/` からシンボリックリンクで参照される。

```yaml
---
name: <skill-name>
description: <one-line description>
---
```

## Adding a New Skill

1. `create-skill` スキルを呼び出す（scaffold・symlink・update-docs まで自動化）。
   または手動で行う場合:
   1. `skills/<name>/SKILL.md` を作成（frontmatter + 手順）
   2. `.claude/skills/<name>` にシンボリックリンクを作成:
      `ln -s ../../skills/<name> .claude/skills/<name>`
   3. `update-docs` スキルで CLAUDE.md のスキル一覧・構成を更新

## Adding a New Agent

1. `create-agent` スキルを呼び出す（dotclaude-via-temp 準拠で scaffold）。
   または手動で行う場合:
   1. `_/dotclaude/agents/<category>/<name>.md` に frontmatter + 手順を作成
   2. `mv` で `.claude/agents/<category>/<name>.md` に移動
   3. `update-docs` スキルで CLAUDE.md の構造ツリーを更新

## Adding a New Repository

新規のスキル配布リポジトリは [Fandhe-AI/template-skills](https://github.com/Fandhe-AI/template-skills) テンプレートから作成する。`gh repo create <org>/<name> --template Fandhe-AI/template-skills` で作成後は、sample-skill を置き換え、Overview を差し替え、`setup-repo-guards` を適用する。
