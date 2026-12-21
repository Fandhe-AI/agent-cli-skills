# worktree.sh の契約

このスキルの `scripts/worktree.sh`（SKILL.md と同じディレクトリ）の仕様。依存は git・jq・date・mktemp。bash 3.2 と 5 の両方で動く。

## サブコマンドと終了コード

| コマンド | 内容 |
|---|---|
| `create --slug S --purpose T [--issue R] [--branch B] [--base REF] [--tool N]` | `<main ルート>/_/worktrees/S` に worktree を作り、メタ情報を書く |
| `list [--json]` | 読み取り専用。何も作らず書かない |
| `remove (--slug S \| --path P) [--dry-run]` | 安全ゲートを通った worktree だけを消す。`--force`・再帰 `rm` は使わない |

| 終了コード | 意味 |
|---|---|
| 0 | 成功 |
| 1 | 拒否・停止（入力の不正・衝突・包含違反・git の失敗・check-ignore の検査失敗） |
| 2 | 使い方の誤り（不明なサブコマンド・オプション、必須引数の欠落） |
| 3 | `_/` が無視されていない。`info/exclude` への追記を提案して止まる（何も書かない） |
| 4 | remove が保持した（安全ゲートに当たった。何も消さない） |

## create の検証

- slug: `^[a-z0-9]+(-[a-z0-9]+)*$`、1〜64 文字。`.meta` は通らない。
- purpose: 必須。UTF-8 で 1500 バイト（約 500 文字）以内。制御文字は拒否。
- issue: `N` か `owner/repo#N`。tool: `^[A-Za-z0-9._-]{1,64}$`（既定 `unknown`）。
- branch: 既定 `wt/<slug>`。`git check-ref-format --branch` を通り、`-` で始まらず、既存でないこと（既存ブランチは流用しない）。
- base: 既定 `HEAD`（呼び出し元の cwd で解決する。linked worktree から呼べばその HEAD）。`-` で始まらず、commit に解決できること。ref と解決した sha の両方を記録する。
- `_`・`_/worktrees`・`_/worktrees/.meta` が symlink か通常ディレクトリでなければ拒否する。作成先・メタ情報・porcelain への登録（prunable を含む）のどれかが既にあれば止まる。
- `_/worktrees/<slug>` を `git check-ignore` で確かめ、1（無視されていない）なら exit 3、それ以外の失敗は exit 1（fail-closed）。`info/exclude` は書き換えない。
- worktree は作れたがメタ情報を書けなかったときは exit 1。worktree は消さない。成功時の stdout は `path=<絶対パス>` と `meta=<絶対パス>` の 2 行。

## メタ情報（`_/worktrees/.meta/<slug>.json`）

worktree の外に置く。mktemp と mv で原子的に書く。

| キー | 内容 |
|---|---|
| `schemaVersion` | 1 |
| `slug`・`path`・`branch` | 作成した worktree の識別子・絶対パス・ブランチ |
| `purpose` | 目的 |
| `issue` | 関連 issue。無ければ null |
| `base`・`baseSha` | 指定した ref と解決した sha |
| `createdAt` | UTC の ISO 8601（`YYYY-MM-DDTHH:MM:SSZ`） |
| `createdBy` | 作成したツール名 |

## list の出力

main worktree のルートは `git worktree list --porcelain -z`（NUL 区切り・パスを引用しない）の先頭エントリで解決する。出力は見出し行つきの TSV。`--json` は同じ列のオブジェクトの配列。列は `kind`・`path`・`branch`（detached は `(detached)`）・`head`（12 桁）・`flags`（bare・locked・prunable をカンマ区切り）・`slug`・`purpose`・`issue`・`createdAt`・`createdBy`。値の制御文字は空白にする。

| kind | 意味 |
|---|---|
| `main` | 先頭エントリ |
| `managed` | `_/worktrees/<slug>` にあり、メタ情報の `path` が一致する |
| `unmanaged` | メタ情報が無い（`.claude/worktrees/` など外部が作ったもの） |
| `invalid-meta` | メタ情報が JSON として読めない、または `path` が一致しない |
| `orphan-meta` | `.meta/*.json` に対応する worktree が無い |

porcelain の取得に失敗したら exit 1（空の一覧にしない）。

## remove の判定

対象は `--slug`（`_/worktrees/<slug>`）か `--path`（絶対パス・制御文字と `.`/`..` の成分なし・symlink でない・main ルートの配下）。`git worktree list --porcelain -z` の登録と完全一致しなければ拒否する。

- 拒否（exit 1・何も消さない）: 入力の不正、未登録、main worktree、bare、main ルートの外、`_`・`_/worktrees`・対象が symlink、porcelain の取得失敗、削除後も残っていたとき。
- 保持（exit 4・何も消さない）: stderr に `保持: <理由>` を全件出す。理由は次の語彙。
  - カレントディレクトリが対象の中にある / lock されている / 実体が無い（`git worktree prune` の対象。中を検査できない）
  - `.git` の構成を検証できない・git のトップレベルが対象と一致しない・`git status` や submodule の検査に失敗した（検査不能）
  - 未コミットの変更（staged を含む）・未追跡ファイル・無視ファイル（件数だけ出し、ファイル名は出さない）
  - 初期化済みの submodule を含む / detached の HEAD がどのブランチ・リモート・タグからも辿れない
  - `git worktree remove`（force なし）が拒否した
- `.git` は worktree の中で git を呼ぶ前にファイルの読み取りだけで照合する（`gitdir:` が共通 dir の `worktrees/<id>` を指し、逆向きの `gitdir` が一致し、`config.worktree` が無いこと）。status は `--untracked-files=all --ignored=matching` を明示し、利用者の `status.showUntrackedFiles` に左右されない。
- 削除の後、実際に 1 件消したときだけ `git worktree prune` を 1 回実行する。prune は全体に効くので、実体なしで detached か HEAD が 0 の登録（コミットの唯一の参照かもしれない）が他にあれば `prune=skipped` にする。
- メタ情報は、削除が確かめられた後に `_/worktrees/.meta/<slug>.json` が通常ファイルで `path` が対象と一致するときだけ消す。一致しなければ残して警告する。
- ブランチは消さない。未 push は通知だけ（ブロックしない）。リモート追跡 ref が 1 本も無ければ `unknown`。

## remove の出力

- `--dry-run`（exit 0）: `would-remove=` `branch=` `unpushed=` `meta=`（無ければ `none`）。何も書かない。保持なら dry-run でも exit 4。
- 本削除（exit 0）: `removed=` `branch=` `unpushed=` `meta-removed=`（無ければ `none`）`prune=`（`done`・`skipped`・`failed`）。

## 限界

- remove は確認と削除の間の変更（TOCTOU）を防げない。git が原子的な手段を持たず、直前の再検査は `git worktree remove` が未追跡と変更について行うが、無視ファイルは git が検査しない。
- 無視ファイルがあると必ず保持する。残すか消すかは利用者が手で決める。
- main ルートの外にある worktree は remove の対象外。

- メタ情報の `path` は main ルートの実体のパスで比較する。リポジトリを移動すると invalid-meta になる。
- purpose の文字数は UTF-8 のバイト数で近似する。
- bare リポジトリは対象外。
