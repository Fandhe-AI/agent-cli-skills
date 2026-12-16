# 並列投入の概要・Codex での実行・モデル割り当て・よくある失敗の一部

`skill-details.md` から引く主題別ファイル。SKILL.md から逐語で移した。markdown リンクの相対先だけを `references/` 基準へ機械的に書き換えた。「下の」などの位置表現は移動前の SKILL.md 内の位置を指す。

## 並列投入の概要（SKILL.md 冒頭から移動）

末端の実装イシューは post-order DFS の順序を優先度として空きスロットへ貪欲投入し、最大 `parallel`（既定 3）件まで並列実行する。各 implement / fix は独立した git worktree で隔離実行される。待機条件は機能的依存（`dependsOn`）と親子関係（親は全子の完了を待つ verify-close）だけ。

## Codex で実行する

Codex には Workflow ランタイムが無いため、同梱のランナー `runner/run.mjs` が同じ生成物を Node で評価し、`agent()` を `codex exec` のエージェントで動かす。ホストの判断は Workflow 版と同じで、下の「フロー」と上の引数の意味もそのまま使える。起動は対象リポジトリのメイン worktree で `node <skillDir>/runner/run.mjs --tool codex --args <args.json>`（まず `--dry-run`）。前提・終了コード・autoMerge の前提・ガードの限界・ログの片づけは [references/runners.md](runners.md)、内部の詳細は [runner/README.md](../runner/README.md) を参照する。OpenCode は未対応（`--tool opencode` は終了コード 3）。

## モデル / effort 割り当て（SKILL.md の表）

| エージェント | model | effort |
|------------|-------|--------|
| `recover:#N`・`plan:#N`（計画判断） | セッション継承 | medium（recover）/ high（plan） |
| `impl:#N`・`review:#N`・`fix:#N`・`merge:#N`（監視）・`close:#N` | sonnet | medium |
| `plan:issue-tree`（Tree 取得・依存抽出）・`pr-bind:#N` | sonnet | medium（plan:issue-tree）/ low（pr-bind） |
| `plan:declared-deps-*`・`plan:out-of-tree-deps-*`・`plan:root-ancestors-<round>`・`plan:skip-labels`・`notify-blocked`・`detect:external-checks`・`state:*`・`nonce:seed` | haiku（`state:*` は未返却時 sonnet へ 1 回フォールバック） | low |
| `merge:added-files:#N`・`optin-record-verify:#N`・`merge:fix-overlap:#N`・`merge:failed-checks:#N`・`base-red:recheck:#N`・`merge:policy-paths:#N`（観測の封筒の転記） | haiku（転記ミス・例外・取得失敗のときだけ sonnet で 1 回取り直す） | low |
| `plan:human-result:#N`（`-retry`。前提の人の作業の結果の機械取得） | haiku（再試行は sonnet） | low |
| `optin-record-reverify:#N`（2 回目の独立観測） | sonnet（失敗のとき sonnet で 1 回取り直す） | low |

機械的な agent は封筒の転記だけで判断を持たない（判定はホストの決定的コード）。行ごとの根拠・起動条件は skill-details.md「モデル / effort 割り当て（全文）」。

## よくある失敗（SKILL.md から移した行）

同じ規範は SKILL.md の各 Step・注意事項・運用ガードに残っている。この表はその言い換えの行だけを移したもの。

| 問題 | 回避策 |
|------|--------|
| テスト失敗の原因を調査せず当て推量で修正する / 仕様準拠を見ずに品質レビューへ移る | 調査→分析→仮説→修正を踏み、3 回失敗したら `blocked` にして報告する。Step 5 は①仕様準拠→②コード品質の順 |
| 完了待ちが終わった（met）だけで CI 合格と判断する | 封筒の件数（passed / pending / failed / total）で全チェックの結論を確認する。total 0 件は green とみなさない |
| Review 前に push・PR 作成を行う / Review fix で push する | push・PR 作成は Review 全通過後の Step 5.5 のみ。Review ループの fix はローカルコミットだけ |
| 中断後に手動で worktree を削除してから再実行する | Recover phase が自動処理する。消すと Recover が残骸なしと判定し、中断前の作業を引き継がず Plan から新規実行する |
| fix 以外がスレッドを resolve する / fix が対象外スレッドまで resolve する | resolve してよいのは Merge ループの fix（push する版）だけで、対象は (a) push 成功直後に自分が修正対応したスレッド。(b) は現在恒久的に空。対象外スレッドは resolve せず記録までで停止し、人間が resolve しない限り blocked → 最終レポート |
| 実装コミットの scope にイシュー番号を置く | `scope-enum` を持つリポで commitlint が必ず落ち、`--no-verify` も禁止。scope はモジュール名か省略し、紐付けは `Refs #<N>` / `Closes #<N>` |
| P0/P1 相当・セキュリティ指摘を対象外扱いにする | 単独で対象外と判定して記録のみで済ませない。修正するか、承認を得るまで `blocked` |
| 全チェックが pass に見えるので CI 起因を除外し、PR の差分を疑い続ける | 同名 check-run の重複件数を実測する（Step 6 の該当分岐）。cancel された run の残存 check が BLOCKED の原因になり得る |
| 差分と無関係なテスト失敗を確認せず flaky と決めつけて rerun する | main での同ジョブ green と差分スコープの 2 点を実測してから rerun する（下の運用ガード） |
