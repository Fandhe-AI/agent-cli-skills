# Repository Structure 詳細

`CLAUDE.md` の `## Repository Structure` は各行を 1〜2 行の要約に留める（容量の方針は `.claude/rules/context-budget.md`）。この文書は `skills/` と `dev/` の各ディレクトリについて、スクリプト・テストの契約を省略せずに残した原本である。ディレクトリを足す・変えるときは、`skills/`・`dev/` の配下の行はこの文書だけに書き、`CLAUDE.md` のツリーにはトップレベルの 1 行要約だけを置く。

## skills/ と dev/ の詳細ツリー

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
    references/                       -- design-principles.md（設計の原則の計画での当て方。本文は dev-principles を参照）
  create-pr/
  create-verification-skill/
    references/                       -- template.md（配置規則・検証スキルと機能マップの雛形）・maintain.md（保守の手順）・project-{cli,server,web,library}.md（種類別の既定）・safety.md（秘密情報・隔離・破壊的操作）・third-party-notices.md（出典と MIT）
  decide-before-ask/
    references/                       -- criteria.md（類型別の判断軸）・record-format.md（記録の形式・参照と有効化の規則）・extract-decisions.md（候補の抽出とマスク）・measure-questions.md（質問数の数え方）
    scripts/                          -- lookup-decision.mjs（記録を 1 件引く。読み取り専用）・extract-decisions.mjs（ログと memory から候補を作る）・confirm-decisions.mjs（候補の一覧・有効化・見送り）・measure-questions.mjs（質問数の集計。読み取り専用）。共有の処理は lib/。契約は各ファイルの冒頭と references/
  implement-issue/
  implement-issue-tree/
    references/                       -- 引数の詳細（args-reference.md は索引で、本体は主題別の args-reference/ 4 本）・opt-in テスト宣言の詳細（optin-tests.md）・base 取り込み専用ループ（base-merge.md）・cancel された run の残存 check の検知と対処（residual-check.md。residual-check-detection テストが (A) のスクリプトを抽出して実行）・API 残量ゲートと使用回数の見積り（api-rate-limit.md）・自動マージ設計（automerge-design.md は索引で、本体は主題別の automerge-design/ 10 本）・検証手順・復旧（recovery.md は索引で、本体は主題別の recovery/ 6 本）・エージェント呼び出し数の予算（agent-call-budget.md は索引で、本体は agent-call-budget/ 2 本）・レポート書式・スクリプト実行の信頼モデル（script-trust-model.md は索引で、本体は主題別の script-trust-*.md 14 本。各 30KB 以内。上の 4 つの索引も主題別ファイルは各 30KB 以内）・テストの流し方と変異テストの使い方（testing.md は索引で、本体は主題別の testing/ 3 本）・Codex 版ランナーの使い方・前提・終了コード・制約（runners.md）・マージ後に次のランへ進む手順（merge-wait.md）、SKILL.md から逐語で移した本文（skill-details.md 索引と skill-details-<主題>.md）・無人実行の契約と判断ログ（run-contract-log.md。書き込み専用で、ゲートの判定には使わない）
    prompts/                          -- 静的なプロンプト文（<name>.md）。run-verified.sh --prompt が sha256 を照合して出し、末尾に読了トークン。ビルダーが sha256 とトークンを生成物へ埋め込む（Issue #1186。references/script-trust-model.md）
    runner/                           -- Codex 版ランナー（run.mjs が生成物 implement-issue-tree.js を変えずに評価し、agent() だけを adapters/codex.mjs で実装。lib/ にホスト側の直接実行〔agent-host.mjs・cleanup-host.mjs〕・ガード・pin・設定検証、config/default.json。OpenCode は未対応〔#853〕。使い方は references/runners.md）
    sample/                           -- 引数例・ツリー例
    scripts/                          -- 観測（observe-pr.sh〔CI 完了待ちは gh の購読を作る〕・wait-pr-merge.sh〔ランの後のマージ待ち。gh の購読を作る〕・fetch-tree.sh・repo-scan.sh・human-result.sh・declared-deps.sh・measure-*.sh）、封筒つき出力と launcher（lib/signed-output.sh・run-verified.sh）、push・PR（pr-push.sh・base-merge.sh・reply-resolve.sh）、マージ前検証（merge-gate.sh・merge-guard-hook.sh）、worktree 掃除と回復（worktree-remove.sh・recover-prep.sh）、状態書き込み（state.sh）、生成物 implement-issue-tree.js（直接編集禁止・開発ファイルは dev/ 側）。純関数は lib/*-lib.sh（source 専用）。各スクリプトの契約は冒頭コメントと references/script-trust-model.md
  implement-review/
    references/                       -- review-principles.md（原則の観点と止める指摘の証拠の基準。本文は dev-principles を参照）
  implement-review-pr/
    references/                       -- review-principles.md（原則の観点と止める指摘の証拠の基準。本文は dev-principles を参照）
  init-claude/
    assets/                           -- rules/context-budget.md・rules/worktree.md（context 予算規約と worktree 運用規約〔`paths:` 付き〕の雛形の正本。調整せずそのまま写す。update-claude の写しはこれとバイト同一）
    references/                       -- rule-templates.md（Step 3-3 の雛形: context-budget.md の写し方と CLAUDE.md の Rules 表の行・code-comment-style.md・out-of-scope-tracking.md の雛形骨子）・worktree-setup.md（worktree.md の写し方・CLAUDE.md に入れる 3 行・`_/` の無視の診断と承認後の追記）
  init-codex/
    assets/                           -- hooks（agent-guard.sh 共通ガード・codex-pretooluse.sh・codex-session-start.sh）・codex（hooks.json・rules・agents）・scripts/agents-md-block.sh（AGENTS.md 管理区間）
    references/                       -- 結果語彙の表・経路 B（退避と案内）・検証コマンド・ガードの限界・skills CLI の固定・ignore-underscore.md（`_/` の診断と承認後の追記）
  init-opencode/
    assets/                           -- opencode（plugins/agent-guard・opencode.jsonc・agents）・hooks/agent-guard.sh（共通ガード）・scripts/agents-md-block.sh（AGENTS.md 管理区間）
    references/                       -- 配置の補足・結果語彙の表・検証コマンド・ガードの限界・skills CLI の固定・ignore-underscore.md（`_/` の診断）
  update-docs/
    scripts/                          -- select-target.sh（更新対象の選択。CLAUDE.md があれば claude、無く AGENTS.md があれば agents、同一ファイルは agents、どちらも無ければ none）、agents-section.sh（AGENTS.md の update-docs 専用区間だけを追記・差し替え。区間外はバイト不変・マーカー不整合と agents-md 区間との入れ子は書かず停止・32 KiB 超は警告）、tree-dest.sh（CLAUDE.md の構造ツリーの詳細を書く先の判定。CLAUDE.md に置き場所の宣言があればそれだけを使う declared〔危ない宣言は error-declared〕、無ければ docs/repo-structure/ があれば split〔両方あっても優先〕、docs/repo-structure-details.md だけなら details、無ければ claude。--base で変更のあったトップレベルのディレクトリごとの書く先〔対応するファイルが無ければ既存は skip・新規は ask〕・CLAUDE.md が 20000 バイト超で警告・読み取り専用。手順は references/tree-details.md）
  update-issue-tree/
    scripts/                          -- reassign-sub-issue.sh（closed 親下の残置 open issue 付け替え・孤児再配置。DELETE→POST を単一プロセスで冪等に実行し、書き込みの直前に WRITE_INTERVAL_SEC 秒待つ。cross-repository sub-issue は非対応で exit 2。孤児経路で本文に起票マーカーがあれば exit 12 で止まり --allow-creation-marker の承認でだけ続行）、reassign-lib.sh（Step 3/4 の呼び出し側共有ヘルパー。計画配列の存在・型検証と終了ステータス解釈。両フェンスが自己完結的に source する）、apply-owner-relabel.sh（Step 7.5 の承認済み owner:human 除去。前提の追記 → 読み直し → ラベル除去の順を 1 プロセスで守り、題名・本文は sha256 で承認に束縛・失敗時はラベルを残す・書き込みの前に WRITE_INTERVAL_SEC 秒待つ・依存の判定は同梱フィルタ）、update-root-body.sh（Step 8 のルート本文部分更新。マーカー間の管理ブロックのみ差し替え・既存本文は保持・マーカー無し本文は旧 Phase 表を details へ退避して移行・exit 4/5 で fail-closed）、human-blockers.sh・tree-lib.sh・declared-deps-filter.jq（Step 9 の人手の待ち行列の数え上げ。create-issue-tree の同名ファイルの写しで直接編集しない・読み取り専用）
  update-claude/
    assets/                           -- rules/context-budget.md・rules/worktree.md（init-claude の正本の写し）
    references/                       -- rules-update.md（Step 2-2・4-2 の詳細: context-budget.md の有無の診断と追加〔dotclaude-via-temp 経由でも最終配置先を確かめる〕・旧雛形〔過去に配った雛形と sha256 が一致〕の承認後の差し替え〔それ以外の既存は上書きせず中身も比べない〕・code-comment-style.md の旧版判定）、worktree-update.md（worktree.md・CLAUDE.md の 3 行・`_/` の診断と追補。settings.json の Worktree 系 hook は入れない）
  update-codex/
    assets/                           -- init-codex と同じ資産（hooks・codex・scripts/agents-md-block.sh）・scripts/codex-hooks-merge.sh（hooks.json のマージ）
    references/                       -- init-codex と同じ主題に加え、apply-assets.md（配置コマンド）・diagnose.md（診断コマンド）
  update-opencode/
    assets/                           -- init-opencode と同じ資産（opencode・hooks・scripts/agents-md-block.sh）・scripts/opencode-config-merge.mjs（opencode.jsonc のマージ）
    references/                       -- 診断・追補・検証の手順・ガードの限界・skills CLI の固定・ignore-underscore.md（`_/` の診断）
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
    scripts/                          -- skills-lock-update.sh（Step 4〜5.5 を 1 スキル分実行する。SKILL.md は SKILL_DIR 基準で呼ぶだけ。終了コード 0 承認へ / 1 停止 / 3 skip / 4 checker の承認待ち）
  dev-principles/
    references/                       -- README.md（索引）・core.md・architecture.md・verification.md・delegation.md・meta.md・third-party-notices.md
  manage-worktrees/
    scripts/                          -- audit.sh（棚卸しの事実・マージ判定・PR・分類を出す。純関数は lib/audit-classify.sh）・lib/worktree-guard.sh（対象の中で git を呼ぶ前の照合。両スクリプトが使う）・worktree.sh（create / list / remove〔安全ゲート付き・force なし〕。_/worktrees/<slug> に worktree を作りメタ情報 .meta/<slug>.json を書く。終了コード 0 成功 / 1 拒否 / 2 使い方 / 3 _/ が無視されていない / 4 remove が保持）
    references/                       -- scripts.md・audit.md・cleanup.md・third-party-notices.md
dev/                                  -- 開発専用（配布物 skills/ の外・下流へ配布されない）。dev/<name>/tests/ が skills/<name>/ のテスト
  comment-code/
    tests/                            -- node:test 回帰テスト（言語別の strip・scan、trim-verify の NG 経路〔実行時に読まれる doc の要目視・指示コメントの保護語・docstring だけの本体・ヒアドキュメント・行内コード・doctest・保護語・引数〕、SKILL_DIR フェンス、sh の文脈追跡〔#1118 の再現・main の挙動の固定・bash ラベル付きコーパス fixtures/sh-corpus・awk 実装ごと〕）
    tools/                            -- 手で実行する道具（CI では流さない）。sh-compare.sh は 2 つの awk で全 sh/bash（--non-sh は他言語）の出力を比べ、heredoc-fuzz.mjs は bash で本文の読まれ方を判定して fail-open を数える
  contribute-skill/
    tests/                            -- node:test 回帰テスト（lock 不在・未登録・source 欠落・解析失敗の中止、未コミット・未追跡・ignore 対象の検出時にコピー前で中止すること・Step 5 フェンスは SKILL_DIR 基準〔正規形との一致・作業ディレクトリの囮を実行しない・ユーザー領域の配置・不備は gh を呼ばず exit 1〕）
  implement-issue-tree/
    scripts/                          -- 開発ファイル（implement-issue-tree.src.js が編集対象）とビルダー（build-workflow.mjs・token-diff.cjs・mangle-identifiers.cjs・alpha-verify.cjs。コメント・空白除去 → トークン照合 → 束縛名の改名 → α 同値の照合の順で、どれかが失敗すれば書かない。生成物は skills/implement-issue-tree/scripts/implement-issue-tree.js）
    tests/                            -- node:test の回帰テスト（lib の表の単体検査・偽 gh と実 git のサンドボックスによるスクリプト実行・ホスト配線・ビルダーと変異テスト tools/・プロンプト取得〔prompt-fetch-script・prompt-build・prompt-fetch-host・prompt-expand。lib/prompt-expand.mjs が呼び出し文を本文へ展開〕・判断ログと実行の契約の純関数〔decision-log-unit〕）・runner-*.test.mjs（ランナーの単体・偽 codex による結合テスト）。流し方と変異テストは skills/implement-issue-tree/references/testing/run-and-mutation.md
  create-commit/
    tests/                            -- node:test 回帰テスト（Step 2 (b) 目視レビューの出力形式〔ファイル:行・++ で始まる追加行・複数ファイルの行番号・TAB パス中止〕・(a) との awk 一致・agent-guard の allow）
  create-issue-tree/
    tests/                            -- node:test 回帰テスト（tree-prefetch〔GraphQL 先読みを偽 gh と lib/gql-fixtures.cjs で実行・REST との本文一致・カーソルと 20 回上限・別リポジトリ・失敗時の REST 復帰・環境のキャッシュ無視〕・新規作成・--root 両経路とも scripts/ のスクリプトを直接実行・引数検証・edit 失敗の終了コード伝播・ライブラリ契約・Step 5〜7 の呼び出しフェンスは SKILL_DIR 基準〔正規形との一致・作業ディレクトリの囮を実行しない・ユーザー領域の配置〕・プレースホルダー残りで中止・ページング・一時ファイル削除・Step 3 雛形への --root マージ・閉じた人手 issue の再開と scanbody の正本との差分〔p3〕・コードフェンス内の行を見出しと誤認しない／閉じ忘れフェンスで中止・update-issue-tree の管理マーカー区間と退避 `<details>` を壊さない／マーカー不整合・同名見出しの重複で中止・owner ラベルの判定基準（区間マーカーと基準の行・暫定判定の確認）・create-phase-issues.sh を偽 gh〔lib/fake-gh.cjs〕で実行〔GraphQL のバッチ〔リクエスト数・alias 単位の失敗と記録・応答の喪失と再実行時の照合・rate limit の待ちと上限・バッチ上限・逐語性・書き込みの間隔〔wi: 件数に比例した待ち・不正値で gh 0 回・rate limit の回数に数えない〕〕・起票と紐付けの順・sub ごとの owner・題名本文を評価しない・## 前提 と依存抽出の一致・不正な spec は gh 0 回・途中失敗の再実行・状態ファイルとの食い違い〔作成済みの子の sub 件数・milestone〕で中止・既存 Phase 親の再利用・PATH の bash と /bin/bash 3.2〕・human-blockers.sh を偽 gh で実行〔数え方・別リポジトリ・取得失敗と応答の形の崩れで止まる・環境に左右されない・Step 7 のフェンスと終了コード表・同梱フィルタとの一致〕・検証フェンスの GraphQL の一括読み取りと、失敗・errors・形の崩れ・1 ページ超での REST の全ページ読みへの戻り〔z-gql・z-fallback・API 呼び出し回数〕・owner ラベルの 3 段分割と人の作業の雛形・再開の照合と --repo の明示〔resume-guards〕・list-decision-issues.sh を偽 gh で実行〔範囲内外・子孫・ページング・停止〕・未回答の決定の切り替えの文面の契約・起票マーカーの本文 1 行目・各フェンスが自分で代入していない変数を使わない静的検査と、Step 1・2.5・3 のフェンスを別シェルで偽 gh と実行〔fence-self-contained〕）
  create-pr/
    tests/                            -- node:test 回帰テスト（SKILL.md の静的検査: git push が Step 2 のセキュリティチェックより後・gh pr create より前・前提条件に push 済みの要求が無い・force 系の push をしない・sandbox 節の git push と .git 書き込み・Step 4 の Test plan の小見出し 3 つ〔実行した確認・省いた手順と理由・未検証の範囲〕の順と、空でも「なし」と書く規則）
  decide-before-ask/
    tests/                            -- node:test 回帰テスト（lookup-decision・extract-decisions・extract-codex・extract-opencode・confirm-decisions・measure-questions・criteria〔類型の定数との一致〕・skill-dir-fence〔起動フェンスの正規形との一致〕・tool-neutral-rule〔規約が省ける確認を広げていないこと〕・mask-and-truncate〔伏せる形式・長い決定・回答の説明と判断文の必須・撤回・旧版の行〕・input-limits〔読む入力・回答待ちの質問・置き場の大きさの上限〕・report〔4 本の CLI が出す操作名と所要時間〕）。データはすべて架空で、置き場は一時ディレクトリ
  init-claude/
    tests/                            -- node:test 回帰テスト（version-pin・context-budget-asset〔正本の sha256 と長さの固定・update-claude の写しと正本の一致・テスト自体の一致・参照〕・worktree-template〔worktree.md の写しの一致・paths・Worktree 系 hook を入れないこと・両 references のフェンス一致・導入一覧の行・確認の前の索引の一致と検出条件・計画承認の記述の残存。update-claude と同一〕）
  init-codex/
    tests/                            -- node:test 回帰テスト（agent-guard・codex-adapter・agents-md-block・asset-sync・version-pin・skill-list-and-ignore〔4 スキルの導入対象の一覧と `_/` の診断〕）
  init-opencode/
    tests/                            -- node:test 回帰テスト（opencode-plugin・opencode-config・asset-sync・version-pin）
  setup-repo-guards/
    tests/                            -- node:test 回帰テスト（合格形・1 項目ずつの変異で不合格・型付き scalar × 文字列の位置の直積と引用符つきの対照・concurrency の group 必須・実行できる全 bash〔/bin/bash 3.2 と PATH の bash 5〕で結果が一致すること・上流テンプレートの実物 fixture〔fixtures/〕・PyYAML による oracle〔値の型まで str を要求〕・空ファイルとエラー JSON・使い方の誤り・出力に内容を含めないこと）。guards-scan・guards-classify を偽 gh で実行〔fail-closed・バッチ幅・rate〕、SKILL.md の SKILL_DIR フェンス、tools/compare-rest-graphql.sh は REST との新旧突き合わせ・読み取り専用
  manage-worktrees/
    tests/                            -- node:test 回帰テスト（create・list・remove〔保持・拒否・対象の外に触れない〕・reject〔拒否・exit 3・symlink〕・audit・audit-classify〔分類の純関数の表〕・audit-pr〔偽 gh〕・audit-flavor〔stat/date の shim〕・audit-timeout〔通信の期限〕・list-failure〔一覧の取得失敗で止まる〕・trust-remove / trust-audit〔細工した worktree・submodule・symlink の設定を実行せず保持・不明〕・worktree-guard〔照合の純関数〕・unseen-loss〔status に出ないデータ損失の保持〕・skill-dir-fence。/bin/bash 3.2 と PATH の bash の両方）
  sync-skills-lock/
    tests/                            -- node:test 回帰テスト（checker・restore・scope-guard・version-pin・exit-codes〔終了コード・source の安全弁・submodule 配下の lock〕・skill-dir-fence〔Step 4 の SKILL_DIR フェンス〕等）
  update-claude/
    tests/                            -- node:test 回帰テスト（version-pin・context-budget-asset〔init-claude と同一のテスト〕・worktree-template〔init-claude と同一のテスト〕・gitignore-underscore〔references の `_/` の診断・追記フェンスを使い捨ての git リポで実行。否定パターン・info/exclude・symlink・承認なしを確かめる〕・context-budget-replace〔references/rules-update.md の診断と旧雛形の差し替えを一時ディレクトリで実行。fixtures/ の過去の雛形だけを承認後に差し替え、調整済み・symlink は上書きしない〕）
  update-codex/
    tests/                            -- node:test 回帰テスト（asset-sync・codex-hooks-merge・version-pin）
  update-docs/
    tests/                            -- node:test 回帰テスト（select-target の選択と無変更・agents-section の追記・差し替え・unchanged・停止条件・フェンス・32768 バイト境界・init-codex との往復、SKILL.md Step 0 のフェンス〔SKILL_DIR 基準・作業ディレクトリの囮を実行しない・ユーザー領域と symlink・不備は exit 1〕、tree-dest の移動先〔1 ファイル・分割・両方・無し・宣言〕と書く先の対応・宣言の拒否・--root の検査・wc の失敗・20000 バイト境界〔マルチバイト〕・リポジトリ外へのリンクで停止・tree-details.md のフェンス）
  update-issue-tree/
    tests/                            -- node:test 回帰テスト（DELETE 失敗時に POST が呼ばれないこと、Step 8 の既存本文保持・移行・冪等・並行編集検知・マーカー不整合停止等・タイトルの文字参照変換〔create-issue-tree の CELL と同じ出力〕・旧形式の書き直し・create-issue-tree の --root 再マージとの往復〔相手のスキルが無ければ skip〕）、owner ラベルの再判定（判定基準の create-issue-tree との一致・SKILL.md の契約・承認後のみ適用）、起票マーカーの除外〔creation-marker: exit 12・承認の上書き・create-issue-tree との結合・SKILL.md 契約区間の逐語一致〕、owner-relabel-apply（apply-owner-relabel.sh を偽 gh で実行〔dry-run・sha256 の束縛・追記 → 除去の順・失敗時にラベルが残る・本文の安全性・書き込みの間隔・bash 3.2〕）、人手の待ち行列（写しと create-issue-tree の正本のバイト一致・Step 9 のフェンスを偽 gh で実行〔正常・0 件・取得失敗で停止・対象リポジトリは gh api の {owner}/{repo} で決める・SKILL_DIR 基準・作業ディレクトリの囮を実行しない・ユーザー領域・zsh〕・雛形の 2 区分と定義の区間の一致・戻る issue 数の定義）、tree-fetch（Step 1 の fetch_tree と検証フェンスを偽 gh で実行〔段ごとの GraphQL まとめ読み・REST への戻り・別リポジトリの子を辿らない・深さと循環の上限〕）、step7-split（Step 7 の分解フェンスを偽 gh で実行〔題名と本文を評価しない・検証失敗で gh 0 回・作成失敗で POST しない・owner の許可リスト・書き込み直前の待ち〕・散文の契約）、スクリプトを起動する 5 フェンスの SKILL_DIR 基準の検査〔skill-dir-fence: 正規形との逐語一致・囮を実行しない・ユーザー領域と symlink・不備は gh を呼ばず exit 1〕と zsh でも流す検査（zsh が無ければ skip）、lib/ に gh スタブ（作る一時ディレクトリは tmp-track.mjs でプロセス終了時に消す）
  update-opencode/
    tests/                            -- node:test 回帰テスト（asset-sync・opencode-config-merge・version-pin）
```

## .claude/ 配下の詳細ツリー（CLAUDE.md で要約した行の原本）

```
docs/rules/                           -- rule 名ごとの詳細（rules を予算内に保つため移した節。rule の索引から参照）
docs/agents/                          -- agent 名ごとの詳細（agent が Read する移設先）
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
    context-budget.md                 -- context を増やさない予算規約（SKILL.md・CLAUDE.md・rules・MEMORY のサイズ）
  skills/                             -- skills/ へのシンボリックリンク（一部実ディレクトリ）
    create-skill/                     -- リポジトリ管理スキル（実ディレクトリ、sample/ に SKILL 雛形）
    create-agent/                     -- リポジトリ管理スキル（実ディレクトリ、sample/ に Agent 雛形）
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

## CLAUDE.md の Rules 表で短縮した行の原本

`docs/claude-md-rules-table-original.md` に置く。
