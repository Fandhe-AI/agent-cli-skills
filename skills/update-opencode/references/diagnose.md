# 診断コマンドと結果語彙

update-opencode の SKILL.md から移した詳細。該当する節だけを読む（見出しを grep して offset/limit で読む）。

## debug config の読み方（Step 2）

`opencode debug config --standalone` の出力は、合成後の設定ではなく**設定ソースごとの `{info,path,type}` の配列**である
（グローバル設定・プロジェクトの設定ファイル・ディレクトリが別の要素になり、トップレベルに `.permissions` は無い）。
読み込まれているソースと件数だけを確かめるなら、次のようにする（規則の中身は出さない）。

```bash
opencode debug config --standalone \
  | jq -er '.[] | select((.info | type) == "object") | "\(.path) permissions=\((.info.permissions // []) | length) policies=\((.info.policies // []) | length)"'
```

配列でない出力や jq の失敗は「検証不能」であり、0 件とは読まない。

## Step 3 の診断コマンド

次のコマンドはどれも何も書かない。

```bash
cd "<target>"
ASSETS="<skill-dir>/assets"

# (a) AGENTS.md 管理区間
bash "${ASSETS}/scripts/agents-md-block.sh" \
  --target "<target>/AGENTS.md" --block "${ASSETS}/agents-md-block.md" --check
echo "exit=$?"

# (b) 設定（template の deny 規則が <config> にあるか）
node "${ASSETS}/scripts/opencode-config-merge.mjs" \
  --target "<config>" --template "${ASSETS}/opencode/opencode.jsonc" --scope rules --check
echo "exit=$?"

# (b') worktree.directory（<config> にあるか。別承認の項目なので scope を分ける）
node "${ASSETS}/scripts/opencode-config-merge.mjs" \
  --target "<config>" --template "${ASSETS}/opencode/opencode.jsonc" --scope worktree --check
echo "exit=$?"
# グローバル設定など他ソースの worktree.directory の有無（パスと有無だけ。値・全文は出さない）
opencode debug config --standalone \
  | jq -er '.[] | select((.info | type) == "object") | "\(.path) worktree.directory=\(if .info.worktree.directory != null then "あり" else "なし" end)"'
# `_/` の無視は ignore-underscore.md の「`_/` の無視の診断」で確かめる

# (c) ガードと plugin（assets との一致）
cmp -s "${ASSETS}/hooks/agent-guard.sh" .opencode/hooks/agent-guard.sh \
  && echo "guard: 一致" || echo "guard: 不在または差分あり"
cmp -s "${ASSETS}/opencode/plugins/agent-guard/index.js" .opencode/plugins/agent-guard/index.js \
  && echo "plugin: 一致" || echo "plugin: 不在または差分あり"

# (d) agents（無い / 同一 / 差分あり）
for a in researcher implementer reviewer; do
  f=".opencode/agents/${a}.md"
  if [ ! -e "$f" ]; then echo "agent 不在: ${a}"
  elif cmp -s "${ASSETS}/opencode/agents/${a}.md" "$f"; then echo "agent 一致: ${a}"
  else echo "agent 差分あり: ${a}"; fi
done

# (e) 12 スキルの導入状況
for s in create-commit create-pr create-issue implement-issue implement-issue-tree \
         implement-review implement-review-pr update-docs comment-code manage-worktrees dev-principles decide-before-ask; do
  [ -e ".agents/skills/${s}" ] && echo "導入済み: ${s}" || echo "未導入: ${s}"
done
```

## Step 3 の結果語彙

結果語彙の読み方。

| 診断 | 語彙・終了コード | 意味 |
|------|-----------------|------|
| (a) | `created` / `appended` / `replaced` | 区間を作る・追記・差し替えが必要（`replaced` は区間の中身が現状と違う） |
| (a) | `unchanged` | 最新 |
| (a) | `error-*` | マーカーが片方だけ・2 組以上・フェンス閉じ忘れ・シンボリックリンク等。ファイルは変わっていない。原因を報告して、この項目は対象外にする |
| (b) | `created`（0） | 設定ファイルが無く、scope に対応するキーだけで作る（`$schema` を含み、コメントは除く。既定の `rules` では `worktree` を書かない） |
| (b) | `merged`（0） | 不足する規則を各配列の末尾へ追加する。自分の規則が、自分の規則以外の全要素より後ろにあるときだけ既存とみなす。利用者の規則が自分の規則より後ろにあれば、自分の規則を末尾へ再追加する（最後に一致した規則が勝つため、後ろの allow に負けないようにする） |
| (b) | `unchanged`（0） | 追加すべき規則が無い |
| (b') | `merged`（0）/ `created`（0） | `worktree.directory` を足す（`merged` は最上位の末尾か既存 `worktree` の中へ。`created` は設定ファイルが無い） |
| (b') | `unchanged`（0） | 追加なし。既存の `worktree.directory` は値を問わず保つ（stderr に 1 行出る） |
| (b') | `needs-manual`（3）/ `error-not-object`（1） | コメントあり（Step 5-2）/ `worktree` がオブジェクトでない。後者は書かず報告する |
| (b) | `needs-manual`（3） | コメントまたは末尾カンマがあり、不足規則がある。自動では書かない（Step 5-2 参照） |
| (b) | `error-*`（1）/ `error-usage`（2） | JSON が読めない・配列でない・symlink 等。中止して報告する |

(b) の `--check` は書かない。`needs-manual` のときは、追加すべき規則が JSON で stdout に出る。

## worktree.directory の補足

- Step 3 で `ignore-underscore.md` の「`_/` の無視の診断」を実行し、`propose:` なら Step 4 のギャップ一覧に含める。
- プロジェクトの設定は、グローバル設定の `worktree.directory` より優先される。他ソースに値があれば、承認の前に「プロジェクトの設定で上書きされる」と伝える。
- `_/` が無視されていない（診断が `propose:`）と、worktree が未追跡として見える。`.gitignore` への `_/` の追記を**提案するだけ**にし、勝手には書かない。
- 相対パスの基準は cwd ではなく、プロジェクトの canonical checkout（リポジトリのルート・サブディレクトリ・リンク worktree のどこから作っても `<main>/_/worktrees/<name>` になる）。
