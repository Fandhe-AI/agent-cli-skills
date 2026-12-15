# Step 4.1 退避と 4.4 復旧（詳細）

SKILL.md の Step 4 から参照する。ruleset・リポジトリ設定を変更する前の退避のフェンスと、退避した JSON で元に戻す手順。
全文を読まず、見出しを grep して該当節だけ offset / limit で読んでよい。

## 4.1 退避

- 保存先は `mktemp -d` が返す絶対パスのディレクトリにする。対象リポジトリの作業ツリー内・`.claude/` 配下には
  置かない（誤コミット防止）。`chmod 700` を付け、パスを利用者へ表示して復旧まで保持する旨を伝える。
  複数リポジトリの一括適用ではリポジトリごとに別ディレクトリにする
- リポジトリ名は `owner/repo` 形式を検証してから使う
- 退避は REST のままにする（GraphQL の形から REST の形へ組み直さない）。退避した JSON は 4.2 の `jq -S` 差分・4.3 の PUT body・
  4.4 の復旧 body の入力で、組み直すと `integration_id` などが黙って抜け落ちる。`security_and_analysis`・Actions 権限・
  automated security fixes・private vulnerability reporting は GraphQL で取れない
- 退避対象（取得は 1 件ごとに成否を確認し、存在判定は終了コードではなく HTTP status で行う。`gh api` のエラー本文は stdout に出る）:
  - 全 branch ruleset: 一覧と、各 ruleset の詳細 JSON（`Repository` は `repos/{repo}/rulesets/{id}`、`Organization` は
    読み取りのみ。org 継承 ruleset はリポジトリ側 API で変更しない）。tag ruleset を扱う場合はその一覧と詳細も
  - リポジトリ本体: `GET repos/{repo}` の `allow_squash_merge` / `allow_merge_commit` / `allow_rebase_merge` /
    `delete_branch_on_merge` / `allow_auto_merge` / `squash_merge_commit_title` / `squash_merge_commit_message` /
    `has_wiki` / `has_projects` / `allow_forking` / `security_and_analysis`
  - Actions 権限: `GET repos/{repo}/actions/permissions` と `GET repos/{repo}/actions/permissions/workflow`
  - Dependabot alerts（`vulnerability-alerts`）: HTTP status で有効 / 無効を記録する（204 = 有効 / 404 = 無効）
  - automated security fixes・private vulnerability reporting: 有効でも無効でも 200 と `{"enabled": bool}` を返すため、
    status では判別できない。本文の `enabled` を JSON として退避する
- 取得失敗（403 / 404 以外の異常を含む）は「未取得」と明示し、未取得の項目は変更しない。取得失敗を「現在値なし」に倒して
  新規作成・上書きしない（判定不能を green に倒さない方針と同じ）
- 退避の完了条件は「ruleset 一覧を全ページ取得（`--paginate --slurp` + `jq 'add'`）して単一配列に統合できた」かつ「取得に成功した全 `*.json` が `jq -e .` で JSON として妥当」かつ「ruleset 一覧にある Repository ruleset の全 id の詳細が退避済み」であること。未取得 id が 1 件でもあれば列挙して 4.2 へ進まない（ゲート。その ruleset は変更しない）。取得失敗時は壊れたファイル（空・エラー本文）を残さず、そのファイルは「未取得」として扱う（4.2 の差分・4.4 の復旧の入力に使わない）
- シェル実行は呼び出しごとに状態（シェル変数）が消える。4.1 から 4.4 を複数回の呼び出しに分けるときは、各呼び出しの先頭で `repo` と `backup`（4.1 で表示した絶対パス）を再束縛し、`[ -d "${backup}" ]` を確認してから使う（空の変数のまま実行しない）
- 退避した JSON の件数と sha256 を表示し、保存を確認してから 4.2 へ進む。保存先のパスと内容は PR 本文・コミット・ログへ貼らない（要約のみ）

```bash
repo="Fandhe-AI/<REPO>"
case "${repo}" in */*) ;; *) echo "repo は owner/repo 形式" >&2; exit 1 ;; esac
backup="$(mktemp -d)" && chmod 700 "${backup}" && echo "退避先: ${backup}"
# gh api は HTTP エラー本文を stdout に出すため、直接リダイレクトせず一時ファイルへ書く。
# 成功（終了コード 0）かつ jq -e . で JSON として妥当なときだけ mv し、失敗時は一時ファイルを消して退避ファイルを残さない
fetch_json() {  # fetch_json <出力ファイル名> <gh api の引数...>
  out="${backup}/$1"; shift
  if gh api "$@" > "${out}.tmp" 2>/dev/null && jq -e . "${out}.tmp" > /dev/null 2>&1; then
    mv "${out}.tmp" "${out}"
  else
    rm -f "${out}.tmp"; echo "未取得: ${out##*/}（変更しない）" >&2; return 1
  fi
}
# ruleset 一覧は既定では最初のページしか返らない。--paginate --slurp で全ページを配列の配列として取り、jq 'add' で単一配列へ統合する。
# gh の終了コードは jq と切り離して独立に確認する（パイプだと pipefail 無しでは末尾の jq の終了コードしか見えず、gh が失敗して無出力でも空の一覧が保存される）。
# 1) gh の出力を一時ファイルへ取得し、gh が 0 以外・空出力なら未取得として止める
# 2) 取得した JSON を統合し、配列であることを検証できたときだけ rulesets.json として確定する
# 後段の詳細取得と完了判定は、この統合済みの rulesets.json だけを使う
raw="${backup}/rulesets.raw.tmp"
if gh api --paginate --slurp "repos/${repo}/rulesets" > "${raw}" 2>/dev/null \
   && [ -s "${raw}" ] \
   && jq -e 'add // [] | if type == "array" then . else error("not array") end' "${raw}" > "${backup}/rulesets.json.tmp" 2>/dev/null; then
  mv "${backup}/rulesets.json.tmp" "${backup}/rulesets.json"
  rm -f "${raw}"
else
  rm -f "${raw}" "${backup}/rulesets.json.tmp"; echo "退避失敗: ruleset 一覧（全ページ取得不可）" >&2; exit 1
fi
echo "ruleset 一覧: $(jq 'length' "${backup}/rulesets.json") 件（0 件なら新規作成のみ。既存を変更する前提にしない）"
jq -r '.[] | select(.source_type == "Repository") | .id' "${backup}/rulesets.json" |
while read -r id; do
  fetch_json "ruleset-${id}.json" "repos/${repo}/rulesets/${id}"
done
# ゲート: 一覧にある Repository ruleset の詳細が全件退避されたこと（未取得 id があれば 4.2 へ進まない）
missing=0
for id in $(jq -r '.[] | select(.source_type == "Repository") | .id' "${backup}/rulesets.json"); do
  [ -s "${backup}/ruleset-${id}.json" ] || { echo "未退避の ruleset id: ${id}（変更しない）" >&2; missing=1; }
done
[ "${missing}" -eq 0 ] || { echo "退避未完了: 4.2 へ進まない" >&2; exit 1; }
fetch_json repo.json "repos/${repo}" --jq '{allow_squash_merge, allow_merge_commit, allow_rebase_merge, delete_branch_on_merge, allow_auto_merge, squash_merge_commit_title, squash_merge_commit_message, has_wiki, has_projects, allow_forking, security_and_analysis}'
fetch_json actions-workflow.json "repos/${repo}/actions/permissions/workflow"
fetch_json actions.json "repos/${repo}/actions/permissions"
code="$(gh api -i "repos/${repo}/vulnerability-alerts" 2>/dev/null | awk 'NR==1{print $2}')"
printf '%s\n' "${code:-unknown}" > "${backup}/vulnerability-alerts.status"   # 204 = 有効 / 404 = 無効 / 他 = 判定不能（変更しない）
# この 2 つは status ではなく本文の {"enabled": bool} で判別する
fetch_json automated-security-fixes.json "repos/${repo}/automated-security-fixes"
fetch_json private-vulnerability-reporting.json "repos/${repo}/private-vulnerability-reporting"
# 完了条件: 退避された *.json がすべて JSON として妥当であること
for f in "${backup}"/*.json; do jq -e . "${f}" > /dev/null || echo "不正な退避: ${f##*/}（変更しない）" >&2; done
(cd "${backup}" && ls -1 && shasum -a 256 -- * )
```

## 4.4 復旧

- 既存 ruleset の復旧: 退避した詳細 JSON から PUT 可能なフィールド（`name` / `target` / `enforcement` / `bypass_actors` /
  `conditions` / `rules`）だけを抽出し、`PUT repos/{repo}/rulesets/{id}` へ `--input` で送る。読み取り専用フィールド
  （`id` / `source` / `source_type` / `node_id` / `_links` / `created_at` / `updated_at` / `current_user_can_bypass`）は送らない。
  復旧後は 3 軸スイープで退避時点と同じ値（strict / bypass / `integration_id` / total）に戻ったことを実測する
- 新規作成した ruleset の復旧: 記録した id のみ `DELETE repos/{repo}/rulesets/{id}`（他の ruleset は触らない）
- リポジトリ本体: 退避した値のうち変更した項目だけを `PATCH repos/{repo}` で戻す
- 追加ガード: 退避時の状態へ対応する API で戻す（Dependabot alerts / automated security fixes / private vulnerability
  reporting は `PUT` / `DELETE`、Actions 権限は `PUT actions/permissions/workflow`、secret scanning / push protection は
  `security_and_analysis` の PATCH）
- 退避ディレクトリは復旧不要と確認できるまで削除しない。削除は自分が `mktemp -d` で作ったものだけに限る

```bash
jq '{name, target, enforcement, bypass_actors, conditions, rules}' "${backup}/ruleset-<ID>.json" > "${backup}/ruleset-<ID>.restore.json" \
  && gh api -X PUT "repos/${repo}/rulesets/<ID>" --input "${backup}/ruleset-<ID>.restore.json"
```
