# 縮める前の rule 本文の原文（導入・strict・必須構成の表・補償策と ai-review の要約・関連）

`.claude/rules/ruleset-policy.md` の導入・strict の Why と How to apply・補償策の要約・「strict 以外の必須構成」・ai-review の要約・関連ルールから、縮める前の文面を逐語で移した。規約本体は rule にある。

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
  `skills/implement-issue-tree/references/automerge-design/base-ci-probe-rationale.md` から始まる「補償策の成立確認（base CI プローブ）」節（手順は同じディレクトリの base-ci-probe-script.md、判定表は base-ci-probe-verdict.md）。
  下記「補償策が成立しないリポジトリ（実測記録）」も参照。テキストコンフリクトの扱いは strict-rationale.md）
- 「マージが古い base で通ってしまう」を理由に strict を戻さない。戻すと並列ランが止まる
- PUT 実行後は必ず「一括更新後の検証（3 軸 + classic BP）」節のスイープを実行し、
  strict 以外に落ちたフィールドがないことを実測する（classic BP の `strict` 確認は同節の手順 B が対応する）

### 補償策が成立しないリポジトリ（実測記録）

測定日 2026-08-17 に 5 リポジトリを測り、いずれも既定ブランチの head に `push` イベントの run が
0 件（`push_total == 0`）で補償策不成立だった。5 リポとも `autoMerge: true` は非推奨で、使う場合は
`skills/implement-issue-tree/references/automerge-design/base-ci-probe-verdict.md` の「不成立時の扱い（3 択・順に推奨）」の 3. を必須とする。記録はスナップ
ショットであり、`autoMerge` 運用を開始・再開するたびに再測する。測定手順・注記は
`docs/rules/ruleset-policy/compensation-measurements.md`。
リポジトリごとの判定表は Fandhe-AI/agent-org-ops にある。

## strict 以外の必須構成（自動マージ opt-in 時）

`autoMerge: true` を使うリポジトリでは、G0 が実測確認する次の構成が必要になる。
1 つでも欠けると `server-enforcement-missing` / `classic-unsupported` / `issuer-unbound` で
マージせず `blocked` 終端する。

| 項目 | 構成 |
|------|------|
| ruleset のソース | Repository ruleset（`ruleset_source_type == "Repository"`）。Organization 継承は検証不能で辞退。例外: `args.orgWorkflows` で path と sha を宣言した `workflows` 規則だけの組織 ruleset（active・`bypass_actors` 空・宣言と完全一致を実測）は通す（Issue #1015） |
| bypass | 全適用 ruleset で `bypass_actors` が空配列 |
| enforcement | `active`（`disabled` / `evaluate` は不可） |
| required status checks | 1 件以上。**PR で必ず実行される** context のみを登録する。集約ジョブ（`if: always()`）だけを required にして配下のジョブを required にしない構成は `args.aggregateChecks`（`pinPaths` は任意）で、gate が代表するジョブ（ai-review の provider 別チェックなど）は `args.coveredChecks` で宣言する。宣言の条件は `docs/rules/ruleset-policy/required-checks-declarations.md` と `skills/implement-issue-tree/references/args-reference/check-declarations.md`・`skills/implement-issue-tree/references/args-reference/covered-checks.md` |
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

## 関連ルール

- `.claude/rules/verification.md` — ruleset 変更後の確認（実測して証拠を示す）
- `.claude/rules/security.md` — bypass 経路・認証境界の観点
- `skills/implement-issue-tree/references/automerge-design.md` — G0 の全判定と設計根拠
- `skills/setup-repo-guards/SKILL.md` — ruleset の初期構築手順
- `docs/rules/ruleset-policy/` — strict の理由・実測記録・required check の宣言・ai-review の詳細・手順 A / B のコマンド全文
