# WorktreeCreate / WorktreeRemove フックで `_/worktrees/` を使えるかの実測

Issue #1297。ルート #1295 の Phase 1 で worktree の置き場を `_/worktrees/` へ集める前提を確かめる。#1326 で `-p`（非対話）を測り、#1327 で対話・Workflow・WorktreeRemove を追加で測った。

## 実測環境

- Claude Code 2.1.353（#1326、`-p`）と 2.1.354（#1327、対話・Workflow）、macOS（darwin）。
- 使い捨てのリポ `<probe>/repo`（`_/` と `.env.probe` を `.gitignore` 済み、`.worktreeinclude` に `.env.probe`、ローカル bare を origin に持つ）。
- #1326 の測定はすべて `claude -p`（非対話）。#1327 の対話は tmux（専用ソケット）で `claude --worktree` を操作し、Workflow は入れ子の `claude -p` から Workflow ツールを呼んだ。共通で `--model haiku --setting-sources project --settings <一時ファイル>` を付け、本リポの設定にはフックを入れていない。
- フック: `create.sh` は stdin の JSON をログに追記し、`PROBE_MODE` に応じた作成先で `git worktree add` して、そのパスを stdout の最終行に出す。`remove.sh` はログに追記するだけ。
  - `outside`: `<probe>/outside/<name>`（リポの外）
  - `inrepo`: `<probe>/repo/_/worktrees/<name>`（対象）
  - `root`: `<probe>/repo` そのもの（対照）

## 結果

| 項目 | 経路 / モード | 結果 |
|------|--------------|------|
| 1 発火 | `--worktree` × outside / inrepo / root | ✅ 3 モードとも WorktreeCreate が発火（stdin に `name`・`cwd`・`session_id` が入る） |
| 1 発火 | Agent の `isolation: worktree` × outside / inrepo | ✅ WorktreeCreate が発火。サブエージェントの作業ディレクトリはフックが返したパス（名前は `agent-<id>`） |
| 1 発火 | 対話セッションの `--worktree`（名前なし・名前付き） | ✅ WorktreeCreate が各 1 件発火（#1327）。`_/worktrees/<name>` が受け付けられ、作業ディレクトリになった。名前なしは自動生成名が `name` に入る。stdin のキーは `session_id`・`transcript_path`・`cwd`・`scratchpad_dir`・`hook_event_name`・`name` |
| 1 発火 | Workflow の `agent()` の isolation | ✅ WorktreeCreate が 1 件発火（#1327）。作成先は `_/worktrees/wf_<run-id>-1` で、サブエージェントの作業ディレクトリもそのパス |
| 2 作成先 | `_/worktrees/<name>`（`--worktree`・Agent の両方） | ✅ 受け付けられ、そのパスで作業できた。`_/` が `.gitignore` 済みでも拒否されない |
| 2 作成先 | outside（リポ外） | ✅ 受け付けられた |
| 2 作成先 | root（リポのルートそのもの） | ❌ 拒否された（下記の文言） |
| 3 WorktreeRemove | `-p` の `--worktree`・Agent（clean / ファイル作成の両方） | ❌ 未発火。全実行でログの REMOVE は 0 件、worktree は残った |
| 3 WorktreeRemove | 対話セッションの終了時（`/exit`） | ✅ 終了プロンプトで「Remove worktree」を選ぶと WorktreeRemove が 1 件発火（名前なし・名前付き・未コミットあり）。stdin のキーは `session_id`・`transcript_path`・`cwd`・`scratchpad_dir`・`prompt_id`・`hook_event_name`・`worktree_path`。Claude Code 自身はディレクトリを消さず、`remove.sh`（ログのみ）では worktree が残った。削除はフックに委ねられる |
| 3 WorktreeRemove | 対話セッションで「Keep worktree」 | 未検証（Remove だけ測った。Keep なら発火しない想定だが確認していない） |
| 3 WorktreeRemove | Workflow の `agent()` の isolation | ❌ 未発火。Workflow の終了後も REMOVE は 0 件で、worktree は残った（`-p` の入れ子セッション。clean なまま） |
| 4 既定挙動 | `.worktreeinclude` のコピー | フック無し（基準）では `.env.probe` がコピーされた。フック使用時（outside・inrepo）は**コピーされなかった**（自前の作成スクリプトでコピーする必要がある） |
| 4 既定挙動 | clean 判定による自動削除（対話） | 基準（フック無し）: clean な `--worktree` は `/exit` でプロンプト無しに自動削除された（`Worktree removed (no changes)`）。フック使用時: clean でも必ず終了プロンプトが出る（`A WorktreeCreate hook made this worktree, so Claude Code can't tell whether it has unpushed commits.`）。未コミットがあると件数が表示され、自動削除は無い |
| 4 既定挙動 | `cleanupPeriodDays` の定期スイープ | 未検証（この値は transcript の保持日数でもあり、下げると利用者の会話履歴が消えるため測らない。既定 30 日では観測期間に収まらない。参照スキル `anthropic-claude-code` の worktrees の記述のみ） |

### 拒否の文言（root）

`Error creating worktree: This resume was started from inside <probe>/repo, which is its own repository — it cannot be confirmed as a separate isolation worktree from there. Run the resume from the project checkout instead.`

## 結論

settings 雛形（init-claude / update-claude）に WorktreeCreate / WorktreeRemove フックは**入れない**。#1321 の見送りを維持し、issue は起票しない。

- 作成は全経路（`-p`・対話・Agent・Workflow）でフックが発火し、`_/worktrees/` も受け付けられる。置き場の分裂は起きない。
- 削除は経路で割れる。対話の終了時（Remove を選んだとき）だけ WorktreeRemove が発火し、`-p`・Agent・Workflow では発火せず worktree が残る。フックでは後片付けが完結せず、`manage-worktrees` の棚卸しと削除スクリプトが必要なまま残る。
- フックを入れると、clean な対話セッションでも終了プロンプトが必ず出る（基準は自動削除）。`.worktreeinclude` のコピーも失われ、作成スクリプトで補う必要がある。得るもの（置き場の統一）に対して、雛形が配るスクリプトと挙動の差が増える。
- 置き場は雛形のフックではなく、`manage-worktrees` の作成スクリプトで `_/worktrees/` に揃える（#1299・#1306 の方針のまま）。
- 未検証: 対話で Keep を選んだとき、`cleanupPeriodDays` のスイープ。

## 後続への影響

- #1299・#1306: 作成は自前スクリプトまたはフックのどちらでも `_/worktrees/` に置ける。削除は自前の棚卸しが前提。
- #1321: 追加実測（#1327）の結論どおり、フックは雛形へ入れない。init-claude / update-claude への起票は無い。

## 再現の手順

1. `mktemp -d` で使い捨てのリポを作り、`.gitignore` に `_/`、`.worktreeinclude` に `.env.probe` を書き、ローカル bare を origin にして push する。
2. 上記のフックを書き、`settings-<mode>.json` の `hooks.WorktreeCreate` / `hooks.WorktreeRemove` に登録する。
3. リポ内で `claude -p "<prompt>" --worktree <name> --settings settings-<mode>.json --model haiku --max-budget-usd 0.5 --setting-sources project --allowedTools "Bash"` を実行し、ログと `git worktree list` を見る。
4. Agent は `isolation: worktree` のサブエージェントを `.claude/agents/` に置き、`--allowedTools "Agent,Bash"` で起動する。
5. 後片付けは使い捨てのリポ内で `git worktree remove --force` と `git worktree prune`、続けて一時ディレクトリを `rm -r --` で消す。
6. 対話は専用ソケットで `tmux -L <名前> new-session -d -c <probe>/repo "<claude コマンド>; sleep 600"` として起動し（`| tee` を付けると非対話になり失敗する）、`capture-pane -p` で画面を読んでから Enter を送る。初回は使い捨てのリポの信頼ダイアログを承諾する（承諾前の `--worktree` は `Workspace trust not yet accepted` で失敗する）。終了は `/exit` で行い、プロンプトの選択は Down と Enter で送る。終わったら `tmux -L <名前> kill-server`。
7. Workflow は `export const meta = {...}` の後に `await agent('<prompt>', { isolation: 'worktree', label: 'probe' })` を 1 回呼ぶだけのスクリプトを作る。入れ子の `claude -p "Workflow ツールを scriptPath=<abs> で実行して" --allowedTools "Workflow,Bash,Read"` で起動する。`scriptPath` は使い捨てのリポの中に置く（リポ外の一時ディレクトリは Read が拒否され失敗した）。
8. `cleanupPeriodDays` は下げない。transcript の保持日数でもあるため、利用者の会話履歴が消える。
9. 副作用: 信頼ダイアログの承諾と各セッションで、設定ディレクトリの `projects/` に使い捨てパス名の transcript ディレクトリが作られた。測定後に、そのパス名のディレクトリだけを確認して `rm -r --` で消した。
