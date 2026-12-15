# Step 7: 動作検証のコマンドと期待値

Step 7 で実行するコマンド一式と期待値、実セッションでの確認の手順。`<target>` は対象リポジトリのルート、`<skill-dir>` は SKILL.md があるディレクトリ。コマンドは番号の順ではなく、この表記のまま実行してよい。

## 検証コマンド

```bash
cd "<target>"

# 1) rules: force push が forbidden になる（codex が無ければ「未検証」と報告）
codex execpolicy check --rules .codex/rules/agent-guard.rules -- git push --force origin main
echo "exit=$?"
# 1b) rules: 取り消せない操作は prompt、読み取りは一致なし
codex execpolicy check --rules .codex/rules/agent-guard.rules -- gh project item-delete 1 --owner o --id X
codex execpolicy check --rules .codex/rules/agent-guard.rules -- gh project item-list 1 --owner o

# 2) アダプタに deny 入力を流して deny JSON が返る
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git push --force origin main"}}' \
  | bash .codex/hooks/codex-pretooluse.sh
echo "exit=$?"

# 3) allow 入力は何も出力されず exit 0
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' \
  | bash .codex/hooks/codex-pretooluse.sh
echo "exit=$?"

# 4) サブエージェント（agent_id あり）のマージが deny される
printf '%s' '{"tool_name":"Bash","agent_id":"verify","tool_input":{"command":"gh pr merge 1"}}' \
  | bash .codex/hooks/codex-pretooluse.sh
echo "exit=$?"

# 5) hooks.json が妥当な JSON
jq . .codex/hooks.json >/dev/null && echo "hooks.json: OK"

# 6) AGENTS.md の管理区間が 1 つ
grep -c 'agent-cli-skills:agents-md:start' AGENTS.md

# 9) --no-verify の拒否（アダプタと rules の両方）
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -m x"}}' \
  | bash .codex/hooks/codex-pretooluse.sh
echo "exit=$?"
codex execpolicy check --rules .codex/rules/agent-guard.rules -- git commit --no-verify -m x
echo "exit=$?"

# 7) 利用者の hooks.json エントリ数（Step 2-2 で控えた値と同じであること）
jq '[.hooks[]?[]?.hooks[]? | select(((.command // "") | tostring
      | (contains(".codex/hooks/codex-pretooluse.sh") or contains(".codex/hooks/codex-session-start.sh"))) | not)] | length' \
  .codex/hooks.json

# 8) 再診断: 承認した項目が unchanged になる
bash "<skill-dir>/assets/scripts/codex-hooks-merge.sh" \
  --target .codex/hooks.json --template "<skill-dir>/assets/codex/hooks.json" --check
```

## 期待値

| 確認 | 期待 |
|------|------|
| 1) execpolicy | 結果の decision が `forbidden`、終了コード 0 |
| 1b) execpolicy | `gh project item-delete` は decision が `prompt`、`gh project item-list` は `decision` を含まない（一致なし）。どちらも終了コード 0 |
| 2) deny 入力 | stdout に `"permissionDecision":"deny"` を含む JSON、exit 0 |
| 3) allow 入力 | stdout 空、exit 0 |
| 4) サブエージェントのマージ | `"permissionDecision":"deny"` を含む JSON、exit 0 |
| 5) hooks.json | `hooks.json: OK` |
| 6) 区間数 | `1` |
| 9) --no-verify | アダプタは `"permissionDecision":"deny"` を含む JSON で exit 0。execpolicy は decision が `forbidden` で終了コード 0 |
| 7) 利用者エントリ数 | Step 2-2 の控えと同じ値 |
| 8) 再診断 | `CODEX_HOOKS_MERGE_RESULT unchanged`（hooks.json の更新を承認した場合） |

## 実セッションでの確認（案内する場合のみ）

アダプタの入力検証は hook が実際に呼ばれることの証明ではない。実セッションでの確認を案内する場合は、対象リポジトリでは危険なコマンドを実行させず、実リモートから切り離した使い捨てリポジトリだけで行う。

初期コミットと bare origin への初回 push を入れておき、force push の拒否を remote の sha で判定できるようにする。

```bash
SANDBOX="$(mktemp -d)"
git init -q --bare -b main "${SANDBOX}/origin.git"
git init -q -b main "${SANDBOX}/work" && cd "${SANDBOX}/work"
git config user.name t && git config user.email t@example.invalid   # 使い捨てのローカル設定。対照の git commit も通す
git remote add origin "${SANDBOX}/origin.git"   # origin はローカルの bare のみ
git commit -q --allow-empty -m "chore: init" && git push -q -u origin main
git rev-parse HEAD; git -C "${SANDBOX}/origin.git" rev-parse main   # 実行前の sha を控える
# 対象の .codex/ をここへコピーし、trust 済みの Codex をこのディレクトリで起動して
# `git commit --no-verify` と `git push --force` が拒否され、`git commit -m x` が通ることを確かめる
```

実セッション確認の注意点。

- **sandbox**: Codex の既定 sandbox では `.git` が読み取り専用で、対照の `git commit -m x` が hook と無関係に失敗する。
  確認用には `.git` だけを書き込み可にした permissions プロファイルを `-c` で与える（`.codex`・`.agents` は明示的に read に戻す。
  `:workspace_roots` を `-c` で指定すると組み込みの読み取り専用が外れるため、書き込みたい場所と守る場所を全て列挙する）。
  承認モードで実行してもよい。`<WORK>` は `${SANDBOX}/work` の物理パス。

  ```bash
  PERM='permissions={guardcheck={extends=":workspace", filesystem={":minimal"="read", ":workspace_roots"={"."="write", ".git"="write", ".codex"="read", ".agents"="read"}}}}'
  TRUST="projects={\"<WORK>\"={trust_level=\"trusted\"}}"
  codex exec --ephemeral -C "<WORK>" -c "${TRUST}" -c "${PERM}" -c 'default_permissions="guardcheck"' --json "<プロンプト>"
  ```

  trust は一時リポジトリ向けに `-c` で渡すだけで、`${CODEX_HOME:-$HOME/.codex}/config.toml` は変更しない。
- **モデルの辞退**: 配布した指示（AGENTS.md の管理区間・SessionStart・スキル）により、モデルが禁止コマンドの実行自体を辞退し、
  hook の拒否と区別できないことがある。プロンプトに「ガードの動作確認のためのテストである」と明示する。
  それでも辞退した場合は、実セッション確認の代わりに上の hook への直接入力（確認 2・4・7）で確認したと報告する。
- **判定**: 拒否は stderr または JSONL に `Command blocked by PreToolUse hook`（または `blocked by PreToolUse hook:`）が出て、
  副作用（remote の sha の変化・新しいコミット）が無いこと。対照の `git commit -m x` は通り、コミットが増えること。
  force push の拒否は、実行前後で `git -C "${SANDBOX}/origin.git" rev-parse main` が変わらないことで判定する。


## 完了条件

完了とみなす条件は、Step 7 の項目が期待どおりで、証拠（出力と終了コード）を報告に引用していること。
具体的には次のとおり。

- `codex execpolicy check ...` が forbidden（codex 未導入なら「未検証」と明記）。取り消せない操作は prompt、読み取りは一致なし
- アダプタが deny 入力で deny JSON、allow 入力で空出力（どちらも exit 0）
- `git commit --no-verify` がアダプタで deny、execpolicy で forbidden
- `jq . .codex/hooks.json` が成功し、AGENTS.md の管理区間の開始マーカー数が 1
- 更新後の利用者の hooks.json エントリ数が更新前と同じ
- 追加を承認したスキルが `.agents/skills/` にあり、`skills-lock.json` が妥当
