---
description: SKILL.md の著作規約。frontmatter・本文構成・model 選定・セキュリティ・symlink 手順を定める。skill-author と skill-reviewer が参照する。
paths:
  - "skills/**"
  - ".claude/skills/**"
applies_to: skill-author, skill-reviewer
---

# スキル著作規約

スキル本文の書き方（委譲・確認と承認・引数・同梱スクリプト・主語など、Claude Code / Codex / OpenCode のどれでも同じ手順で動かすための規約）は `./tool-neutral-skills.md` に従う。

## frontmatter 規約

```yaml
---
name: kebab-case-name          # ディレクトリ名と一致させる・64 文字以内（必須）
description: "役割の説明。「〜して」「〜作って」など発火トリガー語を含める。関連スキルへの導線も記載。"  # 1,024 文字以内（必須）
model: haiku | sonnet | opus   # 下記の選定基準に従う
user-invocable: true           # ユーザーが直接呼び出す場合（任意）
argument-hint: "<引数説明>"    # 引数を取る場合（任意）
tools: [Bash, Read, Write]     # 使用するツールを明示する場合（任意）
---
```

### 6 ツールでの frontmatter キーの扱い

- `name`・`description` は Claude Code・Codex・OpenCode で効く必須キー（Hermes Agent・Gemini CLI も読める・実測。Muse Code は docs のみ）。`name` はディレクトリ名と一致する 64 文字以内の kebab-case、`description` は 1,024 文字以内にする。
- `model`・`user-invocable`・`argument-hint` は Claude Code 用のキー。Codex / OpenCode は警告なしで無視し、Hermes・Gemini もエラーなく読む（実測）。残してよいが、手順をこれらのキーに依存させない（詳細は `./tool-neutral-skills.md`）。

### user-invocable の既定値

`user-invocable` を省略した場合は `true`（ユーザーが直接呼び出せる）として扱われる。ユーザーから直接呼び出させない内部専用スキル（他スキルから内部的に参照されるのみのスキル等）のみ `user-invocable: false` を明示する（例: 本リポ導入済みの `anthropic-claude-code`・`anthropic-claude-code-extend` 等の参照スキル）。

### tools フィールドの扱い

`tools` は任意フィールドで、省略した場合はデフォルトのツールセットが利用可能となる。明示する場合は最小権限の原則に従い、スキルの実行に必要なツールのみを列挙する。

### sandbox 節の定型文

「sandbox 環境での実行」を注意事項に持つスキルは、単一の全面禁止文へ統一しない。スキルごとに
`docs/sandbox-tls.md`「スキルごとの判定値」節（判定値の一覧・総数はこのファイルを正典とし、本ファイルへ
数を転記・二重管理しない）のいずれかを判定し、判定値に応じた次の雛形文を使う。`要（本スキルは read-only）`
は全ステップが読み取りに限られるスキル専用で、既定フローは読み取りのみでも任意ステップに書き込みコマンド
（`gh pr review --approve` 等）が存在するスキルには使わず、`要（既定フローは read-only、任意ステップで
書き込みあり）` を使う。同様に `不要` は「ネットワーク不要」かつ「ユーザー指定の引数を含めてワークスペース
外への書き込み経路が存在しない」スキル専用で、`--output <path>` のような任意引数でワークスペース外へ
到達し得るスキルには使わず、`不要（既定フローはワークスペース内完結、任意の出力先指定でワークスペース外へ
書き込み得る）` を使う。判定手順・全スキル一覧・実測記録は `docs/sandbox-tls.md` を正典とし、
`skill-authoring.md` 側に一覧を二重管理しない。

**SKILL.md に判定値の文字列（`不要` / `一部要` / `要（本スキルは read-only）` 等）を書かない。**
判定値を宣言する場所は `docs/sandbox-tls.md`「全スキル判定一覧」だけであり、SKILL.md には対応する
雛形文（操作特性を平文で述べる文）だけを置く。
SKILL.md には「sandbox 環境での実行」節を置く（`./tool-neutral-skills.md` の適用対象では必須で、
`.github/scripts/check-tool-neutral.sh` が見出しを検査する。適用外の implement-issue-tree・init-claude・
update-claude では任意）。節には、ネットワークを使う手順と、Codex の既定
sandbox で書けない場所（`.git`・`.agents`・`.codex`）に書く手順も明記する。

**禁止事項:** 「ファイルシステムへの書き込みが必要」自体を sandbox 不可の根拠にしない。根拠に使えるのは
(a) ネットワーク到達性の要否、(b) ワークスペース外への書き込みの有無（ユーザー指定の任意引数で到達可能な
経路を含む） の 2 点のみで、いずれもスキル本文の手順から検証できる形で記述する。sandbox 側の挙動
（ワークスペース内書き込みの可否等）を断定しない。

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

判定 `要` 系（`要` / `要（本スキルは read-only）` / `要（本スキルは主に API 経由）`）:

```
このスキルはネットワーク越しの GitHub 操作（<コマンド>）を必須とする。該当コマンドはコマンド単位で sandbox 無効にして実行する（`docs/sandbox-tls.md` 参照）。ネットワーク遮断を解除できない環境では実行できない。
```

判定 `要（既定フローは read-only、任意ステップで書き込みあり）`:

```
このスキルはネットワーク越しの GitHub 操作（<コマンド>）を必須とする。判定は「要（既定フローは read-only、任意ステップで書き込みあり）」（`docs/sandbox-tls.md` 参照）: 既定フローはすべて読み取りで書き込みを行わないが、<書き込みコマンド> を選択した場合は書き込みを伴う。該当コマンドはコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では実行できない。
```

いずれの雛形も「スキル全体を通常セッションへ追い出す」のではなく「ネットワークを使うコマンド単位で
sandbox を無効にする」と書く。最小権限の原則に基づき、隔離解除の範囲を工程全体からコマンド単位へ縮小
するためである。内部先例: `skills/implement-issue-tree/scripts/implement-issue-tree.js:513`
「gh / git fetch / git push などネットワークを使うコマンドは sandbox 無効で実行する。」

### model 選定基準

| ユースケース | model |
|-----------|-------|
| 機械的・集計・一覧生成・frontmatter 更新 | `haiku` |
| 判定・生成・レビュー・複数ファイル読解 | `sonnet` |
| 複雑な計画立案・アーキテクチャ設計 | `opus` |

### description の注意事項

description の書き方の詳細は `./description-style.md` を参照する。
ここでは最重要の YAML 落とし穴のみ記載する。

- `description:` 値に `#` を含める場合は**必ずクォートで囲む**（YAML コメント扱いを防ぐ）
  - 悪い例: `description: 変更をコミット # 詳細は create-commit`
  - 良い例: `description: "変更をコミット # 詳細は create-commit"`
  - 参考: コミット e83e1bb（YAML description 内の `#` をコメント扱いから保護）
- `:` の後にスペース+テキストが続く場合も語順変更で回避する（詳細は `./description-style.md`）

### reference 型スキルの書式

`reference/`・`references/` 配下のページと README 索引の書式は `./reference-template.md` を参照する。

### SKILL.md 公式仕様の一次情報

frontmatter・発火条件・構造など SKILL.md の公式仕様を確認する場合は、本リポ導入済みの `anthropic-claude-code-extend` スキルの `.agents/skills/anthropic-claude-code-extend/references/` を一次情報として参照する。

## 本文構成

```markdown
# <skill-name>

一行の概要説明。

## 使い方

（引数・前提条件があれば記載）

## フロー

### Step 1: <ステップ名>

（具体的な手順）

### Step 2: ...

## 検証  ← 準必須（特別な理由がない限り全スキルに記載する）

（完了確認方法。`./verification.md` の5段階ゲートに沿った確認手順を記述する）

## 注意事項

（制約・禁止事項・エッジケース）
```

`## 検証` は**準必須**セクションとして扱う。スキルが自動実行・生成・修正を行う場合は「どのコマンドで・何を確認すれば完了とみなせるか」を必ず記載する。詳細は `./verification.md` を参照。

### 推奨任意セクション

以下のセクションは省略可だが、該当するスキルでは積極的に追加する。

#### `## Core Pattern`（Before/After の対比）

判断・生成を伴うスキル（commit メッセージ生成・PR 作成・コードレビュー等）で推奨。変換前後の具体例をコードブロックで示す。

```markdown
## Core Pattern

Before（修正前）:

（問題のある入力例）

After（修正後）:

（正しい出力例）
```

#### `## よくある失敗`（Common Mistakes）

実装・生成系スキルで推奨。問題と回避策の対で記述する。

```markdown
## よくある失敗

| 問題 | 回避策 |
|------|--------|
| （失敗パターン） | （正しいアプローチ） |
```

## セキュリティ self-check

SKILL.md を作成・編集した後、以下を確認する（詳細は `./security.md`）:

- [ ] API キー・トークンのハードコードがないか
- [ ] シェルコマンドの引数が適切にクォートされているか
- [ ] `--no-verify` など、フック回避のコマンドが含まれていないか
- [ ] セキュリティ問題を検出した場合に処理を中止する旨が記載されているか

## Conventional Commits 連携

コミット・PR を生成するスキルでは `./conventional-commits.md` を参照する旨を注意事項に記載する。

## 新スキル追加手順

1. `skills/<name>/SKILL.md` を作成（本規約に従う）
2. `.claude/skills/<name>` へ symlink を作成:
   ```bash
   ln -s ../../skills/<name> .claude/skills/<name>
   ```
3. `update-docs` スキルを実行して `CLAUDE.md` のスキル一覧・ツリーを更新

## 日本語出力

スキル本文・出力メッセージ・レポートは日本語で記述する（詳細は `./japanese-style.md`）。

## 関連ルール

| ファイル | 概要 |
|---------|------|
| `./tool-neutral-skills.md` | スキル本文の 6 ツール中立の書き方・静的検査の検出語 |
| `./verification.md` | 完了ゲート規約。`## 検証` セクションの記述基準 |
| `./debugging.md` | 根本原因デバッグ規約。実装系スキルのデバッグ手順 |
| `./description-style.md` | description フィールドの書き方・発火率最適化 |
| `./security.md` | セキュリティ self-check の詳細基準 |
| `./conventional-commits.md` | コミット・PR 生成スキルの記述規約 |
| `./japanese-style.md` | 日本語出力スタイルガイド |
| `./reference-template.md` | reference 型スキルの書式規約 |
| `./context-budget.md` | SKILL.md・references のサイズ予算と「概要＋参照索引」の構成 |
