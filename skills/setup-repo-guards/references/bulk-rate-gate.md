# 一括適用の前の残量ゲート（詳細）

SKILL.md の Step 0 の後・複数リポジトリへ一括適用する前に実行する。見積りと閾値の根拠は `graphql-reads.md`「残量ゲート」。
フェンス内の `SKILL_DIR` の受け取り方（取得元・埋め込み前の確認）は SKILL.md の Step 0 の前置きに従う。

複数リポジトリへ一括適用する前に、REST（core）と GraphQL の残量を確かめる。1 リポジトリあたりの REST は
読み取りに寄せても退避・適用・復旧で十数回かかるため、リポジトリ数が多いと core の 1 時間の上限に当たる。
見積りと閾値は `references/graphql-reads.md`「残量ゲート」。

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
# REPO_COUNT は Step 0 を通った一括適用の対象リポジトリ数（正の整数）に置き換える
REPO_COUNT='<対象リポジトリ数>'
case "${REPO_COUNT}" in ''|*[!0-9]*|0) echo "エラー: REPO_COUNT が正の整数でない。停止する" >&2; exit 1 ;; esac
# 最小残量 = 見積り × 件数 + 500（core は 25 回 × リポジトリ数、graphql は 20 × ceil(リポジトリ数 / 10)）。出力は待つ秒数・0・unknown
bash "${SCRIPT}" rate core "$(( 25 * REPO_COUNT + 500 ))"
bash "${SCRIPT}" rate graphql "$(( 20 * ((REPO_COUNT + 9) / 10) + 500 ))"
```

- `0` なら進む。秒数が出たら待機ループには入らず、不足量とリセットまでの秒数を報告して止める（利用者が再実行する）。
  `unknown`（読み取り失敗）も止める。残量ゲートは 4.2 の明示承認の代わりにならず、承認を省く理由にもしない
