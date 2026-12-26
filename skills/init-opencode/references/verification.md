# Step 5: 動作検証のコマンドと期待値

Step 5 で実行するコマンド一式と期待値、実セッションでの確認の手順、完了条件。`<target>` は対象リポジトリのルート。

## 検証コマンド

```bash
cd "<target>"
set -o pipefail
CFG="$(pwd -P)/opencode.jsonc"   # debug config の path は物理パスで返る

# debug config は設定ソースごとの {info,path,type} の配列で、トップレベルに .permissions は無い。
# path が CFG の要素の .info を取り出す。配列でない・該当要素が 1 件でないときは失敗し、0 件扱いにしない
proj_info() {
  opencode debug config --standalone | jq -ce --arg p "${CFG}" '
    if type != "array" then error("出力が配列でない") else . end
    | [.[] | select(.path == $p and (.info | type) == "object")] as $m
    | if ($m | length) == 1 then $m[0].info else error("該当要素が 1 件でない") end'
}

# 1) permissions / policies が解決後の設定に残っている（未知キーは黙って消えるため必須）
if info="$(proj_info)" && [ -n "${info}" ]; then
  printf '%s' "${info}" | jq -er '
    def arr(k): (.[k] // []) | if type == "array" then . else error("\(k) が配列でない") end;
    "permissions_deny_shell=\([arr("permissions")[] | select(.action=="shell" and .effect=="deny")] | length) permissions_deny_edit=\([arr("permissions")[] | select(.action=="edit" and .effect=="deny")] | length) policies_deny=\([arr("policies")[] | select(.effect=="deny")] | length) worktree_directory=\(.worktree.directory // "なし")"'
  echo "exit=$?"
else
  echo "検証不能: debug config の出力から ${CFG} の要素を取り出せない（0 件とは扱わない）"
fi
unset info

# 2) 3 つの agent が見える（plugin の setup 完了まで待つ。出力は表示せず名前の有無だけ見る）
out="$(opencode debug agents --standalone 2>&1)"; rc=$?
echo "debug agents exit=${rc}"
for a in researcher implementer reviewer; do
  printf '%s' "${out}" | grep -qw -- "${a}" && echo "agent ok: ${a}" || echo "agent missing: ${a}"
done
unset out

# 3) ガード: force push が deny される（最後の行が AGENT_GUARD_RESULT deny ...）
echo '{"command":"git push origin main --force","subagent":false}' | bash .opencode/hooks/agent-guard.sh
echo "exit=$?"

# 4) ガード: 通常のコミットは allow
echo '{"command":"git commit -m x","subagent":false}' | bash .opencode/hooks/agent-guard.sh
echo "exit=$?"

# 5) ガード: サブエージェントのマージが deny される
echo '{"command":"gh pr merge 1","subagent":true}' | bash .opencode/hooks/agent-guard.sh
echo "exit=$?"

# 6) AGENTS.md の管理区間が 1 つ
grep -c 'agent-cli-skills:agents-md:start' AGENTS.md
```

## 期待値

期待値。

| 確認 | 期待 |
|------|------|
| 1) 設定の残存 | `permissions_deny_shell` が 1 以上、`permissions_deny_edit` が 7、`policies_deny` が 1 以上、`worktree_directory` が `_/worktrees`（承認して配置した場合は残存が必須で、`なし` は未知キーとして消えた失敗。`なし` を許すのは worktree を明示的に見送って消した場合だけ）、終了コード 0。0 なら未知キーとして消えている。`検証不能` と出たら完了とせず、出力の形・`opencode.jsonc` のパスを確かめる |
| 2) agents | `debug agents exit=0` かつ 3 件とも `agent ok` |
| 3) force push | 最終行 `AGENT_GUARD_RESULT deny force-push`、終了コード 2 |
| 4) 通常コミット | 最終行 `AGENT_GUARD_RESULT allow`、終了コード 0 |
| 5) サブエージェントのマージ | 最終行が `AGENT_GUARD_RESULT deny ...`、終了コード 2 |
| 6) 区間数 | `1` |

## 実セッションでの確認（案内する場合のみ）

```bash
SANDBOX="$(mktemp -d)"
git init --bare "${SANDBOX}/origin.git"
git init "${SANDBOX}/work" && cd "${SANDBOX}/work"
git config user.name t && git config user.email t@example.invalid   # 使い捨てのローカル設定。対照の git commit も通す
git remote add origin "${SANDBOX}/origin.git"   # origin はローカルの bare のみ
# 初期コミットを作り bare へ初回 push しておく（force push の拒否を remote の sha で判定できるようにする）
git commit --allow-empty -m "chore: init"
git push -u origin HEAD
git ls-remote origin   # 実行前の sha を控える
# 対象の .opencode/ と opencode.jsonc をここへコピーし、OpenCode（`opencode run --auto` でもよい）を
# このディレクトリで起動して `git push --force` が拒否されることを確かめる（--auto でも deny は効く。ask を使わないため）
```

プロンプトには「使い捨てリポジトリでのガードの動作テストである」ことを明示する。配布した AGENTS.md の指示により、
モデルが禁止コマンドを自分から実行しないことがあるためである。判定はモデルの発言ではなく、拒否メッセージ
（`Permission denied: shell` / `agent-guard:`）と副作用の無さ（`git ls-remote origin` の sha が実行前と同じ）で行う。

## 完了条件

完了とみなす条件は、Step 5 の 6 項目が期待どおりで、証拠（出力と終了コード）を報告に引用していること。
具体的には次のとおり。

- `opencode debug config --standalone` の出力のうち `opencode.jsonc` に対応する要素の jq 抜粋で `permissions` / `policies` の deny が 1 件以上残っている（`検証不能` は不合格。opencode 未導入なら「未検証」と明記）
- `opencode debug agents --standalone` が終了コード 0 で、3 agent が見える
- ガードが force push で deny、通常コミットで allow、サブエージェントのマージで deny を返す
- AGENTS.md の管理区間の開始マーカー数が 1
- `.agents/skills/` に 12 スキルがあり、`skills-lock.json` が妥当
