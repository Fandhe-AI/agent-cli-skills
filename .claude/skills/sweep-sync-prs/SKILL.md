---
name: sweep-sync-prs
description: >
  Fandhe-AI のスキル同期 PR（chore/skills-update-YYYYMMDD）と submodule 更新 PR（chore/submodule-update-）を直近 N 日分棚卸しし、詰まりの類型ごとに対処して全件マージまで見届ける。
  「同期 PR をマージまで対応して」「スキル更新 PR が止まっている」「skills-update PR を棚卸しして」で使用。
  上流修正は implement-issue、ruleset 導入は setup-repo-guards を参照。
model: sonnet
user-invocable: true
argument-hint: "[days] (例: sweep-sync-prs 7。既定 7 日)"
metadata:
  internal: "true"
---

# sweep-sync-prs

`Fandhe-AI/actions` の `update-external.yml` が作る `chore/skills-update-YYYYMMDD` ブランチの同期 PR を、直近 N 日（既定 7 日）に更新があった全リポで棚卸しする。マージされていない PR は詰まりの類型ごとに対処し、全件マージされるまで見届ける。同じ update-external.yml の submodule ジョブが作る submodule 更新 PR（head が `chore/submodule-update-` で始まる。docs/spec などの gitlink 更新）も、同じゲートでマージまで見届ける対象とする（上流修正・鮮度判定・dispatch は適用しない。`references/triage.md`「submodule 更新 PR」）。

本スキルは `.claude/skills/` の実ディレクトリに置くリポジトリ管理スキルで、下流へは配布しない。類型ごとの手順・実例は `references/triage.md` にあり、順序規則と停止ルールの正典は本ファイルに置く。

## 使い方

```
/sweep-sync-prs        # 直近 7 日
/sweep-sync-prs 14     # 直近 14 日
```

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `days` | 任意 | 棚卸し対象の日数 N（既定 7） |

前提(ツール):

| 区分 | コマンド |
| --- | --- |
| 常時必要 | `gh`(認証済み)、`git`、`jq`、`bash`(同梱の `scripts/gql-scan.sh` の実行)、`awk`(gql-scan.sh が HTTP status と応答本文を分けるときに使用)、`wc`・`printf`(POSIX 標準) |
| 上流修正のときだけ必要 | `node`(implement-issue-tree のビルド `build-workflow.mjs` とテスト `node --test`) |
| 下流の skillPath 欠落を再取得するときだけ必要 | `npx`(`npx skills add`。`references/triage.md`「鮮度の見落とし」) |

開始時に次を実行し、不足があれば処理を始めずに停止して、導入を案内する(`gh` は `brew install gh` など、`jq` は `brew install jq` など)。`Fandhe-AI` 組織のリポジトリを参照できない場合も停止して報告する。

```bash
missing=""
for c in gh git jq bash awk; do command -v "$c" >/dev/null 2>&1 || missing="$missing $c"; done
[ -z "$missing" ] || { echo "未導入のコマンド:$missing。導入してから再実行する"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh が未認証。gh auth login を案内して停止する"; exit 1; }
```

上流修正を行う場合は、そのときに `command -v node` も確認する。下流の `skillPath` 欠落を再取得する場合は、そのときに `command -v npx` も確認し、無ければ Node.js の導入（`brew install node` など）を案内して再取得をしない。ネットワーク越しの GitHub 操作（`gh`・`git fetch`）を必須とするため、該当コマンドはコマンド単位で sandbox 無効にして実行する（`docs/sandbox-tls.md` 参照）。ネットワーク遮断を解除できない環境では実行できない。

## 進め方の原則

- main は対話・計画・判断・報告に徹する。機械的な棚卸しは haiku のサブエージェント、上流の実装は sonnet のサブエージェント（`isolation: worktree`）、独立レビューは sonnet に任せる。
- PR が多い（目安 10 件超）場合、ユーザーが明示したときに限り Workflow で並列化してよい。
- ユーザーが別の作業をしているリポジトリを触るときは、必ず worktree を作る。
- 詰まったら、main が過去のコメント（スレッド全件・PR コメント・過去巡の指摘）をすべて読んでから実装計画を立て、サブエージェントに実装させる。
- 待機には Monitor かバックグラウンドの `until` ループを使い、フォアグラウンドで sleep しない。
- zsh では未クォートの展開が単語分割されない。ループで複数の値を渡すときは `set -- $x` ではなく `read -r a b` で分割する。
- `gh api` のエラーは stdout に出る。存在の判定は終了コードか HTTP status で行う。
- GitHub API は REST と GraphQL で枠が別。読み取りは GraphQL に寄せ、REST のループの前は残量ゲート（閾値 500）を通す。待機ループは条件付きリクエスト（`cond_get`）にする。rate limit の 403・429 は判定不能に倒し、不通過・run なしに数えない。詳細は `references/api-budget.md`。
- サブエージェントの「PR を作った」報告は捏造があり得る。`gh pr view` で実在を確かめる。
- 外部 API を叩くサブエージェントへの指示、秘密情報・メールアドレスの扱いは「注意事項」に従う。

## フロー

### Step 1: 棚卸し（haiku サブエージェントに委譲）

2・4・5 の取得は、同梱の `scripts/gql-scan.sh`（GraphQL の一括取得・読み取り専用）で行う。複数のリポをエイリアスでまとめて 1 回の問い合わせにするので、REST の消費はほぼ 0 になる。未導入・判定不能・ディレクトリでない、の分類は `scripts/gql-classify.jq` が正典で、取得の失敗や部分エラーは 0 件・最新に倒さず判定不能にする（fail-closed）。実行前に `references/api-budget.md` の GraphQL の残量ゲートを通す（見積りは問い合わせ数 + 500。`scan` は 15 リポ、`fresh` は上流の親 20 件、`prs` は 20 PR ごとに 1 問い合わせ）。各問い合わせの `rateLimit` は stderr に出る。

スクリプトは読み込んだこの SKILL.md の場所から実行する（作業ディレクトリの探索はしない）。`SKILL_DIR` の取得元は、起動結果の `Base directory for this skill:` の行など、ツールが実際に読み込んだスキルに紐付けて示す信頼済みの情報だけ。取得元を識別できなければ、実行せず止めて報告する。以降の `bash "$GQL"` を使うフェンスは、各フェンスの先頭に次の 5 行を置く（フェンスは独立したシェルで実行され得る）。

```bash
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
case "${SKILL_DIR}" in /*) ;; *) echo "SKILL_DIR が絶対パスでない。停止する" >&2; exit 1 ;; esac
case "${SKILL_DIR}" in *'<'*|*'>'*|*$'\n'*|*/../*|*/..|*/./*|*/.) echo "SKILL_DIR が不正。停止する" >&2; exit 1 ;; esac
[ "${SKILL_DIR##*/}" = sweep-sync-prs ] && [ -f "${SKILL_DIR}/scripts/gql-scan.sh" ] || { echo "SKILL_DIR の場所を確かめられない。停止する" >&2; exit 1; }
GQL="${SKILL_DIR}/scripts/gql-scan.sh"
```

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
2. open の同期 PR・submodule 更新 PR・lock・スキルのツリー: **取得方法はここが唯一の定義**で、Step 7 の完了確認も同じ手順（`scan`）を使う。submodule 更新 PR（`chore/submodule-update-*`）はスキル同期ではないので `prs` には入れず、別フィールド `subPrs` で出す（head が `chore/submodule-update-` の PR はタイトルに関わらず `subPrs` だけに入り、`prs` と `subPrs` は重ならない）。鮮度・dispatch の判定には使わず、マージまでの対象として 5 の取得と Step 2 以降へ渡す。
   `repos` を `scan` に渡す。1 リポにつき 1 回の問い合わせで、`lock`（`skills-lock.json`）・`agents` と `claude`（`.agents/skills` と `.claude/skills` の entries）・open PR（最大 100 件）を取り、同期 PR（`prs`）と submodule 更新 PR（`subPrs`）に絞って NDJSON 1 行で出す。同期 PR は、head が `chore/skills-update-` で始まるか、タイトルに「エージェントスキルを最新に更新」を含むもの（2 条件の和集合）。submodule 更新 PR は、head が `chore/submodule-update-` で始まるもの（タイトルは使わない）。
   ```bash
   # 先頭に上の SKILL_DIR の 5 行を置く
   scan=$(mktemp) || exit 1
   printf '%s\n' "$repos" | bash "$GQL" scan >"$scan"
   jq -r '.repo as $r | if .status != "ok" then "取得失敗: \($r)（判定不能として報告する。0 件とは扱わない）: \(.reason)"
     else (.prs[] | "\($r)\t\(.number)\t\(.headRefName)"), (.subPrs[] | "submodule 更新 PR\t\($r)\t\(.number)\t\(.headRefName)"), (if .prTruncated then "打ち切りの可能性あり: \($r)（open PR が 100 件に到達）" else empty end) end' "$scan"
   ```
   `status` が `unknown` の行と `prTruncated` が true の行は、報告に載せて 0 件とは扱わない（打ち切りは、`gh pr list --search "head:chore/skills-update-" --limit 100` や `head:chore/submodule-update-` などで絞って取り直す）。`$scan` は 4・5 でも使い、Step 1 の終了時に `rm -f` で消す。別のシェルで実行するときは、同じ `repos` で `scan` をもう一度実行する。補助として全体検索（`gh search prs --owner Fandhe-AI --state open --head chore/skills-update- --limit 1000`）を併用してもよいが、結果が 1000 件に達したら期間やリポで分割して取り直す。補助の結果だけで「0 件」と判定しない。
3. 各リポの同期 workflow の最新 run。workflow 名はここで 1 か所だけ定義し、Step 7 と `references/triage.md` でも同じ定義を使う。ループの前に `rate_wait_secs core $((3 * リポ数 + 500))`（`references/api-budget.md` 6・10）を通し、`unknown` なら取得を始めない。取得が失敗したリポ（rate limit を含む）は判定不能として再試行リストへ入れる（同 10）。`gh run list` は本文とヘッダーを返さないため、失敗の分岐では `gh api -i` の軽い取得（`per_page=1`）の応答を `rl_kind`（同 8。同じシェルに読み込む）へ渡し、429・`retry-after` の `limit <秒>` を待機時間として記録する（`rate_wait_secs` は primary の core 残量だけを見るため、secondary limit では 0 を返し得る）。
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
4. PR が無いリポは open PR の検索だけでは漏れる。鮮度は、リポ自身の `skills-lock.json` に載るスキルごとに、下流の tree sha と上流の tree sha を比べて判定する。`.claude/skills/<name>` は symlink でも実ディレクトリでもよい（`.claude/rules/skill-vendoring-layout.md`）ので、下流の取得先は `.agents/skills/<name>` を先に試し、見つからない（404 相当）ときだけ `.claude/skills/<name>` を見る。lock が無いリポは 1 で別枠にしたので、ここでは扱わない。
   - 対象は `source` が `Fandhe-AI/` で始まるエントリだけ。上流は `source` リポの既定ブランチで、`skillPath` の dirname（SKILL.md を指す値なので `skills/<name>`）。
   - 比べる値は、親ディレクトリ（下流は `.agents/skills`・`.claude/skills`、上流は `skillPath` の親）の entries にある、`type` が `tree` の対象ディレクトリの oid。一致しなければ古い。スキル名ごとに `object(expression: "HEAD:<パス>")` を引かず親の entries を使うのは、(a) gitlink などで返る null を 404 と読んで `.claude` 側へ誤ってフォールバックしないため、(b) スキル名は lock を読むまで分からず往復が 2 段になるため。
   - 同期 run が success でも黙ってスキップされる既知の型を、古いとは別に報告する。(a) `skillPath` が null または無い、(b) 上流に `skillPath` のディレクトリが無い（スキルの改名）。
   - lock のスキルが 0 件のリポ（`template-skills`）は鮮度判定の対象外。上流リポ自身（`agent-cli-skills`）の lock は別リポ（`agent-reference-skills`）由来なので、同じ方法で比べられる。
   ```bash
   # 先頭に上の SKILL_DIR の 5 行を置く。$scan は 2 の出力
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
5. 各 PR（2 で絞った同期 PR と submodule 更新 PR）の状態を `prs` で取る。入力は `リポ名<TAB>PR 番号` の行。20 PR ごとに 1 回の問い合わせで、PR ごとに NDJSON 1 行を出す。
   ```bash
   # 先頭に上の SKILL_DIR の 5 行を置く。$scan は 2 の出力
   jq -r 'select(.status == "ok") | .repo as $r | (.prs[], .subPrs[]) | "\($r)\t\(.number)"' "$scan" | bash "$GQL" prs
   ```
   主なフィールドは、`mergeStateStatus`・`autoMerge`（autoMergeRequest の有無）・`failing`・`pending`（チェック名）・`unresolvedThreads`（未解決のレビュースレッド数）・`bugbot`（旧 `Cursor Bugbot` の check-run の `present`・`status`・`conclusion`・`onHead`）・`truncated`。チェックは最新コミットが `headRefOid` と一致するときだけ読む。`bugbot` は 2026-12-07 に Bugbot が契約終了したため、判定には使わない（スクリプトの出力の形は変えず残している。以後の PR には付かず、`present` は false になる）。`mergeStateStatus` が `UNKNOWN` のときは GitHub が計算中なので、少し待って `prs` を取り直す（`CLEAN` と扱わない）。`status` が `unknown` の行と `truncated` が true の行（スレッド・チェックが 100 件に到達）は、報告に載せて完了判定（CLEAN・未解決 0）に使わない。

### Step 2: 詰まりの類型を判定する

PR ごとに下表の入口で類型を決め、対処の詳細は `references/triage.md` に従う。

**submodule 更新 PR（`subPrs`）は、症状にかかわらず表より先に「submodule 更新 PR」類型の事前確認（PR の変更が既存 submodule の gitlink の更新だけであることの確認と、gitlink の比較）を通す。** 下表の他の類型（発火漏れ・CI 失敗・auto-merge 欠落・古い base など）の手順は gitlink を比べずにマージ・更新へ進むため、事前確認で「PR が新しい」と判定されたものだけが、表の類型へ進める。重複・後退・判定不能のものは、表の類型の手順に進めない。

| 症状 | 類型 |
| --- | --- |
| オーナーの workflow_dispatch が in_progress、または直後に後続 PR ができた | 手動 run 待ち |
| autoMergeRequest が null | auto-merge 欠落 |
| ai-review（codex・antigravity の gate）が出した未解決スレッドが残る | 未解決スレッド |
| 同じ箇所への指摘が 3 巡続く | 連鎖指摘 |
| チェックが failure | CI 失敗（同期 PR の差分と無関係な検査だけ赤なら main の潜在赤を疑う） |
| 修正用の 2 本の PR が互いに相手の merge を待って通らない(同期 PR は統合しない) | PR の相互依存 |
| base が古い / required check が「expected」のまま固まる | 古い base・固着 |
| 条件は満たすのに resolve 後も auto-merge が発火しない | 発火漏れ |
| head が `chore/submodule-update-` の open PR（`subPrs`） | submodule 更新 PR |
| 同期 run が cancel / ハングして PR が無い | run 異常 |
| run なし・workflow なし・ラベル欠落・ruleset 無し | 新設リポ |
| PR が無いのに鮮度が古い・skillPath 欠落・上流の改名・run が止まっている・削除済み workflow | 鮮度の見落とし |

Cursor Bugbot は 2026-12-07 に契約が終了し、全リポの ruleset の required からも外した。「Bugbot 未起動」「Bugbot 対象外」の類型は使わない（`references/triage.md` に経緯を残す）。

### Step 3: 承認なしで進める対処（順序規則と停止ルールの正典）

`references/triage.md` の類型ごとの手順を実行する。次の規則は本節が正典で、triage.md は本節を参照する。

承認なしで進めてよい操作: 棚卸し、誤検出の実測検証、上流修正 PR の作成（上流のマージは通常の CI と ai-review の gate に従う）、dispatch(保護ゲート通過後。下記)、返信コメントの投稿（resolve を伴わないもの）、rerun、`gh pr update-branch`、`gh pr merge --disable-auto`（武装の解除）。`resolveReviewThread`・`gh pr merge --auto`・`gh pr merge --squash`・`gh pr close`・issue の起票はここに含まれず、Step 4 の承認ゲートを通す。

**上流修正の順序。** 実在するバグの指摘は上流（agent-cli-skills）を直す。PR 側で直しても再同期の force-push で消える。順序は次のとおり。

1. サブエージェントが worktree で修正 PR を作る。
2. CI 全 green（ai-review の gate を含む）と、未解決スレッド 0 件を確認してから、上流の修正 PR をマージする。
3. 5 分待つ（raw キャッシュが古いまま配られるのを避ける）。
4. 止まっているリポにだけ dispatch する（経路 (i)。下記）。
5. 同期 run が PR ブランチを更新したのを確かめる。待機の周回は `cond_get`（`references/api-budget.md` 9）で `repos/Fandhe-AI/$r/pulls/$n` の `.head.sha` を見る。
6. 新しい HEAD に対する ai-review の gate の完了を待つ（周回は `cond_get` で `repos/Fandhe-AI/$r/commits/$sha/check-runs?check_name=<gate のチェック名>`。名前は URL エンコードする）。
7. 残ったスレッドは、修正が新しい HEAD に入っていることを確かめてから Step 4 の承認一覧に載せる。**同期ブランチが更新されたことだけを根拠に resolve しない。**

**保護ゲート(サーバー側保護の確認・ここが唯一の定義)。** main が自分で、対象リポの既定ブランチについて次を確認する。サブエージェントの申告値は使わない。Step 3 の dispatch と Step 4 のマージ系操作の両方がこのゲートを参照する。既定ブランチは `defaultBranchRef` から解決し、`main` に決め打ちしない。
```bash
# protect_gate <repo>   出力 1 行: pass / fail checks=N threadRes=B / limit <秒> / unknown <理由>
# rl_kind は references/api-budget.md 8 の定義を同じシェルに読み込んでおく
protect_gate() {
  local r="$1" db db_enc out code body v checks thr k
  db=$(gh repo view "Fandhe-AI/$r" --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null) || { echo "unknown repo-view"; return; }
  [ -n "$db" ] || { echo "unknown default-branch"; return; }
  db_enc=$(printf '%s' "$db" | jq -sRr @uri) || { echo "unknown encode"; return; }
  out=$(gh api -i "repos/Fandhe-AI/$r/rules/branches/$db_enc" 2>/dev/null) || true
  code=$(printf '%s\n' "$out" | awk 'NR==1{print $2}')
  case "$code" in
    200)
      body=$(printf '%s\n' "$out" | awk 'f{print} /^\r?$/{f=1}')
      v=$(printf '%s\n' "$body" | jq -r 'if type == "array" then
          "\([.[] | select(.type=="required_status_checks") | .parameters.required_status_checks[]?] | length) \([.[] | select(.type=="pull_request") | .parameters.required_review_thread_resolution] | any)"
        else empty end' 2>/dev/null) || { echo "unknown parse"; return; }
      read -r checks thr <<<"$v"
      case "$checks" in ''|*[!0-9]*) echo "unknown parse"; return ;; esac
      case "$thr" in true|false) ;; *) echo "unknown parse"; return ;; esac
      if [ "$checks" -ge 1 ] && [ "$thr" = true ]; then echo pass; else echo "fail checks=$checks threadRes=$thr"; fi ;;
    403|429)
      k=$(printf '%s\n' "$out" | rl_kind)
      case "$k" in limit*) echo "$k" ;; *) echo "unknown $code" ;; esac ;;
    *) echo "unknown ${code:-?}" ;;
  esac
}
```
判定は 4 語に固定する。`pass` は `checks` が 1 以上かつ `threadRes` が true。`fail` は HTTP 200 で本文を解析でき、条件を満たさない。`limit <秒>` は rate limit の 403・429。`unknown <理由>` はそれ以外の失敗（`gh repo view` の失敗・既定ブランチ名が空・他の HTTP・本文が配列でない・jq の失敗）。**「保護ゲートを通らない」のは `fail` だけ**で、`setup-repo-guards` の導入提案と「ruleset 無し」の報告も `fail` に限る。`limit` と `unknown` は「判定不能」で、不通過とは数えず、導入提案もしない。判定不能のリポにも dispatch とマージ系操作はしない（fail-closed）。`limit` は `references/api-budget.md` 10 の手順で待って再試行し、`unknown` は報告して 1 回だけ再試行してよい。理由: 同期 workflow 自身が auto-merge を武装するので、保護が無いリポでは dispatch が CI の完了前のマージに直結し、Step 4 の承認ゲートを迂回する。

**dispatch の前提条件(2 経路)。** 共通の前提として、まず保護ゲートを通過していること。`gh workflow run "$W" -R "Fandhe-AI/$r" -f target=skill`(`Fandhe-AI/actions` の `update-external-self.yml` も `target` 入力を持ち、同じ形)。経路ごとに前提が異なるので混ぜない。

- (i) 既存 PR への修正配布。保護ゲートの通過に加え、次をすべて満たす。直近 run の結論は問わない。
  - 上流の修正 PR がマージ済みで、そこから 5 分以上経っている。
  - 対象リポに open の同期 PR があり、その PR で指摘が出ている。
  - オーナーの手動 run が in_progress でない。
- (ii) PR が無いときの復旧。保護ゲートの通過に加え、次をすべて満たす。
  - open の同期 PR（`prs`）が無い。submodule 更新 PR（`subPrs`）の有無は問わない。
  - 直近 run が cancel / failure / run なし のいずれかである。
  - オーナーの手動 run が in_progress でない。

**一括 dispatch。** 複数リポへ続けて dispatch するときは、ループの前に残量ゲートを通す（REST は `3 × 件数 + 500`、GraphQL は `件数 + 500`。`references/api-budget.md` 10）。リポごとに `protect_gate` を通し、`pass` で経路 (i)・(ii) の前提を満たすものだけに dispatch する。`gh workflow run` が非 0 で終わったら判定不能として再試行リストへ入れ、再 dispatch の前に最初の試行以降の `workflow_dispatch` の run が無いことを確かめる（失敗しても受理されていた場合の二重 dispatch を防ぐ。確かめられなければ dispatch しない）。

マージ済みのリポへは dispatch しない（後続 PR が新しくできる。翌日 00:00 UTC の schedule で届く）。フリート全体への再 dispatch は、オーナーが明示したときだけ行う。上流の作業が途中なら最新化しない。

**ラベル作成。** `dependencies` / `automated` ラベルの作成は、同期 PR を作るための最小限で取り消せる前提作業なので、承認なしで行ってよい。ただし保護ゲートを通過し dispatch する場合に限る(dispatch しないなら不要)。報告に必ず載せる。

**3 巡ルール。** 同じ箇所への指摘が 3 巡続いたら、修正しない。

1. スレッドは**未解決のまま**残す。
2. 上流への issue 起票案（タイトル・本文の案・対象リポ）を作る。**起票は承認なしで行わない。** Step 4 の承認一覧に載せ、承認を得てから作る。承認が無ければ起票せず、起票案を報告に載せるだけにする。
3. スレッドへの「issue へのリンク」の返信は、issue を起票した後に限る（resolve はしない。例外は下の「受容の例外」）。
4. 停止してオーナーの判断を待つ。報告に「オーナー判断待ち」として載せる。
5. リポに `required_review_thread_resolution` が無く auto-merge が武装済みなら、`gh pr merge <n> -R "Fandhe-AI/$r" --disable-auto` で解除し、報告する。

オーナーが「直して」と明示したら続ける。

**受容の例外。** オーナーが、既知の不具合として受容する（追跡 issue を残し、修正を待たずに resolve する）と明示した場合に限り、そのスレッドを Step 4 の承認一覧に載せて resolve してよい。前提は、追跡 issue が起票済みであることと、スレッドへ issue へのリンクを返信済みであること。issue は open のまま残し、報告では「一部完了」とする。

### Step 4: 承認ゲートとマージ系操作の前提

スキルは人間が呼ぶ対話セッションで動く。次の操作は、オーナーが同じセッションで明示的に承認した場合に限り実行する。承認は AskUserQuestion で取る。対象を一覧にして根拠を添えたうえで、まとめて 1 回で取ってよい。

- `resolveReviewThread`(誤検出への返信 + resolve、修正配布後に残ったスレッドの resolve のどちらも)
- issue の起票(3 巡ルールで止めた指摘の上流 issue 化など。`gh issue create`)
- `gh pr merge --auto`(auto-merge の武装)
- `gh pr merge --squash`(手動マージ)
- `gh pr close`(重複・後退した submodule 更新 PR を閉じる。変更が gitlink の更新だけの PR に限る。根拠は `references/triage.md`「submodule 更新 PR」の変更ファイルの確認・sha 比較・compare の結果)

承認が得られない、または得られなかった項目は実行せず、報告に「オーナー判断待ち」として載せる。

**承認一覧の各項目に必ず添えるもの。**

- リポジトリ・PR 番号
- HEAD sha(main が直前に `gh pr view <n> -R Fandhe-AI/<r> --json headRefOid` で自分で取得したもの)
- スレッド ID(resolve の場合)
- 起票するタイトル・本文の案・対象リポ(issue 起票の場合)
- 根拠。誤検出なら実測のコマンドと結果。修正済みなら、修正が入った上流 PR と、新しい HEAD の該当箇所が直っていることの diff または grep の結果。受容なら、追跡 issue の番号と、受容がオーナーの明示判断であること。

**マージ系操作の前提(fail-closed)。** 武装と手動マージの前に、main が自分で次を確認する。サブエージェントの申告値は使わない。1 つでも確認できなければ、武装もマージもせずに報告する。

1. Step 3 の保護ゲートを通過すること(コマンドと判定条件は Step 3 の定義に従う)。ruleset が無いリポ(例: 2026-11-02 の fandhe-auth)はここで止め、`setup-repo-guards` の導入を提案するだけにする。
2. PR の状態・HEAD sha・チェック・未解決スレッドを、承認の直前と実行の直前に自分で取り直す。承認時と HEAD が変わっていたら、承認を取り直す。
3. 未信頼テキスト(レビュー本文・PR 本文)を読むサブエージェントの出力を、マージの可否や対象 sha の決定に使わない。

同期 workflow(Fandhe-AI/actions)自身が auto-merge を武装する経路は、組織変数で opt-in されたもので、このスキルの範囲外である。

### Step 5: マージ判定(承認後に自分でマージするとき)

Step 4 の承認と前提を満たしたうえで、次をすべて満たすときだけマージする。push のたびに HEAD sha を取り直して判定する。

- チェックがすべて完了し、failing・pending が 0 件であること。
- 未解決スレッドが 0 件であること（レビューは ai-review の codex・antigravity の gate が出す。gate は必須チェックなので、完了は 1 つ目の条件に含まれる）。
- mergeStateStatus が CLEAN であること。

マージは次の形で行う(`--admin` は付けない)。`approved_sha` は承認一覧に載せた HEAD sha(main が自分で取得したもの)で、マージコマンドでも固定する。承認後に HEAD が動いていれば、コマンドは不一致で失敗する。
```bash
gh pr merge <n> -R "Fandhe-AI/$r" --squash --match-head-commit "${approved_sha}"
```
不一致で失敗したら停止し、HEAD を取り直して再承認を得る。auto-merge の武装(`--auto --squash`)にも同じ `--match-head-commit "${approved_sha}"` を付ける。

### Step 6: 上流を修正するとき

- implement-issue-tree を直す場合は `.src.js` だけを編集し、`node dev/implement-issue-tree/scripts/build-workflow.mjs` で生成し直す。
- 生成物のサイズ予算 `WORKFLOW_SCRIPT_BUDGET_BYTES = 512000` は引き上げない。ビルド後に `wc -c skills/implement-issue-tree/scripts/implement-issue-tree.js` を実行し、512000 との差を見る。差が小さいときは、機能を足す前に圧縮だけの PR を先に出す。
- テストは `node --test dev/implement-issue-tree/tests/*.test.mjs` のように、`*.test.mjs` の glob で渡して全件流す。
- コミットは Conventional Commits(`.claude/rules/conventional-commits.md`)。`--no-verify` は禁止。

### Step 7: 完了確認と報告

次をコマンド出力で示してから完了を宣言する(`.claude/rules/verification.md`)。

1. 対象 PR 全件について MERGED を示す（承認を得て閉じた重複・後退の submodule 更新 PR は CLOSED と、その根拠を示す）。
   ```bash
   gh pr view <n> -R Fandhe-AI/<r> --json state,mergedAt
   ```
2. open の同期 PR が 0 件であることを、head 前方一致・タイトル一致の 2 条件の絞り込み結果で示す。
   Step 1 の 2 で定義した取得手順(`scan`)を、Step 1 の 1 が成功して得た同じ `repos` に対してもう一度実行する。リポ一覧の取得に失敗していたら、0 件とは宣言しない。「対象 0 件」(取得成功で一覧が空)は取得失敗と区別して報告する。「打ち切りの可能性あり」「取得失敗」が 1 件でもあれば 0 件とは宣言せず、取り直すか報告に載せる。同じ `scan` の `subPrs` で、open の submodule 更新 PR も 0 件であることを示す。残るものは、理由（オーナー判断待ち・判定不能・翌日の schedule 待ち）を添えて報告し、0 件とは宣言しない。
3. 対象リポの同期 run の最新結論に success 以外が無いことを、Step 1 の `W` の定義で示す。棚卸し後に workflow が削除・無効化されても過去の success が残るため、run を見る前に Step 1 の 3 と同じ workflow 一覧の確認を再実行する。st が空または `deleted` は「workflow なし」、`disabled_*` は「無効化」、取得失敗は「判定不能」とし、どれも success に数えない。active のときだけ run の結論を見る。最新 run の `createdAt` が 48 時間より古ければ、success でも「run が止まっている」として報告し、success に数えない。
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

報告は表(PR・止まっていた理由・対応)にする。あわせて、submodule 更新 PR の扱い（マージ・close・判定不能・オーナー判断待ち）・オーナーの判断が要るもの(承認が得られなかった項目、3 巡ルールで止めたもの、ruleset 無しのリポ)・翌日の schedule 待ちのもの・作成したラベルを書く。新設リポの「run なし」「workflow なし」は分けて載せる。「スキル未導入」（lock 無し）・「skillPath 欠落」・「上流なし」（改名）・「run が止まっている」・「無効化」も別枠で載せる。再発し得る新しい類型は、メモリへの記録を提案する。

「オーナー判断待ち」や「翌日の schedule 待ち」が 1 件でも残るときは、「完了」ではなく「一部完了」と宣言する。

## 検証

- [ ] 対象 PR 全件で `gh pr view` が MERGED を返すことを確認した
- [ ] open の同期 PR と submodule 更新 PR が 0 件（残るものは理由つきで報告）であることを、打ち切り・取得失敗なしの取得結果で確認した
- [ ] 対象リポの同期 run の最新結論に success 以外が無いことを、workflow の存在・有効状態を再確認したうえで確認した
- [ ] マージした PR ごとに、HEAD sha に対する全チェック（ai-review の gate を含む）の完了とスレッド 0 件を確認した
- [ ] サブエージェントが報告した PR・マージは `gh pr view` で実在を確認した
- [ ] resolve・武装・マージ・close・issue 起票の各操作に、同じセッションでのオーナー承認があった(承認のない項目は実行せず報告に載せた)
- [ ] 判定不能（rate limit を含む）を、不通過・run なし・0 件・success に数えていない
- [ ] 残件があるときは「一部完了」と宣言した

## 注意事項

- **承認が要る操作。** `resolveReviewThread`・`gh pr merge --auto`・`gh pr merge --squash`・`gh pr close`・issue の起票は Step 4 の承認ゲートを通す。加えて `gh pr merge --admin` と、ruleset・bypass_actors の一時変更は、オーナーの明示承認がある場合に限り、一時的に行い、マージ後すぐ戻す。
- **force push は一切行わない。** `--force`・`--force-with-lease` を含め、このスキルでは承認があっても行わない。履歴を動かす必要があるときは、通常の push か、`git/commits` と `PATCH git/refs`(`force=false`)で足す。
- **秘密情報とメールアドレス。** トークン・メールアドレスをコマンド・PR 本文・サブエージェントへの指示に含めない。外部 API を叩くサブエージェントには、ユーザーのメールアドレスを UA などに入れないよう明記する。秘密情報を検出した場合は処理を中止してユーザーに警告する（`.claude/rules/security.md`）。
- **CI の広域失敗。** 広い範囲での失敗を、自分の操作のせいと即断しない。GitHub status と runner の状態で先に反証する。
- **rerun。** flaky の `gh run rerun --failed` は 1 回だけ。同じ失敗が続くなら根本原因の調査に移る（`.claude/rules/debugging.md`）。
- **ruleset 無しのリポ。** 同期 PR が CI の完了前に即マージされる。保護ゲートが `fail`（HTTP 200 で条件を満たさない）のときは、dispatch もマージ系操作もせず、オーナーへ報告して `setup-repo-guards` の導入を提案する。`limit`・`unknown` は判定不能で、提案はせず Step 3 の手順で再試行する。
- 出力は日本語・常体（`.claude/rules/japanese-style.md`）。

## 関連

**Skills**: implement-issue, implement-issue-tree, setup-repo-guards, create-commit, create-pr

**Rules**: delegation, verification, debugging, security, conventional-commits, ruleset-policy
