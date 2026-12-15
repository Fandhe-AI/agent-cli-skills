# 検証（コマンドと出力の読み方）

SKILL.md の「検証」から参照する。各 Step の完了確認のフェンスと、`guards-scan.sh scan` の出力の読み方・REST への戻りのコマンド。
全文を読まず、見出しを grep して該当節だけ offset / limit で読んでよい。フェンス内の `SKILL_DIR` の受け取り方（取得元・埋め込み前の確認）は SKILL.md の Step 0 の前置きに従う。

## 各 Step の確認

各 Step の完了は以下で確認する:

```bash
SKILL_NAME='setup-repo-guards'
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
case "${SKILL_DIR}" in
  /*) ;;
  *) echo "エラー: SKILL_DIR が絶対パスでない。SKILL.md の場所を確かめられないため停止する" >&2; exit 1 ;;
esac
case "${SKILL_DIR}" in
  *'<'*|*'>'*|*$'\n'*|*/../*|*/..|*/./*|*/.)
    echo "エラー: SKILL_DIR に未置換・改行・.. / . の成分がある。停止する" >&2; exit 1 ;;
esac
SKILL_DIR="${SKILL_DIR%/}"
if [[ "${SKILL_DIR##*/}" != "${SKILL_NAME}" ]]; then
  echo "エラー: SKILL_DIR のディレクトリ名が ${SKILL_NAME} と一致しない。停止する" >&2; exit 1
fi
if [[ ! -f "${SKILL_DIR}/SKILL.md" ]]; then
  echo "エラー: ${SKILL_DIR}/SKILL.md が無い。停止する" >&2; exit 1
fi
SCRIPT="${SKILL_DIR}/scripts/verify-ai-review-wrapper.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
repo="Fandhe-AI/<REPO>"   # Step 0 の検証を通過した値のみ
# Step 1: wrapper の存在と @latest 参照（@main・旧 codex-review.yml が残っていないこと）
grep -n "uses: Fandhe-AI/actions" .github/workflows/ai-review.yml
# Step 1: 配置済み wrapper が構造検査（uses 1 件・特権トリガー無し・権限最小）に合格すること
bash "${SCRIPT}" .github/workflows/ai-review.yml
test ! -e .github/workflows/codex-review.yml && echo "旧 wrapper なし"
# Step 1: 直近 run でジョブ単位に review が実行されたこと（skipped は「workflow 成功」に見える）
# head_branch は検証対象の PR（導入 PR 等）の head ブランチ名
run_id=$(gh run list --repo "${repo}" --workflow "AI PR review" --event pull_request --branch "${head_branch}" --limit 1 --json databaseId --jq '.[0].databaseId')
gh run view "${run_id}" --repo "${repo}" --json jobs --jq '.jobs[] | {name, status, conclusion}'
# Step 2: AGENTS.md の存在と P0/P1/P2 定義
grep -n "P0\|P1\|P2" AGENTS.md | head
# Step 3: 直近 PR の check runs で集約ジョブが報告されること
gh pr checks "$(gh pr list --repo "${repo}" --state merged --limit 1 --json number --jq '.[0].number')" --repo "${repo}"
# Step 4: 退避ファイルの存在と件数（4.1）
ls -1 "${backup}" | wc -l
# Step 4: 適用後の ruleset が承認済みの差分と一致すること（4.2 の新 body と現在値を jq -S で比較し、差分が空であること）
# Step 4: 適用後の ruleset が承認済みの差分と一致することは、変更した ruleset を REST で読み直して確かめる（上の行）
```

## ruleset・classic BP のスイープ

Step 4 の ruleset 一覧・マージ設定・3 軸スイープ・classic BP の有無は、GraphQL の読み取りでまとめて取る
（`references/graphql-reads.md`。判定結果は `.claude/rules/ruleset-policy.md` の手順 A・B と同じ）。
コマンド全文・判定表が実行環境の `.claude/rules/ruleset-policy.md`「一括更新後の検証」節にあればそちらも参照する。
無ければ下記の判定表をそのまま用いる。

```bash
SKILL_NAME='setup-repo-guards'
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
case "${SKILL_DIR}" in
  /*) ;;
  *) echo "エラー: SKILL_DIR が絶対パスでない。SKILL.md の場所を確かめられないため停止する" >&2; exit 1 ;;
esac
case "${SKILL_DIR}" in
  *'<'*|*'>'*|*$'\n'*|*/../*|*/..|*/./*|*/.)
    echo "エラー: SKILL_DIR に未置換・改行・.. / . の成分がある。停止する" >&2; exit 1 ;;
esac
SKILL_DIR="${SKILL_DIR%/}"
if [[ "${SKILL_DIR##*/}" != "${SKILL_NAME}" ]]; then
  echo "エラー: SKILL_DIR のディレクトリ名が ${SKILL_NAME} と一致しない。停止する" >&2; exit 1
fi
if [[ ! -f "${SKILL_DIR}/SKILL.md" ]]; then
  echo "エラー: ${SKILL_DIR}/SKILL.md が無い。停止する" >&2; exit 1
fi
SCRIPT="${SKILL_DIR}/scripts/guards-scan.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
# stdin は検証を通った owner/repo（全件）。出力はリポごとの NDJSON
bash "${SCRIPT}" scan <<'REPOS_EOF_7f3a9c'
Fandhe-AI/my-repo
REPOS_EOF_7f3a9c
```

出力の読み方（1 リポジトリ 1 行）:

| フィールド | 内容 | 判定 |
|-----------|------|------|
| `status` | `ok` / `unknown` / `limit` | `ok` 以外は判定不能。green と扱わず、理由（`reason`）を報告する |
| `rulesets` | 全 ruleset の `id`・`name`・`target`・`enforcement`・`source` | 旧 `GET rulesets` の一覧に相当 |
| `merge` | `allow_squash_merge` 等 5 項目 | 旧 `GET repos/{repo}` のマージ設定に相当 |
| `sweep` | branch target の Repository ruleset ごとに `name`・`enforcement`・`bypass`・`strict`・`total`・`unbound` | 下の org-ruleset の REST と同じ項目（strict・bypass・unbound）。`strict` は false、`bypass` は 0、`unbound` は空かつ `total >= 1` が green |
| `rest_fallback` | `org-ruleset`（組織 ruleset）・`unknown-source` | `org-ruleset` は下の REST（完全なコマンド）で読む。`unknown-source` は手動確認 |
| `classic` | `none` / `present` / `unknown` | `none`（ADMIN で rule なし）は classic BP なし。`unknown`（rule が見えず非 ADMIN。未保護と不可視を区別できない）は green と扱わない。`present` と `unknown` のリポジトリだけ下の REST で読み、200 は内容を判定する。404 は `present` でも `unknown` でも「classic BP なし」と断定せず判定不能として報告する（権限不足と不存在を区別できない。strict・unbound の検査を省略しない）。他の status も判定不能 |

```bash
# rest_fallback が org-ruleset の ruleset だけ: 組織 ruleset を REST で読み 3 軸（strict・bypass・unbound）を判定する
repo="Fandhe-AI/<REPO>"   # Step 0 の検証を通過した値のみ
id="<rest_fallback の id>"   # 数字のみ。それ以外なら止める
org="${repo%%/*}"
case "${id}" in ''|*[!0-9]*) echo "id が数字でない。判定不能として止める" >&2; exit 1 ;; esac
gh api "orgs/${org}/rulesets/${id}" --jq '{
  name: .name, enforcement: .enforcement, bypass: (.bypass_actors | length),
  strict: ([.rules[]? | select(.type=="required_status_checks") | .parameters.strict_required_status_checks_policy] | first),
  total: ([.rules[]? | select(.type=="required_status_checks") | .parameters.required_status_checks[]?] | length),
  unbound: [.rules[]? | select(.type=="required_status_checks") | .parameters.required_status_checks[]? | select(.integration_id == null) | .context]
}' || echo "取得失敗 — 判定不能。green と扱わない"
```

```bash
# classic が present または unknown のリポジトリだけ: 既定ブランチの classic branch protection を REST で読む（strict と app_id 束縛）
repo="Fandhe-AI/<REPO>"   # Step 0 の検証を通過した値のみ
# db は対象 repo の既定ブランチ（scan の preflight.default_branch と同じ値）。取れない・空・改行入りなら止める（空で照会しない）
db=$(gh repo view "${repo}" --json defaultBranchRef --jq '.defaultBranchRef.name // empty') || db=""
case "${db}" in ''|*[$'\n\r']*) echo "既定ブランチを取得できない。判定不能として止める" >&2; exit 1 ;; esac
db_enc=$(printf '%s' "${db}" | jq -sRr '@uri')
code=$(gh api -i "repos/${repo}/branches/${db_enc}/protection" 2>/dev/null | awk 'NR==1{print $2}')
case "${code}" in
  200) gh api "repos/${repo}/branches/${db_enc}/protection" --jq \
         '{strict: (if .required_status_checks == null then "none" else .required_status_checks.strict end), unbound: [.required_status_checks.checks[]? | select(.app_id == null) | .context]}' ;;
  404) echo "404: present でも unknown でも判定不能（Administration: read の権限不足と不存在を区別できない。classic BP なしとも green とも扱わない）（${db}）" ;;
  *)   echo "判定不能 (HTTP ${code:-?}) — Administration: read 権限を確認。green と扱わない" ;;
esac
```

最終確認として、導入後に小さな PR を 1 件流し、ai-review の実行・必須チェックの報告・
squash merge のみ許可・スレッド resolve 必須が実際に効いていることを観察する。
