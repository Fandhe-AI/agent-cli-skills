# frontmatter・description・新スキル追加手順の原文

`.claude/rules/skill-authoring.md` の冒頭・frontmatter 規約・セキュリティ self-check・新スキル追加手順・関連ルールの原文を逐語で移した。rule 本体は要点だけを持つ。

スキル本文の書き方（委譲・確認と承認・引数・同梱スクリプト・主語など、Claude Code / Codex / OpenCode のどれでも同じ手順で動かすための規約）は `.claude/rules/tool-neutral-skills.md` に従う。

## frontmatter 規約

```yaml
---
name: kebab-case-name          # ディレクトリ名と一致させる・64 文字以内（必須）
description: "役割の説明。「〜して」「〜作って」など発火トリガー語を含める。関連スキルへの導線も記載。"  # 1,024 文字以内（必須）
model: haiku | sonnet | opus   # 下記の選定基準に従う
user-invocable: true           # 必須。true / false のみ（ユーザーが直接呼ぶなら true、内部専用なら false）
argument-hint: "<引数説明>"    # 引数を取る場合（任意）
tools: [Bash, Read, Write]     # 使用するツールを明示する場合（任意）
---
```

### 6 ツールでの frontmatter キーの扱い

- `name`・`description` は Claude Code・Codex・OpenCode で効く必須キー（Hermes Agent・Gemini CLI も読める・実測。Muse Code は docs のみ）。`name` はディレクトリ名と一致する 64 文字以内の kebab-case、`description` は 1,024 文字以内にする。
- `model`・`user-invocable`・`argument-hint` は Claude Code 用のキー。Codex / OpenCode は警告なしで無視し、Hermes・Gemini もエラーなく読む（実測）。残してよいが、手順をこれらのキーに依存させない（詳細は `.claude/rules/tool-neutral-skills.md`）。

### user-invocable（必須）

`user-invocable` は必須キーで、値は `true` / `false` のみ。`.github/scripts/check-skill-structure.sh` が `skills/*/SKILL.md` で検査し、キーが無い・重複している・他の値のときは CI が失敗する。ユーザーが直接呼び出すスキルは `true`、ユーザーが直接呼ばない内部専用スキル（他スキルから内部的に参照されるのみのスキル等）は `false` を書く（例: 本リポ導入済みの `anthropic-claude-code`・`anthropic-claude-code-extend` 等の参照スキル）。Claude Code 本体はキーを省略すると `true` として扱うが、このリポジトリでは省略せず必ず明示する。このキーの検査は既に `check-skill-structure.sh` で行っており、既存の `skills/*/SKILL.md` はすべてキーを持つため、配布先への新しい要求ではない。

### tools フィールドの扱い

`tools` は任意フィールドで、省略した場合はデフォルトのツールセットが利用可能となる。明示する場合は最小権限の原則に従い、スキルの実行に必要なツールのみを列挙する。

### model 選定基準

| ユースケース | model |
|-----------|-------|
| 機械的・集計・一覧生成・frontmatter 更新 | `haiku` |
| 判定・生成・レビュー・複数ファイル読解 | `sonnet` |
| 複雑な計画立案・アーキテクチャ設計 | `opus` |

### description の注意事項

description の書き方の詳細は `.claude/rules/description-style.md` を参照する。
ここでは最重要の YAML 落とし穴のみ記載する。

- 1 行形式の `description:` に `#` を含める場合は**必ずクォートで囲む**（YAML コメント扱いを防ぐ。`>` ブロックスカラーの中の `#` は本文として残るためクォート不要）
  - 悪い例: `description: 変更をコミット # 詳細は create-commit`
  - 良い例: `description: "変更をコミット # 詳細は create-commit"`
  - 参考: コミット e83e1bb（YAML description 内の `#` をコメント扱いから保護）
- 1 行形式の値で `:` の後にスペースが続く場合はクォートで囲む（`>` の中は不要。詳細は `.claude/rules/description-style.md`）

### reference 型スキルの書式

`reference/`・`references/` 配下のページと README 索引の書式は `.claude/rules/reference-template.md` を参照する。

### SKILL.md 公式仕様の一次情報

frontmatter・発火条件・構造など SKILL.md の公式仕様を確認する場合は、本リポ導入済みの `anthropic-claude-code-extend` スキルの `.agents/skills/anthropic-claude-code-extend/references/` を一次情報として参照する。

## セキュリティ self-check

SKILL.md を作成・編集した後、以下を確認する（詳細は `.claude/rules/security.md`）:

- [ ] API キー・トークンのハードコードがないか
- [ ] シェルコマンドの引数が適切にクォートされているか
- [ ] `--no-verify` など、フック回避のコマンドが含まれていないか
- [ ] セキュリティ問題を検出した場合に処理を中止する旨が記載されているか

## Conventional Commits 連携

コミット・PR を生成するスキルでは `.claude/rules/conventional-commits.md` を参照する旨を注意事項に記載する。

## 新スキル追加手順

1. `skills/<name>/SKILL.md` を作成（本規約に従う）
2. `.claude/skills/<name>` へ symlink を作成:
   ```bash
   ln -s ../../skills/<name> .claude/skills/<name>
   ```
3. `update-docs` スキルを実行して `CLAUDE.md` のスキル一覧・ツリーを更新

## 日本語出力

スキル本文・出力メッセージ・レポートは日本語で記述する（詳細は `.claude/rules/japanese-style.md`）。

## 関連ルール

| ファイル | 概要 |
|---------|------|
| `.claude/rules/tool-neutral-skills.md` | スキル本文の 6 ツール中立の書き方・静的検査の検出語 |
| `.claude/rules/verification.md` | 完了ゲート規約。`## 検証` セクションの記述基準 |
| `.claude/rules/debugging.md` | 根本原因デバッグ規約。実装系スキルのデバッグ手順 |
| `.claude/rules/description-style.md` | description フィールドの書き方・発火率最適化 |
| `.claude/rules/security.md` | セキュリティ self-check の詳細基準 |
| `.claude/rules/conventional-commits.md` | コミット・PR 生成スキルの記述規約 |
| `.claude/rules/japanese-style.md` | 日本語出力スタイルガイド |
| `.claude/rules/reference-template.md` | reference 型スキルの書式規約 |
