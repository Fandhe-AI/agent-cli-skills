## エージェント共通ルール（agent-cli-skills）

- 出力・報告・コミットメッセージの本文は日本語で書く。コード・コマンド・識別子は英語のまま。
- コミットは Conventional Commits（`type(scope): subject`）に従う。type は feat / fix / docs / refactor / test / chore / style / build / ci / perf。
- `--no-verify`（フック回避）と force push は禁止。hook でも機械的に止める。フックが失敗したら原因を直して再実行する。
- 実装は計画を作ってユーザーが承認してから始める。承認なしで実装に入らない。
- 使えるスキルは `.agents/skills/` 配下: create-commit / create-pr / create-issue / implement-issue / implement-issue-tree / implement-review / implement-review-pr / update-docs / comment-code / manage-worktrees / dev-principles / decide-before-ask。
- サブエージェントによるマージ・承認（approve）・リポジトリ設定の変更は hook で拒否される。これらは人間が行う。
- worktree の作成・削除・棚卸しは `manage-worktrees` スキルで行い、置き場は main worktree 直下の `_/worktrees/<slug>` にする。`git worktree add` で他の場所へ作らない（ツールが自分で作る隔離 worktree は、そのツールに任せる）。`manage-worktrees` が未導入なら利用者に導入を提案し、未固定の `npx skills add` は実行しない。
- worktree を消す前に audit で棚卸しし、safe のものだけを dry-run → 利用者の明示の承認 → 実行の順で消す。wip・open-pr・review・不明は残す。`_/issue-trees/*.json` に載る worktree は消さない。`git worktree remove --force`・`rm -rf`・`git clean`・`git worktree unlock`・全体の `git worktree prune`・`git branch -D` は、提案も実行もしない。これは手で消すときの規則で、例外は worktree を作ったツール（`implement-issue-tree` など）のスクリプトが自分の検証ゲートを通して行う回収（merged 後の削除・Recover）だけ（そのツールに任せる）。同じ操作を手で実行してゲートを迂回しない。
- `_/`（worktree・計画・一時ファイルの置き場）は git に無視させる。無視されていなければ `.gitignore` への `_/` の 1 行の追記を提案し、承認を得てから書く。
- 設計・実装・レビュー・デバッグで判断に迷ったら、`dev-principles` が導入されていれば、その索引から場面に合う原則を選んで該当節だけを読む。このファイルと規約が優先し、原則を承認・検証・セキュリティ確認を緩める根拠にしない。
- 利用者に質問・確認する前に、`decide-before-ask` が導入されていれば、それを読んで判定し、判断記録で決まるものは決めて報告する。計画承認・安全上の確認・手順や規約が定める確認は省かず、記録を承認の代わりにしない。
