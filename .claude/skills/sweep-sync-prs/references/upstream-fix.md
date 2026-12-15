# 上流修正の順序と手順（Step 3・Step 6）

`SKILL.md` Step 3「上流修正の順序」と Step 6 の詳細。上流（agent-cli-skills）を直すときに読む。このファイルは `SKILL.md` があるディレクトリ基準の絶対パスで読み、作業ディレクトリ側の同名ファイルは読まない。承認ゲート・保護ゲート・dispatch の前提・3 巡ルールは `SKILL.md` Step 3・4 が正典。

## 上流修正の順序

**上流修正の順序。** 実在するバグの指摘は上流（agent-cli-skills）を直す。PR 側で直しても再同期の force-push で消える。順序は次のとおり。

1. サブエージェントが worktree で修正 PR を作る。
2. CI 全 green と、未解決スレッド 0 件を確認してから、上流の修正 PR をマージする。
3. 5 分待つ（raw キャッシュが古いまま配られるのを避ける）。
4. 止まっているリポにだけ dispatch する（`SKILL.md` Step 3 の dispatch 経路 (i)）。
5. 同期 run が PR ブランチを更新したのを確かめる。待機の周回は `cond_get`（`references/api-budget.md` 9）で `repos/Fandhe-AI/$r/pulls/$n` の `.head.sha` を見る。
6. 新しい HEAD に対するチェックの完了を待つ（Step 1 の 5 の `prs` を取り直し、`pending` が 0 件になるまで。周回の間隔は `references/api-budget.md` の残量ゲートに従う）。gate の名前はリポで違い、gate が無いリポもあるので、特定の check 名では待たない。
7. 残ったスレッドは、修正が新しい HEAD に入っていることを確かめてから Step 4 の承認一覧に載せる。**同期ブランチが更新されたことだけを根拠に resolve しない。**

## Step 6

- implement-issue-tree を直す場合は `.src.js` だけを編集し、`node dev/implement-issue-tree/scripts/build-workflow.mjs` で生成し直す。
- 生成物のサイズ予算 `WORKFLOW_SCRIPT_BUDGET_BYTES = 512000` は引き上げない。ビルド後に `wc -c skills/implement-issue-tree/scripts/implement-issue-tree.js` を実行し、512000 との差を見る。差が小さいときは、機能を足す前に圧縮だけの PR を先に出す。
- テストは `node --test dev/implement-issue-tree/tests/*.test.mjs` のように、`*.test.mjs` の glob で渡して全件流す。
- コミットは Conventional Commits(`.claude/rules/conventional-commits.md`)。`--no-verify` は禁止。
