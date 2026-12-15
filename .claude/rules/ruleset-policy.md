---
description: >
  implement-issue-tree の並列ラン・クライアント側自動マージを成立させるための
  ブランチ ruleset 構成規約。strict は必ず false・required check への
  integration_id 束縛・bypass_actors 空・一括更新後の strict / bypass_actors /
  integration_id 残存の 3 軸検証と classic branch protection の別枠検証を定める。
paths:
  - ".github/**"
  - "skills/setup-repo-guards/**"
  - "skills/implement-issue-tree/**"
  - "dev/setup-repo-guards/**"
  - "dev/implement-issue-tree/**"
  - ".claude/skills/sweep-sync-prs/**"
  - ".claude/skills/sweep-main-red/**"
  - "docs/rules/ruleset-policy/**"
  - "docs/update-external-rollout.md"
  - "docs/skills-auto-merge-fleet-audit.md"
applies_to: setup-repo-guards, implement-issue-tree, ruleset を変更する全作業
---

# ブランチ ruleset 方針

`implement-issue-tree` の並列ラン + クライアント側自動マージ（`autoMerge: true`）を成立させるための、
ベースブランチ ruleset の構成規約。ruleset を新規作成・変更するとき（`setup-repo-guards` の実行、
Fandhe-AI 配下リポジトリへの一括適用、required check 名の変更に伴う PUT）に適用する。

## strict は必ず false にする

`required_status_checks` ルールの **`strict_required_status_checks_policy` は `false`** にする
（classic branch protection の `strict` = 「Require branches to be up to date before merging」も同様）。

**Why:** `true` だと 1 件マージするたびに他の open PR が「base が古い」で `BLOCKED` になり、`parallel >= 2` の
並列ランが収束しない。strict は鮮度の制御で、bypass 不能性（G0 の主張）の要件ではない。
詳細は `docs/rules/ruleset-policy/strict-rationale.md`。

**How to apply:**
- ruleset を作成・更新するときは `strict_required_status_checks_policy: false` を明示する
- 既存 ruleset を PUT で更新するときは `required_status_checks` の `parameters` が丸ごと置換される
  ことに注意し、`required_status_checks` 配列（各エントリの `integration_id` 束縛を含む）を
  保存したうえで strict だけを変更する。`integration_id` を落とすと G0 (v-b) が
  `issuer-unbound` で辞退し、自動マージが全リポジトリで止まる
- strict = false で残るリスクは、古い base に対して成功したチェックのままマージされ、マージ後の base が壊れ得る
  ことのみ（意味的コンフリクト）。**ラン完了後にベースブランチの CI が green であることを確認**して補う。
  **この補償はマージ先ブランチへの push で CI が起動するリポジトリでのみ成立する**（成立確認は
  `skills/implement-issue-tree/references/automerge-design.md` の「補償策の成立確認（base CI プローブ）」節。
  下記「補償策が成立しないリポジトリ（実測記録）」も参照。テキストコンフリクトの扱いは strict-rationale.md）
- 「マージが古い base で通ってしまう」を理由に strict を戻さない。戻すと並列ランが止まる
- PUT 実行後は必ず「一括更新後の検証（3 軸 + classic BP）」節のスイープを実行し、
  strict 以外に落ちたフィールドがないことを実測する（classic BP の `strict` 確認は同節の手順 B が対応する）

### 補償策が成立しないリポジトリ（実測記録）

測定日 2026-08-17 に 5 リポジトリを測り、いずれも既定ブランチの head に `push` イベントの run が
0 件（`push_total == 0`）で補償策不成立だった。5 リポとも `autoMerge: true` は非推奨で、使う場合は
`automerge-design.md` の「不成立時の扱い（3 択・順に推奨）」の 3. を必須とする。記録はスナップ
ショットであり、`autoMerge` 運用を開始・再開するたびに再測する。測定手順・注記・リポジトリごとの
判定表は `docs/rules/ruleset-policy/compensation-measurements.md`。

## strict 以外の必須構成（自動マージ opt-in 時）

`autoMerge: true` を使うリポジトリでは、G0 が実測確認する次の構成が必要になる。
1 つでも欠けると `server-enforcement-missing` / `classic-unsupported` / `issuer-unbound` で
マージせず `blocked` 終端する。

| 項目 | 構成 |
|------|------|
| ruleset のソース | Repository ruleset（`ruleset_source_type == "Repository"`）。Organization 継承は検証不能で辞退。例外: `args.orgWorkflows` で path と sha を宣言した `workflows` 規則だけの組織 ruleset（active・`bypass_actors` 空・宣言と完全一致を実測）は通す（Issue #1015） |
| bypass | 全適用 ruleset で `bypass_actors` が空配列 |
| enforcement | `active`（`disabled` / `evaluate` は不可） |
| required status checks | 1 件以上。**PR で必ず実行される** context のみを登録する。集約ジョブ（`if: always()`）だけを required にして配下のジョブを required にしない構成は `args.aggregateChecks`（`pinPaths` は任意）で、gate が代表するジョブ（ai-review の provider 別チェックなど）は `args.coveredChecks` で宣言する。宣言の条件は `docs/rules/ruleset-policy/required-checks-declarations.md` と `skills/implement-issue-tree/references/args-reference.md` |
| 発行元束縛 | required check の全エントリに数値の `integration_id` |
| レビュースレッド | `pull_request` ルールの `required_review_thread_resolution: true` |
| 外部チェック App | `args.externalChecks` で宣言した context を、その App の `integration_id` 束縛付きで required に含める |

**条件付き実行のチェックを required にしない。** `on.pull_request` に `paths` フィルタを持つ
workflow のジョブは、変更内容によっては起動しない。required に登録すると「Expected」のまま
永久に埋まらず、その PR は恒久的にマージ不能になる。required 候補は「直近の merged PR
すべてで実行されている context」に限る。

### ai-review の provider 別チェックと coveredChecks

本リポジトリの ai-review は gate（`ai-review / ai-review-gate`）が codex・antigravity と local LLM の結果を
集約する。self-hosted ランナーの例外は review ジョブに閉じる。gate の仕組み・runner の例外・`coveredChecks`
の宣言 JSON・除外が効く条件・人の判断の根拠は `docs/rules/ruleset-policy/ai-review-covered-checks.md`。

- **必須にするのは `ai-review / ai-review-gate`（`integration_id` 15368）の 1 本だけ**（オーナー決定
  2026-12-06・12-07）。provider 別の `ai-review / codex|antigravity|local-llm / *` は required に入れない。
  provider の追加・削除は呼び出し先の変更だけで起き、列挙すると追随のたびに ruleset の PUT が要るため。
  provider 別を足して G0 を通す運用には戻さない。

## 一括更新後の検証（3 軸 + classic BP）

**この節は「strict 以外の必須構成」表（7 項目）の代替ではない。** 複数リポジトリへの ruleset
一括 PUT、required check 名変更に伴う PUT、`setup-repo-guards` の一括適用のたびに、7 項目表の
上に重ねて実行する**最小回帰スイープ**である。`PUT /repos/{o}/{r}/rulesets/{id}` は
`required_status_checks.parameters` を丸ごと置換する仕様のため、strict だけを変更したつもりでも
`integration_id` 束縛のような他フィールドが黙って落ち得る。束縛欠落は fail-closed のため危険側
ではないが、G0 (v-b) が `issuer-unbound` で辞退して自動マージが**静かに**止まる。strict と
`bypass_actors` の 2 軸だけを見ていると、この停止が「全 green」に見えてしまう。

3 軸で実測する: **strict** / **`bypass_actors`** / **`integration_id` 残存**。加えて classic
branch protection の `strict` も本ファイル冒頭の適用範囲に含まれるため、手順 B で別枠に掃く。

既定ブランチ名を `main` に決め打ちしない。`gh repo view` の `defaultBranchRef` から解決する。

### 手順 A: 全 branch ruleset のスイープ

PUT した ruleset 単体だけを見ず、`GET /repos/{o}/{r}/rulesets` で branch target の全 ruleset を列挙して
1 件ずつ掃く。`source_type` で repo 側・org 側のエンドポイントを振り分け（org 継承を repo 側で引くと 404 で
clean に見える）、`total` と `unbound` を必ず併記する。コマンドと実行例は
`docs/rules/ruleset-policy/bulk-update-verification.md`。

### 手順 B: classic branch protection を別枠で掃く

`/rulesets` 系は classic の設定を返さない。既定ブランチを解決し、存在確認は終了コードでなく HTTP status で行う
（403 等は判定不能で green に倒さない）。コマンドと実行例は同ファイル。

### 判定表

| 軸 | green 条件 | fail 時に起きること |
|----|-----------|-------------------|
| strict | ruleset `false` / classic `false` or `none` | 並列ランが収束せず自動マージが実質停止 |
| bypass_actors | 全 branch ruleset で `0` | G0 が `server-enforcement-missing` で辞退 |
| integration_id 残存 | `unbound` が空、かつ `total >= 1` | G0 (v-b) が `issuer-unbound` で辞退し**静かに**自動マージ停止 |
| classic BP | 未設定（404）、または設定ありで strict false + `app_id` 束縛あり | classic のみのリポは `classic-unsupported` で辞退 |

`total == 0` は「未束縛 0 件」ではなく required check 未設定（7 項目表の失格状態）。空配列の
`join` で両者を混同しない。403 等の判定不能ステータスは green に倒さず「判定不能」と記録する。

### 未束縛検出時の復旧

required checks を GitHub App 発行の check-run に統一し、ruleset へ `integration_id` を設定して
PUT し直す。PUT は `GET` した ruleset JSON の `required_status_checks` パラメータのみを差し替えて
送る（既存の「How to apply」の記述と同じ手順。丸ごと新規オブジェクトを組み立てて送らない）。

## 関連ルール

- `./verification.md` — ruleset 変更後の確認（実測して証拠を示す）
- `./security.md` — bypass 経路・認証境界の観点
- `skills/implement-issue-tree/references/automerge-design.md` — G0 の全判定と設計根拠
- `skills/setup-repo-guards/SKILL.md` — ruleset の初期構築手順
- `docs/rules/ruleset-policy/` — strict の理由・実測記録・required check の宣言・ai-review の詳細・手順 A / B のコマンド全文
