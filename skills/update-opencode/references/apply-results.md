# 5-1・5-2 の結果語彙と終了コード

update-opencode の SKILL.md から移した詳細。該当する節だけを読む（見出しを grep して offset/limit で読む）。

## 5-1 AGENTS.md の管理区間の結果語彙

| 結果語彙 | 終了コード | 意味と対応 |
|---------|-----------|-----------|
| `created` / `appended` / `replaced` / `unchanged` | 0 | 成功 |
| `error-usage` | 1 | 引数の誤り。コマンドを見直す |
| `error-block-unreadable` / `error-block-empty` / `error-symlink` / `error-target` / `error-io` | 2 | 原因を報告して中断 |
| `error-changed` | 2 | 読み込んだあとに AGENTS.md が他で書き換えられたため、上書きせずに止めた（ファイルは変わっていない）。別のエディタ・セッションの作業が終わってから 1 回だけ再実行し、続けて出るなら原因を報告して中断 |
| `error-markers` / `error-fence` / `error-block-marker` | 4 | 手で直すよう案内して中断（ファイルは変わっていない） |

## 5-2 設定（opencode-config-merge.mjs）の結果語彙

| 結果語彙 | 終了コード | 対応 |
|---------|-----------|------|
| `created` / `merged` / `unchanged` | 0 | 成功 |
| `needs-manual` | 3 | **何も書かれていない。** stdout の JSON は**不足分だけ**（`permissions` / `policies` ごとの、追加すべき規則の配列。全件ではない）。利用者に提示し、各配列の**末尾**へ、出力の配列の**要素だけ**を貼るよう案内する（外側の `{` `}` やキー名は貼らない。直前の要素の後ろにカンマを足す）。既存の自分の規則は消さず、全件を貼り直さない。貼った後に `--check` を再実行し、`unchanged` になることを確認する。ならなければ貼り間違いとして原因を一緒に探す |
| `error-usage` | 2 | コマンドを見直す |
| `error-changed` | 1 | 読み込んだあとに設定ファイルが他で書き換えられたため、上書きせずに止めた（ファイルは変わっていない）。別のエディタ・セッションの作業が終わってから 1 回だけ再実行し、続けて出るなら原因を報告して中断 |
| その他の `error-*` | 1 | 中止して原因を報告する。手で書き直して続行しない |

自分の規則が既に配列の前の方にあり、その後ろに利用者の規則がある場合も、出力には再追加分として含まれる。貼ると同じ規則が前後に 2 つ残るが、
最後に一致した規則が勝つため害はない（前の古い複製を消すかは利用者が決める。消さなくても `unchanged` になる）。

## 5-2 の `--scope`

| scope | 対象 | 備考 |
|-------|------|------|
| `rules`（既定） | `permissions` / `policies` の deny 規則 | 従来の挙動 |
| `worktree` | `worktree.directory` | 既存の値は問わず変えない。`worktree` がオブジェクトでなければ `error-not-object`（書かない） |
| `all` | 両方 | 片方でも書けば `merged`、両方追加なしなら `unchanged` |

`needs-manual` の stdout が `worktree` を含むときの貼り方は、配列の要素とは別である。出力が `{"worktree":{"directory":...}}` なら、最上位に `"worktree": {...}` をキーごと貼る。出力が `{"directory":...}` を含む形で既存の `worktree` がある場合は、既存の `worktree` の中へ `"directory": "..."` だけを貼る。貼った後に同じ scope で `--check` を再実行し、`unchanged` になることを確認する。
