---
description: SKILL.md の著作規約。frontmatter・本文構成・model 選定・sandbox 節の雛形・セキュリティ・symlink 手順を定める。skill-author と skill-reviewer が参照する。
paths:
  - "skills/*/SKILL.md"
  - ".claude/skills/*/SKILL.md"
  - ".claude/skills/create-skill/**"
  - "docs/sandbox-tls.md"
  - "docs/rules/skill-authoring/**"
applies_to: skill-author, skill-reviewer
---

# スキル著作規約

スキル本文の書き方（委譲・確認と承認・引数・同梱スクリプト・主語など）は `./tool-neutral-skills.md` に従う。

詳細は `docs/rules/skill-authoring/`（見出しを grep して必要な節だけ読む）: `sandbox-section.md` sandbox 節の判定と雛形の原文／`body-structure.md` 本文構成の雛形・Core Pattern・よくある失敗／`frontmatter-notes.md` frontmatter・description・追加手順の原文。

## frontmatter 規約

```yaml
---
name: kebab-case-name          # ディレクトリ名と一致・64 文字以内（必須）
description: "役割の説明。「〜して」等の発火トリガー語・関連スキルへの導線を含める。"  # 1,024 文字以内（必須）
model: haiku | sonnet | opus   # 下記の選定基準
user-invocable: true           # 必須。true / false のみ（ユーザーが直接呼ぶなら true、内部専用なら false）
argument-hint: "<引数説明>"    # 引数を取る場合（任意）
tools: [Bash, Read, Write]     # 明示する場合は最小権限で必要なツールだけ（任意）
---
```

- `name`・`description` は全ツールで効く。`model`・`user-invocable`・`argument-hint` は Claude Code 用で、他ツールは無視する（残してよいが手順を依存させない）。
- 1 行形式の `description` に `#` を含めるなら必ずクォートで囲む（YAML コメント扱いで内容が消える。`>` の中は不要）。`: ` を含む 1 行形式の値もクォートする。書き方は `./description-style.md`。

| ユースケース | model |
|-----------|-------|
| 機械的・集計・一覧生成・frontmatter 更新 | `haiku` |
| 判定・生成・レビュー・複数ファイル読解 | `sonnet` |
| 複雑な計画立案・アーキテクチャ設計 | `opus` |

例外: 会話の途中で自動で読み込まれ、判断を主のモデルに任せるスキルには `model` を書かない（指定はそのターンの残りのモデルを切り替える）。

reference 型スキルの `reference/`・`references/` の書式は `./reference-template.md`。SKILL.md の公式仕様の一次情報は `.agents/skills/anthropic-claude-code-extend/references/`。

### sandbox 節の定型文

「sandbox 環境での実行」節を全スキルに置く（適用外の implement-issue-tree・init-claude・update-claude は任意。`.github/scripts/check-tool-neutral.sh` が見出しを検査する）。判定値は `docs/sandbox-tls.md`「全スキル判定一覧」だけが宣言する正典で、**SKILL.md に判定値の文字列（`不要` / `一部要` / `要（…）` 等）を書かない**。判定に合う次の雛形文（操作特性を平文で述べる文）だけを置き、ネットワークを使う手順と Codex で書けない `.git`・`.agents`・`.codex` への書き込みも明記する。

**禁止:** 「ファイルシステムへの書き込みが必要」自体を sandbox 不可の根拠にしない。根拠は (a) ネットワーク到達性の要否、(b) ワークスペース外への書き込みの有無（任意引数で到達できる経路を含む）の 2 点だけで、本文の手順から検証できる形で書き、sandbox 側の挙動（ワークスペース内書き込みの可否等）を断定しない。`不要` は (a)(b) とも無いスキル専用で、`--output <path>` のような任意引数で外へ出られるなら下の 2 番目を使う。`要（本スキルは read-only）` は全ステップが読み取りだけのスキル専用で、任意ステップに書き込みがあるなら `要（既定フローは read-only、任意ステップで書き込みあり）` を使う。判定手順・一覧・実測は `docs/sandbox-tls.md` と `docs/rules/skill-authoring/sandbox-section.md`。

判定 `不要`:

```
このスキルは sandbox 環境で実行できる。ネットワーク越しの操作を行わず、ユーザー指定の引数を含めてワークスペース外への書き込みも行わない。
```

判定 `不要（既定フローはワークスペース内完結、任意の出力先指定でワークスペース外へ書き込み得る）`:

```
このスキルは sandbox 環境で実行できる。ネットワーク越しの操作は行わない。既定の出力先はワークスペース内（<既定パス>）だが、<出力先を指定する引数> に絶対パスや `../` を含む相対パスを指定した場合はワークスペース外へも書き込み得るため、その場合は出力先を自らの責任で選ぶこと。
```

判定 `一部要`:

```
このスキルの主要フロー（<ステップ範囲>）は sandbox 環境で実行できる。ネットワーク越しの操作（<コマンド>）を伴う <任意ステップ名> のみ、そのコマンド単位で sandbox 無効にして実行する（`docs/sandbox-tls.md` 参照）。
```

判定 `一部要（ネットワークは使わず、任意ステップがワークスペース外へ書き込む）`:

```
このスキルの主要フロー（<ステップ範囲>）は sandbox 環境で実行できる。ネットワーク越しの操作は行わない。任意ステップの <任意ステップ名> だけは、既定で <書き込み先> というワークスペース外へ書き込むため、書けない環境ではそのコマンド単位で sandbox 無効にして実行する。
```

判定 `要` 系（`要` / `要（本スキルは read-only）` / `要（本スキルは主に API 経由）`）:

```
このスキルはネットワーク越しの GitHub 操作（<コマンド>）を必須とする。該当コマンドはコマンド単位で sandbox 無効にして実行する（`docs/sandbox-tls.md` 参照）。ネットワーク遮断を解除できない環境では実行できない。
```

判定 `要（既定フローは read-only、任意ステップで書き込みあり）`:

```
このスキルはネットワーク越しの GitHub 操作（<コマンド>）を必須とする。判定は「要（既定フローは read-only、任意ステップで書き込みあり）」（`docs/sandbox-tls.md` 参照）: 既定フローはすべて読み取りで書き込みを行わないが、<書き込みコマンド> を選択した場合は書き込みを伴う。該当コマンドはコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では実行できない。
```

どの雛形も「スキル全体を追い出す」のではなく「ネットワークを使うコマンド単位で sandbox を無効にする」と書く（隔離解除の範囲を最小にするため）。

## 本文構成

`# <skill-name>`（1 行の概要）→ `## 使い方`（引数・前提）→ `## フロー`（`### Step N: <名>`）→ `## 検証` → `## 注意事項`。**`## 検証` は準必須**で、自動実行・生成・修正を行うスキルは「どのコマンドで・何を確認すれば完了か」を必ず書く（`./verification.md` の 5 段階ゲート）。判断・生成を伴うスキルは `## Core Pattern`（Before / After の対比）、実装・生成系は `## よくある失敗`（問題と回避策の表）を足す。雛形は `body-structure.md`。

## セキュリティ self-check

SKILL.md の作成・編集後に確認する（基準は `./security.md`）: API キー・トークンのハードコードが無い／シェル引数がクォートされている／`--no-verify` 等のフック回避が無い／セキュリティ問題の検出時に中止する旨がある。

## 連携・追加手順

- コミット・PR を生成するスキルは `./conventional-commits.md` を参照する旨を注意事項に書く。出力・レポートは日本語（`./japanese-style.md`）。
- 新スキル: `skills/<name>/SKILL.md` を作り、`ln -s ../../skills/<name> .claude/skills/<name>` で symlink を作り、`update-docs` で `CLAUDE.md` の一覧・ツリーを更新する。
- SKILL.md・references のサイズ予算と「概要＋参照索引」の構成は `./context-budget.md` を参照する。
