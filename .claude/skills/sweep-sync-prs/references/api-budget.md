# GitHub API の使い分けと残量ゲート

REST と GraphQL の使い分け、残量の読み方、閾値、リセットまでの待ち方。2026-12-05 の再配布の確認で REST の 1 時間の上限を使い切り、確認の一部が 403 で止まったことが背景（#1068）。順序規則と停止ルールの正典は `../SKILL.md`。ここは方針と手順だけを書き、Step 1 の棚卸しと鮮度判定の GraphQL への置き換えは #1070 で実施済み（11 に実測）。REST の残量ゲートと条件付きリクエストの関数は 8〜10 に置く（#1071）。

出典は `.agents/skills/github-docs/references/` 配下の写し（以下 `github-docs`）。出典の無い項目は「実測」「`gh api --help`」「本スキルの設定値」のどれかを明記する。

## 1. REST と GraphQL の特徴

| 項目 | REST | GraphQL | 出典 |
| --- | --- | --- | --- |
| 1 時間の上限 | 5,000 リクエスト/時（認証済み） | 5,000 ポイント/時（ユーザー）。REST とは別枠 | `github-docs` の `rest-api/overview/rate-limits.md`、`graphql/rate-limits.md` |
| 消費の数え方 | 1 リクエスト = 1 | Connection の要求数の合計を 100 で割る（最小 1）。1 問い合わせのノード上限は 500,000、`first`/`last` は 1〜100 | `graphql/rate-limits.md` |
| 短時間の上限 | 同時 100、900 ポイント/分、コンテンツ生成 80 リクエスト/分 | 同時 100、2,000 ポイント/分、コンテンツ作成 80/分・500/時（mutation を含む問い合わせは 5 ポイント） | 同上 |
| まとめて取れるか | リソースごとに 1 リクエスト | エイリアスで複数リポジトリを 1 回で取れる | `graphql/rate-limits.md` |
| 節約の手段 | 条件付きリクエスト（`ETag` / `If-None-Match`）。304 は数えない | `first` を小さくする。問い合わせごとの `rateLimit { cost }` で確かめる | `rest-api/overview/best-practices.md`、`graphql/rate-limits.md` |
| `gh api` のキャッシュ | `gh api --cache <期間>` で同じ GET の再送を避ける | 本スキルでは使わない | `gh api --help` |
| 本スキルが REST で扱うもの | workflow run の一覧と結論、dispatch、`rules/branches`、ジョブのログ、マージなどの書き込み | 本スキルでは扱わない（扱えないと断定はしない） | 本スキルの方針 |

- `gh api rate_limit` の読み取りは core の残量を減らさない（実測・2026-12-05・gh 2.106.0）。
- 検索の枠は別（`.resources.search`）。上限は `gh api rate_limit` の `.resources.search.limit` で実測値を見る。`github-docs` の検索の上限の数値は誤りがあり #1087 で修正予定のため、数値を引かない。

## 2. gh コマンドと API の対応（実測）

`GH_DEBUG=api` を付けると、どの API を呼ぶか確かめられる（2026-12-05・gh 2.106.0）。

| コマンド | 使う API |
| --- | --- |
| `gh pr list`・`gh pr view`・`gh pr checks`・`gh repo list` | GraphQL |
| `gh run list` | REST。1 回で `actions/workflows` と `actions/runs` の 2 回を呼ぶ |
| `gh workflow list`・`gh api repos/...` | REST |
| `gh search prs` | REST の search 枠と GraphQL の両方 |

`gh pr` 系はすでに GraphQL である。REST を主に減らす対象は `gh api` と `gh run list`。

## 3. 使い分けの方針

- GraphQL に寄せる読み取り: open PR の一覧、PR の状態・`statusCheckRollup`・`reviewThreads`、下流のスキルのツリーの sha と lock の中身。エイリアスで 10〜20 リポジトリずつまとめ、コストは `rateLimit { cost }` で確かめる。
- REST に残す操作: workflow run の結論、dispatch、保護ゲート（`rules/branches`）、ログの取得、書き込み。
- 共通: ループの前に残量ゲート（4・5）を通す。待機ループで同じ資源を繰り返し見るときは条件付きリクエスト（7）にする。
- 残量ゲートは保護ゲート（`SKILL.md` Step 3）の代わりにならず、迂回の経路にもしない。

## 4. 残量の読み方

読み取りの GET と query だけを使う。いずれも出力は「残量 リセット時刻」の 1 行。

```bash
# REST（core）。reset は epoch 秒
gh api rate_limit --jq '.resources.core | "\(.remaining) \(.reset)"'

# GraphQL。resetAt は ISO 8601
gh api graphql -f query='query{rateLimit{remaining resetAt}}' \
  --jq '.data.rateLimit | "\(.remaining) \(.resetAt)"'
```

- GraphQL は `rate_limit` の `.resources.graphql` と `rateLimit` の問い合わせで値が食い違うことがある（実測・2026-12-05: 前者 remaining 4952、後者 4773。リセット時刻も数十秒ずれた）。GraphQL のゲートは `rateLimit` の問い合わせで読む。両方読めるときは小さい方の remaining を使う（安全側）。
- 読み取り自体が失敗したら「判定不能」とし、「残量は十分」とは扱わない。続く取得で 403 や 429 が出たら、その行も判定不能として再試行の対象にする。

## 5. 閾値とゲート

- 閾値は core も GraphQL も 500（本スキルの設定値）。`skills/implement-issue-tree/references/api-rate-limit.md` の既定値に揃えている。公式の数値ではない。
- ループの前に、残量が「見積りの消費 + 500」を下回らないかを見る。見積りは 2 の表から数える（例: `gh run list` 1 回 = REST 2 回、`gh api -i` で ETag を取ってから本取得するなら 1 件 = REST 2 回）。
- 下回れば 6 の手順で待つ。並行するランや人手の操作も同じ枠を使うため、見積りに余裕を持たせる。

## 6. リセット時刻まで待つ手順

bash で実行する。zsh の `[ \> ]` の罠を避けるため、比較は整数の `-lt` だけを使う。数字でない値は判定不能にする。

```bash
# rate_wait_secs <core|graphql> <min>
# stdout は 1 行: 待つ秒数 / 0（待たない）/ unknown（判定不能）
rate_wait_secs() {
  local kind="$1" min="$2" out rem secs
  case "${min}" in ''|*[!0-9]*) echo unknown; return ;; esac
  case "${kind}" in
    core)
      out="$(gh api rate_limit --jq '.resources.core | "\(.remaining) \((.reset - now) | floor)"' 2>/dev/null)" || { echo unknown; return; } ;;
    graphql)
      out="$(gh api graphql -f query='query{rateLimit{remaining resetAt}}' \
        --jq '.data.rateLimit | "\(.remaining) \((.resetAt | fromdateiso8601) - now | floor)"' 2>/dev/null)" || { echo unknown; return; } ;;
    *) echo unknown; return ;;
  esac
  read -r rem secs <<<"${out}"
  case "${rem}" in ''|*[!0-9]*) echo unknown; return ;; esac
  case "${secs}" in ''|-*|*[!0-9]*) secs=0 ;; esac
  if [ "${rem}" -lt "${min}" ]; then
    secs=$((secs + 5))
    [ "${secs}" -lt 30 ] && secs=30
    echo "${secs}"
  else
    echo 0
  fi
}
```

- 戻り値が秒数のときは、「進め方の原則」に従い Monitor かバックグラウンドの `until` ループで待ち、残量を読み直す。フォアグラウンドで sleep しない。`rate_limit` の読み直しは core を消費しない（実測）。
- `unknown` は判定不能として扱い、取得を続けない。リセット時刻が過去（負）のときは、5 秒足して下限 30 秒で読み直す。

## 7. エラーの見分けと扱い

- 403 と `x-ratelimit-remaining: 0` はプライマリの超過。429、または `retry-after` がある応答はセカンダリの超過（`rest-api/overview/rate-limits.md`）。
- どちらも「判定不能」として再試行の対象にする。「未導入」「workflow なし」「保護ゲートを通らない」と数えない。
- セカンダリは `retry-after` の秒数だけ待つ。超過を繰り返すとアクセスを止められ得る（同上）。
- 条件付きリクエストは `-i` の HTTP status で判定する。`gh api` は 304 のとき終了コード 1 を返す（実測）が、304 は「変化なし」であり取得失敗ではない。ETag は `-i` のヘッダーから取り出し、`-H` で渡す。実装は 9 の `cond_get`。
- 304 は数えない（出典: `rest-api/overview/best-practices.md`）。実測（2026-12-05）では 304 を 2 回返した後に残量が 1 減った例があり、反映の遅れがあり得る。消費の見積りには 304 を 0 として使わず、ゲートの余裕で吸収する。

## 8. rate limit の応答の見分け（`rl_kind`）

`gh api -i` の出力全体を標準入力で受け、rate limit の超過かどうかを 1 行で返す。第 1 引数は現在時刻（epoch 秒。省略時は `date +%s`。テスト用）。ヘッダー名は大文字小文字を区別せずに読む。bash 3.2 でも動く書き方にする。

```bash
# rl_kind [now]   stdin: gh api -i の出力   stdout 1 行: "limit <待つ秒数>" / none
rl_kind() {
  local now="${1:-$(date +%s)}" in code ra rem rst secs=""
  in="$(cat)"
  code="$(printf '%s\n' "${in}" | awk 'NR==1{print $2}')"
  case "${code}" in 403|429) ;; *) echo none; return ;; esac
  hdr() { printf '%s\n' "${in}" | awk -F': *' -v k="$1" 'NR>1 && /^\r?$/{exit} tolower($1)==k{print $2; exit}' | tr -d '\r '; }
  ra="$(hdr retry-after)"; rem="$(hdr x-ratelimit-remaining)"; rst="$(hdr x-ratelimit-reset)"
  if [ -n "${ra}" ] || [ "${code}" = 429 ]; then
    case "${ra}" in ''|*[!0-9]*) secs=60 ;; *) secs="${ra}" ;; esac
  elif [ "${rem}" = 0 ]; then
    case "${rst}" in
      ''|*[!0-9]*) secs=60 ;;
      *) secs=$((rst - now + 5)); [ "${secs}" -lt 30 ] && secs=30 ;;
    esac
  elif printf '%s\n' "${in}" | awk 'f{print} /^\r?$/{f=1}' | grep -qi 'rate limit'; then
    secs=60
  fi
  [ -n "${secs}" ] || { echo none; return; }
  [ "${secs}" -gt 3600 ] && secs=3600
  echo "limit ${secs}"
}
```

- 403 または 429 のときだけ見る。`retry-after` があるか 429 ならセカンダリ、403 で `x-ratelimit-remaining` が 0 ならプライマリ、403 で本文に `rate limit` があり他のヘッダーが無ければ 60 秒とする。
- 権限不足の 403（残量ヘッダーも本文の `rate limit` も無い）は `none`。呼び出し側は「判定不能（原因不明）」として報告し、rate limit とは区別する。
- 秒数は 3600 で丸める。丸めた値は異常値のため、待つ前に `rate_wait_secs` で読み直す。

## 9. 条件付きの取得（`cond_get`）

待機ループで同じ資源を繰り返し見るときの 1 回分の取得。`gh pr view` や `gh run list` は `If-None-Match` を送れないため、周回には使わない。path は呼び出し側が検証済みの名前だけで `repos/Fandhe-AI/<name>/...` と組み立てる。`repos/` で始まらない path は `unknown path` になり gh を呼ばない。

```bash
# cond_get <path> [etag]
# 1 行目: "200 <新しい etag または ->"（2 行目以降は本文）/ 304 / "limit <秒>" / "unknown <HTTP または理由>"
cond_get() {
  local path="$1" etag="${2:-}" out code new k
  case "${path}" in repos/*) ;; *) echo "unknown path"; return ;; esac
  case "${path}" in *[[:space:]]*|*[[:cntrl:]]*) echo "unknown path"; return ;; esac
  case "${etag}" in *[[:space:]]*|*[[:cntrl:]]*) etag="" ;; esac
  if [ -n "${etag}" ]; then
    out="$(gh api -i -H "If-None-Match: ${etag}" "${path}" 2>/dev/null)" || true
  else
    out="$(gh api -i "${path}" 2>/dev/null)" || true
  fi
  code="$(printf '%s\n' "${out}" | awk 'NR==1{print $2}')"
  case "${code}" in
    200)
      new="$(printf '%s\n' "${out}" | awk -F': *' 'NR>1 && /^\r?$/{exit} tolower($1)=="etag"{print $2; exit}' | tr -d '\r')"
      echo "200 ${new:--}"
      printf '%s\n' "${out}" | awk 'f{print} /^\r?$/{f=1}' ;;
    304) echo 304 ;;
    403|429)
      k="$(printf '%s\n' "${out}" | rl_kind)"
      case "${k}" in limit*) echo "${k}" ;; *) echo "unknown ${code}" ;; esac ;;
    *) echo "unknown ${code:-?}" ;;
  esac
}
```

- 判定は終了コードではなく HTTP status で行う（304 でも `gh api` は 1 を返す）。`cond_get` は `rl_kind` を使うため、同じシェルに両方の定義を読み込む。
- ETag はサーバー由来の未信頼の値。空白・改行・制御文字を含むときは付けない（ヘッダー注入の防止）。
- 周回は、前回の ETag を渡して 304 なら何もせず、200 なら ETag と本文を更新する。`limit` が返ったら周回を止め、8 の秒数だけ待ってから再開する。

## 10. REST のループへの適用

各ループの前に `rate_wait_secs core <見積り + 500>`（6）を通す。見積りは次の表から数える。`unknown` なら取得を始めず、判定不能として止める。

| ループ | 1 件あたりの REST | GraphQL | 使う関数 |
| --- | --- | --- | --- |
| Step 1 の 3 / Step 7 の 3（workflow 一覧と最新 run） | 3（`actions/workflows` 1 + `gh run list` 2。一覧が複数ページなら加算） | 0 | `rate_wait_secs` |
| Step 3 の dispatch の一括実行 | 3（`rules/branches` 1 + dispatch 1 + 重複確認 1） | 1（`gh repo view`） | `rate_wait_secs`・`protect_gate`・`rl_kind` |
| 待機ループ（PR ブランチの更新・ai-review の gate の完了） | 1 周 1（`cond_get`。304 も 1 として見積もる。7 の実測） | 0 | `cond_get` |
| ログ取得（`gh run view --log-failed`） | 未測定（数回と見込む。`GH_DEBUG=api` で測るまでは 5 として見積もる） | 0 | `rate_wait_secs` |

再試行の手順:

1. 取得が `limit` になった、または `gh` が非 0 で終わったリポを再試行リストに入れる。不通過・run なし・0 件には数えない。
2. ループの後で、リスト内の最大の秒数（`rl_kind` の `limit <秒>`。secondary limit では `rate_wait_secs` が 0 を返し得るため、この秒数を必ず使う）と `rate_wait_secs core <見積り + 500>` の大きい方だけ待つ（Monitor かバックグラウンドの `until`。待たずに連打しない）。
3. リストのリポだけをやり直す。再試行は最大 3 巡で、残ったものは「判定不能（rate limit）」として報告する。
4. 失敗した dispatch は、再 dispatch の前に最初の試行（t0）以降の `workflow_dispatch` の run が無いことを確かめる。確かめられなければ dispatch しない（受理されていた場合の二重実行の防止）。

## 11. 一括取得の実測（#1070）

2026-12-05・gh 2.106.0。Step 1 の 2・4・5 を `scripts/gql-scan.sh` に置き換えた。測定前に 4・5 のゲートを通した（core 3471・GraphQL 4429）。

| 測定 | 対象 | core の前後差 | GraphQL |
| --- | --- | --- | --- |
| 新方式（`scan` + `fresh` + `prs`） | 直近 14 日に更新のあった 61 リポ。lock の判定 1,116 行 | 3469 → 3465（-4。雑音） | 問い合わせ 6 回・cost 合計 6（`scan` 5 回・`fresh` 1 回） |
| 旧方式（Step 1 の 4 のスニペット） | 7 リポの標本（判定 129 行） | 4051 → 3475（-576） | 0 |

- 新方式は REST を呼ばない。core の -4 は、並行する他の操作が同じ枠を使った雑音（スクリプトは `gh api graphql` だけを呼ぶ）。
- 旧方式は 1 リポあたり約 82 回の REST を使った。61 リポへ外挿すると約 5,000 回で、1 時間の上限に当たる。
- 判定の突き合わせ（A2）: 上の 7 リポ（`agent-cli-skills`・`template-skills`・`template-frontend-react_router`・`hobby-keyboard`・`fandhe-workshop`・`actions`・`fandhe-backend`）で、新旧の判定行 129 件を正規化して diff した。差は 1 行だけで、`template-skills` の「対象スキルなし」に旧方式がリポ名を重ねて出す書式の違い。判定は一致した。
- 61 リポの結果は、`最新` 1,101 行・`スキル未導入` 15 行で、古い・判定不能は 0 件だった。同期 PR の open は 0 件のため `prs` は実際の PR（`agent-cli-skills` の #1・#1088 と存在しない番号）で形と null の扱いを確かめた。
- 測定の雑音: 並行するランや人手の操作が同じ枠を使う。測定の間に `reset` を挟んだ場合は取り直す。

null とエラーの分類表は `../SKILL.md` Step 1 の 4 と `../scripts/gql-classify.jq`、固定するテストは `dev/sweep-sync-prs/tests/` にある。
