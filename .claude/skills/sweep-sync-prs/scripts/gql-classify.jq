# gql-classify.jq: gql-scan.sh が使う GraphQL 応答の分類フィルタ（include 専用の純粋関数）。
# null とエラーの区別（未導入・判定不能・ディレクトリでない）の正典で、取得失敗は 0 件・最新に倒さない（fail-closed）。
# 使い方: jq -L <このディレクトリ> 'include "gql-classify"; ...'

def is_sha: type == "string" and test("^[0-9a-f]{40}$");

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

# 入力は lock の object 値。state は none（lock なし）/ ok / unknown。
def lock_state:
  if . == null then {state: "none"}
  elif ((type != "object") or (.__typename != "Blob")) then {state: "unknown", reason: "lock が Blob でない"}
  elif (.isTruncated == true) or (.isBinary == true) or ((.text | type) != "string") then {state: "unknown", reason: "lock の本文を取得できない"}
  else
    (try (.text | fromjson) catch null) as $j
    | if ($j | type) == "object" and ($j.skills | type) == "object" then {state: "ok", skills: $j.skills}
      else {state: "unknown", reason: "lock が JSON でない、または skills が無い"} end
  end;

def valid_row:
  (.name | test("^[A-Za-z0-9._-]+$")) and .name != "." and .name != ".."
  and ((.src | ltrimstr("Fandhe-AI/")) as $rn | ($rn | test("^[A-Za-z0-9._-]+$")) and $rn != "." and $rn != "..")
  and ((.sp | type) == "string") and (.sp | test("^[A-Za-z0-9._/-]*$"))
  and ((.sp | startswith("/")) | not) and ((.sp | contains("//")) | not)
  and (((.sp | split("/")) | any(. == "..")) | not);

# 入力は lock の skills。source が Fandhe-AI/ 以外の文字列のエントリは対象外にする。
# 値が object でない・source が文字列でない壊れたエントリは捨てず、ok=false の行として残す（fail-closed）。
def lock_rows:
  to_entries
  | map(select(((.value | type) != "object") or ((.value.source | type) != "string") or (.value.source | startswith("Fandhe-AI/")))
    | if ((.value | type) != "object") or ((.value.source | type) != "string")
      then {name: .key, src: "", sp: "", ok: false}
      else {name: .key, src: .value.source, sp: (.value.skillPath // "")} | .ok = valid_row end);

# 入力は親ディレクトリの object 値（Tree / null）。sha・"404"・"unknown ..." のいずれか 1 つ。
def tree_lookup($name):
  if . == null then "404"
  elif ((type != "object") or (.__typename != "Tree") or ((.entries | type) != "array")) then "unknown notree"
  else
    [.entries[] | select(.name == $name)] as $m
    | if ($m | length) == 0 then "404"
      elif ($m | length) == 1 and $m[0].type == "tree" then (if ($m[0].oid | is_sha) then $m[0].oid else "unknown oid" end)
      else "unknown type" end
  end;

# 入力は skillPath（SKILL.md を指す値）。上流のスキルディレクトリの親と名前。判定できなければ null。
def up_target:
  split("/") as $s
  | if ($s | length) < 2 then null
    else {parent: ($s[:-2] | join("/")), base: $s[-2], dir: ($s[:-1] | join("/"))} end;

def is_sync_pr:
  (.headRefName | startswith("chore/skills-update-")) or (.title | contains("エージェントスキルを最新に更新"));

# submodule 更新 PR は head だけで判定する（タイトルは使わない）。scan_rows は prs から除き、subPrs にだけ入れる（2 つは重ならない）。
def is_submodule_pr:
  .headRefName | startswith("chore/submodule-update-");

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
      | if ($ae | index("r\($i)")) != null or $x == null or ($x.pullRequests | type) != "object" then unknown_row($r; "取得エラー")
        else {
          repo: $r, status: "ok",
          lock: $x.lock, agents: $x.agents, claude: $x.claude,
          prs: [$x.pullRequests.nodes[]? | select(is_sync_pr and (is_submodule_pr | not)) | {number, headRefName, title}],
          subPrs: [$x.pullRequests.nodes[]? | select(is_submodule_pr) | {number, headRefName, title}],
          prTruncated: (($x.pullRequests.pageInfo.hasNextPage) == true)
        } end
    end;

# 入力は scan の行を slurp した配列。上流で引く (src, parent) の重複なしの集合。
def needed:
  [.[] | select(.status == "ok") | (.lock | lock_state) as $ls | select($ls.state == "ok")
    | $ls.skills | lock_rows[] | select(.ok and .sp != "")
    | (.sp | up_target) as $t | select($t != null)
    | {src, parent: $t.parent}] | unique;

# 入力は生の応答本文。$keys は {src, parent} の配列（エイリアス u<添字> と対応）。
def upstream_rows($keys; $code):
  . as $raw
  | batch_failure($code) as $f
  | if $f != null then ($keys[] | . + {err: true, reason: "バッチ全体の失敗: \($f)"})
    else
      ($raw | fromjson) as $b
      | ($b | alias_errors) as $ae
      | range(0; $keys | length) as $i
      | $keys[$i] as $k
      | $b.data["u\($i)"] as $x
      | if ($ae | index("u\($i)")) != null or $x == null then $k + {err: true, reason: "取得エラー"}
        else $k + {err: false, tree: $x.p} end
    end;

# 入力は scan の行を slurp した配列。$ups は upstream_rows の出力の配列。"リポ名<TAB>判定" の文字列を出す。
# lock 由来の文字列を判定行へ埋め込む前の無害化。タブ・改行・制御文字を含む値は行を分断できるため出さない。
def safe: if type == "string" and test("[\\x00-\\x1f\\x7f]") then "(不正な名前)" else . end;

def fresh_lines($ups):
  ($ups | map({key: (.src + "\t" + .parent), value: .}) | from_entries) as $u
  | .[] | . as $row | .repo as $r
  | (
    if .status != "ok" then "判定不能: \(.reason | safe)"
    else
      (.lock | lock_state) as $ls
      | if $ls.state == "none" then "スキル未導入（lock なし）"
        elif $ls.state == "unknown" then "判定不能: \($ls.reason | safe)"
        else
          ($ls.skills | lock_rows) as $rows
          | if ($rows | length) == 0 then "対象スキルなし"
            else
              $rows[] | . as $s | ($s.name | safe) as $n | ($s.src | safe) as $src
              | if ($s.ok | not) then "判定不能 \($n) lock の値が不正"
                elif $s.sp == "" then "skillPath欠落 \($n) \($src)"
                else
                  ($s.sp | up_target) as $t
                  | if $t == null then "判定不能 \($n) skillPath の形式が不正"
                    else
                      $u[$s.src + "\t" + $t.parent] as $e
                      | if $e == null or $e.err then "判定不能 \($n) 上流 取得エラー"
                        else
                          ($e.tree | tree_lookup($t.base)) as $up
                          | if $up == "404" then "上流なし \($n) \($src):\($t.dir | safe)"
                            elif ($up | startswith("unknown")) then "判定不能 \($n) 上流 \($up)"
                            else
                              ($row.agents | tree_lookup($s.name)) as $a
                              | (if $a == "404" then ($row.claude | tree_lookup($s.name)) else $a end) as $d
                              | if $d == "404" or ($d | startswith("unknown")) then "判定不能 \($n) 下流 \($d)"
                                elif $up == $d then "最新 \($n)"
                                else "古い \($n) 上流 \($up[:7]) 下流 \($d[:7])" end
                            end
                        end
                    end
                end
            end
        end
    end
  ) | "\($r)\t\(.)";

# 入力は pullRequest の object。
def pr_summary:
  . as $p
  | ($p.commits.nodes[0].commit // null) as $c
  | ($c != null and $c.oid == $p.headRefOid) as $onHead
  | (if $onHead then ($c.statusCheckRollup.contexts.nodes // []) else [] end) as $ctx
  | {
      status: "ok",
      headRefOid: $p.headRefOid,
      mergeStateStatus: $p.mergeStateStatus,
      autoMerge: ($p.autoMergeRequest != null),
      failing: [$ctx[] | if .__typename == "CheckRun" then select(.status == "COMPLETED" and (.conclusion | IN("FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"))) | .name
        elif .__typename == "StatusContext" then select(.state | IN("FAILURE", "ERROR")) | .context else empty end],
      pending: [$ctx[] | if .__typename == "CheckRun" then select(.status != "COMPLETED") | .name
        elif .__typename == "StatusContext" then select(.state | IN("PENDING", "EXPECTED")) | .context else empty end],
      checksTotal: ($ctx | length),
      onHead: $onHead,
      unresolvedThreads: ([$p.reviewThreads.nodes[]? | select(.isResolved == false)] | length),
      bugbot: (([$ctx[] | select(.__typename == "CheckRun" and .name == "Cursor Bugbot")] | first) as $bb
        | {present: ($bb != null), status: ($bb.status // null), conclusion: ($bb.conclusion // null), onHead: $onHead}),
      truncated: ((($p.reviewThreads.pageInfo.hasNextPage) == true) or (($c.statusCheckRollup.contexts.pageInfo.hasNextPage) == true))
    };

# 入力は生の応答本文。$keys は {repo, number} の配列（エイリアス p<添字> と対応）。
def pr_rows($keys; $code):
  . as $raw
  | batch_failure($code) as $f
  | if $f != null then ($keys[] | . + {status: "unknown", reason: "バッチ全体の失敗: \($f)"})
    else
      ($raw | fromjson) as $b
      | ($b | alias_errors) as $ae
      | range(0; $keys | length) as $i
      | $keys[$i] as $k
      | $b.data["p\($i)"].pullRequest as $x
      | if ($ae | index("p\($i)")) != null or $x == null then $k + {status: "unknown", reason: "取得エラー"}
        else $k + ($x | pr_summary) end
    end;
