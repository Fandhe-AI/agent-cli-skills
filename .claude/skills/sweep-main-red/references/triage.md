# main の赤の類型と対処

`SKILL.md` Step 2 の類型ごとの詳細。管理対象の issue の定義・承認ゲート・マージ判定・停止ルールは `SKILL.md`（「管理対象の issue」・Step 4〜6）が正典で、ここでは重複して書かず参照する。`$r` はリポ名、`<ID>` は issue のラベルの workflow の ID、`<run>` は `judge` の行の run ID。各節の末尾の「→ 判断基準」を一般化した規則として使う。

REST を続けて呼ぶ前は `api-budget.md` 2 の残量ゲートを通す。取得の失敗（rate limit を含む）は判定不能とし、原因の断定に使わない。

## 緑に戻った・close 待ち

- 見分け方: `judge` が「緑・close 待ち」。HEAD の push run は成功したが issue が open のまま。
- 対処:
  1. 通知の run を特定する。`notify=` は HEAD にある event が `workflow_run` の run で、手がかりにすぎない（通知の run は既定ブランチの最新のコミットで動くので、監視ブランチが既定ブランチでない・main が先へ進んだときは HEAD に無い）。通知の workflow の最近の run を見て、緑の push run の完了より後に起動したものを探す。
     ```bash
     gh run list -R "Fandhe-AI/$r" --workflow main-red-notify.yml --event workflow_run -L 5 --json databaseId,status,conclusion,createdAt,headSha
     ```
     通知の workflow のファイル名がリポで違うときは、`.github/workflows/` の `main-red-issue@` を含むファイルを探す。未完了なら、完了を待って Step 1 の 2 を取り直す（`SKILL.md` Step 6 の周回）。
  2. 通知の run が失敗していたら、そのログで原因を確かめる（rate limit・API の一時エラーなら rerun を 1 回。`gh run rerun <通知の run> -R "Fandhe-AI/$r"`）。通知の run の rerun は同じ起動元の run を見直すだけで、副作用は close か何もしないかのどちらか。
  3. 通知の run が `cancelled` で終わっていたら、監視ブランチの HEAD の push run が成功していても issue は close されない。HEAD の sha の通知の run を確かめる（起動が緑の push run の完了より前でもよい。HEAD の sha に無ければ 1 の一覧から探す）。
     ```bash
     gh run list -R "Fandhe-AI/$r" --workflow main-red-notify.yml -L 3 --json databaseId,event,status,conclusion,headSha
     ```
     HEAD の sha で `event` が `workflow_run` の run が `cancelled` なら、その run を 1 回だけ再実行する（`gh run rerun <id> -R "Fandhe-AI/$r"`。承認不要の通知の run の rerun）。停止ルール 4（`SKILL.md` Step 6）と同じく、その run が再実行済み（`gh run view <id> -R "Fandhe-AI/$r" --json attempt --jq .attempt` が 2 以上）なら再実行しない。
     - 事例: 2026-12-11 の actions#546。HEAD の run は 12:04 に成功したが、12:03 の通知の run が cancelled だった。再実行したら success になり、12:23 に close された。
  4. 通知の run が成功しているのに open のままなら、反映の遅れを疑って 1 周待つ。それでも残るなら、通知の workflow の `workflow-id` がラベルの ID と一致しているか（`gh api repos/Fandhe-AI/$r/contents/.github/workflows/main-red-notify.yml` の本文）を確かめ、一致しなければ「HEAD に run なし・孤児」と同じに扱う。
  5. 1 の一覧に、緑の push run の完了より後の通知の run が無く、3 の cancelled の run も無いなら、通知の workflow が無効・削除・起動条件の不一致（`workflows:` の名前の変更など）を疑い、報告する。`notify=` が空なことだけでは異常と判断しない。手で close しない。
- → 判断基準: 緑なのに open の issue は、通知の経路の問題。issue を手で close せず、通知の run を直す・待つ。push run が緑でも、通知の run が cancelled のままなら issue は閉じない。

## 実行中

- 見分け方: `judge` が「実行中」（HEAD の push run が未完了。承認待ちの run を含む）。
- 対処: 完了を待って取り直す。承認待ち（`status=WAITING` など）が続くなら、承認はオーナーの判断なので報告する。待ちの上限は `SKILL.md` Step 6 に従う。
- → 判断基準: 実行中の run の結果を先取りして対処しない。

## 一時障害・取り消し（rerun で済む）

- 見分け方:
  - `judge` が「未検証」（`CANCELLED`・`TIMED_OUT`・`STARTUP_FAILURE` など）。
  - または「失敗」で、ログが runner・ホステッド環境・ネットワークの一時的な失敗を示す。例:
    - runner との通信の喪失・shutdown signal・`The operation was canceled.` が job の途中で出る
    - `No space left on device`（runner のディスク枯渇）・OOM（signal 9）・`ETXTBSY`（1 回だけなら。繰り返すなら対処の 4）
    - パッケージレジストリ・ダウンロード元・GitHub API の 5xx・接続のタイムアウト・DNS の失敗
    - ホステッド runner の割り当て待ちのまま時間切れ、`startup_failure`
- 対処:
  1. HEAD の push run（`judge` の run ID。古い run を rerun しない）を、失敗・取り消しのジョブだけ rerun する。
     ```bash
     gh run rerun <run> -R "Fandhe-AI/$r" --failed
     ```
     `--failed` で再実行できない形（`startup_failure` など）は `gh run rerun <run> -R "Fandhe-AI/$r"`。失敗ジョブだけの再実行は、reusable workflow を前の試行と同じ sha で動かす（「上流 actions 起因」）。rerun は 1 つの run につき 1 回（`SKILL.md` Step 6 の停止ルール 4）。
  2. `api-budget.md` 3 の `cond_get` で run の完了を見届ける。成功すれば通知の run が issue を close する（「緑に戻った・close 待ち」へ）。
  3. 同じ失敗が再現したら一時障害ではない。ログを読み直して他の類型へ移る。
  4. 1 回の rerun で緑に戻っても、直近 10 回の push run の履歴で慢性かを確かめる。
     ```bash
     gh run list -R "Fandhe-AI/$r" --workflow <ID> --branch <ブランチ> --event push -L 10 --json databaseId,conclusion,attempt,createdAt,headSha
     ```
     `conclusion` は最新の試行の結果なので、`attempt` が 2 以上の success も失敗に数える。同じジョブの失敗が繰り返していれば、慢性的に不安定なテストとして、根本の修正 PR の対象にする（「コードの失敗（どの OS でも再現）」と同じく `SKILL.md` Step 3）。毎回違うテストが落ちていても、ログから共通の署名を探す（例: `os error 26`・`ExecutableFileBusy`）。rerun は 1 つの run につき 1 回のままで、慢性かどうかは rerun の回数でなく履歴で判断する。
     - 事例 1: 2026-12-11 の creative-ai-app#224。10 回中 4 回、毎回違うテストが落ちていた。原因はモックのスクリプトを spawn するときの ETXTBSY 競合で、#225 で spawn に再試行を入れた。
     - 事例 2: fandhe-browser#2024。同じテストが、遅い runner で 30 秒の期限を超えていた。失敗はいつもテスト開始から 30.5 秒で、#2025 で別の test binary に分けた。
- 注意:
  - workflow の `timeout-minutes` に毎回かかる `TIMED_OUT` は一時障害ではない（ジョブが遅くなった原因を調べる）。時間切れの上限を延ばすのは修正だが、テストを減らして間に合わせる変更は `SKILL.md` Step 3 の 5（承認一覧）に当たる。
  - 多くのリポで同時に起きていたら、GitHub status で障害を確かめ、復旧してからまとめて rerun する（`SKILL.md` 注意事項の広域失敗）。
- → 判断基準: 成功・失敗以外の結論と、コードと無関係な失敗は rerun を 1 回。2 回目は原因の調査。1 回で緑に戻っても、履歴で失敗が繰り返していれば一時障害として閉じない。

## OS 固有の本当の失敗

- 見分け方: 失敗したジョブが macOS・Windows だけで（`os=` は手がかり）、ログにテスト・ビルドの実際のエラーがある。ubuntu の同じジョブは成功している。典型:
  - パスの区切り・大文字小文字の区別・改行コード（`\r\n`）・ファイルのロック（Windows）
  - シェルの違い（Windows の既定は pwsh）・`sed -i` など BSD と GNU のコマンドの差（macOS）
  - OS 固有の API・依存の有無、ARM（Apple Silicon）と x86_64 の差、タイミングに依存するテスト
- 対処:
  1. `SKILL.md` Step 3 の手順で対象リポに修正 PR を作る（worktree。`Refs #<n>`）。
  2. PR の CI は ubuntu だけなので、修正が OS で効くかは PR では分からない。監視する workflow が `workflow_dispatch` を持てば PR のブランチで実行して確かめる。持たなければマージ後の main の run で確かめる。手元に該当 OS があれば、そこでテストを流してもよい（結果を PR 本文に書く）。
  3. マージ後、main の run で同じジョブが成功し、issue が close されるまで見届ける（`SKILL.md` Step 6）。同じ署名で赤が続いたら停止ルール 3。
- してはいけないこと: OS を matrix から外す・その OS でだけテストを skip する・`continue-on-error` を付けるのは、`SKILL.md` Step 3 の 5（承認一覧）に当たる。
- → 判断基準: OS 固有の失敗は、PR で検証できないことを前提に、検証の方法を決めてから直す。

## 依存・ツールチェーン更新起因

- 見分け方: 最新の成功した push run から HEAD までに、そのジョブに関わるコードの変更が無い（または無関係）のに落ち始めた。ログに次のどれかが出る:
  - ツールチェーンの新しい版（Rust の stable・Node・Python・Go など）による新しい lint・警告の error 化・非推奨 API の削除
  - runner イメージの更新（ログ冒頭の Image の版の差。Xcode・Visual Studio・preinstalled のツールの版）
  - 依存の新しい版（lockfile の無い依存・キャッシュの更新）・セキュリティ勧告の新規公開（依存監査のジョブ）
- 対処:
  1. 最新の成功と HEAD で、イメージの版・ツールチェーンの版・依存の解決結果を比べ、原因の更新を特定する。
  2. 新しい版に合わせてコードを直す修正 PR を作る（`SKILL.md` Step 3）。同じ版の更新は同じ言語の他のリポも赤にしやすいので、他のリポの main の状態も `judge` の結果で確かめる（「横断の失敗」）。
  3. 版の固定・勧告の ignore で赤を消すのは `SKILL.md` Step 3 の 5（承認一覧）に当たる。勧告の ignore は対象リポの規約に従い、出典と期限を添える。
- → 判断基準: 変更が無いのに落ち始めたら、環境の更新を疑う。新しい版に追従して直し、固定はオーナーの判断にする。

## 上流 actions 起因

- 見分け方: 失敗したステップが `Fandhe-AI/actions` の reusable workflow・composite action の中にある（ログのステップ名・`uses:` の解決結果）。同じ署名が複数のリポで出ていることが多い。
- 対処:
  1. `Fandhe-AI/actions` のローカルの clone を fetch して worktree で修正 PR を作る（`SKILL.md` Step 3 と同じ手順。actions の規約・テストに従う）。
  2. マージしたら、`latest` タグが main の HEAD に追従したことを確かめる。
     ```bash
     gh api repos/Fandhe-AI/actions/git/ref/tags/latest --jq .object.sha
     gh api repos/Fandhe-AI/actions/commits/main --jq .sha
     ```
  3. 各リポの HEAD の push run を rerun する。
     - reusable workflow を直したとき: 全ジョブを再実行する（`gh run rerun <run> -R "Fandhe-AI/$r"`。`--failed` を付けない）。全ジョブの再実行は `@latest` を解決し直すが、失敗ジョブ・特定ジョブだけの再実行は前の試行と同じ sha で動き、直らない。
     - composite action を直したとき: 再実行で新しい版になるかは未検証。
     - どちらも、rerun 後のログ（reusable workflow はジョブの `Uses: Fandhe-AI/actions/...@<sha>`、composite action は `Download action repository 'Fandhe-AI/actions@latest' (SHA:…)`）の sha が 2 の sha と一致することを確かめる。一致しなければ、各リポで次に main へ入る PR を待つか、push を起こすためだけの PR（`SKILL.md` Step 4 の承認一覧）を作る。
- → 判断基準: 複数リポで同じ署名なら、各リポを直す前に上流を疑う。

## コードの失敗（どの OS でも再現）

- 見分け方: ubuntu を含むどの OS のジョブでも同じエラーで落ちる。直前にマージした PR が原因のことが多い（PR の CI と main の CI の差・マージの順序による意味的な衝突）。
- 対処: 原因のコミットを特定し、修正 PR を作る（`SKILL.md` Step 3）。revert で戻すのも修正の 1 つ（revert の PR も同じ承認ゲートでマージする）。PR の CI で再現できるので、修正 PR の必須チェックで検証できる。
- → 判断基準: PR の CI で再現する失敗は、PR で検証してから直す。

## HEAD に run なし・孤児

- 見分け方: `judge` が「HEAD に run なし」。HEAD にその workflow の push run が無い。
- 対処:
  1. 最新の push run と workflow の存在を REST で確かめる。
     ```bash
     # wid は judge の行の workflow ID、br は監視ブランチ。rl_kind は api-budget.md 3 の定義を同じシェルに読み込む
     case "$wid" in ''|*[!0-9]*) echo "workflow ID が不正"; exit 1 ;; esac
     gh run list --workflow "$wid" -R "Fandhe-AI/$r" --branch "$br" --event push -L 1 --json databaseId,headSha,status,conclusion,createdAt
     out=$(gh api -i "repos/Fandhe-AI/$r/actions/workflows/$wid" 2>/dev/null) || true
     code=$(printf '%s\n' "$out" | awk 'NR==1{print $2}')
     case "$code" in
       200) printf '%s\n' "$out" | awk 'f{print} /^\r?$/{f=1}' | jq -r '"state=\(.state) path=\(.path)"' ;;  # active / disabled_* / deleted
       404) echo "workflow なし（削除・作り直し）" ;;
       403|429) echo "判定不能: $(printf '%s\n' "$out" | rl_kind)" ;;
       *) echo "判定不能: HTTP ${code:-?}" ;;
     esac
     ```
  2. 最新の push run が HEAD より前のコミットにある（`paths` で HEAD では起動しなかった・skip ci）なら、その run の結論で上の類型へ進む。rerun もその run に対して行う（最新の push run であることを確かめたもの）。
  3. workflow が 404 か `state` が `deleted`（削除・作り直しで ID が変わった）なら孤児。`disabled_*` は無効化で、オーナーの判断（有効に戻すか、孤児として close するか）として報告する。action は旧 ID の issue を close しない。新しい ID の workflow の最新の push run が成功していることを確かめ、`SKILL.md` Step 4 の承認一覧に「手での close」として載せる（根拠: 旧 ID の 404 か deleted と、新しい run の成功）。承認を得たものだけ close する。
     ```bash
     gh issue close <n> -R "Fandhe-AI/$r" --comment "監視する workflow（ID <ID>）が削除・作り直しされたため close する。新しい workflow の main は緑。"
     ```
  4. 取得が 403・429 なら判定不能（`api-budget.md` の `rl_kind`）。404 と取り違えない。
- → 判断基準: HEAD に run が無いことは緑の証拠ではない。最新の push run を確かめてから類型を決める。

## 管理対象外・判定不能

- 管理対象外: ラベル `main-red:<ID>` は付いているが、作成者が `github-actions[bot]` でない・本文の 1 行目が目印と一致しない issue。action は触らないので、本スキルも対処せず報告だけする（人が書いた issue・目印を編集した issue）。目印を編集した管理対象の issue を戻すかはオーナーの判断。
- 判定不能: リポ・run の取得失敗、打ち切り、題名からブランチを読めない、完了しているのに結論が無い。残量を確かめて 1 回だけ取り直し、残れば報告する。打ち切り（ラベル・issue が 20 件、check suite が 50 件に到達）は、そのリポだけ `gh issue list -R "Fandhe-AI/$r" --label "main-red:<ID>" --state open` や `gh run list` で個別に確かめる。

## 横断の失敗（同じ署名の複数リポ）

- 見分け方: 複数のリポで、同じジョブ名・同じステップ・同じエラーで落ちている。ログの読解の結果（`SKILL.md` Step 2）の「同じ署名が出そうな他のリポ」と、`judge` の結果を突き合わせる。
- 対処: 原因を 1 か所に絞る（上流 actions・共通のツールチェーンの版・runner イメージ・外部サービスの障害）。上流なら「上流 actions 起因」、環境の更新なら「依存・ツールチェーン更新起因」の手順で 1 つずつ直し、直ったことを 1 リポで確かめてから残りを rerun・修正する。
- → 判断基準: 同じ署名を各リポで別々に直し始めない。
