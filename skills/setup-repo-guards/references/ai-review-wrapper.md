# Step 1: ai-review wrapper の導入（詳細）

SKILL.md の Step 1 から参照する。wrapper の取得元・構造検査の仕様・runner 方針・`skip-branch-prefixes` の受容条件の確認手順。
全文を読まず、見出しを grep して該当節だけ offset / limit で読んでよい。実行するフェンス（取得・検査・配置）は SKILL.md の Step 1 にある。

## 使い方の visibility の注記（原文）

- 第 2 引数: visibility（`public` / `private` の完全一致のみ。Step 0 で検証する）。runner 方針の分岐に使う（public は ubuntu ホステッド、private は self-hosted。ai-review の review ジョブのみ self-hosted の専用 runner の例外。AI レビューの gate / preflight / post_feedback と、本 org の public repo の軽量の job は別枠で、後述の runner 方針を参照）

## 方針と置き換え

`.github/workflows/ai-review.yml` を wrapper として追加し、Fandhe-AI/actions の reusable workflow
`ai-review-multi.yml` を **可変タグ `@latest`** で参照する（Fandhe-AI/actions の利用側規約。`latest` は main へ
自動追従するため、参照の更新作業は不要。commit SHA 固定・`@main` は使わない）。
`ai-review-multi.yml` は中で provider ごと（現在は codex と antigravity）に `ai-review.yml` を呼び、結果を
集約ジョブ `ai-review-gate` にまとめる。呼ぶ provider は Fandhe-AI/actions 側が持つため、wrapper に `provider` は書かない。
旧 `codex-review.yml` は Fandhe-AI/actions から削除済みのため、新規導入では使わない。

- 既に multi 形式の `.github/workflows/ai-review.yml`（`ai-review-multi.yml@latest` を呼ぶ形）がある場合だけ、
  この Step をスキップする。単一 provider 形式の場合はスキップせず、下記の置き換えへ進む
- 旧 `.github/workflows/codex-review.yml` が残っている場合は、`codex-review.yml@latest` が解決できず
  レビューが動かない状態になっている。Fandhe-AI/actions の `ai-review/README.md`「codex-review からの移行」の
  手順（入力名の対応表・required check 名の差し替え順序）に従って置き換える
- 既存の `ai-review.yml` が単一 provider 形式（`ai-review.yml@latest` を呼び `with:` に `provider` を書く形）の場合は、
  そのままでは `ai-review / ai-review-gate` が報告されず、SKILL.md の Step 1 の構造検査（`verify-ai-review-wrapper.sh`）にも合格しない。Fandhe-AI/actions の `ai-review/README.md`「複数モデルでの同時レビュー」に従って
  multi 形式へ置き換え、必須チェックを `ai-review / ai-review-gate` へ差し替える（チェック名が変わるため、
  SKILL.md の Step 4.3「チェック名が変わる PR をマージするとき」（詳細は `ruleset-apply.md`）の順序に従う）

一括適用では、`latest` の commit SHA 解決・テンプレートの取得と構造検査は run の最初に 1 回だけ行い、
全リポジトリで同じ SHA とファイルを使う（取得元が同じため。リポジトリごとに繰り返さない）。

## 取得元の固定と構造検査

wrapper は複数モデルのテンプレート（`ai-review/templates/ai-review.multi.yml`）をコピーして作る（ジョブ ID は `ai-review`。
必須チェック名 `ai-review / ai-review-gate` の先頭になるため変えない）。
取得元を commit SHA に固定し、配置前に構造検査を通す。テンプレートを ref 指定なし・無検証で配置すると、
取得元の改ざん・誤更新がそのまま対象リポジトリの workflow になるため。

- `@latest` を wrapper に残すのは Fandhe-AI/actions の組織規約として受容した残留リスクである
  （実行時の reusable workflow の内容は wrapper 側で固定しない）。本手順の固定取得と検査が塞ぐのは
  「wrapper ファイル自体の改ざん・誤配置」だけで、`latest` タグ自体の改ざんは検査と目視で補う限界がある
- 検査スクリプト（`scripts/verify-ai-review-wrapper.sh`）は allow-list 方式で、`uses:` が期待値
  （`Fandhe-AI/actions/.github/workflows/ai-review-multi.yml@latest`）と完全一致でちょうど 1 件・特権トリガー無し・`run:` / `steps:` / `env:` 無し・`secrets: inherit` 無し・権限が
  `contents: read`（ジョブ側のみ加えて `pull-requests: write`）に限られ、両 permissions が欠落していないこと、
  `on:` 配下が `pull_request` のみであることを確かめる（親キーを追跡し、任意のジョブ名は `jobs:` 直下だけ許可）。
  構造は行の位置に依存しない状態機械で追い、ジョブの設定はジョブ ID の行より後ろ（現在のジョブ）でだけ受理して、そのジョブ自身が `uses`・権限を揃えていることを確かめる（ジョブ ID を末尾へ移す等の並べ替えは不可）。
  ジョブ ID は `ai-review` に完全一致させ、`with` に `provider`・`runner` を書いた形は不合格にする（呼ぶ provider と review ジョブの runner は `ai-review-multi.yml` が持つ）。
  単一 provider 形式（`ai-review.yml@latest` + `with.provider`）も不合格（このスキルが配置するのは multi テンプレートだけで、単一形式は `ai-review / ai-review-gate` を報告しない）。
  `with` は任意だが、書くなら子キーが 1 件以上要る。キーは `ai-review-multi.yml` の入力のうち許可リストにある `skip-branch-prefixes`・`post-feedback-runner`・`gate-runner`・`collaborators-only`・`allowed-bot-actors`・`block-priorities`・`prompt-path` に限り、`secrets` は書かない（`ai-review-multi.yml` は secret を受け取らない）。
  値はキーごとに許可する文法へ完全一致させる（`with` の値は 1 行の plain scalar か全体を引用符で囲んだ文字列で、`: `・`#`・anchor・tag・flow 記法は不可。
  `types` / `branches` は `[a, b]` を要素に分割し、各要素の前後の空白だけを除いて許可語と完全一致、`types` は `opened` / `synchronize` / `reopened` が要素として揃うこと。空要素・要素内部の空白・重複は不可）。
  文字列が必要な位置（`name`・ジョブ ID・`concurrency.group`・`with` の文字列キー・`branches` の要素）では、引用符なしで書くと YAML が null・真偽値・数値・日付に解決する値（`null`・`~`・`true`・`yes`・`on`・`1`・`1_000`・`0x1F`・`1.5`・`.inf`・`2026-10-24` 等。YAML 1.1 と 1.2 の和集合）を拒否する。
  `post-feedback-runner` と `gate-runner` は同じ文法（空白・コロン・記号を含まない 1 語）で許可する。`with` の値は引用符で囲めば文字列として許可する（`post-feedback-runner: "yes"`）。`branches` の要素は引用符つきに未対応のため、数字だけ・日付形のブランチ名は許可リスト更新の対象にする。
  `concurrency` は任意だが、あるときは `group` を必須とする。ファイル内容は出力しない

## 配置後・runner 方針・資格情報

- 配置後は `cat .github/workflows/ai-review.yml` で全文を目視確認し、コミット本文に
  `取得元: Fandhe-AI/actions@<上で出力した SHA>` を記録する
- 検査が不合格のときは配置せず、取得内容を目視で確かめる。上流の正当な変更なら、先に
  `verify-ai-review-wrapper.sh` の許可リストを更新する PR を出す（検査を緩めて通さない）

- 書き方・適用条件（fork PR 拒否・sudo なし runner 等）は Fandhe-AI/actions の `ai-review/README.md` と
  `ai-review/docs/runner-exception.md`、既存導入リポジトリ（fandhe-frontend 等）の wrapper を参照して揃える
- runner 方針: CI ジョブは public なら ubuntu ホステッド、private なら self-hosted（本 org の public repo の軽量の job だけは下記の別枠で `gha-light-public` 可）。
  ai-review の provider ごとの review ジョブのみ専用 runner の例外（self-hosted。ラベルは provider 名で、
  `ai-review-multi.yml` が指定するため wrapper では指定しない）。
  `preflight` / `post_feedback`（`post-feedback-runner`）と `ai-review-gate`（`gate-runner`）は資格情報に触れず、
  review ジョブの例外とは別枠で、既定で可視性に応じて自動切替する（public は `ubuntu-latest`、private は
  資格情報を持たない軽量のセルフホストランナー `gha-light`）ため、通常は明示指定は不要。
  本 org（Fandhe-AI）の public repo は、AI レビューの gate / preflight / post_feedback に限り軽量ランナーの
  public 用（`gha-light-public`）を明示してよい（承認済み 2026-12-09。wrapper に書く値は
  `post-feedback-runner: gha-light-public` と `gate-runner: gha-light-public` だけで、`runner` など他の runner 宣言は
  許可しない）。これとは別に、本 org の public repo の軽量の CI ジョブは `runs-on: gha-light-public`（単独のラベル）
  にしてよい（承認済み 2026-12-10。wrapper の検査の対象外）。いずれも条件は Fandhe-AI/actions の
  `docs/runner-policy.md` §3 に従い、ここには書き写さない。`self-hosted` などほかのセルフホストのラベルの禁止は変わらない
- 資格情報: 各 provider の review ジョブはランナー内の決まったパスから読む（`ai-review-multi.yml` が
  `fixed-home-dir: true` で呼ぶ）。リポジトリ・org の Actions variable（`CODEX_HOME_DIR` 等）や secret の設定は要らない

## skip-branch-prefixes の受容条件の確認

- `update-external` の日次同期 PR（`chore/skills-update-*` / `chore/submodule-update-*`）がある場合は
  `skip-branch-prefixes: chore/skills-update-,chore/submodule-update-` を指定する。push できる主体は
  ブランチ名で gate を回避できる受容済み残留リスクがある（`ai-review/README.md`
  「`skip-branch-prefixes` の受容済み残留リスク」）ため、**指定する前に受容条件を確認する**:
  - 確認手順（読み取りのみ。`permission` で絞らず全件取得し、各主体の `role_name` / `permissions` で判定する）:
    - 個人: `gh api "repos/${repo}/collaborators?affiliation=all" --paginate --jq '.[] | {login, role_name, permissions}'`
      で全件取得し、`role_name` が `write` / `maintain` / `admin`（または `permissions.push == true`）の主体を write 以上とみなす。
      `affiliation=all` は組織メンバー・チーム経由の権限も返すため、outside collaborator は
      `affiliation=outside` で別途列挙して第三者の有無を確認する
    - チーム: `gh api "repos/${repo}/teams" --paginate --jq '.[] | {slug, permission}'` で、
      `permission` が `push` / `maintain` / `admin` のチームを列挙し、メンバーが信頼済み主体だけか確認する
    - fork 経路: Step 0 の `guards-scan.sh scan` の `preflight.fork` / `preflight.allow_forking` と
      `gh api "repos/${repo}/forks" --paginate --jq '.[].full_name'` で外部 fork の有無を確認する
  - 受容してよい条件（すべて満たすこと）: write 以上の権限者が org 内の信頼済み主体に限られる／
    skip 対象の prefix が `chore/skills-update-` と `chore/submodule-update-` に限られる／
    該当ブランチの PR が update-external の自動生成に限られる
  - 受容しない条件（1 つでも当たれば指定しない）: 第三者の write コラボレーターや outside collaborator がいる／
    fork からの外部 push 経路がある／確認結果を取得できない（判定不能は受容に倒さない）
  - 受容しない場合の代替: `skip-branch-prefixes` を指定せず、同期 PR にも通常どおり ai-review を走らせる。
    同期 PR の負荷が問題なら別対策として Issue 化をユーザーに提案する（ruleset のブランチ名ルール制限は
    本スキルの範囲外。提案にとどめる）
  - 確認結果と判断（受容した／しなかった、根拠）を完了報告に 1 行で記録する
- `collaborators-only`（write 未満の actor のイベントでは `preflight` を失敗させる）は既定の `true` のまま使う
- 資格情報が使えない間は provider の review ジョブが `skipped` または失敗になる。`ai-review-gate` は fail-closed で
  失敗するが、原因は provider ごとのジョブにしか出ない。導入 PR では必ずジョブ単位で各 provider の `review` が
  実行されたことを確認する（SKILL.md「検証」と `verification.md` の Step 1）
