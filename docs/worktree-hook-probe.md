# WorktreeCreate / WorktreeRemove フックで `_/worktrees/` を使えるかの実測

Issue #1297。ルート #1295 の Phase 1 で worktree の置き場を `_/worktrees/` へ集める前提を確かめる。

## 実測環境

- Claude Code 2.1.353、macOS（darwin）。
- 使い捨てのリポ `<probe>/repo`（`_/` と `.env.probe` を `.gitignore` 済み、`.worktreeinclude` に `.env.probe`、ローカル bare を origin に持つ）。
- すべて `claude -p`（非対話）で測った。`--model haiku --setting-sources project --settings <一時ファイル>` を付け、本リポの設定にはフックを入れていない。
- フック: `create.sh` は stdin の JSON をログに追記し、`PROBE_MODE` に応じた作成先で `git worktree add` して、そのパスを stdout の最終行に出す。`remove.sh` はログに追記するだけ。
  - `outside`: `<probe>/outside/<name>`（リポの外）
  - `inrepo`: `<probe>/repo/_/worktrees/<name>`（対象）
  - `root`: `<probe>/repo` そのもの（対照）

## 結果

| 項目 | 経路 / モード | 結果 |
|------|--------------|------|
| 1 発火 | `--worktree` × outside / inrepo / root | ✅ 3 モードとも WorktreeCreate が発火（stdin に `name`・`cwd`・`session_id` が入る） |
| 1 発火 | Agent の `isolation: worktree` × outside / inrepo | ✅ WorktreeCreate が発火。サブエージェントの作業ディレクトリはフックが返したパス（名前は `agent-<id>`） |
| 1 発火 | 対話セッションの `--worktree` | 未検証（`-p` のみ測定。tmux で `claude --worktree` を起動して同じログを見る必要がある） |
| 1 発火 | Workflow の `agent()` の isolation | 未検証（入れ子の headless セッションから Workflow を起動していない。Workflow 実行環境でフックログを見る必要がある） |
| 2 作成先 | `_/worktrees/<name>`（`--worktree`・Agent の両方） | ✅ 受け付けられ、そのパスで作業できた。`_/` が `.gitignore` 済みでも拒否されない |
| 2 作成先 | outside（リポ外） | ✅ 受け付けられた |
| 2 作成先 | root（リポのルートそのもの） | ❌ 拒否された（下記の文言） |
| 3 WorktreeRemove | `-p` の `--worktree`・Agent（clean / ファイル作成の両方） | ❌ 未発火。全実行でログの REMOVE は 0 件、worktree は残った |
| 3 WorktreeRemove | 対話セッションの終了時・Workflow | 未検証（`-p` では終了時の後片付けが走らないため、対話で測る必要がある） |
| 4 既定挙動 | `.worktreeinclude` のコピー | フック無し（基準）では `.env.probe` がコピーされた。フック使用時（outside・inrepo）は**コピーされなかった**（自前の作成スクリプトでコピーする必要がある） |
| 4 既定挙動 | clean 判定による自動削除 | フック使用時は `-p` で clean な Agent の worktree も残った。基準（フック無し）の `-p --worktree` も残った（ロック付き）ため、`-p` ではどちらも自動削除を観測できず、差は未検証 |
| 4 既定挙動 | `cleanupPeriodDays` の定期スイープ | 未検証（期間が長く観測できない。参照スキル `anthropic-claude-code` の worktrees の記述のみ） |

### 拒否の文言（root）

`Error creating worktree: This resume was started from inside <probe>/repo, which is its own repository — it cannot be confirmed as a separate isolation worktree from there. Run the resume from the project checkout instead.`

## 結論

判定表のうち「2 が受け付けられ、1 は主要経路で発火するが、3 が発火しない（`-p` で測定）」に当たる。

- フックは作成先の差し替えにだけ使える。`_/worktrees/` は受け付けられる。
- 後片付けは WorktreeRemove に頼らず、#1299 の削除スクリプトと #1305 の手順に任せる。
- フック使用時は `.worktreeinclude` のコピーが失われるため、作成スクリプト側で補う前提にする。
- 対話・Workflow・WorktreeRemove の対話時の挙動は未検証。これらに依存する作業の前に、下記の手順で追加確認する。

## 後続への影響

- #1299・#1306: 作成は自前スクリプトまたはフックのどちらでも `_/worktrees/` に置ける。削除は自前の棚卸しが前提。
- #1321: フックを settings 雛形へ入れる前に、対話と Workflow の発火、WorktreeRemove を追加で測る。

## 再現の手順

1. `mktemp -d` で使い捨てのリポを作り、`.gitignore` に `_/`、`.worktreeinclude` に `.env.probe` を書き、ローカル bare を origin にして push する。
2. 上記のフックを書き、`settings-<mode>.json` の `hooks.WorktreeCreate` / `hooks.WorktreeRemove` に登録する。
3. リポ内で `claude -p "<prompt>" --worktree <name> --settings settings-<mode>.json --model haiku --max-budget-usd 0.5 --setting-sources project --allowedTools "Bash"` を実行し、ログと `git worktree list` を見る。
4. Agent は `isolation: worktree` のサブエージェントを `.claude/agents/` に置き、`--allowedTools "Agent,Bash"` で起動する。
5. 後片付けは使い捨てのリポ内で `git worktree remove --force` と `git worktree prune`、続けて一時ディレクトリを `rm -r --` で消す。
