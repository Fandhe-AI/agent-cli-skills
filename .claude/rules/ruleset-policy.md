---
description: >
  自動マージ用ブランチ ruleset の構成規約。strict は必ず false・integration_id 束縛・bypass_actors 空・
  一括更新後の 3 軸 + classic BP 検証。
paths:
  - ".github/workflows/**"
  - "skills/setup-repo-guards/**"
  - "skills/implement-issue-tree/SKILL.md"
  - "skills/implement-issue-tree/references/**"
  - "skills/implement-issue-tree/scripts/**/merge-gate*.sh"
  - ".github/scripts/check_update_external_drift.py"
  - "dev/setup-repo-guards/**"
  - "dev/implement-issue-tree/tests/merge-gate*.test.mjs"
  - ".claude/skills/sweep-*/SKILL.md"
  - "docs/rules/ruleset-policy/**"
  - "docs/update-external-rollout.md"
  - "docs/skills-auto-merge-fleet-audit.md"
applies_to: setup-repo-guards, implement-issue-tree, ruleset を変更する全作業
---

# ブランチ ruleset 方針

`implement-issue-tree` の並列ラン + 自動マージ（`autoMerge: true`）を成立させるベースブランチ ruleset の構成規約。ruleset の作成・変更（`setup-repo-guards`・一括適用・check 名変更に伴う PUT）で適用する。

詳細は `docs/rules/ruleset-policy/`（見出しを grep して必要な節だけ読む）: `strict-rationale.md`／`required-config-and-apply.md`（本文の原文）／`required-checks-declarations.md`・`ai-review-covered-checks.md`（宣言と gate）／`bulk-update-overview.md`・`bulk-update-verification.md`（3 軸検証の原文・手順 A / B のコマンド）／`compensation-measurements.md`。

## strict は必ず false にする

`required_status_checks` ルールの **`strict_required_status_checks_policy` は `false`** にする（classic branch protection の `strict` も同様）。

**Why:** `true` だと 1 件マージするたびに他の open PR が「base が古い」で `BLOCKED` になり、並列ラン（`parallel >= 2`）が収束しない。strict は鮮度の制御で、bypass 不能性（G0 の主張）の要件ではない。

**How to apply:**
- 作成・更新では `strict_required_status_checks_policy: false` を明示する。
- PUT は `required_status_checks.parameters` を丸ごと置換する。`required_status_checks` 配列（各エントリの `integration_id` 束縛を含む）を保存して strict だけを変更する。束縛を落とすと G0 (v-b) が `issuer-unbound` で辞退し、自動マージが止まる。
- strict = false で残るのは、古い base で成功したチェックのままマージされる意味的コンフリクトだけ。**ラン完了後に base の CI が green であることを確認**して補う。**この補償は、マージ先ブランチへの push で CI が起動するリポジトリでのみ成立する**（`automerge-design/base-ci-probe-rationale.md`「補償策の成立確認（base CI プローブ）」）。
- 「古い base で通る」を理由に strict を戻さない。
- PUT 後は必ず「一括更新後の検証（3 軸 + classic BP）」節を実行し、strict 以外が落ちていないことを実測する。

### 補償策が成立しないリポジトリ（実測記録）

2026-08-17 に測った 5 リポジトリは、既定ブランチの head に `push` の run が 0 件で補償策不成立だった。`autoMerge: true` は非推奨で、使うなら `automerge-design/base-ci-probe-verdict.md` の「不成立時の扱い（3 択・順に推奨）」の 3. を必須とする。開始・再開のたびに再測する（`compensation-measurements.md`）。

## strict 以外の必須構成（自動マージ opt-in 時）

G0 が実測する次の構成が必要。欠けると `server-enforcement-missing` / `classic-unsupported` / `issuer-unbound` で `blocked` 終端する。

| 項目 | 構成 |
|------|------|
| ruleset のソース | Repository ruleset。Organization 継承は辞退（例外: `args.orgWorkflows` で宣言した `workflows` 規則だけの組織 ruleset・Issue #1015） |
| bypass | 全適用 ruleset で `bypass_actors` が空配列 |
| enforcement | `active`（`disabled` / `evaluate` は不可） |
| required status checks | 1 件以上。**PR で必ず実行される** context のみ。集約ジョブだけを required にする構成は `args.aggregateChecks`、gate が代表するジョブ（ai-review の provider 別チェック等）は `args.coveredChecks` で宣言する（`required-checks-declarations.md`） |
| 発行元束縛 | required check の全エントリに数値の `integration_id` |
| レビュースレッド | `pull_request` ルールの `required_review_thread_resolution: true` |
| 外部チェック App | `args.externalChecks` で宣言した context を、その App の `integration_id` 束縛付きで required に含める |

**条件付き実行のチェックを required にしない。** `on.pull_request` に `paths` フィルタを持つ workflow のジョブは起動しないことがあり、「Expected」のまま埋まらず PR が恒久的にマージ不能になる。required 候補は「直近の merged PR すべてで実行されている context」に限る。

### ai-review の provider 別チェックと coveredChecks

gate の仕組み・runner の例外・宣言 JSON・除外条件は `ai-review-covered-checks.md`。

- **必須にするのは `ai-review / ai-review-gate`（`integration_id` 15368）の 1 本だけ**（オーナー決定 2026-12-06・12-07）。provider 別の `ai-review / codex|antigravity|local-llm / *` は required に入れない（追加・削除のたびに PUT が要る）。provider 別を足して G0 を通す運用には戻さない。

## 一括更新後の検証（3 軸 + classic BP）

**必須構成の表の代替ではなく、その上に重ねる最小回帰スイープ。** 一括 PUT・check 名変更に伴う PUT・`setup-repo-guards` の一括適用のたびに実行する。PUT で `integration_id` 束縛が黙って落ちると、G0 (v-b) が `issuer-unbound` で辞退して自動マージが**静かに**止まる。**strict** / **`bypass_actors`** / **`integration_id` 残存**の 3 軸で実測し、classic BP の `strict` は手順 B で別枠に掃く。既定ブランチ名は `defaultBranchRef` から解決する。

### 手順 A: 全 branch ruleset のスイープ

PUT した 1 件だけを見ず、`GET /repos/{o}/{r}/rulesets` で branch target の全 ruleset を列挙して掃く。`source_type` で repo 側・org 側のエンドポイントを振り分け（org 継承を repo 側で引くと 404 で clean に見える）、`total` と `unbound` を併記する（`bulk-update-verification.md`）。

### 手順 B: classic branch protection を別枠で掃く

`/rulesets` 系は classic を返さない。存在確認は終了コードでなく HTTP status で行い、403 等は判定不能で green に倒さない（同ファイル）。

### 判定表

| 軸 | green 条件 | fail 時に起きること |
|----|-----------|-------------------|
| strict | ruleset `false` / classic `false` or `none` | 並列ランが収束せず自動マージが停止 |
| bypass_actors | 全 branch ruleset で `0` | G0 が `server-enforcement-missing` で辞退 |
| integration_id 残存 | `unbound` が空、かつ `total >= 1` | G0 (v-b) が `issuer-unbound` で辞退し**静かに**自動マージ停止 |
| classic BP | 未設定（404）、または strict false + `app_id` 束縛あり | classic のみのリポは `classic-unsupported` で辞退 |

`total == 0` は「未束縛 0 件」ではなく required check 未設定（失格）。空配列の `join` で混同しない。403 等は green に倒さず「判定不能」と記録する。

### 未束縛検出時の復旧

required checks を GitHub App 発行の check-run に統一し、`GET` した JSON の `required_status_checks` だけを差し替えて PUT する。

## 関連

`./verification.md`・`./security.md`・`skills/implement-issue-tree/references/automerge-design/g0-gate.md`（G0 の全判定）・`skills/setup-repo-guards/SKILL.md`（初期構築）
