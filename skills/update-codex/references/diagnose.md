# Step 2 の診断コマンド（hooks・rules・agents・スキル）

update-codex の SKILL.md から移した詳細。Step 2 冒頭の `cd "<target>"` と `ASSETS` を使う。読むだけで何も書かない。

#### 2-3. hooks スクリプトと rules

```bash
for f in agent-guard.sh codex-pretooluse.sh codex-session-start.sh; do
  if [ -f ".codex/hooks/${f}" ]; then
    cmp -s "${ASSETS}/hooks/${f}" ".codex/hooks/${f}" && echo "同一: ${f}" || echo "差分あり: ${f}"
  else
    echo "なし: ${f}"
  fi
done
if [ -f .codex/rules/agent-guard.rules ]; then
  cmp -s "${ASSETS}/codex/rules/agent-guard.rules" .codex/rules/agent-guard.rules \
    && echo "同一: agent-guard.rules" || echo "差分あり: agent-guard.rules"
else
  echo "なし: agent-guard.rules"
fi
```

「差分あり」のファイルは、`diff -u .codex/hooks/<f> "${ASSETS}/hooks/<f>"` の結果を示す。
利用者が手で変更している可能性があるため、差し替えは差分を提示して承認を取る（Step 3 で個別に確認する）。
「なし」のファイルは追加候補。

#### 2-4. agents

```bash
for a in researcher implementer reviewer; do
  if [ -f ".codex/agents/${a}.toml" ]; then
    cmp -s "${ASSETS}/codex/agents/${a}.toml" ".codex/agents/${a}.toml" \
      && echo "同一: ${a}.toml" || echo "差分あり: ${a}.toml"
  else
    echo "なし: ${a}.toml"
  fi
done
ls .codex/agents 2>/dev/null
```

- 無い標準 agent（`researcher.toml`・`implementer.toml`・`reviewer.toml`）だけを追加候補にする
- 既存の同名ファイルは**差分を示すだけで上書きしない**。利用者が望んだ場合に限り、利用者自身が反映する
- 上記 3 つ以外の agent ファイルは利用者のものとして触れない

#### 2-5. ワークフロースキル 12 件

```bash
for s in create-commit create-pr create-issue implement-issue implement-issue-tree \
         implement-review implement-review-pr update-docs comment-code manage-worktrees dev-principles decide-before-ask; do
  [ -e ".agents/skills/${s}" ] && echo "導入済み: ${s}" || echo "未導入: ${s}"
done
cat skills-lock.json 2>/dev/null | head -20 || true
```

未導入のものだけを追加候補にする。導入済みのスキルは入れ直さない。
