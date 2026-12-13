# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Claude Code・Codex・OpenCode・Hermes Agent・Gemini CLI・Muse Code 向けの CLI ワークフロースキル集（Hermes・Gemini は一覧への読み込みだけ実測、Muse は docs のみ。セットアップスキルは Claude Code・Codex・OpenCode のみ）。コミット・PR・Issue・レビューなどの開発ワークフローを Conventional Commits 準拠で自動化する。インストールは [vercel-labs/skills](https://github.com/vercel-labs/skills) CLI を使用。

## Repository Structure

> ツリーの各行は 1〜2 行の要約に留める。スクリプト・テストの詳細は references に書き、ファイル冒頭コメントは役割・契約の要約だけにする（update-docs・docs-writer も同じ）。

```
skills/                               -- スキル本体（各ディレクトリに SKILL.md）
  comment-code/
    references/                       -- 整理モードの手順（trim-mode.md。既存コメントの経緯削除・圧縮と、コメント以外の変更が無いことの検証）・sh-scan.md（sh・bash の文脈追跡〔枠のスタック〕の規則と限界）
    scripts/                          -- 整理モードの検査（comment-scan.awk・trim-scan.sh で目安超えと経緯語を列挙、trim-verify.sh でコメント以外の変更が無いことを検証、trim-lib.sh は共有の検証・source 専用）
  create-commit/
  create-issue/
  create-issue-tree/
    scripts/                          -- create-phase-issues.sh（Step 5 の起票・紐付け。spec JSON を全件検証してから依存の順を保って GraphQL の createIssue を最大 10 件ずつまとめて作成し、全件作ってから下から GraphQL の addSubIssue を 1 組ずつ spec の順に紐付ける。状態ファイルで再実行時に再利用し、応答を得られなかったバッチは起票マーカーと題名で照合してから送り直し、rate limit は待つ。書き込みの直前に WRITE_INTERVAL_SEC 秒 × 件数だけ待つ）、create-root-body.sh（Step 6 新規作成経路のルート本文生成・実ツリーから表を作りプレースホルダー残りで中止）、merge-root-body.sh（Step 6 --root 経路・既存ルート本文へ今回の Phase 行・セクションをマージ）、human-blockers.sh（Step 7 の人の作業の表の数え上げ・ページ分割して出力・`--rejected` で却下・取りやめで閉じた前提の棚卸し・読み取り専用）、declared-deps-filter.jq（依存の抽出フィルタの同梱写し）、tree-lib.sh（list_subs・count_open_desc・CELL・プレースホルダー正規表現の共通ヘルパー。tree_prefetch が GraphQL の入れ子 subIssues でツリーを先読みし、失敗時は REST・source 専用）、list-decision-issues.sh（Step 1 の範囲外 Phase の既存の決定 issue を Phase 親の子孫から探す・読み取り専用）
  create-plan/
  create-pr/
  implement-issue/
  implement-issue-tree/
    references/                       -- 引数の詳細（args-reference.md）・opt-in テスト宣言の詳細（optin-tests.md）・base 取り込み専用ループ（base-merge.md）・cancel された run の残存 check の検知と対処（residual-check.md。residual-check-detection テストが (A) のスクリプトを抽出して実行）・API 残量ゲートと使用回数の見積り（api-rate-limit.md）・自動マージ設計・検証手順・復旧・レポート書式・スクリプト実行の信頼モデル（script-trust-model.md）・テストの流し方と変異テストの使い方（testing.md）・Codex 版ランナーの使い方・前提・終了コード・制約（runners.md）
    prompts/                          -- 静的なプロンプト文（<name>.md）。run-verified.sh --prompt が sha256 を照合して出し、末尾に読了トークン。ビルダーが sha256 とトークンを生成物へ埋め込む（Issue #1186。references/script-trust-model.md）
    runner/                           -- Codex 版ランナー（run.mjs が生成物 implement-issue-tree.js を変えずに評価し、agent() だけを adapters/codex.mjs で実装。lib/ にホスト側の直接実行〔agent-host.mjs・cleanup-host.mjs〕・ガード・pin・設定検証、config/default.json。OpenCode は未対応〔#853〕。使い方は references/runners.md）
    sample/                           -- 引数例・ツリー例
    scripts/                          -- 観測（observe-pr.sh・fetch-tree.sh・repo-scan.sh・human-result.sh・declared-deps.sh・measure-*.sh）、封筒つき出力と launcher（lib/signed-output.sh・run-verified.sh）、push・PR（pr-push.sh・base-merge.sh・reply-resolve.sh）、マージ前検証（merge-gate.sh・merge-guard-hook.sh）、worktree 掃除と回復（worktree-remove.sh・recover-prep.sh）、状態書き込み（state.sh）、生成物 implement-issue-tree.js（直接編集禁止・開発ファイルは dev/ 側）。純関数は lib/*-lib.sh（source 専用）。各スクリプトの契約は冒頭コメントと references/script-trust-model.md
  implement-review/
  implement-review-pr/
  init-claude/
  init-codex/
    assets/                           -- hooks（agent-guard.sh 共通ガード・codex-pretooluse.sh・codex-session-start.sh）・codex（hooks.json・rules・agents）・scripts/agents-md-block.sh（AGENTS.md 管理区間）
  init-opencode/
    assets/                           -- opencode（plugins/agent-guard・opencode.jsonc・agents）・hooks/agent-guard.sh（共通ガード）・scripts/agents-md-block.sh（AGENTS.md 管理区間）
  update-docs/
    scripts/                          -- select-target.sh（更新対象の選択。CLAUDE.md があれば claude、無く AGENTS.md があれば agents、同一ファイルは agents、どちらも無ければ none）、agents-section.sh（AGENTS.md の update-docs 専用区間だけを追記・差し替え。区間外はバイト不変・マーカー不整合と agents-md 区間との入れ子は書かず停止・32 KiB 超は警告）
  update-issue-tree/
    scripts/                          -- reassign-sub-issue.sh（closed 親下の残置 open issue 付け替え・孤児再配置。DELETE→POST を単一プロセスで冪等に実行し、書き込みの直前に WRITE_INTERVAL_SEC 秒待つ。cross-repository sub-issue は非対応で exit 2。孤児経路で本文に起票マーカーがあれば exit 12 で止まり --allow-creation-marker の承認でだけ続行）、reassign-lib.sh（Step 3/4 の呼び出し側共有ヘルパー。計画配列の存在・型検証と終了ステータス解釈。両フェンスが自己完結的に source する）、apply-owner-relabel.sh（Step 7.5 の承認済み owner:human 除去。前提の追記 → 読み直し → ラベル除去の順を 1 プロセスで守り、題名・本文は sha256 で承認に束縛・失敗時はラベルを残す・書き込みの前に WRITE_INTERVAL_SEC 秒待つ・依存の判定は同梱フィルタ）、update-root-body.sh（Step 8 のルート本文部分更新。マーカー間の管理ブロックのみ差し替え・既存本文は保持・マーカー無し本文は旧 Phase 表を details へ退避して移行・exit 4/5 で fail-closed）、human-blockers.sh・tree-lib.sh・declared-deps-filter.jq（Step 9 の人手の待ち行列の数え上げ。create-issue-tree の同名ファイルの写しで直接編集しない・読み取り専用）
  update-claude/
  update-codex/
    assets/                           -- init-codex と同じ資産（hooks・codex・scripts/agents-md-block.sh）・scripts/codex-hooks-merge.sh（hooks.json のマージ）
  update-opencode/
    assets/                           -- init-opencode と同じ資産（opencode・hooks・scripts/agents-md-block.sh）・scripts/opencode-config-merge.mjs（opencode.jsonc のマージ）
  setup-repo-guards/
    scripts/                          -- verify-ai-review-wrapper.sh（Step 1 で commit SHA 固定取得した ai-review wrapper の配置前検査。allow-list 方式〔with の値はキーごとの 1 行 plain scalar・types / branches は要素ごとの完全一致・文字列の位置〔name・ジョブ ID・group・with の文字列キー・branches の要素〕では引用符なしで null・真偽値・数値・日付に解決される値を拒否〔YAML 1.1 と 1.2 の和集合・引用符で囲めば許可〕・concurrency は任意だがあれば group 必須〕・ジョブ構造は状態機械で追い uses・権限・provider を現在のジョブへ束縛・uses 完全一致 1 件・特権トリガー／run／secrets: inherit／過剰権限を拒否・ファイル内容は出力しない・exit 0 合格 / 1 不合格 / 2 使い方の誤り）。guards-scan.sh・guards-classify.jq（一括適用の読み取りを GraphQL のエイリアスで束ねる読み取り専用スクリプトと分類フィルタ。判定不能は unknown / limit に倒し、rate で残量ゲート）
    references/                       -- graphql-reads.md（GraphQL に寄せる読み取りと REST に残すものの境界・フィールド対応・fail-closed の写像・残量ゲート・新旧の突き合わせ）
  project-init/
  project-add-items/
  project-create-issues/
  project-view-status/
  project-update-items/
  project-sync-issues/
  project-archive-done/
  contribute-skill/
    scripts/                          -- skills-contribute.sh（upstream 反映スクリプト。lock 照合は fail-closed・コピー前に対象スキルの作業ツリー clean 検査を行う）
  sync-skills-lock/
dev/                                  -- 開発専用（配布物 skills/ の外・下流へ配布されない）。dev/<name>/tests/ が skills/<name>/ のテスト
  comment-code/
    tests/                            -- node:test 回帰テスト（言語別の strip・scan、trim-verify の NG 経路〔実行時に読まれる doc の要目視・指示コメントの保護語・docstring だけの本体・ヒアドキュメント・行内コード・doctest・保護語・引数〕、SKILL_DIR フェンス、sh の文脈追跡〔#1118 の再現・main の挙動の固定・bash ラベル付きコーパス fixtures/sh-corpus・awk 実装ごと〕）
    tools/                            -- 手で実行する道具（CI では流さない）。sh-compare.sh は 2 つの awk で全 sh/bash（--non-sh は他言語）の出力を比べ、heredoc-fuzz.mjs は bash で本文の読まれ方を判定して fail-open を数える
  contribute-skill/
    tests/                            -- node:test 回帰テスト（lock 不在・未登録・source 欠落・解析失敗の中止、未コミット・未追跡・ignore 対象の検出時にコピー前で中止すること・Step 5 フェンスは SKILL_DIR 基準〔正規形との一致・作業ディレクトリの囮を実行しない・ユーザー領域の配置・不備は gh を呼ばず exit 1〕）
  implement-issue-tree/
    scripts/                          -- 開発ファイル（implement-issue-tree.src.js が編集対象）とビルダー（build-workflow.mjs・token-diff.cjs・mangle-identifiers.cjs・alpha-verify.cjs。コメント・空白除去 → トークン照合 → 束縛名の改名 → α 同値の照合の順で、どれかが失敗すれば書かない。生成物は skills/implement-issue-tree/scripts/implement-issue-tree.js）
    tests/                            -- node:test の回帰テスト（lib の表の単体検査・偽 gh と実 git のサンドボックスによるスクリプト実行・ホスト配線・ビルダーと変異テスト tools/・プロンプト取得〔prompt-fetch-script・prompt-build・prompt-fetch-host・prompt-expand。lib/prompt-expand.mjs が呼び出し文を本文へ展開〕）・runner-*.test.mjs（ランナーの単体・偽 codex による結合テスト）。流し方と変異テストは skills/implement-issue-tree/references/testing.md
  create-commit/
    tests/                            -- node:test 回帰テスト（Step 2 (b) 目視レビューの出力形式〔ファイル:行・++ で始まる追加行・複数ファイルの行番号・TAB パス中止〕・(a) との awk 一致・agent-guard の allow）
  create-issue-tree/
    tests/                            -- node:test 回帰テスト（tree-prefetch〔GraphQL 先読みを偽 gh と lib/gql-fixtures.cjs で実行・REST との本文一致・カーソルと 20 回上限・別リポジトリ・失敗時の REST 復帰・環境のキャッシュ無視〕・新規作成・--root 両経路とも scripts/ のスクリプトを直接実行・引数検証・edit 失敗の終了コード伝播・ライブラリ契約・Step 5〜7 の呼び出しフェンスは SKILL_DIR 基準〔正規形との一致・作業ディレクトリの囮を実行しない・ユーザー領域の配置〕・プレースホルダー残りで中止・ページング・一時ファイル削除・Step 3 雛形への --root マージ・閉じた人手 issue の再開と scanbody の正本との差分〔p3〕・コードフェンス内の行を見出しと誤認しない／閉じ忘れフェンスで中止・update-issue-tree の管理マーカー区間と退避 `<details>` を壊さない／マーカー不整合・同名見出しの重複で中止・owner ラベルの判定基準（区間マーカーと基準の行・暫定判定の確認）・create-phase-issues.sh を偽 gh〔lib/fake-gh.cjs〕で実行〔GraphQL のバッチ〔リクエスト数・alias 単位の失敗と記録・応答の喪失と再実行時の照合・rate limit の待ちと上限・バッチ上限・逐語性・書き込みの間隔〔wi: 件数に比例した待ち・不正値で gh 0 回・rate limit の回数に数えない〕〕・起票と紐付けの順・sub ごとの owner・題名本文を評価しない・## 前提 と依存抽出の一致・不正な spec は gh 0 回・途中失敗の再実行・状態ファイルとの食い違い〔作成済みの子の sub 件数・milestone〕で中止・既存 Phase 親の再利用・PATH の bash と /bin/bash 3.2〕・human-blockers.sh を偽 gh で実行〔数え方・別リポジトリ・取得失敗と応答の形の崩れで止まる・環境に左右されない・Step 7 のフェンスと終了コード表・同梱フィルタとの一致〕・検証フェンスの GraphQL の一括読み取りと、失敗・errors・形の崩れ・1 ページ超での REST の全ページ読みへの戻り〔z-gql・z-fallback・API 呼び出し回数〕・owner ラベルの 3 段分割と人の作業の雛形・再開の照合と --repo の明示〔resume-guards〕・list-decision-issues.sh を偽 gh で実行〔範囲内外・子孫・ページング・停止〕・未回答の決定の切り替えの文面の契約・起票マーカーの本文 1 行目・各フェンスが自分で代入していない変数を使わない静的検査と、Step 1・2.5・3 のフェンスを別シェルで偽 gh と実行〔fence-self-contained〕）
  create-pr/
    tests/                            -- node:test 回帰テスト（SKILL.md の静的検査: git push が Step 2 のセキュリティチェックより後・gh pr create より前・前提条件に push 済みの要求が無い・force 系の push をしない・sandbox 節の git push と .git 書き込み）
  init-claude/
    tests/                            -- node:test 回帰テスト（version-pin）
  init-codex/
    tests/                            -- node:test 回帰テスト（agent-guard・codex-adapter・agents-md-block・asset-sync・version-pin）
  init-opencode/
    tests/                            -- node:test 回帰テスト（opencode-plugin・opencode-config・asset-sync・version-pin）
  setup-repo-guards/
    tests/                            -- node:test 回帰テスト（合格形・1 項目ずつの変異で不合格・型付き scalar × 文字列の位置の直積と引用符つきの対照・concurrency の group 必須・実行できる全 bash〔/bin/bash 3.2 と PATH の bash 5〕で結果が一致すること・上流テンプレートの実物 fixture〔fixtures/〕・PyYAML による oracle〔値の型まで str を要求〕・空ファイルとエラー JSON・使い方の誤り・出力に内容を含めないこと）。guards-scan・guards-classify を偽 gh で実行〔fail-closed・バッチ幅・rate〕、SKILL.md の SKILL_DIR フェンス、tools/compare-rest-graphql.sh は REST との新旧突き合わせ・読み取り専用
  sweep-sync-prs/
    tests/                            -- node:test 回帰テスト（gql-classify.jq の null・エラー分類表、gql-scan.sh を偽 gh で実行〔値は変数渡し・不正名は gh 0 回・失敗は判定不能・/bin/bash 3.2〕）
  sync-skills-lock/
    tests/                            -- node:test 回帰テスト（checker・restore・scope-guard・version-pin 等）
  sweep-sync-prs/
    tests/                            -- node:test 回帰テスト（api-budget.md と SKILL.md の関数を偽 gh で実行: 残量ゲート・rate limit の 403/429 を判定不能に・保護ゲートの 4 語・条件付き取得）
  sweep-main-red/
    tests/                            -- node:test 回帰テスト（gql-classify.jq の管理対象の判定〔上流 main-red-issue の目印の形〕・HEAD の push run による状態と判定不能、gql-scan.sh を偽 gh で実行〔値は変数渡し・不正値は gh 0 回・/bin/bash 3.2〕、api-budget.md の関数と sweep-sync-prs のバイト一致、SKILL_DIR フェンス）
  update-claude/
    tests/                            -- node:test 回帰テスト（version-pin）
  update-codex/
    tests/                            -- node:test 回帰テスト（asset-sync・codex-hooks-merge・version-pin）
  update-docs/
    tests/                            -- node:test 回帰テスト（select-target の選択と無変更・agents-section の追記・差し替え・unchanged・停止条件・フェンス・32768 バイト境界・init-codex との往復、SKILL.md Step 0 のフェンス〔SKILL_DIR 基準・作業ディレクトリの囮を実行しない・ユーザー領域と symlink・不備は exit 1〕）
  update-issue-tree/
    tests/                            -- node:test 回帰テスト（DELETE 失敗時に POST が呼ばれないこと、Step 8 の既存本文保持・移行・冪等・並行編集検知・マーカー不整合停止等・タイトルの文字参照変換〔create-issue-tree の CELL と同じ出力〕・旧形式の書き直し・create-issue-tree の --root 再マージとの往復〔相手のスキルが無ければ skip〕）、owner ラベルの再判定（判定基準の create-issue-tree との一致・SKILL.md の契約・承認後のみ適用）、起票マーカーの除外〔creation-marker: exit 12・承認の上書き・create-issue-tree との結合・SKILL.md 契約区間の逐語一致〕、owner-relabel-apply（apply-owner-relabel.sh を偽 gh で実行〔dry-run・sha256 の束縛・追記 → 除去の順・失敗時にラベルが残る・本文の安全性・書き込みの間隔・bash 3.2〕）、人手の待ち行列（写しと create-issue-tree の正本のバイト一致・Step 9 のフェンスを偽 gh で実行〔正常・0 件・取得失敗で停止・対象リポジトリは gh api の {owner}/{repo} で決める・SKILL_DIR 基準・作業ディレクトリの囮を実行しない・ユーザー領域・zsh〕・雛形の 2 区分と定義の区間の一致・戻る issue 数の定義）、tree-fetch（Step 1 の fetch_tree と検証フェンスを偽 gh で実行〔段ごとの GraphQL まとめ読み・REST への戻り・別リポジトリの子を辿らない・深さと循環の上限〕）、step7-split（Step 7 の分解フェンスを偽 gh で実行〔題名と本文を評価しない・検証失敗で gh 0 回・作成失敗で POST しない・owner の許可リスト・書き込み直前の待ち〕・散文の契約）、スクリプトを起動する 5 フェンスの SKILL_DIR 基準の検査〔skill-dir-fence: 正規形との逐語一致・囮を実行しない・ユーザー領域と symlink・不備は gh を呼ばず exit 1〕と zsh でも流す検査（zsh が無ければ skip）、lib/ に gh スタブ（作る一時ディレクトリは tmp-track.mjs でプロセス終了時に消す）
  update-opencode/
    tests/                            -- node:test 回帰テスト（asset-sync・opencode-config-merge・version-pin）
.claude/
  agents/
    research/
      skill-explorer.md               -- skills/ 横断調査・読み取り専用（Sonnet）
      sub-investigator.md             -- gh/git/CLI/hook 失敗調査（Sonnet）
      reference-researcher.md         -- 公式ドキュメント調査（Sonnet）
    author/
      skill-author.md                 -- skills/<name>/SKILL.md 作成編集（Sonnet）
      agent-author.md                 -- .claude/agents 作成編集（Sonnet）
      rules-author.md                 -- .claude/rules 作成編集（Sonnet）
      docs-writer.md                  -- CLAUDE.md/README 一覧・ツリー更新（Haiku）
    quality/
      skill-reviewer.md               -- SKILL.md 品質レビュー・読み取り専用（Sonnet）
      security-auditor.md             -- OWASP 監査・読み取り専用（Sonnet）
      frontmatter-linter.md           -- frontmatter/symlink 機械検証（Haiku）
      plan-verifier.md                -- 計画検証・読み取り専用（Sonnet）
  rules/
    delegation.md                     -- 委譲の原則（調査・設計フェーズ）
    delegation-impl.md                -- 委譲マッピング（作成・編集フェーズ）
    skill-authoring.md                -- スキル著作規約
    agent-authoring.md                -- エージェント著作規約
    conventional-commits.md           -- Conventional Commits 詳細規約
    security.md                       -- セキュリティチェック規約
    japanese-style.md                 -- 日本語スタイルガイド
    dotclaude-via-temp.md             -- .claude/ 操作時の一時ディレクトリルール
    description-style.md              -- description 著作スタイル
    reference-template.md             -- reference 型スキルの書式規約
    code-comment-style.md             -- コード内コメント・ドキュメンテーションコメント規約
    verification.md                   -- 完了ゲート規約（証拠なき完了宣言の禁止・5段階検証）
    debugging.md                      -- 根本原因デバッグ規約（修正前の原因調査・3回失敗でエスカレーション）
    ruleset-policy.md                 -- ブランチ ruleset 方針（strict 必ず false・required check の App 束縛・一括更新後の 3 軸検証）
    skill-vendoring-layout.md         -- downstream のスキル配置方針（.claude/skills は symlink / 実ディレクトリどちらでも可・配置差を理由に構成変更しない）
    github-actions.md                 -- GitHub Actions のキャッシュ方針（保存は main だけ・ルートの lockfile だけをハッシュ）
    tool-neutral-skills.md            -- 6 ツール中立のスキル本文規約（委譲・確認・引数・sandbox 節・同梱スクリプトは読み込んだ SKILL.md の場所から実行・静的検査）
  skills/                             -- skills/ へのシンボリックリンク（一部実ディレクトリ）
    create-skill/                     -- リポジトリ管理スキル（実ディレクトリ、sample/ に SKILL 雛形）
    create-agent/                     -- リポジトリ管理スキル（実ディレクトリ、sample/ に Agent 雛形）
    sweep-sync-prs/                   -- リポジトリ管理スキル（実ディレクトリ、references/ に詰まり類型の判定表・API の使い分けと残量ゲート）、scripts/ に棚卸し・鮮度判定の GraphQL 一括取得〔gql-scan.sh・gql-classify.jq。読み取り専用〕
    sweep-main-red/                   -- リポジトリ管理スキル（実ディレクトリ、references/ に main の赤の類型と対処・API の見積り）、scripts/ に main-red-issue の issue の棚卸しと HEAD の push run の判定の GraphQL 一括取得〔gql-scan.sh・gql-classify.jq。読み取り専用〕
    github-docs                       -- 参照スキル（symlink）
    anthropic-claude-code             -- 参照スキル（symlink）
    anthropic-claude-code-extend      -- 参照スキル（symlink）
    openai-codex                      -- 参照スキル（symlink）
    hermes-agent                      -- 参照スキル（symlink）
    google-gemini-cli                 -- 参照スキル（symlink）
    meta-muse-code                    -- 参照スキル（symlink）
    opencode-usage                    -- 参照スキル（symlink）
    opencode-build                    -- 参照スキル（symlink）
    (他 create-commit 等は skills/ への symlink)
  workflows/
    implement-issue-tree.js           -- イシューツリー自動開発 Workflow（symlink: ../../skills/implement-issue-tree/scripts/implement-issue-tree.js）
  settings.local.json                 -- ローカル権限設定（git 管理対象外）
  settings.json                       -- hooks 設定（SessionStart リマインダー）
```

## 委譲方針（必読）

main の役割は **対話・計画・委譲・報告** に徹する。token を消費する作業（調査・ファイル作成・編集・レビュー）は専門サブエージェントへ委譲する。

### パスベースの目安

| 操作対象パス | モード | 適用ルール |
|------------|--------|-----------|
| `_/`・`docs/`・`.claude/` の**閲覧のみ** | 調査・設計モード | `.claude/rules/delegation.md` |
| `skills/`・`.claude/agents/`・`.claude/rules/`・`CLAUDE.md` の**作成・編集** | 作成・編集モード | `.claude/rules/delegation-impl.md` |

### model 配分戦略

| 用途 | model |
|------|-------|
| 判定・生成（スキル著作・レビュー・調査） | Sonnet |
| 機械的・集計処理（frontmatter lint・ドキュメント更新） | Haiku |
| 複雑な計画立案 | Opus |

### 並列化

独立タスクは**同一メッセージ内で複数 Agent を起動**して並列実行する。依存関係がある場合のみ逐次実行。

例: 「skill-explorer で横断調査」と「reference-researcher で外部仕様確認」は並列起動可。

## Sub-agents

サブエージェントは `.claude/agents/` 配下に `subagent_type: <name>` frontmatter を持つ。`subagent_type: <name>` で呼び出す。

### research/ — 調査系（読み取り専用）

| subagent_type | model | 概要 |
|--------------|-------|------|
| `skill-explorer` | Sonnet | skills/ 横断調査・仕様把握 |
| `sub-investigator` | Sonnet | gh/git/CLI/hook 失敗の調査 |
| `reference-researcher` | Sonnet | 公式ドキュメント・外部仕様の調査 |

### author/ — 作成・編集系

| subagent_type | model | 概要 |
|--------------|-------|------|
| `skill-author` | Sonnet | `skills/<name>/SKILL.md` の作成・編集 |
| `agent-author` | Sonnet | `.claude/agents/` の作成・編集（dotclaude-via-temp 準拠） |
| `rules-author` | Sonnet | `.claude/rules/` の作成・編集（dotclaude-via-temp 準拠） |
| `docs-writer` | Haiku | `CLAUDE.md`・`README.md` の一覧・ツリー更新 |

### quality/ — 品質・検証系（読み取り専用）

| subagent_type | model | 概要 |
|--------------|-------|------|
| `skill-reviewer` | Sonnet | SKILL.md の品質レビュー |
| `security-auditor` | Sonnet | OWASP Top 10 セキュリティ監査 |
| `frontmatter-linter` | Haiku | frontmatter・symlink の機械検証 |
| `plan-verifier` | Sonnet | 計画ファイルの完了検証 |

## Rules

| ファイル | 対象 | 概要 |
|---------|------|------|
| `delegation.md` | main | 調査・設計フェーズの委譲原則 |
| `delegation-impl.md` | main / author 系 Agent | 作成・編集フェーズの委譲マッピング |
| `skill-authoring.md` | skill-author / skill-reviewer | スキル著作フォーマット・品質基準 |
| `agent-authoring.md` | agent-author | エージェント著作フォーマット・品質基準 |
| `code-comment-style.md` | 実装系スキル / 全 author Agent | コード内コメント・ドキュメンテーションコメント規約（役割・境界・文脈） |
| `conventional-commits.md` | create-commit / create-pr 等 | Conventional Commits 詳細規約 |
| `security.md` | security-auditor / create-pr 等 | OWASP Top 10 セキュリティチェック基準 |
| `japanese-style.md` | 全 Agent | 日本語スタイルガイド |
| `dotclaude-via-temp.md` | agent-author / rules-author | `.claude/` 操作時の一時ディレクトリルール |
| `description-style.md` | skill-author / agent-author / skill-reviewer / reference-researcher | description 著作スタイル（発火率・長さ・YAML 落とし穴） |
| `reference-template.md` | reference-researcher / skill-author | reference 型スキルの reference/*.md と README 索引の書式規約 |
| `verification.md` | implement-issue / implement-issue-tree / implement-review / implement-review-pr / create-pr | 完了ゲート（証拠なき完了宣言の禁止・5段階検証） |
| `debugging.md` | implement-issue / implement-issue-tree / sub-investigator | 根本原因デバッグ（修正前の原因調査・3回失敗でエスカレーション） |
| `ruleset-policy.md` | setup-repo-guards / implement-issue-tree / ruleset を変更する全作業 | ブランチ ruleset 方針（`strict_required_status_checks_policy` は必ず false・required check の `integration_id` 束縛・条件付きチェックを required にしない・一括更新後の 3 軸 + classic BP 検証） |
| `skill-vendoring-layout.md` | downstream リポジトリの構成を触る全作業 | スキル配置方針（`.claude/skills` の symlink / 実ディレクトリ混在を許容・配置統一の移行はしない・同期除外は対象限定入力で行う） |
| `github-actions.md` | `.github/workflows/` を変更する作業 / `skills/` の lockfile を変更する作業 | GitHub Actions のキャッシュ方針（容量上限と課金の前提・効果測定・保存は main への push だけ・ルートの lockfile だけをハッシュ・PR チェックリスト・配布物の lockfile が利用側のキャッシュキーに与える影響） |
| `tool-neutral-skills.md` | skill-author / skill-reviewer / `skills/` を編集する全作業 | 6 ツール中立の書き方（Claude Code / Codex / OpenCode / Hermes Agent / Gemini CLI / Muse Code で同じ手順になる定型文・委譲・確認と承認・引数・sandbox 節・同梱スクリプトは読み込んだ SKILL.md の場所（`SKILL_DIR`）から実行）。`.github/scripts/check-tool-neutral.sh` による静的検査 |

## Current Skills (28)

### 開発ワークフロー (12)

comment-code, create-commit, create-issue, create-issue-tree, create-plan, create-pr, implement-issue, implement-issue-tree, implement-review, implement-review-pr, update-docs, update-issue-tree

### GitHub Projects 管理 (7)

project-init, project-add-items, project-create-issues, project-view-status, project-update-items, project-sync-issues, project-archive-done

### エージェントセットアップ (7)

init-claude, update-claude, setup-repo-guards, init-codex, update-codex, init-opencode, update-opencode

### 上流貢献 (2)

contribute-skill, sync-skills-lock

### リポジトリ管理スキル（.claude/skills/ に配置）

create-skill, create-agent, sweep-sync-prs, sweep-main-red

管理スキルの frontmatter には `metadata.internal: "true"` を付ける（付けないと skills CLI の `--list` と `--all` に出て downstream に誤って配布されるため。新しく管理スキルを足すときも同じにする）。

### 参照スキル（.claude/skills/ に配置）

github-docs, anthropic-claude-code, anthropic-claude-code-extend, openai-codex, hermes-agent, google-gemini-cli, meta-muse-code, opencode-usage, opencode-build

## Conventions

### Conventional Commits

全スキルで `type(scope): subject` 形式を徹底。

- **Types:** feat, fix, docs, refactor, test, chore, style, build, ci, perf
- **Subject:** 72 文字以下、命令形/現在形、日本語可
- **Breaking Changes:** `!` 接尾辞 or body に `BREAKING CHANGE:`

### .claude/ ディレクトリ操作

`.claude/` 配下のファイル作成・編集は `_/dotclaude/` で一時作業し、完了後に `mv` で移動する。`rm -rf _/dotclaude` は禁止（共有ディレクトリのため `rmdir` で空ディレクトリのみ削除）。

### セキュリティレビュー

create-pr, implement-issue, implement-review, implement-review-pr で OWASP Top 10・ハードコードされた秘密情報・XSS・入力バリデーション・認証認可を必須チェック。セキュリティ問題がある場合はマージをブロック。

### ユーザー承認フロー

implement-issue は計画作成後にユーザー承認を必須とする。承認なしで実装を開始してはならない。

### 日本語出力

全スキルの出力・レポートは日本語で記述する。

## hooks（settings.json）

`.claude/settings.json` に SessionStart hook を設定する。セッション開始時に以下のリマインダーを echo で出力する:

- 日本語でやりとりする
- 作業は subagent へ委譲し main の token 消費を抑える（delegation.md / delegation-impl.md）
- `.claude/` 配下の編集は `_/dotclaude/` 経由（dotclaude-via-temp）
- Conventional Commits 厳守（`--no-verify` 禁止）
- implement-issue は計画承認後に実装

## Skill Anatomy

各スキルは `skills/<name>/SKILL.md` に YAML frontmatter + 手順を記述する。`.claude/skills/` からシンボリックリンクで参照される。

```yaml
---
name: <skill-name>
description: <one-line description>
---
```

## Adding a New Skill

1. `create-skill` スキルを呼び出す（scaffold・symlink・update-docs まで自動化）。
   または手動で行う場合:
   1. `skills/<name>/SKILL.md` を作成（frontmatter + 手順）
   2. `.claude/skills/<name>` にシンボリックリンクを作成:
      `ln -s ../../skills/<name> .claude/skills/<name>`
   3. `update-docs` スキルで CLAUDE.md のスキル一覧・構成を更新

## Adding a New Agent

1. `create-agent` スキルを呼び出す（dotclaude-via-temp 準拠で scaffold）。
   または手動で行う場合:
   1. `_/dotclaude/agents/<category>/<name>.md` に frontmatter + 手順を作成
   2. `mv` で `.claude/agents/<category>/<name>.md` に移動
   3. `update-docs` スキルで CLAUDE.md の Sub-agents 一覧を更新

## Adding a New Repository

新規のスキル配布リポジトリは [Fandhe-AI/template-skills](https://github.com/Fandhe-AI/template-skills) テンプレートから作成する。`gh repo create <org>/<name> --template Fandhe-AI/template-skills` で作成後は、sample-skill を置き換え、Overview を差し替え、`setup-repo-guards` を適用する。
