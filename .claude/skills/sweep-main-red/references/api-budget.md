# GitHub API の使い分けと残量ゲート

`sweep-main-red` の API の使い方。方針・出典・REST と GraphQL の特徴は `../../sweep-sync-prs/references/api-budget.md` の 1〜3・7 と同じで、ここには本スキルの見積りと、使う関数の写しだけを書く。順序規則と停止ルールの正典は `../SKILL.md`。

## 1. 方針

- 読み取りは GraphQL に寄せる。棚卸し（issue の一覧・管理対象の判定・HEAD の check suite・失敗した check run の名前）と見届け（issue の state）は、同梱の `scripts/gql-scan.sh` がエイリアスでまとめて取る。REST は使わない。
- REST に残すもの: ログの取得（`gh run view --log-failed`）、rerun、workflow の存在確認、HEAD に run が無いときの最新 run の確認（`gh run list`）、rerun 後の run の見届け、書き込み（コメント・マージ・close）。
- REST のループの前は残量ゲート（下の `rate_wait_secs`）を通す。閾値は core も GraphQL も 500（`sweep-sync-prs` と同じ設定値）。GitHub API の枠は他のエージェント・人手の操作と共有なので、見積りに余裕を持たせる。
- 待機ループで同じ資源を繰り返し見るときは条件付きリクエスト（`cond_get`）にする。GraphQL の見届け（`issues`）は 1 周 1 問い合わせで、60 秒以上あけて回す。
- rate limit の 403・429・`RATE_LIMITED` は判定不能に倒し、緑・0 件・「HEAD に run なし」に数えない（`rl_kind`）。
- `gh api` のエラーは stdout に出る。存在の判定は終了コードではなく HTTP status で行う。

## 2. 見積り

GraphQL（`gql-scan.sh`。各問い合わせの `rateLimit` は stderr に出る）:

| サブコマンド | 1 問い合わせの単位 | cost（実測） |
| --- | --- | --- |
| `scan` | 15 リポ（ラベル 20 件 × open issue 20 件） | 3（2026-12-08。直近 7 日の 77 リポで 6 回・計 16） |
| `runs` | 10 の（リポ, ブランチ）（check suite 50 件 × 失敗した check run 30 件） | 2（2026-12-08。3 件で 1 回）。10 件で 6 前後と見込む |
| `issues` | 20 issue | 1 |

見積りは「問い合わせ数 × 上の cost + 500」。`judge` は gh を呼ばない。

REST（`GH_DEBUG=api` で実測。2026-12-08・gh 2.106.0）:

| 操作 | 1 件あたりの REST | 備考 |
| --- | --- | --- |
| `gh run view <run> --log-failed` | 4（run・workflow・jobs・logs。ログ本体の取得は別ホスト） | ジョブ単位なら `gh run view --job <id> --log-failed` |
| `gh run list --workflow <ID> --branch <b> --event push -L 1` | 2（workflow・runs） | 「HEAD に run なし」の確認 |
| `gh api repos/Fandhe-AI/<r>/actions/workflows/<ID>` | 1 | 監視する workflow の存在・state |
| `gh run rerun <run> --failed` | 2 と見込む（run の取得 + rerun。未測定） | 1 run につき 1 回だけ |
| rerun 後の見届け（`cond_get repos/Fandhe-AI/<r>/actions/runs/<run>`） | 1 周 1（304 も 1 として見積もる） | |

ループの前に `rate_wait_secs core <件数 × 1 件あたり + 500>` を通し、`unknown` なら取得を始めない。取得が `limit` になった・`gh` が非 0 で終わったものは再試行リストへ入れ、`../../sweep-sync-prs/references/api-budget.md` 10 の再試行の手順（最大 3 巡・待ちは `limit` の秒数と `rate_wait_secs` の大きい方）に従う。

## 3. 関数（`sweep-sync-prs` の写し）

次の 3 つは `../../sweep-sync-prs/references/api-budget.md` 6・8・9 の定義の写しで、直接編集しない（`dev/sweep-main-red/tests/budget-copy.test.mjs` がバイト一致を確かめる。挙動のテストは `dev/sweep-sync-prs/tests/rate-gate.test.mjs`）。使うときは同じシェルに 3 つとも読み込む（`cond_get` は `rl_kind` を使う）。bash で実行する。

### 残量ゲート（`rate_wait_secs`）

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

- 戻り値が秒数のときは Monitor かバックグラウンドの `until` ループで待ち、残量を読み直す。フォアグラウンドで sleep しない。`unknown` は判定不能として取得を続けない。

### rate limit の応答の見分け（`rl_kind`）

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

- `gh api -i` の出力全体を標準入力で受ける。権限不足の 403（残量ヘッダーも本文の `rate limit` も無い）は `none` で、呼び出し側は「判定不能（原因不明）」として報告する。

### 条件付きの取得（`cond_get`）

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

- path は検証済みの名前だけで `repos/Fandhe-AI/<name>/...` と組み立てる。判定は HTTP status で行う（304 でも `gh api` は 1 を返す）。ETag は未信頼の値として扱う。
