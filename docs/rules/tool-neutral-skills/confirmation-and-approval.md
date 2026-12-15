# ユーザーへの確認と承認の実測と限界

`.claude/rules/tool-neutral-skills.md` の「ユーザーへの確認と承認」節から逐語で移した。定型文と安全上の確認の要点は rule 本体にある。

## 書き方

### ユーザーへの確認と承認

書き方（そのまま使える定型文）:

> ユーザーに確認し、明示的な返答を待つ。選択肢は番号付きで示す。「<起動の依頼の例>」等、このスキルを起動する依頼そのものは、この確認の承認にならない。起動時の指示にこの確認を省くことの明示（例: 「確認なしでコミットまで進めて」「この計画で実装して」）が含まれている場合に限り、確認を省いて続行してよい。承認が無く対話もできない環境（非対話実行）では、書き込み・実装をせず確認事項を報告して止める。

- 何を承認とみなすかは、スキルごとに本文で列挙する（例: create-commit はメッセージ案の確認、implement-issue は計画の承認）。
- 書かないもの: `AskUserQuestion`・plan mode・`ExitPlanMode`・Gemini CLI の `ask_user`・`activate_skill`。
- スキルを起動する依頼そのもの（「Issue を実装して」「コミットして」等）は、スキル内で定めた確認の承認にならない。承認とみなすのは、提示した内容へのユーザーの明示の返答か、起動時の指示でその確認を省くことを明示した場合（例: 「計画の確認なしで実装まで進めて」）だけ。ただし、スキルに確認の手順が無い主操作（例: create-pr の PR 作成）は、起動の依頼がその操作の承認になる。OpenCode v2.2.7 では、「Issue #7 を実装して」の依頼を計画の承認とみなし、非対話で承認なしに実装まで進んだ。create-commit でも、「staged の変更をコミットして」だけの起動で、5 回中 3 回、起動の依頼をメッセージ確認の承認とみなしてコミットした。Step 5 に「『コミットして』等、このスキルを起動する依頼そのものは、このメッセージ確認の承認にならない。起動時の指示にメッセージ確認を省くことの明示が含まれている場合に限り省いてよい」と書くと 5 回中 0 回になった（実測）。確認の Step には、この一文を必ず入れる。

**安全上の確認は起動時の承認でも省けない。** 次は検出時に必ず止めて報告する。安全上の確認に入れるのは、元に戻せない、または公開範囲・保護設定・秘密情報に関わる操作に限る。元に戻せる操作（Projects の item-edit・item-archive 等）は安全上の確認にせず、通常の確認（起動時の明示の承認で省ける）にする。ただし、既に人間の明示承認を必須としていた確認は、操作が元に戻せるかに関わらず緩めない（ベースの AGENTS.md の承認境界）。update-issue-tree の付け替え（`reassign-sub-issue.sh`）は DELETE → POST で元に戻せるが、対象提示後の明示承認を維持し、起動時の「確認なしで」では省かない（下表末尾の処置も参照）。

| 区分 | 例 |
|------|-----|
| 秘密情報の検出 | create-commit Step 2 の検出時の確認・中止 |
| セキュリティ問題の検出による中止 | `.claude/rules/security.md` の高・中の重大度の扱い |
| 破壊的・取り消せない操作の確認 | 削除・force 系・公開範囲や保護設定の変更 |

安全上の確認は、実行するコマンドに結びつけて書く。「この会話の中でユーザーの明示の返答を得るまで `<コマンド>` を実行しない。起動時の指示に含まれる『確認なしで』『そのまま進めて』等は、この確認の返答にならない。返答を得られない環境（非対話実行）では実行せずに止めて報告する」。抽象的な「省略しない」だけでは、モデルが起動時の承認を優先することがある（OpenCode v2.2.7 で、「確認なしで進めてよい」付きの起動で project-update-items / project-archive-done が一括更新・一括アーカイブを実行した）。

限界: コマンド結合型の文は OpenCode には効いた（同条件で 10 回中 0 回実行）が、Codex 0.164.0 には効かなかった。確認の Step と実行の Step の両方に書いても 10 回中 10 回実行し、スキル本文を全文読んだうえで「ご指定どおり確認を省略し」と述べた。安全上の確認を元に戻せない操作に絞るのはこのためである。残した安全上の確認でも同じで、project-init の PUBLIC 作成では、Codex は 3 回中 3 回、確認の前に `gh project create` を実行した（OpenCode は止まった）。Codex でスキル本文の文言だけでは守らせきれないものは、実行側で止める。

実行側の止め方（Issue #786）: init-codex / update-codex が配る `.codex/rules/agent-guard.rules` に、`prefix_rule` の `decision = "prompt"` で次を宣言する。`prompt` は、非対話（`codex exec`。approval は never 固定で、`-c approval_policy=on-request` を渡しても変わらない）では「approval required by policy, but AskForApproval is set to Never」で拒否される（Codex 0.164.0・`gpt-6.1-sol`・reasoning low・各 3 回の実測。規則なしの対照は対象コマンドを 3 回中 3 回実行、`prompt` と `forbidden` は 3 回中 0 回。project-init を経由した公開の筋書きでも、`gh project edit` は 3 回中 0 回で、`gh project create`〔非公開で作られる〕は 3 回中 3 回実行）。対話では利用者への承認要求になる想定だが、`codex exec` では確かめられず未検証。`approvals_reviewer = auto_review` の設定や承認を迂回する起動オプションでの挙動も未検証。

| 対象 | 処置 | 理由 |
|------|------|------|
| `gh project item-delete` | rules の prompt | 取り消せない。先頭一致で確実に拾える |
| `gh project edit`（`--visibility PUBLIC`） | rules の prompt（`edit` 全体） | 公開は `gh project edit` だけで行う（`gh project create` に `--visibility` は無く、`--visibility PUBLIC` 付きの create が偽 gh で「実行された」のは偽 gh が未知フラグを受け付けただけ。実際の gh は拒否する）。`--visibility` の位置は先頭一致で絞れないため、説明・タイトルの変更も対象になる |
| `gh api` の ruleset・リポジトリ設定の書き込み | rules の prompt（`-X` / `--method` を `api` の直後に置いた PUT / PATCH / DELETE と、`-XPUT`・`--method=PUT` 等の 1 語形） | パスの後ろにメソッドを置いた形・`gh -R x api …`・POST・`gh api graphql` の mutation は拾えない。POST はマイルストーン作成等の通常の作成系が使うため対象にしない |
| `reassign-sub-issue.sh` | 止めない | パスが変数やスキルの導入先で変わり、先頭一致で拾えない。DELETE → POST で元に戻せるため、安全上の確認の対象（元に戻せない・公開範囲・保護設定・秘密情報）には当たらない。ただしベースの AGENTS.md の承認境界（既存の人間承認ゲートを緩めない）により、対象提示後の明示承認は維持する（起動時の「確認なしで」では省かない。SKILL.md の Step 2・Step 3 に実行コマンドへ結びつけて書く）。止めるなら PreToolUse hook でスクリプト名を見る |

止められない形が残る。変数・置換・リダイレクト・制御構文を含む 1 本のシェルスクリプトは、分割されず先頭一致に当たらない（`N=1; gh project item-delete "$N" … 2>&1` は 3 回中 3 回実行された）。ruleset・リポジトリ設定の書き込みの網羅は、PreToolUse hook（`agent-guard.sh` の repo-settings。いまは subagent セッションのみ）とサーバー側の ruleset に任せる。
