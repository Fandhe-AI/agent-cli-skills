# hooks.json・AGENTS.md の更新結果の対応表

Step 4-2（`codex-hooks-merge.sh`）と Step 4-3（`agents-md-block.sh`）の最終行の結果語彙と終了コードの対応。`error-*` が返ったとき、または SKILL.md の要約で判断が付かないときに読む。

## 4-2. hooks.json（`codex-hooks-merge.sh`）

| 結果語彙 | 終了コード | 意味と対応 |
|---------|-----------|-----------|
| `created` / `added` / `updated` / `unchanged` | 0 | 成功。`unchanged` は既に最新 |
| `error-usage` | 1 | 引数の誤り。コマンドを見直す |
| `error-no-jq` / `error-symlink` / `error-io` / `error-template` / `error-target` | 2 | 入出力・前提の問題。原因を報告して中断 |
| `error-changed` | 2 | 読み込んだあとに hooks.json が他で書き換えられたため、上書きせずに止めた（ファイルは変わっていない）。別のエディタ・セッションの作業が終わってから 1 回だけ再実行し、続けて出るなら原因を報告して中断 |
| `error-json` / `error-type` / `error-duplicate` | 4 | hooks.json の内容の不整合（`error-json` は不正な JSON・空ファイル・`{}{}` のような複数文書）。ファイルは変わっていない。手で直すよう案内して中断 |
| `error-matcher` | 4 | 自エントリ `codex-pretooluse.sh` が matcher `^Bash$` 以外のグループにあるため、書かずに停止した（利用者の matcher は書き換えない）。該当グループの matcher を確認して手で直すか、自エントリを `^Bash$` のグループへ移すよう案内して中断 |

## 4-3. AGENTS.md の管理区間（`agents-md-block.sh`）

| 結果語彙 | 終了コード | 意味と対応 |
|---------|-----------|-----------|
| `created` / `appended` / `replaced` / `unchanged` | 0 | 成功 |
| `error-usage` | 1 | 引数の誤り。コマンドを見直す |
| `error-block-unreadable` / `error-block-empty` / `error-symlink` / `error-target` / `error-io` | 2 | 入出力・前提の問題。原因を報告して中断 |
| `error-changed` | 2 | 読み込んだあとに AGENTS.md が他で書き換えられたため、上書きせずに止めた（ファイルは変わっていない）。別のエディタ・セッションの作業が終わってから 1 回だけ再実行し、続けて出るなら原因を報告して中断 |
| `error-markers` / `error-fence` / `error-block-marker` | 4 | マーカー・フェンスの不整合。ファイルは変わっていない。手で直すよう案内して中断 |
