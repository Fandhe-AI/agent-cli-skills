# gql-classify.jq: gql-scan.sh が使う GraphQL 応答の分類フィルタ（include 専用の純粋関数）。
# main-red-issue（Fandhe-AI/actions）の管理対象の判定と、監視ブランチの HEAD の push run による機械的な状態の判定の正典。
# 取得の失敗・部分エラー・打ち切りは判定不能に倒し、0 件・緑に数えない（fail-closed）。原因の類型（一時障害・OS 固有など）は
# ログを読まないと決まらないので、ここでは決めない（references/triage.md）。
# 使い方: jq -L <このディレクトリ> 'include "gql-classify"; ...'

# 入力は生の応答本文。バッチ全体の失敗なら理由、そうでなければ null。
def batch_failure($code):
  (try fromjson catch null) as $b
  | if ($code | test("^2[0-9][0-9]$") | not) then "HTTP \(if $code == "" then "?" else $code end)"
    elif ($b | type) != "object" then "応答が JSON でない"
    elif ($b.data | type) != "object" then "data が無い"
    elif ([$b.errors[]? | select(((.path | type) != "array") or ((.path | length) == 0))] | length) > 0 then "path の無い error"
    elif ([$b.errors[]? | select(.type == "RATE_LIMITED")] | length) > 0 then "RATE_LIMITED"
    else null end;

# 入力はパース済みの応答。error が指すエイリアス名の集合。
def alias_errors:
  [.errors[]? | .path[0] | select(type == "string")] | unique;

# 未信頼の文字列を TSV の行へ出す前の無害化。タブ・改行・制御文字を含む値は行を分断できるため出さない。
def safe: if type == "string" and test("[\\x00-\\x1f\\x7f]") then "(不正な値)" else . end;

# 入力はラベル名。main-red-issue のラベル main-red:<workflow の ID>（数字 1〜15 桁。小文字にして比べる）なら ID、違えば null。
def label_id:
  if type != "string" then null
  else ([ascii_downcase | capture("^main-red:(?<id>[0-9]{1,15})$")] | .[0].id) // null end;

# 入力は本文。main-red-issue.sh の meta と同じ規則で、先頭のメタデータの行の配列か null を返す。
# 1 行目が $marker と完全に一致し、2 行目から種別の目印か起票元の目印と完全に一致する行が途切れるまで。行は \n で分け、
# 行末の \r を除く。引用・コードブロック・途中の行・前後に文字のある目印は読まない。
def meta($marker):
  ((. // "") | split("\n") | map(rtrimstr("\r"))) as $l
  | if $l[0] != $marker then null
    else reduce $l[1:][] as $x ({open: true, lines: []};
        if .open and ($x == "<!-- main-red-kind:failure -->" or $x == "<!-- main-red-kind:unverified -->"
            or ($x != "" and ($x | sub("<!-- main-red-by:[0-9]{1,15}-[0-9]{1,15} -->"; "")) == ""))
        then .lines += [$x] else .open = false end)
      | .lines end;

# 入力は meta の結果。failure / unverified / none。
def kind_of:
  (. // []) as $m
  | if any($m[]; . == "<!-- main-red-kind:failure -->") then "failure"
    elif any($m[]; . == "<!-- main-red-kind:unverified -->") then "unverified"
    else "none" end;

# 入力は題名。「<ブランチ> の CI が失敗: …」「<ブランチ> の CI が検証されないまま終了: …」のブランチ。読めなければ null。
# 題名は表示用で管理対象の判定には使わない。監視ブランチを知る手段がほかに無いので、ブランチ名だけをここから読む。
def title_branch:
  if type != "string" then null
  else ([capture("^(?<b>[A-Za-z0-9._/-]{1,200}) の CI が(失敗|検証されないまま終了): ")] | .[0].b) // null end
  | if . != null and ((startswith("/")) or (endswith("/")) or contains("..") or contains("//")) then null else . end;

# 入力は本文。通知した時点の run の ID（本文の「- 実行: …/actions/runs/<ID>」）。参考の値で、現在の判定には使わない。
def notified_run_id:
  [(. // "") | split("\n")[] | rtrimstr("\r")
    | capture("^- 実行: https://github\\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/actions/runs/(?<id>[0-9]{1,20})$")
    | .id] | .[0] // null;

# 入力は issue のノード。$id はラベルの workflow の ID。管理対象かどうかと、判定に使う値だけを返す（本文は出さない）。
def issue_info($id):
  ("<!-- main-red-issue:\($id) -->") as $marker
  | (.body | meta($marker)) as $m
  | ((.author.__typename == "Bot") and (.author.login == "github-actions")) as $bot
  | {
      number, createdAt, workflowId: $id,
      title: (.title | safe),
      managed: ($bot and $m != null),
      why: (if ($bot | not) then "作成者が github-actions[bot] でない"
            elif $m == null then "本文の 1 行目が main-red-issue:\($id) の目印と一致しない"
            else null end),
      kind: ($m | kind_of),
      branch: (.title | title_branch),
      notifiedRunId: (.body | notified_run_id)
    };

def unknown_row($r; $why): {repo: $r, status: "unknown", reason: $why};

# 入力は生の応答本文。リポジトリごとに 1 つの object を出す。
def scan_rows($repos; $code):
  . as $raw
  | batch_failure($code) as $f
  | if $f != null then ($repos[] | unknown_row(.; "バッチ全体の失敗: \($f)"))
    else
      ($raw | fromjson) as $b
      | ($b | alias_errors) as $ae
      | range(0; $repos | length) as $i
      | $repos[$i] as $r
      | $b.data["r\($i)"] as $x
      | if ($ae | index("r\($i)")) != null or $x == null or ($x.labels | type) != "object" or (($x.labels.nodes | type) != "array")
        then unknown_row($r; "取得エラー")
        else
          [$x.labels.nodes[] | (.name | label_id) as $id | select($id != null) | {id: $id, issues: .issues}] as $ls
          | {
              repo: $r, status: "ok",
              defaultBranch: ($x.defaultBranchRef.name // null | safe),
              labels: [$ls[] | .id],
              issues: [$ls[] | .id as $id | .issues.nodes[]? | issue_info($id)],
              truncated: (($x.labels.pageInfo.hasNextPage == true)
                or any($ls[]; (.issues | type) != "object" or .issues.pageInfo.hasNextPage == true))
            }
        end
    end;

# 入力は scan の行を slurp した配列。runs で取る (リポ, ブランチ) の重複なしの集合（管理対象の issue があるものだけ）。
def run_targets:
  [.[] | select(.status == "ok") | .repo as $r
    | .issues[] | select(.managed and .branch != null) | {repo: $r, branch}] | unique;

def suite_row:
  {
    workflowId: (.workflowRun.workflow.databaseId // null | if . == null then null else tostring end),
    workflowName: (.workflowRun.workflow.name // null | safe),
    runId: (.workflowRun.databaseId // null | if . == null then null else tostring end),
    event: (.workflowRun.event // null),
    branch: (.branch.name // null),
    status, conclusion,
    failing: [.checkRuns.nodes[]? | .name | safe],
    failingTruncated: (.checkRuns.pageInfo.hasNextPage == true)
  };

# 入力は生の応答本文。$keys は {repo, branch} の配列（エイリアス b<添字> と対応）。
def run_rows($keys; $code):
  . as $raw
  | batch_failure($code) as $f
  | if $f != null then ($keys[] | . + {status: "unknown", reason: "バッチ全体の失敗: \($f)"})
    else
      ($raw | fromjson) as $b
      | ($b | alias_errors) as $ae
      | range(0; $keys | length) as $i
      | $keys[$i] as $k
      | $b.data["b\($i)"] as $x
      | if ($ae | index("b\($i)")) != null or $x == null then $k + {status: "unknown", reason: "取得エラー"}
        elif $x.ref == null then $k + {status: "unknown", reason: "ブランチが無い"}
        elif ($x.ref.target.__typename != "Commit") or (($x.ref.target.checkSuites.nodes | type) != "array")
        then $k + {status: "unknown", reason: "HEAD がコミットでない"}
        else
          $x.ref.target as $c
          | $k + {
              status: "ok", head: $c.oid, committedDate: $c.committedDate,
              suites: [$c.checkSuites.nodes[] | select(.workflowRun != null) | suite_row],
              suitesTruncated: ($c.checkSuites.pageInfo.hasNextPage == true)
            }
        end
    end;

# 入力は失敗した check run の名前の配列。OS の手がかり（表示用。類型の判定には使わない）。
def os_hint: [.[] | ascii_downcase | scan("macos|windows|ubuntu|linux")] | unique;

# 入力は scan の行を slurp した配列。$runs は run_rows の出力の配列。管理対象の issue ごとに機械的な状態を 1 つ返す。
# 対象の run は、workflow ID・event（push）・ブランチ（同じ sha が別ブランチにもあり得る）が一致する suite のうち run ID 最大のもの。
# 状態: 緑・close 待ち / 実行中 / 失敗 / 未検証 / HEAD に run なし / 管理対象外 / 判定不能
def judge($runs):
  ($runs | map({key: (.repo + "\t" + .branch), value: .}) | from_entries) as $rm
  | .[] | . as $row | .repo as $r
  | if .status != "ok" then {repo: $r, number: null, state: "判定不能", reason: .reason}
    else
      (if .truncated then {repo: $r, number: null, state: "判定不能", reason: "打ち切りの可能性（ラベル 20 件または issue 20 件に到達）"} else empty end),
      (.issues[] | . as $is | {repo: $r, number, workflowId, kind, branch, notifiedRunId} as $base
        | if (.managed | not) then $base + {state: "管理対象外", reason: .why}
          elif .branch == null then $base + {state: "判定不能", reason: "題名から監視ブランチを読めない"}
          else
            $rm[$r + "\t" + .branch] as $x
            | if $x == null then $base + {state: "判定不能", reason: "run を取得していない"}
              elif $x.status != "ok" then $base + {state: "判定不能", reason: "run の取得: \($x.reason)"}
              elif $x.suitesTruncated then $base + {state: "判定不能", reason: "HEAD の check suite が 50 件を超える"}
              else
                ([$x.suites[] | select(.workflowId == $is.workflowId and .event == "push" and .branch == $is.branch and .runId != null)]
                  | sort_by(.runId | tonumber) | last) as $s
                | ($base + {head: $x.head}) as $b2
                | if $s == null then $b2 + {state: "HEAD に run なし", reason: "HEAD に workflow \($is.workflowId) の push run が無い（paths・skip ci・作り直し）"}
                  elif $s.status != "COMPLETED" then $b2 + {state: "実行中", runId: $s.runId, runStatus: $s.status}
                  elif $s.conclusion == "SUCCESS" then $b2 + {state: "緑・close 待ち", runId: $s.runId,
                    notify: [$x.suites[] | select(.event == "workflow_run") | "\(.workflowName // "?")=\(.conclusion // .status)"]}
                  elif $s.conclusion == "FAILURE" then $b2 + {state: "失敗", runId: $s.runId, failing: $s.failing,
                    failingTruncated: $s.failingTruncated, os: ($s.failing | os_hint)}
                  elif ($s.conclusion | type) != "string" or $s.conclusion == "" then $b2 + {state: "判定不能", runId: $s.runId, reason: "完了しているのに conclusion が無い"}
                  else $b2 + {state: "未検証", runId: $s.runId, conclusion: $s.conclusion, failing: $s.failing} end
              end
          end)
    end;

# judge の結果を「リポ<TAB>issue<TAB>状態<TAB>workflow ID<TAB>run ID<TAB>詳細」の行にする。
def judge_lines($runs):
  judge($runs)
  | [ .repo, (if .number == null then "-" else "#\(.number)" end), .state, (.workflowId // "-"), (.runId // "-"),
      ([ (if .reason then .reason else empty end),
        (if .conclusion then "conclusion=\(.conclusion)" else empty end),
        (if .runStatus then "status=\(.runStatus)" else empty end),
        (if (.failing // []) != [] then "failing=\(.failing | join(","))" else empty end),
        (if .failingTruncated then "failing は打ち切り" else empty end),
        (if (.os // []) != [] then "os=\(.os | join(","))" else empty end),
        (if (.notify // []) != [] then "notify=\(.notify | join(","))" else empty end),
        (if .kind then "kind=\(.kind)" else empty end)
      ] | join(" ")) ]
  | map(tostring | safe) | join("\t");

# 入力は生の応答本文。$keys は {repo, number} の配列（エイリアス i<添字> と対応）。
def issue_rows($keys; $code):
  . as $raw
  | batch_failure($code) as $f
  | if $f != null then ($keys[] | . + {status: "unknown", reason: "バッチ全体の失敗: \($f)"})
    else
      ($raw | fromjson) as $b
      | ($b | alias_errors) as $ae
      | range(0; $keys | length) as $i
      | $keys[$i] as $k
      | $b.data["i\($i)"].issue as $x
      | if ($ae | index("i\($i)")) != null or $x == null or ($x.state | type) != "string"
        then $k + {status: "unknown", reason: "取得エラー"}
        else $k + {status: "ok", state: $x.state, stateReason: $x.stateReason, closedAt: $x.closedAt} end
    end;
