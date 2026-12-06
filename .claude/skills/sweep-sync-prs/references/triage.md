# 同期 PR の詰まり類型と対処

`SKILL.md` Step 2 の類型ごとの詳細。順序規則・3 巡ルール・dispatch の 2 経路・承認ゲート・マージ系操作の前提は `SKILL.md` Step 3・4 が正典で、ここでは重複して書かず参照する。`$W` は `SKILL.md` Step 1 の定義を使う。日付つきの事例は実績であり、末尾の「→ 判断基準」を一般化した規則として使う。

resolve・`--auto` の武装・手動マージ・`gh pr close` は、いずれも `SKILL.md` Step 4 の承認一覧に載せ、オーナーの承認を得てから実行する。以下の各類型で「承認一覧に載せる」とあるのはこの意味である。

**submodule 更新 PR（`subPrs`）は、どの類型の症状でも先に「submodule 更新 PR」節の事前確認を通す。** 他の類型の手順（武装・`gh pr update-branch`・手動マージ・bypass でのマージなど）は gitlink を比べないため、「PR が新しい」と判定されたものだけが進める。重複・後退・判定不能のものは進めない。

## Bugbot 未起動

- 見分け方: required の `Cursor Bugbot` がチェック一覧に無く Expected のまま。
- 対処(承認不要): PR コメントとして `@cursor review` を投稿する(オーナー指示・2026-11-02)。
  ```bash
  gh pr comment <n> -R "Fandhe-AI/$r" --body "@cursor review"
  ```
- オーナーが既に投稿済みなら重ねない。
- 30 分ほど反応が無ければ、代替として `bugbot run` を PR コメントとして投稿する。
  - 事例: 2026-08-17 に `@cursor review` が効かず `bugbot run` で起動した。
  - → 判断基準: 先に `@cursor review` を試し、30 分反応が無いときだけ `bugbot run` に切り替える。

## 手動 run 待ち

- 見分け方: オーナーの workflow_dispatch が in_progress、または直後に後続 PR ができた。
- 対処: 待機する（周回は `api-budget.md` 9 の `cond_get` で `repos/Fandhe-AI/$r/actions/workflows/$W/runs?per_page=1` を見る）。重ねて dispatch しない。手動 run が作った後続 PR も、マージまで見届ける。

## auto-merge 欠落

- submodule 更新 PR は、先に「submodule 更新 PR」節の事前確認で「PR が新しい」と判定されたものだけが対象。
- 見分け方: PR はあるが autoMergeRequest が null。
- 対処: 次の順に進める。
  1. 失敗ログで原因を確かめる。複数リポのログ（`gh run view --log-failed`）を続けて取る前に、`api-budget.md` 10 の残量ゲートを通す。取得の失敗は判定不能とし、原因の断定に使わない。
  2. `SKILL.md` Step 4 のマージ系操作の前提(サーバー側強制の実測など)を、main が自分で確認する。確認できなければ武装せず報告する。
  3. 前提を満たしたら、承認一覧に載せる。承認を得たものだけ武装する。
     ```bash
     gh pr merge <n> -R "Fandhe-AI/$r" --auto --squash --match-head-commit "${approved_sha}"
     ```
     `approved_sha` は承認一覧に載せた HEAD sha(main が自分で取得したもの)。不一致で失敗したら停止し、HEAD を取り直して再承認を得る。
- 事例: 2026-11-02 の fandhe-frontend。同期 run の PR 作成ステップが GraphQL の一時エラーで失敗し、PR はできたが auto-merge の有効化が飛んだ。この日は承認ゲートを通さずに武装したが、現行の手順は上のとおりゲートつきである。
  - → 判断基準: PR があって autoMergeRequest が null なら、原因確認 → 前提確認 → 承認、の順を省略しない。

## 未解決スレッド(Bugbot / codex)

1. main が指摘を実測で検証する(承認不要)。jq や shell の挙動なら、実際のフィルタで再現を試す。
2. 誤検出なら、実測結果を引用した返信を付ける。返信だけなら承認は不要。本文は必ず変数で渡す(クエリ文字列へ埋め込まない)。`$thread_id` は `reviewThreads` の `id`。
   ```bash
   body='実測: printf "%s\n" "" | jq -s は [] を返し rc=0 になる。…'
   gh api graphql \
     -f query='mutation($t:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$t,body:$b}){comment{id}}}' \
     -f t="$thread_id" -f b="$body"
   ```
3. resolve は承認一覧に載せる。根拠として実測のコマンドと結果を添える。同じ PR に実在バグのスレッドが残っていないこと、Bugbot が現在の HEAD に対して完了していることも確かめる。承認を得たものだけ resolve する。
   ```bash
   gh api graphql \
     -f query='mutation($t:ID!){resolveReviewThread(input:{threadId:$t}){thread{isResolved}}}' \
     -f t="$thread_id"
   ```
4. 実在するバグなら、`SKILL.md` Step 3 の「上流修正の順序」に従う。配布後に残ったスレッドも、修正が新しい HEAD に入っていることを確かめてから承認一覧に載せる。
   - 事例: 2026-11-02 に skipLabels の「空出力で fail-closed」という High 指摘を、`printf '%s\n' "" | jq -s` が `[]`・rc=0 になると示して resolve し、3 件がマージされた。この日は承認ゲートを通さずに resolve したが、現行の手順は上のとおりゲートつきである。
   - → 判断基準: 指摘が jq・shell の挙動なら、実フィルタでの再現結果を引用できるときだけ誤検出と判定する。resolve には承認を取る。
   - 事例: 2026-12-04、上流修正（#1048）を再配布したら、team-hub #1894 の PROT スレッドを Bugbot が自分で resolve し、auto-merge まで進んだ。
     - → 判断基準: 再配布後は Bugbot の新 HEAD に対する完了を待ち、自己 resolve されたものは承認一覧に載せない。
   - 事例: 同日、再配布後の HEAD に、別の行への新しいスレッドが付いた（agent-specialist-skills #446 の ishist）。
     - → 判断基準: 再配布のたびにスレッドを取り直し、新しいスレッドは新しい巡として数える。

## 連鎖指摘

`SKILL.md` Step 3 の 3 巡ルールに従う(修正しない・スレッドは未解決のまま・issue 起票案を作って Step 4 の承認を得てから起票・起票後に限り issue へのリンクを返信・停止。承認が無ければ起票せず報告のみ)。

- 事例: 2026-12-04、3 巡ルールで上流 issue（#1047）にした既知のバグを、オーナー承認のうえ「既知のバグとして受容」して 10 スレッドを resolve した。auto-merge が即座に発火し、10 件がマージされた。
  - → 判断基準: 受容 resolve は `SKILL.md` Step 3「受容の例外」と Step 4 の承認一覧の根拠に従う（規則の本文は SKILL.md 側）。

## CI 失敗

- submodule 更新 PR は、先に「submodule 更新 PR」節の事前確認で「PR が新しい」と判定されたものだけが対象。
- まず main の CI(schedule / push)も同じ理由で落ちているかを確かめる。落ちているなら修正先は main。
  - 複数リポのログ取得は上の auto-merge 欠落と同じく、先に残量ゲートを通し、取得の失敗を原因の断定に使わない。
  - 例: RUSTSEC の新しい advisory は、依存の更新か、根拠付きの ignore(`deny.toml` と `.cargo/audit.toml` の両方)。
  - main を直したら、同期 PR は `gh pr update-branch` で CI を通し直す。
- **main の潜在赤**: 同期 PR だけが赤で、落ちた検査が同期 PR の差分と無関係（依存監査・clippy・examples など）なら、main 側の潜在赤を疑う。
  - 原因の例: 依存監査は lockfile・manifest・deny.toml を変えた PR だけで走る。main は緑のまま、新しい RustSec 勧告で赤になっていることがある。toolchain の更新（Rust の新版）で新しい clippy の lint が error になり、main への push で初めて表に出た例や、build-dir の構成変更で CI の後片づけスクリプトが壊れた例もある。
  - 対処: 同期 PR ではなく main を直す PR を出し、マージしてから `gh pr update-branch` で同期 PR を追いつかせる。
  - 勧告の ignore は、対象リポの規約に従い、所有者の承認と出典が要る。承認が無ければ「オーナー判断待ち」として報告する。
  - 同じ原因の潜在赤は、ほかの Rust リポにもあり得る。ほかのリポの main の CI も確かめる横断確認を、オーナーへ提案する。
  - → 判断基準: 同期 PR の差分と無関係な検査が落ちたら、PR 側を直さず、まず main の同じ検査を確かめる。
- flaky の既知類型は `gh run rerun --failed` を 1 回だけ行う。
  - advisory-db 401
  - OOM signal 9
  - ETXTBSY
  - browser test の p95 しきい値超過
  - runner の rustup 欠落
  - runner のディスク枯渇（`No space left on device`）
- `rerun` は以前に解決した reusable workflow の版で動く。新しい版で走らせたいときは、新しい push が要る。
- 広域失敗の扱いは `SKILL.md` 注意事項に従う(自分の操作のせいと即断しない)。

## 古い base・required check の固着

- submodule 更新 PR は、先に「submodule 更新 PR」節の事前確認で「PR が新しい」と判定されたものだけが対象。
- `gh pr update-branch` を試す。
- それでも解消しないときは、オーナーの承認を得て、同じ tree の空コミットで head を動かす。force push ではなく、`git/commits` で親を現在の HEAD・tree を同じにしたコミットを作り、`PATCH git/refs` を `force=false` で行う(早送りのみ許可される)。force push は承認があっても行わない(`SKILL.md` 注意事項)。
  ```bash
  tree=$(gh api "repos/Fandhe-AI/$r/git/commits/${sha}" --jq .tree.sha)
  new=$(gh api "repos/Fandhe-AI/$r/git/commits" -f message="chore: CI 再起動用の空コミット" -f tree="$tree" -f "parents[]=${sha}" --jq .sha)
  gh api -X PATCH "repos/Fandhe-AI/$r/git/refs/heads/${branch}" -f sha="$new" -F force=false
  ```
  `sha` は main が取得した現在の HEAD sha、`branch` は PR の head ブランチ。

## PR の相互依存(循環)

- 見分け方: 2 本の PR が、互いに相手が main に入らないと通らない。
  - 事例: 勧告を受容する PR A が依存監査で赤く、依存を更新する PR B は A の受容が main に無いと通らない。
- 対象: 2 本とも、同期 workflow が更新しない修正用のブランチ(main を直す PR)である場合だけ。
  - 同期 PR(`chore/skills-update-*`)は、統合先にも取り込み元にもしない。同期 PR の変更は再同期の force-push で消え、統合後の待機中に同期が走ると修正が失われるため。
  - 片方が同期 PR なら統合しない。修正 PR を先に main へ入れ、その後に同期 PR を `gh pr update-branch` で追いつかせる。
- 対処: 修正用のブランチ同士で、片方をもう一方へ取り込み、1 本の PR で通す。
  1. 通常のマージコミット（`git merge --no-ff`）で取り込む。メッセージは `-F` で渡す。force push はしない（`SKILL.md` 注意事項）。
  2. 残す側の PR の本文とタイトルに、両方の変更と経緯を追記する。
  3. 取り込み元の PR は、残す側のマージ後に「取り込み済み」と理由を書いて閉じる。コメントと close は、`SKILL.md` Step 4 の承認一覧に載せる。
- → 判断基準: 相手待ちで両方が止まったら、片方を待たず 1 本にまとめる。

## Bugbot 対象外(TOO_LARGE_TO_REVIEW)

- submodule 更新 PR は、先に「submodule 更新 PR」節の事前確認で「PR が新しい」と判定されたものだけが対象。
- 差分 4 万行超。`@cursor review` でも変わらない。
- オーナーの明示承認を得て bypass を一時的に付与し、マージ後すぐ戻す(`SKILL.md` 注意事項)。マージ自体も Step 4 の承認一覧に載せる。

## 発火漏れ(resolve 後に auto-merge が動かない)

submodule 更新 PR は、先に「submodule 更新 PR」節の事前確認で「PR が新しい」と判定されたものだけが対象。重複・後退のものを手動マージしない。

マージ判定(`SKILL.md` Step 5)の 4 条件を確かめ、Step 4 の前提を満たしたうえで、手動マージを承認一覧に載せる。承認を得たものだけ実行する。

```bash
gh pr merge <n> -R "Fandhe-AI/$r" --squash --match-head-commit "${approved_sha}"
```

`approved_sha` は承認一覧に載せた HEAD sha。不一致で失敗したら停止し、HEAD を取り直して再承認を得る。

## submodule 更新 PR

- 見分け方: head が `chore/submodule-update-` で始まる open PR（`scan` の `subPrs`。タイトルは「chore: submodule を最新に更新」）。`update-external.yml` の submodule ジョブが作り、差分は submodule の gitlink（指す commit）だけのはずだが、ブランチ名では保証されないので、下の事前確認 2 で変更ファイルを確かめる。
- 適用しない規則:
  - 上流修正の順序（`SKILL.md` Step 3）。中身は gitlink だけで、上流のスキルを直す類型ではない。
  - lock・canary の鮮度判定と `-f target=skill` の dispatch。`target=submodule` の dispatch 経路は足さない。
  - dispatch 経路 (i)(ii) の「open の同期 PR」には数えない（`prs` だけを見る）。
- 適用する規則（どれも緩めない）: 保護ゲート（Step 3）・承認ゲート（Step 4）・マージ判定（Step 5）・`--match-head-commit`。
- 事前確認（fail-closed）: 取得に失敗した値は同じ・古い・新しいのどれにも数えず、判定不能にする。
  1. `head_sha` は PR の `headRefOid`、既定ブランチは `defaultBranchRef` から解決する（`main` に決め打ちしない）。`.gitmodules` は `head_sha` と既定ブランチの両方で読み、`path` と GitHub 上の URL（`https://github.com/<owner>/<repo>(.git)` または `git@github.com:<owner>/<repo>(.git)`）を取る。`path` は `^[A-Za-z0-9._/-]+$` で `/` 始まり・`..` 成分なしのものだけ使い、`<owner>` と `<repo>` は `^[A-Za-z0-9._-]+$` で検証する。相対 URL・GitHub 以外の URL・検証に通らない値は判定不能にする。複数の submodule があれば 1 件ずつ確かめる。以降で扱う submodule は、両方の `.gitmodules` に同じ `path` で載っているものだけ（新規追加・削除の submodule は対象外）。
  2. PR の変更が、既存 submodule の gitlink の更新だけであることを確かめる。これを通ったものだけが 3 以降の sha の比較へ進む。PR の変更ファイル一覧（`pulls/<n>/files`。ページングし、3000 件で打ち切られるので 3000 件以上は判定不能）の全ファイルが、次をすべて満たす。
     - `filename` が、両方の `.gitmodules` にある submodule の `path` に一致する。
     - `status` が `modified`。
     - `patch` が、末尾の改行 1 つを除いたうえで、`@@` 行を除いて `-Subproject commit <40 桁 sha>` と `+Subproject commit <40 桁 sha>` の 2 行だけ。
     1 つでも満たさない・取得に失敗した・0 件のときは、gitlink 以外の変更を含む PR として判定不能にし、マージも close もせず報告する。`.gitmodules` 自体の変更もここで判定不能になる。
     ```bash
     # gitlink_only <repo> <pr> <paths>   paths は両方の .gitmodules に共通する path の JSON 配列。出力 1 行: ok / unknown <理由>
     gitlink_only() {
       local r="$1" n="$2" paths="$3" files
       files=$(gh api --paginate "repos/Fandhe-AI/$r/pulls/$n/files" --jq '.[] | @json' 2>/dev/null) || { echo "unknown api"; return; }
       printf '%s\n' "$files" | jq -s -r --argjson paths "$paths" '
       if length == 0 or length >= 3000 then "unknown count"
       elif all(.[]; . as $f | ($paths | index($f.filename)) != null and $f.status == "modified"
           and (($f.patch // "") | (if endswith("\n") then .[:-1] else . end) | split("\n") | map(select(startswith("@@") | not))
             | length == 2 and (.[0] | test("^-Subproject commit [0-9a-f]{40}$")) and (.[1] | test("^\\+Subproject commit [0-9a-f]{40}$")))) then "ok"
       else "unknown content" end' || echo "unknown parse"
     }
     ```
  3. PR の head と既定ブランチで、各 submodule の gitlink の sha を比べる。REST のループの前は残量ゲートを通す（`api-budget.md` 10。1 PR あたり 5 回前後を見積りの目安にする。未測定）。
     ```bash
     # path を直接指定すると type は submodule になる（親ディレクトリの一覧では互換のため file と返るので、一覧からは取らない）
     # sub_sha <repo> <path> <ref>   出力 1 行: <40 桁 sha> / unknown <理由>
     sub_sha() {
       local r="$1" p="$2" ref="$3" ref_enc v
       case "$p" in ''|/*|*..*|*[!A-Za-z0-9._/-]*) echo "unknown path"; return ;; esac
       ref_enc=$(printf '%s' "$ref" | jq -sRr @uri) || { echo "unknown encode"; return; }
       v=$(gh api "repos/Fandhe-AI/$r/contents/$p?ref=$ref_enc" --jq 'select(.type=="submodule") | .sha' 2>/dev/null) || { echo "unknown api"; return; }
       case "$v" in *[!0-9a-f]*|'') echo "unknown value"; return ;; esac
       [ "${#v}" -eq 40 ] && echo "$v" || echo "unknown value"
     }
     ```
  4. 各 submodule の結果を次で決める。
     - 同じ sha: 差分なしの重複。`SKILL.md` Step 4 の承認を得て close する（`gh pr close <n> -R "Fandhe-AI/$r" --comment "<理由>"`）。`gh pr close` には `--match-head-commit` が無いので、close の直前に `headRefOid` を取り直し、承認一覧の sha と違えば close せず、sha の比較からやり直して承認を取り直す。
     - 既定ブランチの sha が PR の sha より新しい（後退）: マージしない。Step 4 の承認を得て close する。
     - PR の sha が新しい: マージの対象。
     - 判定不能: マージも close もせず報告する。
  5. 新しさは submodule 側のリポで compare して決める。両方の sha は 40 桁の 16 進で検証してから使う。
     ```bash
     gh api "repos/<owner>/<sub>/compare/<pr_sha>...<main_sha>" --jq .status
     ```
     `ahead` なら既定ブランチが新しい。`behind` なら PR が新しい。`identical` は同じ sha として扱う。それ以外（`diverged`・404・権限なし・取得失敗）は判定不能で、マージも close もしない。
  6. 複数の submodule は、すべて同じなら重複。1 つでも判定不能なら全体が判定不能。「同じ」と「PR が新しい」の混在はマージの対象、「同じ」と「既定ブランチが新しい」の混在は close の対象。「PR が新しい」と「既定ブランチが新しい」が混ざるときは、PR の base が古いだけのことがあるので、`gh pr update-branch` で取り込んで比べ直し、それでも混ざるならマージも close もせず報告する。
- PR が新しいとき: 同期 PR と同じ手順で進める。保護ゲート → Step 4 の承認 → Step 5 の 4 条件（全チェック完了・Bugbot が HEAD に対して完了・未解決スレッド 0・CLEAN）→ `--match-head-commit "${approved_sha}"` でマージ。auto-merge が武装済みで条件を満たすのに発火しないときは、上の「発火漏れ」の手順をそのまま使う。条件を満たさないときは、Bugbot 未起動・CI 失敗・古い base・auto-merge 欠落の各類型の手順を使う。未解決スレッドに実在のバグがあるときは、上流修正の対象にならないので、オーナー判断待ちとして報告する。
- close した後の作り直しは翌日の schedule を待つ。dispatch はしない。
- 事前確認の 2〜6 のどこかで判定不能なら、報告に載せるだけにする（承認一覧には載せない）。
- 事例: 2026-12-05 の ideas#889 は auto-merge が武装済みで全チェックが pass のまま約 10 時間マージされず、発火漏れとして手動マージした。remote-control#2148 は既定ブランチがすでに同じ sha を指していて差分がなく、close した。
  - → 判断基準: submodule 更新 PR は報告だけにせず、変更が gitlink の更新だけであることを確かめたうえで sha を比べ、重複と後退は close、新しいものはマージまで見届ける。

## run 異常(cancel / ハング)

同期 run が cancel またはハングして PR が無い場合は、`SKILL.md` Step 3 の保護ゲートと経路 (ii) の前提を確かめてから再 dispatch する（`SKILL.md` Step 3 の一括 dispatch の段落に従い、重複を確かめる）。保護ゲートを通らないリポ（`fail`）と判定不能のリポには dispatch しない。

```bash
gh workflow run "$W" -R "Fandhe-AI/$r" -f target=skill
```

## 新設リポ

- 症状: schedule が一度も起動していない、`dependencies` / `automated` ラベルが無い(PR 作成で exit 1)、ruleset が無い。
- 分類: 「workflow なし」(一覧に `$W` が無い、または state が `deleted`)・「無効化」・「run なし」は `SKILL.md` Step 1 の 3 を正典とする。報告では分けて載せる。
- 対処: 次の順に進める。
  1. `SKILL.md` Step 3 の保護ゲートを確認する。`fail` なら（判定不能なら再試行し、提案はしない）、ラベル作成も dispatch もマージ系操作もせず、報告して `setup-repo-guards` の導入を提案するだけにして停止する。
  2. 通ったら、分類で分ける。
     - workflow が active(「workflow なし」「無効化」以外)で、次のどちらかに当たるときは、経路 (ii) の前提を確かめて dispatch する。ラベルが欠けていれば dispatch の前に作成する(承認不要・報告に載せる)。
       - 「run なし」(run 0 件)。ラベルがそろっていても dispatch する。
       - ラベル欠落(直近 run が PR 作成の exit 1 で failure)。
     - 「workflow なし」(一覧に無い、または `deleted`)と「無効化」(`disabled_*`)は、ラベル作成も dispatch もせず報告だけにする。オーナーが意図して止めた可能性があるため、workflow を戻す(再配布する)かはオーナーの判断とし、「鮮度の見落とし」の型として扱う。
- 事例: 2026-11-02 の fandhe-auth。保護なしで dispatch したため、同期 PR が CI の完了前にマージされた(現行手順では dispatch しない)。
  - → 判断基準: 新設リポは、まず保護(ruleset)を確かめる。無ければ報告して停止し、導入は提案までで、勝手に適用しない。

## 鮮度の見落とし

同期 run が success でも、PR が無いまま下流が古いことがある。`SKILL.md` Step 1 の 1・3・4 の判定が拾う型。

- 見分け方:
  - 最新 run が success なのに、`$W` が既定ブランチに無い、または `createdAt` が 48 時間より古い。
  - lock のスキルの tree sha が上流と違う。
  - lock の `skillPath` が null、または上流に `skillPath` のディレクトリが無い。
  - `skills-lock.json` が無い（スキル未導入）。
- 事例（2026-12-04）:
  - mcp_hub-app-backend は `update-external.yml` が既定ブランチに無いのに、`gh run list --workflow` が 2026-06-22 の success を返した。workflow 一覧で存在を確かめずに数えると「success」に誤分類する。
  - template-frontend-react_router は `skillPath` が null の 17 スキルが同期から黙ってスキップされ、古いままだった。run は success。
  - hobby-keyboard の `kicad_10` は上流が #580 で `kicad` に改名済みで、上流にパスが無く古いままだった。
  - workflow なしの 14 リポは、いずれも lock も `.agents/skills` も無く、配布漏れではなくスキル未導入だった。
- 対処: 下流リポへの PR で直す。PR 作成・マージは Step 4 の承認一覧に載せ、オーナー承認を通す。
  - `skillPath` 欠落は `npx skills add <source> -a universal -s <name>` で再取得する。`-a claude-code` は配置を壊すので使わない。
  - 改名は lock の旧名を外し、新名を add する。
  - 削除済み・無効化の workflow は、意図したものか確かめて報告する（勝手に再導入しない）。
  - workflow なし・無効化は報告だけにし、workflow を戻さない・dispatch しない。
  - → 判断基準: success を鵜呑みにせず、workflow の存在と有効、run の新しさ、lock と上流の tree sha で確かめる。lock が無いリポは配布漏れに数えない。
