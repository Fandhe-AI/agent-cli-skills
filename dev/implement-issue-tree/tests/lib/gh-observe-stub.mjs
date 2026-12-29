// gh-observe-stub.mjs — observe-pr.sh を実 API なしで走らせるための偽 `gh`（Issue #603 第 2 弾）。
// ファイル名が `*.test.mjs` に一致しないため node --test の glob には拾われない。
//
// 偽 `gh` は POSIX sh と jq だけで書く（docker の alpine でも node 無しで動かせるよう、スタブ側は node に依存しない）。
// 呼び出しを「経路キー」に分類し、キーごとに用意した応答を呼び出し回数順に返す:
//   prview        gh pr view <n> [-R repo] --json …（--jq が付けば応答 JSON を jq -r で絞る。実 gh と同じ）
//   check-runs-total  旧: gh api …/commits/<sha>/check-runs?per_page=1（件数だけを見る呼び出し）。今は REST を呼ばず、フィクスチャの total_count だけを件数として graphql-snapshot の合成に使う
//   check-runs    gh api … …/commits/<sha>/check-runs（--paginate --slurp 付き。名前・app.slug を見る呼び出し）
//   status        gh api …/commits/<sha>/status
//   statuses      gh api … …/commits/<sha>/statuses
//   rules         gh api … …/rules/branches/<base>
//   reviews       gh api … …/pulls/<n>/reviews
//   pulls         gh api …/pulls/<n>（policy-paths: state・merged・changed_files）
//   pulls-files   gh api … …/pulls/<n>/files?per_page=100（policy-paths: ページごとの配列）
//   compare       gh api … repos/<repo>/compare/<from>...<head>?per_page=100（fix-overlap。--paginate --jq 付き。pulls-files と同じくページ（1 行 1 ページ）ごとに jq -c を当てる）
//   graphql       gh api graphql …（PrObserveSnapshot 以外。threads-detail・review-history・added-files・fix-overlap）
//   graphql-agg-trees gh api graphql の AggWorkflowTrees（merge-gate.sh の G0 が .github/workflows の tree oid と集約の workflow ファイルの blob sha を HEAD と base で読む。Issue #1120）
//   graphql-base-checks gh api graphql の BaseChecks（observe-pr.sh の failed-checks の base 上の結論と base-checks。base の最新コミットの check-run と commit status。応答は baseChecksResponse で組む）
//   graphql-snapshot  gh api graphql の PrObserveSnapshot（observe-pr.sh の観測 1 回分）。応答が無ければ prview・check-runs・status・statuses・reviews・graphql の旧フィクスチャから snapshot-synth.jq が合成する
//   prchecks      gh pr checks <n> [-R repo] --json state [--jq …]（--jq は prview と同じ扱い。第 6 弾 merge-gate.sh）
//   rulesets-<id> gh api …/rulesets/<id>（merge-gate.sh の G0 が bypass_actors と enforcement を読む）
//   apps-<slug>   gh api apps/<slug>（外部チェック App の ID）
//   suite-runs-<id>  gh api …/actions/runs?check_suite_id=<id>（merge-gate.sh の G0 が宣言 workflow の実行を引く。Issue #1015）
//   tree-<sha>    gh api …/git/trees/<sha>（非再帰。HEAD のルート → .github → workflows の順に下りて HEAD の .github/workflows 直下を得る。PR が足した同 path の workflow を見分ける）
//   local-workflows  gh api …/actions/workflows（リポジトリ自身の workflow の path。同 path の通常 workflow を組織規則の実行と取り違えないため）
// 応答: routes[key] は { out, exit } か、その配列（n 回目の呼び出しに配列の n 番目、足りなければ最後の要素）。
//   out は文字列（そのまま標準出力）、exit は終了コード（既定 0）。gh api は HTTP エラー時に本文を標準出力へ出して
//   非 0 で終わるので、{ out: '{"message":"Not Found"}', exit: 1 } でその挙動を再現できる。
// 遅延・ハング: 環境変数 GH_STUB_DELAY（秒）で応答前に眠る。GH_STUB_HANG（秒。テストごとに一意の値にする）は孫プロセスの sleep と
//   自身の sleep を残して返らない（タイムアウトと子プロセスの後始末の検証用）。
// gh event listen: 環境変数 GH_STUB_EVENT・GH_STUB_EVENTS・GH_STUB_EVENT_TIMEOUT_MS（references/testing/observation-tests.md）。起動した PID は eventPids()。
// 呼び出しの記録: callsPath の各行が 1 回分の argv（空白区切り）。countOf(key) で経路ごとの呼び出し回数を読む。
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { trackTmp } from './tmp-track.mjs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SYNTH_JQ = join(dirname(fileURLToPath(import.meta.url)), 'snapshot-synth.jq')

const STUB_SH = `#!/bin/sh
# 生成スタブ（テスト専用）
dir=\${GH_STUB_DIR:?}
echo "$*" >> "$dir/calls.log"
# gh event listen（GH_STUB_EVENT で選ぶ。未設定なら未定義の呼び出し）。ほかの経路の遅延・回数に混ざらないよう、GH_STUB_DELAY 等より前で扱う
if [ "$1" = event ] && [ "$2" = listen ]; then
  undef() { echo "gh stub: 未定義の呼び出し: $*" >&2; exit 99; }
  die() { echo "$2" >&2; exit "$1"; }
  all="$*"; res=""; ev=""; seen_ev=0; follow=0; left=""
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      --resource) res=\${2:-}; shift ;;
      --event) [ "$seen_ev" = 0 ] || undef "$all"; seen_ev=1; ev=\${2:-}; shift ;;
      --timeout) left=\${2:-}; left=\${left%s}; shift ;;
      --follow) follow=1 ;;
      *) undef "$all" ;;
    esac
    [ $# -gt 0 ] && shift
  done
  # 先頭 0 は 8 進数になり、0 は実 gh が拒否する
  case "$left" in ''|*[!0-9]*|0*) undef "$all" ;; esac
  case "\${GH_STUB_EVENT_TIMEOUT_MS:-}" in *[!0-9]*|0?*) undef "$all" ;; esac
  if [ -z "$res" ] || [ -z "$ev" ] || [ "$follow" = 0 ]; then undef "$all"; fi
  # github.com の URL は PR の形だけを通す。owner と name は JSON に埋め込むので、GitHub の名前に使える文字に限る
  case "$res" in
    https://github.com/*)
      path=\${res#https://github.com/}
      owner=\${path%%/*}; name=\${path#*/}; name=\${name%%/*}; num=\${path##*/}
      [ "$path" = "$owner/$name/pull/$num" ] || undef "$all"
      case "$owner" in ''|*[!A-Za-z0-9_-]*) undef "$all" ;; esac
      case "$name" in ''|.|..|*[!A-Za-z0-9._-]*) undef "$all" ;; esac
      case "$num" in ''|*[!0-9]*|0*) undef "$all" ;; esac ;;
    https://github.com|http://github.com|http://github.com/*) undef "$all" ;;
  esac
  # モデル化した実在の種別は check_suite の完了と PR の状態変化だけ。複数指定とほかの実在種別は、架空の結果を返さず未定義にする
  case "$ev" in
    *,*|com.github.pull_request.review.submitted.v1|com.github.pull_request.head.changed.v1|com.github.pull_request.merge_conflict.v1) undef "$all" ;;
  esac
  # GH_STUB_EVENTS の書き間違いが正常系の結果に見えないよう、出力を始める前に全要素を検査する
  set -f
  for x in \${GH_STUB_EVENTS:-}; do
    ms=\${x%%:*}; rest=\${x#*:}
    # 先頭 0 は算術展開で 8 進数になるので通さない
    case "$ms" in ''|*[!0-9]*|0?*) undef "$all" ;; esac
    [ "$rest" != "$x" ] || undef "$all"
    [ "$rest" = drop ] && continue
    if [ "$ev" = com.github.pull_request.state.changed.v1 ]; then
      [ "$rest" = state ] || undef "$all"
      continue
    fi
    num=\${rest%%:*}; val=\${rest#*:}
    [ "$val" != "$rest" ] || undef "$all"
    case "$num" in ''|*[!0-9]*) undef "$all" ;; esac
    case "$val" in ''|*[!a-z_]*) undef "$all" ;; esac
  done
  case "\${GH_STUB_EVENT:-}" in
    on|noconnect|forbidden|unauth|badtoken|notfound|old) ;;
    *) undef "$all" ;;
  esac
  # PID を見た側はすぐ TERM を送れるので、trap は PID の記録より前に置く（sleep の起動前は $! が空）。
  # TERM では sleep が起動直後の信号を取りこぼして残ることがあるため KILL で止める
  trap '[ -z "$!" ] || kill -KILL "$!" 2>/dev/null; exit 143' TERM
  echo "$$" >> "$dir/event.pids"
  case "$GH_STUB_EVENT" in
    old) die 1 'unknown command "event" for "gh"' ;;
    unauth) die 4 'To get started with GitHub CLI, please run:  gh auth login' ;;
    badtoken) die 1 'HTTP 401: Bad credentials (https://api.github.com/event-subscriptions)
Try authenticating with:  gh auth login -h github.com' ;;
    forbidden) die 1 'event subscriptions are in preview and not enabled for this account: HTTP 403: Event subscriptions are not enabled for this account (https://api.github.com/event-subscriptions)' ;;
    notfound) die 1 "could not subscribe to $res; the pull request was not found, or you cannot access it: resource not found: HTTP 404: Not Found (https://api.github.com/event-subscriptions)" ;;
  esac
  case "$res" in https://github.com/*) ;; *) die 1 'event subscriptions are only available on github.com' ;; esac
  case "$ev" in
    com.github.pull_request.check_suite.status.changed.v1|com.github.pull_request.state.changed.v1) ;;
    *) die 1 "invalid subscription request: HTTP 422: Unsupported event types: $ev (https://api.github.com/event-subscriptions)" ;;
  esac
  left=\${GH_STUB_EVENT_TIMEOUT_MS:-$((left * 1000))}
  # ミリ秒だけ待つ。残り時間を超えるなら残りだけ待って時間切れで終わる
  nap() {
    ms=$1; [ "$ms" -lt "$left" ] || ms=$left
    # sec は起動行の外で作る（起動行で展開すると、途中の信号で値が欠ける）
    sec=$((ms / 1000)).$(printf %03d $((ms % 1000)))
    # 背景 + wait は trap を遅らせないため。出力を捨てるのは、残っても親の close を待たせないため
    sleep "$sec" >/dev/null 2>&1 &
    wait "$!"
    left=$((left - ms))
    [ "$left" -gt 0 ] || die 8 'Timed out waiting for events.'
  }
  [ "$GH_STUB_EVENT" = noconnect ] && nap "$left"
  echo 'Listening for events.' >&2
  echo 'Changes made before this point are not reported; read the current state now.' >&2
  # 接続表示を出した目印。テストの仮想時計はこれができるまで進めない
  : > "$dir/event.connected"
  for x in \${GH_STUB_EVENTS:-}; do
    nap "\${x%%:*}"; x=\${x#*:}
    [ "$x" = drop ] && die 1 'the subscription ended because access to the resource was revoked'
    if [ "$x" = state ]; then
      printf '{"type":"%s","time":"2026-01-01T00:00:00Z","data":{"api_url":"https://api.github.com/repos/%s/pulls/%s"}}\\n' "$ev" "$owner/$name" "\${path##*/}"
      continue
    fi
    printf '{"type":"%s","time":"2026-01-01T00:00:00Z","data":{"api_url":"https://api.github.com/repos/%s/check-suites/%s","conclusion":"%s"}}\\n' "$ev" "$owner/$name" "\${x%%:*}" "\${x#*:}"
  done
  nap "$left"
fi
# 遅い・ハングする gh を模す（GH_STUB_DELAY 秒眠る / GH_STUB_HANG 秒の sleep を子と孫に残す）
[ -n "\${GH_STUB_DELAY:-}" ] && sleep "$GH_STUB_DELAY"
# GH_STUB_DELAYS="0 0 0 60": 全経路を通した n 番目の呼び出しだけ n 番目の秒数だけ眠る（リスト外は 0）
if [ -n "\${GH_STUB_DELAYS:-}" ]; then
  c=0; [ -f "$dir/all.count" ] && c=$(cat "$dir/all.count")
  c=$((c + 1)); echo "$c" > "$dir/all.count"
  d=0; i=0
  for x in $GH_STUB_DELAYS; do i=$((i + 1)); [ "$i" -eq "$c" ] && d=$x; done
  [ "$d" = 0 ] || sleep "$d"
fi
if [ -n "\${GH_STUB_FLOOD:-}" ]; then while :; do echo '{"total_count":1}'; done; fi
if [ -n "\${GH_STUB_HANG:-}" ]; then sleep "$GH_STUB_HANG" & sleep "$GH_STUB_HANG"; fi
key=""
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  key=prview
elif [ "$1" = "pr" ] && [ "$2" = "checks" ]; then
  key=prchecks
elif [ "$1" = "api" ]; then
  for a in "$@"; do
    case "$a" in
      graphql) key=graphql ;;
      query=*PrObserveSnapshot*) snap=1 ;;
      query=*AggWorkflowTrees*) aggt=1 ;;
      query=*BaseChecks*) bcq=1 ;;
      repos/*/check-runs?per_page=1) key=check-runs-total ;;
      repos/*/check-runs) key=check-runs ;;
      repos/*/status) key=status ;;
      repos/*/statuses) key=statuses ;;
      repos/*/rules/branches/*) key=rules ;;
      repos/*/rulesets/*) key=rulesets-\${a##*/} ;;
      apps/*) key=apps-\${a##*/} ;;
      repos/*/actions/runs?check_suite_id=*) key=suite-runs-\${a##*=} ;;
      repos/*/actions/workflows) key=local-workflows ;;
      repos/*/git/trees/*) key=tree-\${a##*/} ;;
      repos/*/pulls/*/reviews) key=reviews ;;
      repos/*/pulls/*/files*) key=pulls-files ;;
      repos/*/compare/*) key=compare ;;
      repos/*/pulls/[0-9]*) key=pulls ;;
    esac
  done
fi
[ "$key" = graphql ] && [ "\${snap:-0}" = 1 ] && key=graphql-snapshot
[ "$key" = graphql ] && [ "\${aggt:-0}" = 1 ] && key=graphql-agg-trees
[ "$key" = graphql ] && [ "\${bcq:-0}" = 1 ] && key=graphql-base-checks
if [ -z "$key" ]; then
  echo "gh stub: 未定義の呼び出し: $*" >&2
  exit 99
fi
n=0
[ -f "$dir/$key.count" ] && n=$(cat "$dir/$key.count")
n=$((n + 1))
echo "$n" > "$dir/$key.count"
pick() {
  # $1 = 拡張子。n 回目のファイルがあればそれ、無ければ最後に存在する番号のもの
  i=$n
  while [ "$i" -ge 1 ]; do
    if [ -f "$dir/$key.$i.$1" ]; then printf '%s' "$dir/$key.$i.$1"; return; fi
    i=$((i - 1))
  done
}
outf=$(pick out)
exitf=$(pick exit)
code=0
[ -n "$exitf" ] && code=$(cat "$exitf")
if [ "$key" = graphql-snapshot ] && [ -z "$outf" ]; then
  # graphql-snapshot の応答が無ければ、REST 形の旧フィクスチャから合成する（snapshot-synth.jq）。使う経路は withChecks / withReviews / withThreads が真のものだけ。
  # 使う経路のどれかが非 0 終了のフィクスチャなら、その本文と終了コードをそのまま返す（取得失敗の再現）
  pickfor() {
    i=$n
    while [ "$i" -ge 1 ]; do
      if [ -f "$dir/$1.$i.$2" ]; then printf '%s' "$dir/$1.$i.$2"; return; fi
      i=$((i - 1))
    done
  }
  want="prview"
  case "$*" in *withChecks=true*) want="$want check-runs check-runs-total status statuses" ;; esac
  case "$*" in *withReviews=true*) want="$want reviews" ;; esac
  case "$*" in *withThreads=true*) want="$want graphql" ;; esac
  for k in $want; do
    e=$(pickfor "$k" exit)
    if [ -n "$e" ] && [ "$(cat "$e")" != 0 ]; then
      o=$(pickfor "$k" out); [ -n "$o" ] && cat "$o"
      exit "$(cat "$e")"
    fi
  done
  f_pv=$(pickfor prview out); f_cr=$(pickfor check-runs out); f_crt=$(pickfor check-runs-total out); f_st=$(pickfor status out); [ -n "$f_st" ] || f_st=$(pickfor statuses out)
  f_rv=$(pickfor reviews out); f_th=""; case "$*" in *withThreads=true*) f_th=$(pickfor graphql out) ;; esac
  wc=0; case "$*" in *withChecks=true*) wc=1 ;; esac
  # check-runs / reviews / statuses のページは 1 行 1 ページの JSON。--slurpfile が複数の値を配列にまとめる
  jq -n -c --argjson wc "$wc" --slurpfile pv "\${f_pv:-/dev/null}" --slurpfile cr "\${f_cr:-/dev/null}" --slurpfile crt "\${f_crt:-/dev/null}" --slurpfile st "\${f_st:-/dev/null}" \
    --slurpfile rv "\${f_rv:-/dev/null}" --slurpfile th "\${f_th:-/dev/null}" -f "\${SNAPSHOT_SYNTH_JQ:?}" || exit 1
  exit 0
fi
if [ -n "$outf" ]; then
  if [ "$key" = prview ] || [ "$key" = prchecks ]; then
    jq_expr=""
    prev=""
    for a in "$@"; do
      [ "$prev" = "--jq" ] && jq_expr=$a
      prev=$a
    done
    if [ -n "$jq_expr" ]; then jq -r "$jq_expr" < "$outf"; else cat "$outf"; fi
  elif [ "$key" = pulls-files ] || [ "$key" = compare ]; then
    # --jq が付けば実 gh --paginate と同じく、ページ（1 行 1 ページ）ごとに jq -c を当てる
    jq_expr=""
    prev=""
    for a in "$@"; do
      [ "$prev" = "--jq" ] && jq_expr=$a
      prev=$a
    done
    if [ -n "$jq_expr" ]; then jq -c "$jq_expr" < "$outf" || exit 1; else cat "$outf"; fi
  elif [ "$key" = status ]; then
    # --paginate なしの gh api はページの 1 つ目だけを返す（2 ページ目以降を取りこぼす変異を検出できるようにする）
    pg=0
    for a in "$@"; do [ "$a" = "--paginate" ] && pg=1; done
    if [ "$pg" = 1 ]; then cat "$outf"; else head -n 1 "$outf"; fi
  else
    cat "$outf"
  fi
fi
exit "$code"
`

export function createObserveStub(routes = {}) {
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'iit-observe-stub-')))
  const ghPath = join(dir, 'gh')
  writeFileSync(ghPath, STUB_SH)
  chmodSync(ghPath, 0o755)
  writeFileSync(join(dir, 'calls.log'), '')
  const stub = {
    dir,
    binDir: dir,
    callsPath: join(dir, 'calls.log'),
    // 経路キーの応答を（再）設定する
    set(key, spec) {
      const list = Array.isArray(spec) ? spec : [spec]
      list.forEach((r, i) => {
        writeFileSync(join(dir, `${key}.${i + 1}.out`), r.out ?? '')
        writeFileSync(join(dir, `${key}.${i + 1}.exit`), String(r.exit ?? 0))
      })
    },
    countOf(key) {
      const f = join(dir, `${key}.count`)
      return existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0
    },
    // 起動した偽の listen の PID（起動順）。live: true は生きているものだけ
    eventPids({ live = false } = {}) {
      const f = join(dir, 'event.pids')
      const pids = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(Number) : []
      if (!live) return pids
      return pids.filter((pid) => {
        try {
          process.kill(pid, 0)
          return true
        } catch {
          return false
        }
      })
    },
    calls() {
      return readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean)
    },
    env(extra = {}) {
      return { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_STUB_DIR: dir, SNAPSHOT_SYNTH_JQ: SYNTH_JQ, ...extra }
    },
  }
  for (const [k, v] of Object.entries(routes)) stub.set(k, v)
  return stub
}

// 複数ページを返す経路（rules・check-runs・status・statuses・reviews）の応答を『ページの配列』の JSON で書くフィクスチャ用。
// 実際の gh api --paginate は、ページごとの JSON を 1 行ずつ連ねて出す（--slurp なし）。この変換が各ページを 1 行にする。
// 配列でない応答（HTTP エラー本文・壊れた JSON）はそのまま返す。
const PAGED_KEYS = new Set(['rules', 'check-runs', 'status', 'statuses', 'reviews', 'local-workflows'])
export function createObserveStubPages(routes = {}) {
  const convert = (key, spec) => {
    if (!PAGED_KEYS.has(key)) return spec
    const one = (r) => {
      try {
        const v = JSON.parse(r.out ?? '')
        return Array.isArray(v) ? { ...r, out: v.map((p) => JSON.stringify(p)).join('\n') + '\n' } : r
      } catch {
        return r
      }
    }
    return Array.isArray(spec) ? spec.map(one) : one(spec)
  }
  return createObserveStub(Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, convert(k, v)])))
}

// PrObserveSnapshot の GraphQL 応答（graphql-snapshot の out）を明示して組み立てる。ページ分割・取得失敗・形の崩れを再現するテスト用。
//   contexts: { nodes, next }（next は次ページの endCursor。無ければ最後のページ）。rollup: null で statusCheckRollup が null の応答
//   commitOid: 最新コミットの oid（既定は head と同じ。違えば取得失敗の応答）
export const ctxRun = (databaseId, name, status, conclusion = null, app = { databaseId: 15368, slug: 'github-actions' }) => ({
  __typename: 'CheckRun', databaseId, name, status, conclusion, checkSuite: { app },
})
export const ctxStatus = (context, state, createdAt = '2026-01-01T00:00:00Z') => ({ __typename: 'StatusContext', context, state, createdAt })
export function snapshotResponse({
  state = 'OPEN', head, mergeable = 'MERGEABLE', headRefName = 'feat/x', baseRefName = 'main', isCrossRepository = false, commitOid = head,
  contexts = { nodes: [] }, rollup, reviews, threads, errors,
}) {
  const conn = (c) => ({ pageInfo: { hasNextPage: c.next != null, endCursor: c.next ?? null }, nodes: c.nodes })
  const pr = {
    state, headRefOid: head, mergeable, headRefName, baseRefName, isCrossRepository,
    commits: { nodes: [{ commit: { oid: commitOid, statusCheckRollup: rollup === null ? null : { contexts: conn(contexts) } } }] },
  }
  if (reviews) pr.reviews = conn(reviews)
  if (threads) pr.reviewThreads = conn(threads)
  return JSON.stringify({ ...(errors ? { errors } : {}), data: { repository: { pullRequest: pr } } })
}

// BaseChecks の GraphQL 応答（graphql-base-checks の out）を組み立てる。ref: null でブランチが無い応答、target: 'Tree' などで Commit でない応答、
// rollup: null で statusCheckRollup が null の応答、contexts: { nodes, next } でページ分割（ctxRun・ctxStatus で nodes を作る）、errors で errors つきの応答
export function baseChecksResponse({ oid, contexts = { nodes: [] }, rollup, ref, target = 'Commit', errors }) {
  const conn = (c) => ({ pageInfo: { hasNextPage: c.next != null, endCursor: c.next ?? null }, nodes: c.nodes })
  const node = target === 'Commit' ? { __typename: 'Commit', oid, statusCheckRollup: rollup === null ? null : { contexts: conn(contexts) } } : { __typename: target, oid }
  return JSON.stringify({ ...(errors ? { errors } : {}), data: { repository: { ref: ref === null ? null : { target: node } } } })
}
