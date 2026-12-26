# 5 段階ゲート・適用対象・禁止事項・完了宣言の書き方の原文

`.claude/rules/verification.md` の本文を、縮める前の原文のまま逐語で移した。

テスト出力・終了コード等の証拠なしに「完了した」「動作する」と宣言しない。完了主張は5段階ゲートをすべて通過した後にのみ行う。

## 適用対象

| 区分 | 対象 |
|------|------|
| スキル | implement-issue, implement-issue-tree, implement-review, implement-review-pr, create-pr |
| Agent | 実装・修正を行う全 Agent（implement-issue-tree の worktree 系 Agent を含む） |

applies_to に列挙したスキルは代表例である。コードやファイル・GitHub 状態を自動で生成・修正・実行するなど**副作用を伴う作業を行う全スキル・Agent はこの完了ゲートに従う**（例: project 系の状態変更スキルも対象）。

## 5段階完了ゲート

| # | フェーズ | 内容 |
|---|---------|------|
| 1 | **特定** | 主張を証明するコマンドを具体的に決める（例: `npm test`・`cargo test`・`pytest`） |
| 2 | **実行** | そのコマンドを完全に新規実行する（既存のログ・キャッシュ・前回結果を流用しない） |
| 3 | **読取** | 出力全体・終了コード・失敗数・警告を確認する（一部だけ読まない） |
| 4 | **検証** | 出力が主張を実際に裏付けているか判断する（グリーンか・失敗数ゼロか等） |
| 5 | **宣言** | 証拠を引用して初めて完了を宣言する |

## 禁止事項

- 「〜のはず」「probably」「たぶん」「おそらく」等の推測語での完了主張
- 前回実行結果・ログの流用（新規実行していない結果を根拠にしない）
- subagent の報告のみを根拠とした完了宣言（報告内容が証拠を含む場合を除く）
- 終了コードを確認せずに成功と判断すること
- テストが存在しないまま「テストが通る」と主張すること

## 完了宣言の書き方

証拠を明示して宣言する。例:

```
検証結果: `npm test` を実行。全22件パス、失敗0件（終了コード0）。
```

```
検証結果: `cargo test` を実行。test result: ok. 18 passed; 0 failed。
```

証拠が不十分な場合は「未検証」と明記し、実行が必要なコマンドを列挙する。

## 関連ルール

- `.claude/rules/debugging.md` — 修正前の根本原因調査規約
- `.claude/rules/security.md` — セキュリティ観点での完了条件
- `.claude/rules/conventional-commits.md` — コミット前の品質確認

## 規約本文から移した記述

Issue #1312 で `.claude/rules/verification.md` の常時ロード分を減らすため、次を本文から移した。

- 適用対象の列挙: 「implement-issue / implement-issue-tree / implement-review / implement-review-pr / create-pr と、」
- 特定の例: 「（例: `npm test`・`pytest`）」
- 宣言の例: 「（例: `npm test` を実行。全 22 件パス、失敗 0 件、終了コード 0）」
- description の「テスト出力・終了コード等の証拠なしに「完了した」「動作する」と宣言しない。」は、本文 1 行目と本ファイルの冒頭近くに同じ文がある。

## 観測の方法を疑う・数値の根拠

規約の読取・宣言に足した 2 点の詳細。出典は `skills/dev-principles/references/verification.md#prove-it-works` と `#explain-the-number`。

- 代理（ファイルの更新時刻・自己申告・キャッシュされた出力・「コンパイルが通る」）は証拠にしない。検査が落ちた・結果がおかしいときは、システムより先に観測の方法を疑う。
- 数値を根拠にするときは、計測の前に判断とノイズの下限を決める。律速要因は、実行中に取ったプロファイルやカウンタから答える。数値が別のものを測っていた可能性は、証拠で 1 つずつ消す。実行回数・ばらつき・律速要因を数値と一緒に残す。
- 条件付きの原則であり、計測を伴わない作業には適用しない。

## 関連（本文から移した）

関連: `.claude/rules/debugging.md`・`dev-principles/references/` の `verification.md#prove-it-works`・`#explain-the-number`
