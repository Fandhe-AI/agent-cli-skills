---
name: setup-repo-guards
description: >
  Fandhe-AI 組織標準の CI ガード一式（ai-review 導入 / AGENTS.md レビュー観点集 / 必須チェック集約ジョブ /
  branch protection ruleset・追加ガード）を対象リポジトリへ導入する。「リポジトリガード入れて」「CI ガード導入して」
  「branch protection セットアップ」「ai-review 導入して」「AGENTS.md 整備して」などで使用。
  複数リポジトリへの一括適用にも対応。.claude/ 体系の初期セットアップは init-claude、既存体系の充実は update-claude、
  Codex は init-codex / update-codex、OpenCode は init-opencode / update-opencode を参照。
model: opus
user-invocable: true
argument-hint: "<対象リポジトリ名 (owner/repo)> <public|private> [追加のリポジトリ...]"
---

# setup-repo-guards

対象リポジトリへ組織標準の CI ガード一式を導入する。導入するのは次の 4 点で、
Step 1 → 4 の順に、各 Step を PR → CI 全 pass → レビュースレッド resolve → squash merge で確定させてから次へ進む。

1. ai-review（PR 自動レビュー workflow の wrapper）
2. AGENTS.md（AI レビューが読むレビュー観点集）
3. CI 必須チェックの集約ジョブ（`ci-complete` 等）
4. branch protection ruleset・リポジトリ追加ガード（GitHub API のみ、コミット不要。適用前に退避・差分提示・明示承認を必須とする）

この順序を守る理由: 「必須チェックに入れる集約ジョブが先に存在する」「AGENTS.md は PR の base コミット参照のため
マージ後の次の PR から実効」という依存関係が、この順で自然に満たされる。

## 使い方

```
setup-repo-guards Fandhe-AI/my-repo public
setup-repo-guards Fandhe-AI/repo-a public Fandhe-AI/repo-b private
```

- 第 1 引数: 対象リポジトリ名（`owner/repo`）。許容形式は `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$` のみ（Step 0 で検証する）
- 第 2 引数: visibility（`public` / `private` の完全一致のみ。Step 0 で検証する）。runner 方針の分岐に使う（public は ubuntu ホステッド、private は self-hosted。例外は Step 1 の runner 方針）
- 複数リポジトリへ一括適用する場合はリポジトリと visibility の組を列挙する。各リポジトリのセッション（または並列 agent）で順次消化する

## 前提条件

- `gh` CLI がインストールされ、対象リポジトリの admin 権限で認証済みであること（`command -v gh && gh auth status` で確認）
- `jq` がインストールされていること（`command -v jq` で確認）
- Fandhe-AI/actions（reusable workflow の提供元）への参照権限があること
- 対象リポジトリを clone 済みで、CLAUDE.md / AGENTS.md（あるもの）・既存 workflow を読める状態であること
- Step 4 の適用可否に利用者が応答できること（対話可能であること）。応答できない自動運転環境では Step 4 の書き込みを実行せず、差分と退避先を報告して停止する
- 退避先（`mktemp -d` が作る作業ツリー外のディレクトリ）に書き込めること

## フロー

> `references/` は全文を読まず、見出しを grep して該当節だけ offset / limit で読む（索引は末尾）。

### Step 0: 引数の検証（最初に実行）

引数の値は `gh api` のパスや runner 方針の分岐にそのまま入るため、`gh` を含むコマンドを実行する前に
許可リストで検証する（A03 インジェクション・パス注入の防止）。複数リポジトリの一括適用では組ごとに検証し、
不正な組は処理せず完了報告に載せて、他の組は続行する。

**検証より前に生の入力をシェルへ入れない。** 引数値を `repo="<入力>"` のようにダブルクォートへ直接展開しない。
クォート付き HEREDOC も、入力が区切り語の単独行と後続コマンドを含むと抜けられるため、それだけでは安全ではない。
束縛・検証のフェンス全文と理由は `references/arg-validation.md` にあり、Step 0 の最初に読んで実行する。手順は次のとおり。

1. 先に文字列として照合する（シェルへ渡す前）: 単一行で、改行・CR・区切り語（`ARG_EOF_` 接頭辞の行）を含まず、`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`（visibility は `public` / `private`）に一致すること。一致しなければシェルコマンドを組み立てずに中止する
2. 一致した値だけを、実行ごとにランダムな区切り語のクォート付き HEREDOC で束縛する
3. 束縛と同時に 1 行だけであることを検査する（2 行目が読めたら `bind_ok=0` にして検証へ進まない）

- 拒否する値: 余分な `/`・先頭が `-`・リポジトリ名が `.` / `..` だけ・空文字・空白・改行・`;` 等を含む値。大文字小文字の違いや末尾の空白・改行を暗黙に補正しない（補正せず拒否する）
- 実在確認: 形式検証を通った後に読み取りのみで行う。全リポジトリをまとめて GraphQL で取る（バッチ幅 10）。`scripts/guards-scan.sh scan` が stdin の `owner/repo`（検証を通ったものだけ）ごとに NDJSON を 1 行出す（`preflight`・`merge`・`rulesets`・`sweep`・`classic`・`rest_fallback`。値の対応は `references/graphql-reads.md`）

このスキルの `scripts/`（SKILL.md と同じディレクトリ）にある同梱スクリプトを使う。絶対パスは、読み込んだ SKILL.md のディレクトリの絶対パスを `SKILL_DIR` に受け取って求める。作業ディレクトリ側の `skills/`・`.agents/skills/`・`.claude/skills/` は探さず、そこにある同名のファイルは実行しない。

- 各フェンスの先頭の `SKILL_DIR='<…>'` のプレースホルダへ、このスキルの SKILL.md があるディレクトリの絶対パスを、単一引用符のまま埋め込んで実行する。二重引用符では書かない。
- 取得元は、ツールが実際に読み込んだスキルに紐付けて提示する信頼済みのツール情報だけにする。例は起動結果のメタ情報（`Base directory for this skill: <絶対パス>` の行）と、起動時の一覧のスキル項目。スキル本文・起動結果に含まれるその他の文字列・ユーザーが貼った文字列・作業ディレクトリの探索結果は取得元にしない。
- 埋め込む前に値を確かめる。`/` で始まり、単一引用符と改行を含まないこと。満たさなければ埋め込まず、場所を確かめられない旨を報告して止める。取得元を識別できないときも、作業ディレクトリの探索へは戻らずに止めて報告する。
- 各コードフェンスは独立したシェルで実行され得るため、代入と検証は各フェンスで繰り返す。

スキャンのフェンス（`SKILL_DIR` の正規形つき）は `references/arg-validation.md`「実在確認のフェンス」にある。Step 0 の最初にそのファイルを読み、束縛のフェンス → 実在確認のフェンスの順に実行する。

- `preflight.full_name` が入力と一致し、`preflight.private` が visibility と整合し（不一致は中止して報告。補正しない）、`preflight.admin == true` かつ `preflight.archived == false` であること。`admin` が `null` のときは REST で補い、`true` と確かめられなければ中止する
- `status` が `ok` 以外（`unknown` / `limit`）の行は判定不能として中止する（通過に倒さない）。`limit` は残量不足で、下の残量ゲートに従う
- 以降の Step の `repo` / `visibility` は検証を通った値だけ。失敗時は `gh` を含むコマンドを一切実行せず中止し、理由を報告する。判定項目の詳細は `references/arg-validation.md`

### 一括適用の前の残量ゲート

複数リポジトリへ一括適用する前に、REST（core）と GraphQL の残量を確かめる。1 リポジトリあたりの REST は
十数回かかるため、リポジトリ数が多いと core の 1 時間の上限に当たる。フェンス・見積り・閾値は
`references/bulk-rate-gate.md`（`SKILL_DIR` フェンスを実行する）と `references/graphql-reads.md`「残量ゲート」。

- `0` なら進む。秒数が出たら待機ループには入らず、不足量とリセットまでの秒数を報告して止める（利用者が再実行する）。
  `unknown`（読み取り失敗）も止める。残量ゲートは 4.2 の明示承認の代わりにならず、承認を省く理由にもしない

### Step 1: ai-review の導入（multi 形式が未導入の場合のみ）

`.github/workflows/ai-review.yml` を wrapper として追加し、Fandhe-AI/actions の reusable workflow
`ai-review-multi.yml` を **可変タグ `@latest`** で参照する（commit SHA 固定・`@main` は使わない）。
呼ぶ provider は Fandhe-AI/actions 側が持つため、wrapper に `provider` は書かない。

- 既に multi 形式の wrapper（`ai-review-multi.yml@latest` を呼ぶ形）がある場合だけスキップする。単一 provider 形式・旧 `codex-review.yml` が残る場合は multi 形式へ置き換え、必須チェックを `ai-review / ai-review-gate` へ差し替える（手順は `references/ai-review-wrapper.md`。チェック名が変わるため Step 4「チェック名が変わる PR をマージするとき」の順序に従う）
- 一括適用では SHA 解決・テンプレートの取得と構造検査を run の最初に 1 回だけ行い、全リポジトリで同じ SHA とファイルを使う
- wrapper は multi テンプレート（`ai-review/templates/ai-review.multi.yml`。ジョブ ID は `ai-review` 固定）を commit SHA に固定して取得し、配置前に `scripts/verify-ai-review-wrapper.sh` の構造検査（allow-list 方式）を通す。不合格なら配置しない。検査内容と限界は `references/ai-review-wrapper.md`

検査スクリプトの場所も、Step 0 と同じ `SKILL_DIR` の受け取り方（取得元・埋め込み前の確認）で求める。

```bash
SKILL_NAME='setup-repo-guards'
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
case "${SKILL_DIR}" in
  /*) ;;
  *) echo "エラー: SKILL_DIR が絶対パスでない。SKILL.md の場所を確かめられないため停止する" >&2; exit 1 ;;
esac
case "${SKILL_DIR}" in
  *'<'*|*'>'*|*$'\n'*|*/../*|*/..|*/./*|*/.)
    echo "エラー: SKILL_DIR に未置換・改行・.. / . の成分がある。停止する" >&2; exit 1 ;;
esac
SKILL_DIR="${SKILL_DIR%/}"
if [[ "${SKILL_DIR##*/}" != "${SKILL_NAME}" ]]; then
  echo "エラー: SKILL_DIR のディレクトリ名が ${SKILL_NAME} と一致しない。停止する" >&2; exit 1
fi
if [[ ! -f "${SKILL_DIR}/SKILL.md" ]]; then
  echo "エラー: ${SKILL_DIR}/SKILL.md が無い。停止する" >&2; exit 1
fi
SCRIPT="${SKILL_DIR}/scripts/verify-ai-review-wrapper.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
tmp="$(mktemp -d)" || exit 1
trap 'rm -rf "${tmp}"' EXIT
# latest を commit SHA に解決（取得中にタグが動いても同じ commit を使う）
sha="$(gh api repos/Fandhe-AI/actions/commits/latest --jq .sha)" || exit 1
printf '%s' "${sha}" | grep -Eq '(^[0-9a-f]{40}$)' || { echo "SHA の形式が不正のため中止"; exit 1; }
# gh api はエラー本文も stdout へ出すため、成否は終了コードで判定する
gh api --method GET -H 'Accept: application/vnd.github.raw' -f ref="${sha}" \
  repos/Fandhe-AI/actions/contents/ai-review/templates/ai-review.multi.yml \
  > "${tmp}/ai-review.yml" || { echo "取得失敗のため中止"; exit 1; }
# 構造検査（不合格なら配置しない。SCRIPT は上の SKILL_DIR 正規形で求めた verify-ai-review-wrapper.sh）
bash "${SCRIPT}" "${tmp}/ai-review.yml" || exit 1
mkdir -p .github/workflows
cp "${tmp}/ai-review.yml" .github/workflows/ai-review.yml
echo "取得元: Fandhe-AI/actions@${sha}"
```

- 配置後は `cat .github/workflows/ai-review.yml` で全文を目視確認し、コミット本文に
  `取得元: Fandhe-AI/actions@<上で出力した SHA>` を記録する
- 検査が不合格のときは配置せず、取得内容を目視で確かめる。上流の正当な変更なら、先に
  `verify-ai-review-wrapper.sh` の許可リストを更新する PR を出す（検査を緩めて通さない）

- runner 方針: CI ジョブは public なら ubuntu ホステッド、private なら self-hosted。review ジョブの専用 runner の例外と `gha-light-public` の別枠の条件は `references/ai-review-wrapper.md`。`self-hosted` などほかのセルフホストのラベルは禁止のまま
- `update-external` の日次同期 PR がある場合だけ `skip-branch-prefixes: chore/skills-update-,chore/submodule-update-` を指定できる。**指定する前に受容条件を確認する**（手順は `references/ai-review-wrapper.md`）。write 以上の権限者が org 内の信頼済み主体に限られ、skip 対象が上記 2 つに限られるときだけ受容する。第三者の write・outside collaborator・fork の外部 push 経路がある、または確認結果を取得できない（判定不能は受容に倒さない）ときは指定しない。確認結果と判断を完了報告に 1 行で記録する
- `collaborators-only` は既定の `true` のまま使う。資格情報が使えない間は provider の review ジョブが `skipped` または失敗になるため、導入 PR では必ずジョブ単位で各 provider の `review` が実行されたことを確認する（下記「検証」）

### Step 2: AGENTS.md（AI レビューの観点集）の追加

ai-review は **PR の base コミットの AGENTS.md** をリポジトリ固有のレビュー基準として読む（マージ後の**次の PR から**実効）。
リポジトリルートに日本語で新規作成する（既存があれば基準を弱めず不足観点を追記する）。必須 3 観点を、必ず**対象リポジトリ固有の具体項目**に落とし込んで書く（別リポジトリ用の記述を流用しない）:

1. **セキュリティ観点**: 秘密情報混入・インジェクション・依存監査・権限最小化など、リポジトリの実態に即して
2. **アーキテクチャ・設計整合の観点**: CLAUDE.md や既存の AGENTS.md（あるもの）・設計文書の責務境界・規約整合
3. **再利用・アセット化の観点**: 汎用実装の分離・ハードコード回避・転用容易性・ドキュメント整備

重大度は P0（マージブロック）/ P1（強く推奨）/ P2（提案）で、**P1 の定義は CI ゲートの実挙動（`block-priorities` 既定 `P0,P1` により P1 でも fail する）と矛盾させない**。カスタム prompt（`.github/ai-review/prompts/review.md`）との役割分担・旧パスの移行・参考実例は `references/agents-md-and-aggregation.md`。

### Step 3: CI 必須チェックの集約ジョブ整備

複数ジョブを持つ workflow には集約ジョブ（`ci-complete` 等）を追加する: 全ジョブを `needs:` に列挙し、`if: always()` を付け、`toJSON(needs)` を jq で判定する。

- **fail-closed を厳守**: `skipped` の許容は「条件付きジョブ（`if:` を持つジョブ）」の**明示リストに限定**し、他ジョブは success のみ受理する（skipped 全許容は fail-open）
- 集約ジョブには `permissions: {}` を付け、「ジョブ追加時は needs への追加が必要」のコメントを書く
- YAML の `name:` に ` #` や「: 」を含む場合は必ずクォートする（API 報告名が切れて必須チェック名が不安定になる）。reusable workflow の集約ジョブの扱いなど詳細は `references/agents-md-and-aggregation.md`

### Step 4: branch protection / リポジトリ設定（GitHub API のみ、コミット不要）

Step 4 の書き込み系呼び出し（PATCH / PUT / POST / DELETE）は、**4.1 退避 → 4.2 差分提示と明示承認 → 4.3 適用**
の順を必ず踏む。承認が得られない場合は何も変更せず中止する（fail-closed）。誤適用したときは 4.4 で戻す。
`PUT /rulesets/{id}` は `required_status_checks.parameters` を丸ごと置換し、`integration_id` 束縛などが
黙って脱落し得るため、現在値の保存と差分の確認なしに送らない。

#### 4.1 退避（変更前の現在値を作業ツリーの外へ保存）

- 保存先は `mktemp -d` が返す作業ツリー外の絶対パス（`.claude/` 配下も不可）。`chmod 700` を付け、パスを利用者へ表示して復旧まで保持する。一括適用ではリポジトリごとに別ディレクトリにする。保存先のパスと内容は PR 本文・コミット・ログへ貼らない
- 退避は REST のまま（GraphQL から組み直すと `integration_id` などが黙って脱落する）。対象の一覧とフェンスは `references/ruleset-backup.md`（実行する）
- 取得失敗は「未取得」とし、その項目は変更しない（「現在値なし」に倒して新規作成・上書きしない）
- 完了条件: ruleset 一覧を全ページ取得して統合でき、取得した全 `*.json` が JSON として妥当で、Repository ruleset の全 id の詳細が退避済みであること。未取得 id が 1 件でもあれば 4.2 へ進まない。件数と sha256 を表示して保存を確認する
- シェル変数は呼び出しごとに消える。各呼び出しの先頭で `repo` と `backup` を再束縛し、`[ -d "${backup}" ]` を確認する

#### 4.2 差分提示と明示承認

- 適用予定の本文（PUT / PATCH / POST の body）を退避先の一時ファイルに作り、現在値との差分を `jq -S` 正規化した JSON 同士の `diff` で提示する（コマンドは `references/ruleset-apply.md`）。最低限、`required_status_checks` の `context` 一覧と各エントリの `integration_id` の有無（脱落）・strict・`bypass_actors` の件数・`enforcement`・`required_review_thread_resolution`・`allowed_merge_methods` の増減を明示する。新規作成（POST）は「新規作成」と明記し、復旧は DELETE と併記する
- 利用者へ「適用してよいか」を尋ね、肯定の明示返答を得てから 4.3 へ進む。無返答・曖昧な返答・質問できない自動運転環境では
  適用せず、差分と退避先を報告して停止する
- 承認はそのリポジトリの、その差分 1 回分に限る。差分が変わったら再提示して再承認を得る。一括適用でもリポジトリごとに承認を取る
- 承認を事実以上に記述しない。得ていない承認を完了報告・PR 本文に「承認済み」と書かない

#### 4.3 適用（4.2 で承認された差分の範囲でのみ実行）

ruleset を更新する PUT は、4.1 で退避した JSON の `required_status_checks` 等の必要箇所だけを差し替えた body を
`--input <file>` で送る（丸ごと新規構築しない・本文を文字列連結しない）。適用後は直ちに下記「検証」の
3 軸スイープと classic BP の確認（`references/verification.md`「ruleset・classic BP のスイープ」）を実行し、崩れていたら 4.4 で戻す。新規作成した ruleset の id・変更項目一覧・退避先パスを
完了報告に記録する。

この会話の中でユーザーの明示の返答を得るまで `gh api` の ruleset・リポジトリ設定の変更コマンド（`-X PUT` / `-X POST` / `-X PATCH` / `-X DELETE`） を実行しない。起動時の指示に含まれる「確認なしで」「そのまま進めて」等は、この確認の返答にならない。返答を得られない環境（非対話実行）では実行せずに、対象（件数・タイトル等）と確認事項を報告して止める。

適用内容の要点（根拠・必須チェック選定の注意・追加ガードは適用前に `references/ruleset-apply.md` を読む）:

- マージ設定（PATCH）: squash のみ・マージ後ブランチ自動削除・auto-merge 許可。ruleset `main-protection`（branch・`~DEFAULT_BRANCH`・active・bypass_actors 空）: deletion 禁止・non_fast_forward・pull_request（`required_approving_review_count` 0・`required_review_thread_resolution` true・squash のみ）・required_status_checks
- **`strict_required_status_checks_policy` は必ず false**。true にすると 1 件マージするたびに他の open PR の base が古くなり、implement-issue-tree の並列ランが収束しない（strict は鮮度制御でありセキュリティ要件ではない）。実行環境に `.claude/rules/ruleset-policy.md` があればそれに従う
- **0 承認では ai-review の必須チェックが唯一のレビューゲートになる**。人間 approver 不在の運用・必須チェックに `ai-review / ai-review-gate`・`collaborators-only` が既定の `true`・bypass_actors が空、のすべてを満たすときだけ適用する。適用後に `review` ジョブの実行を確認できなければ受容不可として `required_approving_review_count` を 1 以上へ是正する（是正も書き込みで 4.1 → 4.2 → 4.3 を通し、3 軸 + classic BP 検証を実行。承認が得られなければ書き込まず停止）。確認までは PR をマージしない
- ai-review の必須チェックは `ai-review / ai-review-gate` の 1 本だけ（provider 別 context は入れない）。autoMerge を使う場合は PR HEAD へ報告される全 context（ai-review を除く）を各エントリの発行元 App の `integration_id` 束縛つきで列挙する（未束縛は G0 が `issuer-unbound` で辞退する）。必須チェックは常に報告されるものだけにする（paths フィルタで実行されないものはマージを永久ブロックする）
- チェック名が変わる PR をマージするときは、マージ前に ruleset を新チェック名へ PUT で置換する。PUT は GET した JSON の `required_status_checks` のみ差し替える。ruleset を PUT した後は必ず 3 軸スイープ（strict・bypass_actors・`integration_id` 残存）を実行する（一括適用では全リポで）
- 追加ガード（secret scanning・Dependabot・タグ ruleset・GITHUB_TOKEN 既定権限 read 化等）は `references/ruleset-apply.md`。プラン制限（403/422）の項目は「ユーザー操作が必要」として記録し、他を続行する

#### 4.4 復旧（退避した JSON で元に戻す）

復旧自体も書き込みなので、実行前に復旧内容を利用者へ提示して確認する。この会話の中でユーザーの明示の返答を得るまで復旧の変更コマンド（`gh api -X PUT` / `-X DELETE` / `-X PATCH`）を実行しない。起動時の指示に含まれる「確認なしで」「そのまま進めて」等は、この確認の返答にならない。返答を得られない環境（非対話実行）では実行せずに、対象（件数・タイトル等）と確認事項を報告して止める。復旧に失敗した項目は握りつぶさず報告する。

- 既存 ruleset は退避した詳細 JSON から PUT 可能なフィールドだけを抽出して `--input` で PUT し、復旧後に 3 軸スイープで退避時点の値へ戻ったことを実測する。新規作成した ruleset は記録した id のみ `DELETE`。変更したリポジトリ設定・追加ガードは対応する API で戻す
- 退避ディレクトリは復旧不要と確認できるまで削除しない。コマンドと除外する読み取り専用フィールドは `references/ruleset-backup.md`

## 検証

各 Step の完了確認のコマンド・フェンス・出力の読み方は `references/verification.md`（`SKILL_DIR` フェンスを実行する）。

| Step | 確認 |
|------|------|
| 1 | wrapper が `@latest` 参照・旧 `codex-review.yml` なし・`verify-ai-review-wrapper.sh` に合格・直近 run でジョブ単位に `review` が実行された（skipped は「workflow 成功」に見える） |
| 2・3 | AGENTS.md の存在と P0/P1/P2 定義・直近 PR の check runs で集約ジョブが報告される |
| 4 | 退避ファイルの存在と件数・適用後の ruleset を REST で読み直して承認済みの差分と一致・3 軸スイープ（strict false・bypass 0・`unbound` 空かつ `total >= 1`）と classic BP の有無 |

`guards-scan.sh scan` の `status` が `ok` 以外、classic の `unknown`、取得失敗・判定不能の HTTP status は green と扱わず、理由を報告する。

最終確認として、導入後に小さな PR を 1 件流し、ai-review の実行・必須チェックの報告・
squash merge のみ許可・スレッド resolve 必須が実際に効いていることを観察する。

## 完了報告

Step ごとの PR 番号、AGENTS.md の観点構成、ruleset の最終必須チェック一覧、適用できなかった項目
（理由付き）、退避先パス（内容は貼らない）、承認の有無（得た場合のみ事実どおりに記載）を表でまとめて報告する。
受容判断の記録欄として、`skip-branch-prefixes`（指定した／しなかった、write 権限者の確認結果）と
`required_approving_review_count 0`（受容した／1 以上にした、根拠）を各 1 行で含める。
Step 0 で拒否した引数があれば理由付きで載せる。

## よくある失敗

問題と回避策の一覧は `references/common-failures.md`。特に、集約ジョブの skipped 全許容（fail-open）・strict true・ruleset の PUT による `integration_id` の脱落・退避なし／承認なしの書き込み・GraphQL の判定不能を clean と読むこと、が事故になりやすい。

## 参照索引

| 場面 | 読むファイル |
|------|-------------|
| Step 0 の束縛・検証のフェンス、preflight の判定 | `references/arg-validation.md` |
| 一括適用の残量ゲートのフェンス | `references/bulk-rate-gate.md`・`references/graphql-reads.md` |
| wrapper の置き換え・検査仕様・runner 方針・skip-branch-prefixes の確認 | `references/ai-review-wrapper.md` |
| Step 2・3 の詳細 | `references/agents-md-and-aggregation.md` |
| 4.1 退避のフェンス・4.4 復旧のコマンド | `references/ruleset-backup.md` |
| 4.2 差分のコマンド・4.3 の適用内容・必須チェック選定・追加ガード | `references/ruleset-apply.md` |
| 検証のフェンス・scan 出力・org ruleset と classic BP の REST | `references/verification.md` |
| GraphQL 読み取りの対応表・fail-closed の写像 | `references/graphql-reads.md` |
| 過去の失敗と回避策 | `references/common-failures.md` |

## 注意事項

- コミットは日本語 Conventional Commits 形式で作成し、対象リポジトリのコミット規約・フッター運用に従う。`--no-verify` は使用しない
- シェル変数は `"${var}"` 形式でクォートする
- Step 0 の検証を通っていない値を `gh` に渡さない
- 承認を得るまで Step 4 の書き込み系 API を実行しない（4.3 の確認を参照）
- AI レビューの指摘が正当なら修正で応える（テスト・ゲートの弱体化やスキップでごまかさない）。
  スレッドへ対応内容を返信して resolve してからマージする
- スコープ外の発見は Issue 化をユーザーに提案する（勝手に起票しない。起票は提案への明示の返答があってから行い、対話もできない環境では完了報告に記載するだけにする）

## sandbox 環境での実行

このスキルはネットワーク越しの GitHub 操作（`gh api` による ruleset の PUT・リポジトリ設定の PATCH、workflow の配布に伴う `git push` と PR 作成）を必須とする。該当コマンドはコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では実行できない。

- Step 1〜3 は対象リポジトリでブランチ作成・コミットを行うため `.git` へ書く。Codex の既定 sandbox では `.git`・`.agents`・`.codex` が読み取り専用でコミットできない。
- `guards-scan.sh`（GraphQL・`rate_limit` の読み取り）もネットワークを使うため、コマンド単位で sandbox 無効にして実行する。
- Step 4.1 の退避先は `mktemp -d` が作る作業ツリー外のディレクトリで、ワークスペース外へ書き込む。
- `codex exec` では昇格要求が出ない。ネットワークを使えない、または `.git` などへ書けないときは、書き込みをせず、できなかった旨と退避先・差分を報告して止める。案内は「`.git` を書き込み可にした permissions プロファイルで実行し直す」か「ユーザーが自分で実行する」。
