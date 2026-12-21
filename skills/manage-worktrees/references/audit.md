# audit.sh の契約

このスキルの `scripts/audit.sh`（SKILL.md と同じディレクトリ）の仕様。main 以外の全 worktree の事実を集めるだけで、分類・マージ判定・PR の照会はしない。依存は git（2.36 以上）・jq・du・stat・date・mktemp。bash 3.2 と 5 の両方で動く。

## 使い方と終了コード

`audit.sh [--json] [--fetch]`。位置引数は取らない。対象は cwd のリポジトリ。

| 終了コード | 意味 |
|---|---|
| 0 | 成功。項目単位の不明（`?`・null）があっても 0 |
| 1 | 前提コマンドが無い・git リポジトリでない・`git worktree list --porcelain -z` の失敗・bare |
| 2 | 使い方の誤り（不明なオプション・位置引数、数字でない `WT_AUDIT_NOW`） |

- `WT_AUDIT_NOW`: 現在時刻の epoch 秒（テスト用）。無ければ `date +%s`。
- `--fetch`: origin があれば `fetch --quiet --no-tags --no-write-fetch-head origin` を 1 回だけ行う（`--prune` なし・`GIT_TERMINAL_PROMPT=0`）。origin が無い・失敗したときは警告して続行する。既定では何も更新しない。

## 列（TSV は見出し行つき、`--json` は同じキーの配列）

| 列 | 内容 |
|---|---|
| `path` | worktree の絶対パス |
| `location` | `_/worktrees`・`.claude/worktrees`（main ルート直下の直接の子）・`other` |
| `branch` | ブランチ名。detached は `(detached)` |
| `head` | HEAD の sha（省略しない） |
| `sizeKB` | `du -sk` の値（KB） |
| `lastActivity` | worktree の index の更新時刻（UTC ISO）。index が無い・stat が使えないときは HEAD のコミット時刻 |
| `ageDays` | `lastActivity` から現在までの切り捨て日数 |
| `headCommitted` | HEAD のコミット時刻（UTC ISO） |
| `dirty` | 追跡ファイルの変更件数（rename・unmerged を含む。0 は clean） |
| `untracked` | 未追跡ファイルの有無 |
| `ignored` | 無視ファイルの有無（名前は出さない） |
| `locked`・`prunable` | porcelain の有無（理由文は出さない） |
| `meta` | `_/worktrees/<slug>` で、`.meta/<slug>.json` が読めて `path` 一致なら `yes`、有るが読めない・不一致なら `invalid`、無ければ `no` |
| `slug` | `_/worktrees/` 直下のディレクトリ名。それ以外は空 |
| `remote` | `detached`・`no-remote`（origin に同名ブランチが無い）・`pushed`・`ahead:N`。不明は `?` |

- 不明は TSV で `?`、JSON で null。「なし」と区別し、消してよい根拠にしない。ディレクトリが無い（prunable）・status や du の失敗・git の管理領域がその worktree と一致しない場合は該当列を不明にして行を出し、stderr に `警告:` を出す。
- JSON の型: `sizeKB`・`ageDays`・`dirty` は数値、`untracked`・`ignored`・`locked`・`prunable` は真偽値、他は文字列。
- 値の制御文字は空白に置き換える。worktree の無いメタ情報（orphan-meta）は出さない（`worktree.sh list` が出す）。

## 読み取り専用の保証

- worktree 内の git は `--no-optional-locks -c core.fsmonitor=false` で呼ぶ。index を書き戻さず、worktree 側の設定による外部コマンドの実行を避ける。
- status は `--porcelain=v2 -z --untracked-files=all --ignored=traditional --ignore-submodules=none`。追跡の変更・未追跡・無視を別々に数える（未追跡ディレクトリ内の無視ファイルも見つけるため `all`）。トップレベル・共通 git ディレクトリ・管理領域の位置・HEAD が登録内容と一致しない worktree は、status・最終更新・経過日数を不明にする。
- worktree・ブランチ・メタ情報・`info/exclude` を書かない。一時ファイルは `mktemp` の 1 つだけ（終了時に消す）。

## GNU と BSD の吸収

`stat`（`-c %Y` か `-f %m`）と `date`（`-d @N` か `-r N`）は別々に実行時に判定する。どちらも使えなければ、index の更新時刻は HEAD のコミット時刻に戻り（警告）、ISO 列は不明になる（`ageDays` は算術だけなので出る）。`du` は `-sk` だけを使う。

## 限界

- gitlink（submodule）の完全な照合はしない。
- `ageDays` の基準は index の更新時刻で、直近の編集とは限らない。
- マージ済みかの判定・PR の状態・分類は含まない。
