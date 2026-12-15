# Step 4.2 差分提示と 4.3 適用（詳細）

SKILL.md の Step 4 から参照する。差分提示のコマンドと、適用する ruleset・リポジトリ設定の内容、必須チェック選定の注意。
全文を読まず、見出しを grep して該当節だけ offset / limit で読んでよい。書き込みの承認境界（明示返答を得るまで変更コマンドを実行しない）は SKILL.md の 4.2・4.3 が正で、ここでは緩めない。

## 4.2 差分提示のコマンド

- 適用予定の本文（PUT / PATCH / POST の body）を退避先と同じディレクトリの一時ファイルに作り、現在値との差分を
  `jq -S` で正規化した JSON 同士の `diff` で提示する（キー順の差を無視する）
- 最低限、次の増減を明示する: `required_status_checks` の `context` 一覧と各エントリの `integration_id` の有無（脱落）/
  `strict_required_status_checks_policy` / `bypass_actors` の件数 / `enforcement` / `required_review_thread_resolution` /
  `allowed_merge_methods`
- 新規作成（POST）で現在値が無い場合は「新規作成」と明記し、復旧は DELETE であることを併記する

```bash
diff <(jq -S . "${backup}/ruleset-<ID>.json") <(jq -S . "${backup}/ruleset-<ID>.new.json")
# integration_id の脱落を直接確認（現在値で束縛済みの context のうち、新 body で束縛が無くなったものを列挙）
jq -rn --slurpfile a "${backup}/ruleset-<ID>.json" --slurpfile b "${backup}/ruleset-<ID>.new.json" '
  def bound($x): [$x.rules[]? | select(.type=="required_status_checks") | .parameters.required_status_checks[]? | select(.integration_id != null) | .context];
  (bound($a[0]) - bound($b[0]))[]'
```

## 4.3 適用内容と必須チェック選定

- マージ設定（`gh api -X PATCH repos/...`）: squash のみ（merge commit / rebase 禁止）、
  マージ後ブランチ自動削除、auto-merge 許可、squash タイトル = PR_TITLE / 本文 = PR_BODY
- ruleset `main-protection`（target: branch、`~DEFAULT_BRANCH`、enforcement: active、bypass_actors 空）:
  - deletion 禁止 / non_fast_forward（force push 禁止）
  - pull_request: required_approving_review_count 0（人間 approver 不在の AI 運用。レビューゲートは
    ai-review の必須チェックで担保）・required_review_thread_resolution true・allowed_merge_methods ["squash"]
    - **0 承認では ai-review の必須チェックが唯一のレビューゲートになる**。これは設計上の受容事項であり、
      次の条件をすべて満たすリポジトリでのみ適用する（strict false の規定とは独立の論点）:
      人間 approver 不在の運用を意図している／必須チェックに `ai-review / ai-review-gate` が入っている／
      `collaborators-only` が既定の `true`／bypass_actors が空
    - 適用後（SKILL.md「検証」と `verification.md`）に `review` ジョブが実際に実行されたことを確認する（適用前には確認できないため、
      条件ではなく適用後の事後確認として扱う）。確認できない、または skipped のままなら、受容条件を満たさない
      ものとして `required_approving_review_count` を 1 以上へ是正する。**この是正も ruleset の書き込みであり、
      4.4（復旧）とは別物**（4.4 は退避した元の値へ戻す操作で、既存の 0 承認 ruleset では 0 に戻るだけで是正にならない）。
      したがって 4.1（`ruleset-backup.md`。是正前の現在値を再度退避）→ 4.2（`jq -S` 差分の提示と明示承認）→ 4.3（GET した ruleset JSON の
      `pull_request` ルールの `required_approving_review_count` だけを差し替えて `--input <file>` で PUT する。
      `required_status_checks` の `integration_id` 束縛を含む他フィールドを保持し、素朴な PUT をしない）の順に通し、
      適用後に 3 軸 + classic BP 検証（`verification.md`「ruleset・classic BP のスイープ」。対象リポジトリに ruleset 方針の規約があればそれにも従う）を実行する。
      承認が得られない場合は書き込まず、受容不可として完了報告に記録して停止する
      適用から確認までの間は `review` ジョブがまだ動いておらず、レビューゲートなしでマージできる窓が残る。
      この間は PR をマージしない（確認を済ませるまで自動マージも走らせない）
    - 条件を満たさない場合の代替: `required_approving_review_count` を 1 以上にする（可能なら CODEOWNERS と併用）。
      approver がいない単独運用ではマージが止まり、人間 approve を前提としない `implement-issue-tree` の
      自動マージも止まり得るため、運用者に確認してから設定する（SKILL.md の 4.3 の確認を参照）
  - required_status_checks（**strict false は必須**。true にすると 1 件マージするたびに他の open PR の
    base が陳腐化し、implement-issue-tree の並列ランが収束しなくなる。strict は鮮度制御であって
    bypass 不能性の制御ではないため、false でもクライアント側自動マージの G0 は通過する。
    実行環境に `.claude/rules/ruleset-policy.md` が存在する場合はそちらの詳細に従う）: 必須集合は
    `autoMerge` を使うかどうかで変わる（下記「必須チェック選定の注意」参照）。使わない場合は
    **[<集約ジョブ>, （集約できない別 workflow の常時チェック）, `ai-review / ai-review-gate`]** の最小集合、
    使う場合は PR HEAD へ報告される全 context（ai-review は除く）。ai-review の必須チェックは autoMerge の有無によらず集約 gate の
    **`ai-review / ai-review-gate` 1 本**にする（wrapper のジョブ ID `ai-review` が先頭になる）。gate は fail-closed で、
    どれかの provider の `preflight` 失敗（actor 判定等）・`review` の skip や失敗で自身も失敗するため、
    個別の `preflight` 等を追加しなくてよい。provider ごとの `ai-review / codex / review` 等だけを登録すると、
    `preflight` 失敗で後続が skipped になり、skipped は required check を満たしてしまう
  - 自動マージ（implement-issue-tree の `autoMerge: true`）を使う場合、required_status_checks の
    各エントリに発行元 App の `integration_id` を束縛する（未束縛だと G0 が `issuer-unbound` で辞退する）。
    **ruleset を PUT で更新した後は必ず `verification.md`「ruleset・classic BP のスイープ」の 3 軸スイープを実行する**（`PUT` は
    `required_status_checks.parameters` を丸ごと置換するため束縛が落ち得る。複数リポへ一括適用する
    場合は全リポで実行する）
- 必須チェック選定の注意（重要な落とし穴）:
  - 直近 PR の check runs で「**常に報告される**」チェックのみ選ぶ。workflow レベル paths フィルタで
    実行されないことがあるチェックは入れない（マージが永久ブロックされる）。ジョブレベル条件の skipped は可
  - **autoMerge を使わない場合**: SonarCloud 等の外部アプリは必須にしない。
  - **`autoMerge: true`（implement-issue-tree）を使う場合**: 上記の除外は適用しない。
    `implement-issue-tree` の autoMerge G0 は「PR HEAD 上の check-run / commit status のうち
    required_status_checks に含まれない context が 0 件であること」を合格条件にする
    （`skills/implement-issue-tree/references/automerge-design/g0-gate.md` の G0 (d)/(f)/(g)）。
    外部アプリを required から外すと、その context が G0 (f) に「required でない context」として
    検出され `server-enforcement-missing` で辞退し、自動マージが構造的に成立しない。
    `args.externalChecks` で宣言した外部 App の context を含め、**PR HEAD へ報告される全 context**（ai-review を除く）
    を required に列挙し、外部 App の required エントリは発行元 App の ID（ruleset は
    `integration_id`）で束縛する。commit status は App 束縛（`integration_id`）を持てないため、
    束縛不能な commit-status 専用チェックしか発行しない外部プロバイダは autoMerge と併用できない
    （G0 (g) の帰結）。paths フィルタで実行されないことがあるチェックを必須化できない制約と
    両立させるには、条件は workflow の `on.pull_request.paths` ではなくジョブレベル `if:` に寄せ、
    check-run 自体は常に報告させる（skipped も可）実装パターンを使う（実例:
    `Fandhe-AI/fandhe-frontend` の `musl-smoke.yml` / `image-size.yml` の「Detect relevant changes」
    ステップ。外部チェックを required から外さないことが本スキルの前提であり、同リポの
    `.claude/rules/ci.md`「`ci-complete` 集約ジョブと ruleset 必須チェック」節〔イシュー #2325〕は
    同じ運用の補足として参照できる。対象リポジトリに無いことがある）。
  - **ai-review は gate の 1 本だけを必須にし、集約チェックの除外宣言が入るまで G0 は辞退する**（2026-12-06 決定）: autoMerge を使う場合も
    ai-review の required は `ai-review / ai-review-gate` だけにし、provider ごとの context
    （`ai-review / <provider> / preflight`・`review`・`post_feedback`）は required に入れない。provider ごとの context は
    G0 (f) に「required でない context」として検出されるため、G0 は `server-enforcement-missing` で辞退する（fail-closed）。
    gate が代表するチェックを G0 の除外として宣言する引数が `implement-issue-tree` に入るまでは、ai-review を導入した
    リポジトリで自動マージが止まることを受容する（人がマージする）
  - **チェック名が変わる PR をマージするときは、マージ前に ruleset を新チェック名へ PUT で置換する**
    （旧名のままだと CI 全 pass でも「Expected」のまま BLOCKED になる）。PUT は GET した JSON の
    required_status_checks のみ差し替えて送る
- 追加ガード: secret scanning + push protection / Dependabot alerts + automated security fixes /
  （public なら）private vulnerability reporting / タグ運用があれば tag ruleset（deletion・non_fast_forward）/
  GITHUB_TOKEN 既定権限 read 化（**全 workflow の permissions: 明示を確認してから**）/
  Actions の PR 作成・承認許可は自動 PR 運用（update-external 等）が無ければ false /
  （private なら）forking 禁止 / 未使用の wiki・projects 無効化
- プラン制限（403/422）に当たった項目は「ユーザー操作が必要」として記録し、他を続行する
