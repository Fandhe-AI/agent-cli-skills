# 棚卸しの取得手順と判定（Step 1 の 1〜5・Step 7 の 3・前提・報告・検証）

`SKILL.md` Step 1 の詳細。取得コマンドの実行前に該当節を読む。このファイルは `SKILL.md` があるディレクトリ（`SKILL_DIR`）基準の絶対パスで読み、作業ディレクトリ側の同名ファイルは読まない。フェンスの先頭に置く「SKILL_DIR の 5 行」は `SKILL.md` Step 1 のフェンスをそのまま使う。順序規則・停止ルール・fail-closed の要点は `SKILL.md` が正典。

## 1. 対象リポ

1. 対象リポ: `gh repo list Fandhe-AI --limit 300 --no-archived --json name,pushedAt` のうち、`pushedAt` が N 日以内のもの。結果を改行区切りの変数 `repos` に入れる（以降の手順で共通に使う）。`days` は数字だけであることを確かめてから渡す。
   ```bash
   case "$days" in ''|*[!0-9]*) echo "days は整数で指定する"; exit 1 ;; esac
   raw=$(gh repo list Fandhe-AI --limit 300 --no-archived --json name,pushedAt) \
     || { echo "リポ一覧の取得に失敗。判定不能として停止する"; exit 1; }
   total=$(printf '%s\n' "$raw" | jq length) \
     || { echo "リポ一覧の解析に失敗。判定不能として停止する"; exit 1; }
   repos=$(printf '%s\n' "$raw" | jq -r --argjson d "$days" '(now - ($d * 86400)) as $c | .[] | select((.pushedAt | fromdateiso8601) >= $c) | .name') \
     || { echo "リポ一覧の絞り込みに失敗。判定不能として停止する"; exit 1; }
   [ "$total" -lt 300 ] || echo "打ち切りの可能性あり: 取得 ${total} 件が limit に到達"
   [ -n "$repos" ] || echo "対象 0 件: 取得は成功したが直近 ${days} 日に更新のあるリポが無い（取得失敗ではない）"
   ```
   `gh` と `jq` の終了コードを段ごとに確認し、取得失敗を空の一覧にしない。失敗したときは停止して「判定不能」と報告する。取得に成功して一覧が空なら、「対象 0 件」と明示して報告し、取得失敗と区別する。一覧が 300 件に達したら打ち切りの可能性があるので、その旨を報告する。以降の手順と Step 7 が `repos` を使うのは、この取得が成功したときに限る。
   続けて、`repos` を 2 の `scan` に渡す。`lock` が null（既定ブランチに `skills-lock.json` が無い。エラーなしの null）のリポは「スキル未導入」として別枠で報告し、3（workflow）と 4（鮮度）の判定対象から外す。`status` が `unknown` のリポ（リポの取得エラー・バッチ全体の失敗）は「判定不能」とし、未導入にしない。

## 2. open の同期 PR・submodule 更新 PR・lock・スキルのツリー

2. open の同期 PR・submodule 更新 PR・lock・スキルのツリー: 取得方法の定義は `SKILL.md` Step 1 の 2 が正典（Step 7 の完了確認も同じ `scan`）で、ここはその実行コマンドと分類の詳細。submodule 更新 PR（`chore/submodule-update-*`）はスキル同期ではないので `prs` には入れず、別フィールド `subPrs` で出す（head が `chore/submodule-update-` の PR はタイトルに関わらず `subPrs` だけに入り、`prs` と `subPrs` は重ならない）。鮮度・dispatch の判定には使わず、マージまでの対象として 5 の取得と Step 2 以降へ渡す。
   `repos` を `scan` に渡す。1 リポにつき 1 回の問い合わせで、`lock`（`skills-lock.json`）・`agents` と `claude`（`.agents/skills` と `.claude/skills` の entries）・open PR（最大 100 件）を取り、同期 PR（`prs`）と submodule 更新 PR（`subPrs`）に絞って NDJSON 1 行で出す。同期 PR は、head が `chore/skills-update-` で始まるか、タイトルに「エージェントスキルを最新に更新」を含むもの（2 条件の和集合）。submodule 更新 PR は、head が `chore/submodule-update-` で始まるもの（タイトルは使わない）。
   ```bash
   # 先頭に `SKILL.md` Step 1 の SKILL_DIR の 5 行を置く
   scan=$(mktemp) || exit 1
   printf '%s\n' "$repos" | bash "$GQL" scan >"$scan"
   jq -r '.repo as $r | if .status != "ok" then "取得失敗: \($r)（判定不能として報告する。0 件とは扱わない）: \(.reason)"
     else (.prs[] | "\($r)\t\(.number)\t\(.headRefName)"), (.subPrs[] | "submodule 更新 PR\t\($r)\t\(.number)\t\(.headRefName)"), (if .prTruncated then "打ち切りの可能性あり: \($r)（open PR が 100 件に到達）" else empty end) end' "$scan"
   ```
   `status` が `unknown` の行と `prTruncated` が true の行は、報告に載せて 0 件とは扱わない（打ち切りは、`gh pr list --search "head:chore/skills-update-" --limit 100` や `head:chore/submodule-update-` などで絞って取り直す）。`$scan` は 4・5 でも使い、Step 1 の終了時に `rm -f` で消す。別のシェルで実行するときは、同じ `repos` で `scan` をもう一度実行する。補助として全体検索（`gh search prs --owner Fandhe-AI --state open --head chore/skills-update- --limit 1000`）を併用してもよいが、結果が 1000 件に達したら期間やリポで分割して取り直す。補助の結果だけで「0 件」と判定しない。

## 3. 各リポの同期 workflow の最新 run

3. 各リポの同期 workflow の最新 run。workflow 名 `$W` の定義は `SKILL.md` Step 1 の 3 が正典（Step 7 と `references/triage.md` も同じ定義）で、ここはその実行コマンドと分類の詳細。ループの前に `rate_wait_secs core $((3 * リポ数 + 500))`（`references/api-budget.md` 6・10）を通し、`unknown` なら取得を始めない。取得が失敗したリポ（rate limit を含む）は判定不能として再試行リストへ入れる（同 10）。`gh run list` は本文とヘッダーを返さないため、失敗の分岐では `gh api -i` の軽い取得（`per_page=1`）の応答を `rl_kind`（同 8。同じシェルに読み込む）へ渡し、429・`retry-after` の `limit <秒>` を待機時間として記録する（`rate_wait_secs` は primary の core 残量だけを見るため、secondary limit では 0 を返し得る）。
   `gh run list --workflow` は、workflow ファイルを削除したリポでも過去の run を返して終了コード 0 になる。run を見る前に、`$W` が既定ブランチに存在し有効かを workflow 一覧で確かめる。
   ```bash
   W=$([ "$r" = actions ] && echo update-external-self.yml || echo update-external.yml)
   st=$(gh api "repos/Fandhe-AI/$r/actions/workflows" --paginate \
     --jq ".workflows[] | select(.path==\".github/workflows/$W\") | .state") \
     || { k=$(gh api -i "repos/Fandhe-AI/$r/actions/workflows?per_page=1" 2>/dev/null | rl_kind); echo "判定不能: ${r}（workflow 一覧の取得失敗。${k}）"; continue; }
   # st が空または deleted なら「workflow なし」、active 以外（disabled_*）なら「無効化」。active のときだけ run を見る
   runs=$(gh run list --workflow "$W" -R "Fandhe-AI/$r" -L 1 --json conclusion,status,createdAt) \
     || { k=$(gh api -i "repos/Fandhe-AI/$r/actions/workflows?per_page=1" 2>/dev/null | rl_kind); echo "判定不能: ${r}（run 一覧の取得失敗。run なしにしない。${k}）"; continue; }
   printf '%s\n' "$runs"
   ```
   結論を次に分類する。「run 0 件」（終了コード 0・出力が空）と「workflow なし」（一覧に `$W` が無い）は別の分類にする。
   - success / failure / cancelled / in_progress
   - run なし（workflow はあるが run 0 件）
   - workflow なし / 無効化（`disabled_*`）（報告のみ。ラベル作成・dispatch はしない。`references/triage.md`「新設リポ」）
   - run が止まっている（最新 run の `createdAt` が 48 時間より古い。schedule は日次のため、結論が success でも success に数えない）

## 4. 鮮度の判定

4. PR が無いリポは open PR の検索だけでは漏れる。鮮度は、リポ自身の `skills-lock.json` に載るスキルごとに、下流の tree sha と上流の tree sha を比べて判定する。`.claude/skills/<name>` は symlink でも実ディレクトリでもよい（`.claude/rules/skill-vendoring-layout.md`）ので、下流の取得先は `.agents/skills/<name>` を先に試し、見つからない（404 相当）ときだけ `.claude/skills/<name>` を見る。lock が無いリポは 1 で別枠にしたので、ここでは扱わない。
   - 対象は `source` が `Fandhe-AI/` で始まるエントリだけ。上流は `source` リポの既定ブランチで、`skillPath` の dirname（SKILL.md を指す値なので `skills/<name>`）。
   - 比べる値は、親ディレクトリ（下流は `.agents/skills`・`.claude/skills`、上流は `skillPath` の親）の entries にある、`type` が `tree` の対象ディレクトリの oid。一致しなければ古い。スキル名ごとに `object(expression: "HEAD:<パス>")` を引かず親の entries を使うのは、(a) gitlink などで返る null を 404 と読んで `.claude` 側へ誤ってフォールバックしないため、(b) スキル名は lock を読むまで分からず往復が 2 段になるため。
   - 同期 run が success でも黙ってスキップされる既知の型を、古いとは別に報告する。(a) `skillPath` が null または無い、(b) 上流に `skillPath` のディレクトリが無い（スキルの改名）。
   - lock のスキルが 0 件のリポ（`template-skills`）は鮮度判定の対象外。上流リポ自身（`agent-cli-skills`）の lock は別リポ（`agent-reference-skills`）由来なので、同じ方法で比べられる。
   ```bash
   # 先頭に `SKILL.md` Step 1 の SKILL_DIR の 5 行を置く。$scan は 2 の出力
   bash "$GQL" fresh <"$scan"
   ```
   出力は 1 行 1 判定で、`リポ名<TAB>判定` の形。判定は `最新 <スキル>`・`古い <スキル> 上流 <sha7> 下流 <sha7>`・`skillPath欠落 <スキル> <source>`・`上流なし <スキル> <source>:<パス>`・`判定不能 …`・`スキル未導入（lock なし）`・`対象スキルなし`。null とエラーの扱いは次のとおり。
   | 取得結果 | 扱い |
   | --- | --- |
   | エラーなしの null（ファイル・親ディレクトリが無い） | lock は「スキル未導入」、親は 404 相当（下流は `.claude` へフォールバック、上流は「上流なし」） |
   | 親が Tree でない・名前の一致がディレクトリでない（blob・symlink・commit） | 判定不能。`.claude` 側へフォールバックしない |
   | lock が Blob でない・切り詰め・バイナリ・JSON でない・`skills` が無い | 判定不能 |
   | `errors[]` の `path` が指すエイリアス（リポの取得エラー・権限なし） | そのリポだけ判定不能（`scan`）。上流のリポは「判定不能 … 上流 取得エラー」 |
   | HTTP 403・429・5xx・`RATE_LIMITED`・JSON でない応答・`path` の無い error | バッチ内の全リポが判定不能。残量を確かめてから再実行する（`references/api-budget.md`） |

   lock 由来の値（スキル名・source・`skillPath`）は許可リストで検証してから使い、検証に通らない行は「判定不能」にする。問い合わせ本文には値を埋め込まず、GraphQL 変数で渡す。取得に失敗した行は 0 件・最新・古いのどれにも数えない（fail-closed）。リポジトリ自体の取得エラーは、従来の REST（404 を「未導入」「上流なし」にした）と違い判定不能にする。lock に `implement-issue-tree` があるリポに限り、補助判定として `implement-issue-tree.js` の blob sha を `origin/main` と比べてもよい（`git fetch origin` のうえ `git rev-parse origin/main:skills/implement-issue-tree/scripts/implement-issue-tree.js` と、下流の `.agents/skills/implement-issue-tree/scripts/implement-issue-tree.js` の `.sha`）。

## 5. 各 PR の状態

5. 各 PR（2 で絞った同期 PR と submodule 更新 PR）の状態を `prs` で取る。入力は `リポ名<TAB>PR 番号` の行。20 PR ごとに 1 回の問い合わせで、PR ごとに NDJSON 1 行を出す。
取得コマンド（`prs`）は `SKILL.md` Step 1 の 5 のフェンスにある。
   主なフィールドは、`mergeStateStatus`・`autoMerge`（autoMergeRequest の有無）・`failing`・`pending`（チェック名）・`unresolvedThreads`（未解決のレビュースレッド数）・`truncated`。チェックは最新コミットが `headRefOid` と一致するときだけ読む。`mergeStateStatus` が `UNKNOWN` のときは GitHub が計算中なので、少し待って `prs` を取り直す（`CLEAN` と扱わない）。`status` が `unknown` の行と `truncated` が true の行（スレッド・チェックが 100 件に到達）は、報告に載せて完了判定（CLEAN・未解決 0）に使わない。

## 前提のツール

前提(ツール):

| 区分 | コマンド |
| --- | --- |
| 常時必要 | `gh`(認証済み)、`git`、`jq`、`bash`(同梱の `scripts/gql-scan.sh` の実行)、`awk`(gql-scan.sh が HTTP status と応答本文を分けるときに使用)、`wc`・`printf`(POSIX 標準) |
| 上流修正のときだけ必要 | `node`(implement-issue-tree のビルド `build-workflow.mjs` とテスト `node --test`) |
| 下流の skillPath 欠落を再取得するときだけ必要 | `npx`(`npx skills add`。`references/triage.md`「鮮度の見落とし」) |

上流修正を行う場合は、そのときに `command -v node` も確認する。下流の `skillPath` 欠落を再取得する場合は、そのときに `command -v npx` も確認し、無ければ Node.js の導入（`brew install node` など）を案内して再取得をしない。ネットワーク越しの GitHub 操作（`gh`・`git fetch`）を必須とするため、該当コマンドはコマンド単位で sandbox 無効にして実行する（`docs/sandbox-tls.md` 参照）。ネットワーク遮断を解除できない環境では実行できない。

## 報告の形

報告は表(PR・止まっていた理由・対応)にする。あわせて、submodule 更新 PR の扱い（マージ・close・判定不能・オーナー判断待ち）・オーナーの判断が要るもの(承認が得られなかった項目、3 巡ルールで止めたもの、ruleset 無しのリポ)・翌日の schedule 待ちのもの・作成したラベルを書く。新設リポの「run なし」「workflow なし」は分けて載せる。「スキル未導入」（lock 無し）・「skillPath 欠落」・「上流なし」（改名）・「run が止まっている」・「無効化」も別枠で載せる。再発し得る新しい類型は、メモリへの記録を提案する。

## 検証チェックリスト

- [ ] 対象 PR 全件で `gh pr view` が MERGED を返すことを確認した
- [ ] open の同期 PR と submodule 更新 PR が 0 件（残るものは理由つきで報告）であることを、打ち切り・取得失敗なしの取得結果で確認した
- [ ] 対象リポの同期 run の最新結論に success 以外が無いことを、workflow の存在・有効状態を再確認したうえで確認した
- [ ] マージした PR ごとに、HEAD sha に対する全チェックの完了とスレッド 0 件を確認した
- [ ] サブエージェントが報告した PR・マージは `gh pr view` で実在を確認した
- [ ] resolve・武装・マージ・close・issue 起票の各操作に、同じセッションでのオーナー承認があった(承認のない項目は実行せず報告に載せた)
- [ ] 判定不能（rate limit を含む）を、不通過・run なし・0 件・success に数えていない
- [ ] 残件があるときは「一部完了」と宣言した

## Step 7 の 3: 最新 run の再確認

`SKILL.md` Step 7 の 3 の取得コマンド。`rl_kind` は `api-budget.md` 8 の定義を同じシェルに読み込んでおく。

   ```bash
   W=$([ "$r" = actions ] && echo update-external-self.yml || echo update-external.yml)
   st=$(gh api "repos/Fandhe-AI/$r/actions/workflows" --paginate \
     --jq ".workflows[] | select(.path==\".github/workflows/$W\") | .state") \
     || { k=$(gh api -i "repos/Fandhe-AI/$r/actions/workflows?per_page=1" 2>/dev/null | rl_kind); echo "判定不能: ${r}（workflow 一覧の取得失敗。${k}）"; continue; }
   # st が空または deleted なら「workflow なし」、active 以外（disabled_*）なら「無効化」。active のときだけ run を見る
   runs=$(gh run list --workflow "$W" -R "Fandhe-AI/$r" -L 1 --json conclusion,createdAt) \
     || { k=$(gh api -i "repos/Fandhe-AI/$r/actions/workflows?per_page=1" 2>/dev/null | rl_kind); echo "判定不能: ${r}（run 一覧の取得失敗。success にしない。${k}）"; continue; }
   printf '%s\n' "$runs"
   ```
