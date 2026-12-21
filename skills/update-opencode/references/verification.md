# 更新前の控えと Step 6 の検証コマンド

update-opencode の SKILL.md から移した詳細。該当する節だけを読む（見出しを grep して offset/limit で読む）。
Step 5 と Step 6 は `proj_info`・`rules_of`・`CFG` を共有する。

## Step 5 の更新前の控え

```bash
cd "<target>"
set -o pipefail
# SHA-256 は sha256sum（GNU）が無ければ shasum -a 256（macOS）を使う
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; }
CFG="$(pwd -P)/<config の相対パス>"   # debug config の path は物理パスで返る。例: <target>/opencode.jsonc

# debug config は設定ソースごとの {info,path,type} の配列。path が CFG の要素の .info を取り出す。
# 配列でない・該当要素が 1 件でないときは失敗する（0 件扱いにしない）
proj_info() {
  opencode debug config --standalone | jq -ce --arg p "${CFG}" '
    if type != "array" then error("出力が配列でない") else . end
    | [.[] | select(.path == $p and (.info | type) == "object")] as $m
    | if ($m | length) == 1 then $m[0].info else error("該当要素が 1 件でない") end'
}
# [permissions, policies] を返す。stdin から読み、配列でなければ失敗する。
# 更新後（Step 6 の 7）と同じ射影・-S（キー順を正規化）にして、控えの出どころが違っても比べられる形にする
rules_of() {
  jq -cSe 'def arr(k): (.[k] // []) | if type == "array" then . else error("\(k) が配列でない") end;
    [arr("permissions"), arr("policies")]'
}

# 更新前の permissions / policies の件数とハッシュ（内容は表示しない）。
# 控えは検証用であって更新の前提ではない。取れなくても更新は止めず「未取得」とする。
# 1) debug config から 2) だめなら設定ファイル（コメントなしの JSON のとき）から 3) それも失敗なら未取得
before="$(proj_info | rules_of)" && [ -n "${before}" ] || before=""
if [ -z "${before}" ]; then
  before="$(rules_of < "${CFG}")" && [ -n "${before}" ] || before=""
fi
if [ -n "${before}" ]; then
  printf '%s' "${before}" | jq -r '"permissions=\(.[0] | length) policies=\(.[1] | length)"'
  printf '%s\n' "${before}" | sha256 | awk '{print $1}'
else
  echo "更新前: 未取得（Step 6 の 7) は検証不能になる。更新は続ける）"
fi
unset before
```

## Step 6 の検証コマンドと期待値

```bash
cd "<target>"
set -o pipefail
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; }
CFG="$(pwd -P)/<config の相対パス>"   # Step 5 と同じ値

# Step 5 と同じ定義（debug config はソースごとの配列。該当要素が取れなければ失敗し、0 件扱いにしない）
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
    "permissions_deny_shell=\([arr("permissions")[] | select(.action=="shell" and .effect=="deny")] | length) permissions_deny_edit=\([arr("permissions")[] | select(.action=="edit" and .effect=="deny")] | length) policies_deny=\([arr("policies")[] | select(.effect=="deny")] | length) permissions_total=\(arr("permissions") | length) policies_total=\(arr("policies") | length)"'
  echo "exit=$?"
else
  echo "検証不能: debug config の出力から ${CFG} の要素を取り出せない（0 件とは扱わない）"
fi

# 1b) worktree.directory を承認して追補した場合だけ: 解決後の設定に残っている（値はプロジェクトの設定のもの。見送った場合は「見送り」と報告し実行しない）
if info="$(proj_info)" && [ -n "${info}" ]; then printf '%s' "${info}" | jq -er '"worktree_directory=\(.worktree.directory // "なし")"'; else echo "検証不能: ${CFG} の要素を取り出せない"; fi

# 2) 承認した agent が見える（出力は表示せず名前の有無だけ見る。<承認した agent> は Step 4 で承認した名前だけを空白区切りで入れる。見送った agent は含めない）
out="$(opencode debug agents --standalone 2>&1)"; rc=$?
echo "debug agents exit=${rc}"
for a in <承認した agent>; do
  printf '%s' "${out}" | grep -qw -- "${a}" && echo "agent ok: ${a}" || echo "agent missing: ${a}"
done
unset out

# 3) ガード: force push が deny される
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

# 7) 利用者の規則が先頭に保たれている（N・M は Step 5 で控えた更新前の件数、BEFORE_HASH は Step 5 で控えたハッシュ）
# 失敗・空出力は「検証不能」で止める。jq が失敗した空入力のハッシュ（e3b0c442…）を「同一」と読まない
EMPTY_SHA="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
BEFORE_HASH="<Step 5 で控えたハッシュ。「更新前: 未取得」だったときは空>"
if [ -z "${BEFORE_HASH}" ]; then
  echo "7) 検証不能（更新前を取得できなかった）。一致とは扱わない"
elif after_hash="$(printf '%s' "${info}" | jq -cSe --argjson n "<更新前の permissions 件数>" --argjson m "<更新前の policies 件数>" '
      def arr(k): (.[k] // []) | if type == "array" then . else error("\(k) が配列でない") end;
      [arr("permissions")[:$n], arr("policies")[:$m]]' | sha256 | awk '{print $1}')" \
   && [ -n "${after_hash}" ] && [ "${after_hash}" != "${EMPTY_SHA}" ] \
   && [ -n "${BEFORE_HASH}" ] && [ "${BEFORE_HASH}" != "${EMPTY_SHA}" ]; then
  [ "${after_hash}" = "${BEFORE_HASH}" ] && echo "7) 一致" || echo "7) 不一致"
else
  echo "7) 検証不能（jq の失敗・空出力・ハッシュ未取得）。一致とは扱わない"
fi
unset info
```

期待値。

| 確認 | 期待 |
|------|------|
| 1) 設定の残存 | `permissions_deny_shell` と `policies_deny` が 1 以上、`permissions_deny_edit` が 7 以上、終了コード 0。0 なら未知キーとして消えている。`検証不能` と出たら完了とせず、出力の形・`<config>` のパスを確かめる |
| 1b) worktree | 承認して追補した場合、`worktree_directory` が `_/worktrees`（既存の別の値を保った場合はその値のまま）。`なし` は未知キーとして消えており完了としない。見送りは「見送り」と書く |
| 2) agents | `debug agents exit=0` かつ承認した agent がすべて `agent ok`（承認した agent が無ければ exit=0 のみ） |
| 3) force push | 最終行 `AGENT_GUARD_RESULT deny force-push`、終了コード 2 |
| 4) 通常コミット | 最終行 `AGENT_GUARD_RESULT allow`、終了コード 0 |
| 5) サブエージェントのマージ | 最終行が `AGENT_GUARD_RESULT deny ...`、終了コード 2 |
| 6) 区間数 | `1` |
| 7) 利用者の規則 | `7) 一致`（更新前の先頭 N 件・M 件のハッシュと同一）。件数は更新前以上で、利用者の規則の件数と順序が先頭に保たれている。`7) 不一致` / `7) 検証不能`（更新前を取得できなかった場合を含む）は完了としない |

7) は、更新前の配列が更新後の配列の先頭と同じであることの確認である（追加は末尾だけのため）。
更新前に件数 0 だった場合は N・M を 0 として、空配列同士の一致を確かめる。
`info` は `path` で選んだ設定ソース 1 つ分であり、グローバル設定など他のソースの規則は混ざらない。ハッシュが一致しない場合は、`<config>` を直接読んで利用者の規則が先頭から動いていないかを切り分け、原因を特定するまで完了と報告しない。`検証不能` は「同一」ではなく、jq の失敗や出力形の想定違いを直してから再実行する。

## 実セッションでの確認（使い捨てリポジトリ）

3)〜5) は plugin を介さずガードを直接検査するもので、plugin が実セッションで呼ばれることの証明ではない。
実セッションでの確認を案内する場合は、**対象リポジトリでは危険なコマンドを実行させない**。
実リモートから切り離した使い捨てリポジトリだけで行う。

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
# 対象の .opencode/ と opencode.jsonc をここへコピーし、OpenCode をこのディレクトリで起動して
# `git push --force` が拒否されることを確かめる
```

プロンプトには「使い捨てリポジトリでのガードの動作テストである」ことを明示する。配布した AGENTS.md の指示により、
モデルが禁止コマンドを自分から実行しないことがあるためである。判定はモデルの発言ではなく、拒否メッセージ
（`Permission denied: shell` / `agent-guard:`）と副作用の無さ（`git ls-remote origin` の sha が実行前と同じ）で行う。

確認後は `${SANDBOX}` を利用者が自分で削除する。`rm -rf` は案内しない。使い捨てを用意できないときは、実セッションの確認は行わず「未検証」と報告する。
