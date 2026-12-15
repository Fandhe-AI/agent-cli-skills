# 一括更新後の検証の手順 A・B（コマンドと実行例）

`.claude/rules/ruleset-policy.md` の「一括更新後の検証（3 軸 + classic BP）」から逐語で移したコマンド・実行例・注記。判定表と復旧は rule 本体にある。

### 手順 A: 全 branch ruleset のスイープ

**PUT した ruleset 単体だけを見ない。** 同じブランチに複数の ruleset が併存し得るため
（実例: `fandhe-backend` は `main-protection` と `main-required-checks` の 2 ruleset が
同一ブランチに適用されている）、`GET /repos/{o}/{r}/rulesets` で branch target の全 ruleset を
まず列挙してから 1 件ずつ詳細を掃く。org 継承 ruleset（`source_type == "Organization"`）を
repo 側エンドポイントで引くと 404 になり「未束縛 0 件 = clean」と誤読するため、
`source_type` でエンドポイントをルーティングする。

```bash
repo="Fandhe-AI/<REPO>"
org="${repo%%/*}"

gh api "repos/${repo}/rulesets" \
  --jq '.[] | select(.target == "branch") | [(.id|tostring), .name, (.source_type // "unknown")] | @tsv' |
while IFS=$'\t' read -r id name src; do
  case "${src}" in
    Repository)   path="repos/${repo}/rulesets/${id}" ;;
    Organization) path="orgs/${org}/rulesets/${id}" ;;   # repo 側で引くと認証によっては 404（組織 admin では 200 を実測）→ 誤って clean に見える
    *)            echo "UNKNOWN source_type: ${name} (${src}) — 手動確認"; continue ;;
  esac
  gh api "${path}" --jq '{
    name: .name,
    enforcement: .enforcement,
    bypass: (.bypass_actors | length),
    strict: ([.rules[]? | select(.type=="required_status_checks")
              | .parameters.strict_required_status_checks_policy] | first),
    total:   ([.rules[]? | select(.type=="required_status_checks")
              | .parameters.required_status_checks[]?] | length),
    unbound: [.rules[]? | select(.type=="required_status_checks")
              | .parameters.required_status_checks[]?
              | select(.integration_id == null) | .context]
  }'
done
```

実行例（`Fandhe-AI/agent-cli-skills` で実測。`while` ループはインライン実行不可の環境があるため
1 ファイルにしてから `bash` で実行した）:

```
$ bash sweep_a.sh Fandhe-AI/agent-cli-skills
{"bypass":0,"enforcement":"active","name":"main-protection","strict":false,"total":10,"unbound":[]}
```

2 ruleset が併存する `fandhe-backend` でも実測済み（列挙 → ルーティングが両エントリを掃く証拠）:

```
$ bash sweep_a.sh Fandhe-AI/fandhe-backend
{"bypass":0,"enforcement":"active","name":"main-protection","strict":false,"total":18,"unbound":[]}
{"bypass":0,"enforcement":"active","name":"main-required-checks","strict":false,"total":1,"unbound":[]}
```

`unbound` が空配列でも `total == 0` なら「未束縛 0 件」ではなく required check 未設定
（「strict 以外の必須構成」表の失格状態）である。`total` と `unbound` を必ず併記し、
`join(",")` で空配列にして両者を混同しない。

参考: `GET /repos/{o}/{r}/rules/branches/{branch}`（effective rules。ブランチ名は `@uri` で
エンコードする。`skills/implement-issue-tree/references/automerge-design/server-side-auto-merge.md` の G4/G6 が同エンドポイントで `integration_id` を検証
済み）は org 継承分もマージ済みの `required_status_checks` を単一呼び出しで返し、上記スイープの
`total`/`unbound` のクロスチェックに使える（実測: `agent-cli-skills` で `integration_id` 付き
10 件を確認）。ただし `bypass_actors` と `enforcement` は ruleset 単位のメタデータであり
effective rules には含まれないため、この節の主目的（bypass 軸の検証）では手順 A の per-ruleset
スイープが引き続き必須である。

### 手順 B: classic branch protection を別枠で掃く

`.claude/rules/ruleset-policy.md` は classic の `strict` も対象と明記しているが、`/rulesets`
系エンドポイントは classic の設定を返さない。既定ブランチを解決し、存在確認は**終了コードでは
なく HTTP status** で行う（`gh api` はエラーも stdout に出す仕様のため、`>/dev/null 2>&1` の
成否だけでは 403（権限不足）と 404（未保護）を区別できない）。

```bash
repo="Fandhe-AI/<REPO>"

db=$(gh repo view "${repo}" --json defaultBranchRef --jq '.defaultBranchRef.name')   # main 決め打ち禁止
db_enc=$(printf '%s' "${db}" | jq -sRr '@uri')                                        # release/1.0 等の / を保護
code=$(gh api -i "repos/${repo}/branches/${db_enc}/protection" 2>/dev/null | awk 'NR==1{print $2}')
case "${code}" in
  200) gh api "repos/${repo}/branches/${db_enc}/protection" --jq '{
         strict: (if .required_status_checks == null then "none" else .required_status_checks.strict end),
         enforce_admins: .enforce_admins.enabled,
         unbound: [.required_status_checks.checks[]? | select(.app_id == null) | .context]
       }' ;;                                   # classic は integration_id ではなく app_id
  404) echo "classic BP なし（${db}）" ;;
  *)   echo "判定不能 (HTTP ${code:-?}) — Administration: read 権限を確認。green と扱わない" ;;
esac
```

`branches/{branch}/protection` の呼び出しには Administration: read 権限が必要。

実行例（`Fandhe-AI/agent-cli-skills` は ruleset 運用のため 404 経路を実測。200 経路は
GitHub REST のスキーマ通りの合成 JSON で jq の抽出式のみ検証済み — 本リポジトリ配下に
classic BP を持つサンプルが見つからず、未検証の抽出式をそのまま載せないため）:

```
$ bash sweep_b.sh Fandhe-AI/agent-cli-skills
classic BP なし（main）

$ echo '{"required_status_checks":{"strict":true,"checks":[{"context":"ci","app_id":123},{"context":"legacy","app_id":null}]},"enforce_admins":{"enabled":true}}' \
  | jq '{strict:(if .required_status_checks == null then "none" else .required_status_checks.strict end), enforce_admins:.enforce_admins.enabled, unbound:[.required_status_checks.checks[]? | select(.app_id==null) | .context]}'
{"strict":true,"enforce_admins":true,"unbound":["legacy"]}
```

注記: 抽出式は当初 `.required_status_checks.strict // "none"` だったが、jq の `//` は
`false` も「値なし」と同様に右辺へ置換するため、strict が明示的に `false` の classic BP を
`"none"`（未設定）と誤報告するバグがあった。上の `if ... == null then "none" else ... end`
形へ修正済み。合成 JSON の実行例は `strict: true` の入力であり、新旧どちらの式でも出力は
同一のため、上の出力記録はそのまま有効である。

