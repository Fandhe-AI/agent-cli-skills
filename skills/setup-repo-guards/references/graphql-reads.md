# GraphQL による読み取りのまとめ方

setup-repo-guards の読み取り（実在確認・ruleset 一覧・マージ設定・3 軸スイープ・classic BP の有無）を、
複数リポジトリ分まとめて GraphQL の 1 回の問い合わせで取る方法と、REST に残すものの境界。
実装は `scripts/guards-scan.sh`（呼び出し）と `scripts/guards-classify.jq`（分類・正規化）。

## 方針

- 読み取りは GraphQL のエイリアス（`r0`・`r1`…）で束ねる。バッチ幅は 10（実測の cost は 1 リポジトリあたり 2。10 リポジトリで 20）。
- ruleset の書き込み・退避・復旧、実効ルール（`rules/branches`）、Actions 権限・セキュリティ設定は REST のまま。
- 判定不能は green に倒さない。部分エラー・打ち切り・null・権限不足は `unknown`、残量不足は `limit` として出す。
- 値は GraphQL 変数（`-f o<i>=` `-f n<i>=`）で渡し、問い合わせ本文へ連結しない。リポジトリ名は Step 0 と同じ許可形式で再検証し、不正なら `gh` を呼ばない。

## REST に残すものと理由

| 対象 | 理由 |
|------|------|
| 4.1 の退避（ruleset 詳細・`repos/{repo}`・Actions 権限・脆弱性アラート等） | 退避 JSON は 4.2 の差分・4.3 の PUT body・4.4 の復旧 body の入力。GraphQL の形から組み直すと `integration_id` が黙って脱落する。Actions 権限・セキュリティ設定は GraphQL に無い |
| 4.3 の書き込み・4.4 の復旧・適用後の承認済み差分との一致確認 | 書き込み系は REST のみ。一致確認は退避と同じ形の JSON で比べる |
| `rules/branches`（実効ルール） | GraphQL に同等のフィールドが無い |
| Step 1 の write 権限者の確認（`collaborators`・`teams`・`forks`） | カスタムロールの `role_name` が要る安全確認。`fork`・`allow_forking` だけは scan の `preflight` で置き換える |
| Organization・Enterprise source の ruleset の詳細 | 実測できない写像を使わない。`rest_fallback` に出し、`orgs/{org}/rulesets/{id}` を REST で読む |
| classic BP が present のときの詳細 | 200 経路の `app_id` と GraphQL の対応が未実測。present と unknown のリポジトリだけ REST（`verification.md` の classic の式）で読む |

## フィールド対応

| 出力 | REST | GraphQL |
|------|------|---------|
| `preflight.full_name` / `private` / `archived` | `full_name` / `private` / `archived` | `nameWithOwner` / `isPrivate` / `isArchived` |
| `preflight.admin` | `permissions.admin` | `viewerPermission == "ADMIN"`（完全一致。`viewerPermission` が null なら `null`＝判定不能） |
| `preflight.default_branch` | `gh repo view` の `defaultBranchRef.name` | `defaultBranchRef.name` |
| `preflight.fork` / `allow_forking` | `fork` / `allow_forking` | `isFork` / `forkingAllowed` |
| `merge.*` | `allow_squash_merge` 等 5 項目 | `squashMergeAllowed`・`mergeCommitAllowed`・`rebaseMergeAllowed`・`deleteBranchOnMerge`・`autoMergeAllowed` |
| `rulesets[]` | `id`・`name`・`target`・`enforcement`・`source_type` | `databaseId`・`name`・`target`・`enforcement`・`source.__typename`（enum は小文字化） |
| `sweep[].bypass` | `.bypass_actors \| length` | `bypassActors.totalCount` |
| `sweep[].strict` | `strict_required_status_checks_policy` | `strictRequiredStatusChecksPolicy`（`REQUIRED_STATUS_CHECKS` ルールの最初） |
| `sweep[].total` / `unbound` | `required_status_checks[]` / `integration_id == null` | `requiredStatusChecks[]` / `integrationId == null` |
| `classic` | `branches/{b}/protection` の 200 / 404 | `defaultBranchRef.branchProtectionRule` の有無 |

`rulesets(includeParents: true)` は REST の一覧（親の ruleset を含む）と同じ集合を返す。

## fail-closed の写像

| 状況 | 出力 |
|------|------|
| HTTP status が 200 以外 | バッチ全体を `unknown`。403 / 429 で `retry-after` が読めれば `limit` と `wait`（秒） |
| `errors[]` に `RATE_LIMITED` | バッチ全体を `limit` |
| `errors[]` の `path` が無い | バッチ全体を `unknown` |
| `errors[]` の `path[0]` がエイリアス | そのリポジトリだけ `unknown` |
| `data.r<i>` が null・応答が JSON でない | `unknown` |
| `rulesets` または `rules` の `hasNextPage` が true | `unknown`（打ち切りを 0 件に倒さない） |
| `bypassActors` が null（権限不足等） | `unknown`（REST の「欠落は 0 件」とは違い 0 に倒さない） |
| `defaultBranchRef` が null | `unknown` |
| `branchProtectionRule` が null かつ ADMIN | `classic: none`（REST の 404 に相当） |
| `viewerPermission` が null（App トークン等） | `preflight.admin: null`。`classic` は `branchProtectionRule` があれば `present`、無ければ `unknown`。`admin` は REST の `permissions.admin` で補い、確かめられなければ中止 |
| `branchProtectionRule` が null かつ ADMIN でない | `classic: unknown`（未保護と不可視を区別できない。REST の 404 も「classic なし」とは断定せず判定不能。strict・unbound の検査を省略しない） |
| `branchProtectionRule` あり | `classic: present`（`verification.md` の classic の REST で詳細を読む。REST が 404 でも権限不足と区別できないため「classic なし」とせず判定不能） |
| source が Organization | `sweep` に入れず `rest_fallback: {kind: "org-ruleset", id}` |
| source が Repository・Organization 以外 | `rest_fallback: {kind: "unknown-source", id, source}`（手動確認） |

## 残量ゲート

一括適用の前に `guards-scan.sh rate <core|graphql> <最小残量>` を流す。出力は 1 行で、待つ秒数（残量が最小未満。下限 30）・`0`（足りる）・`unknown`（読めない）。
core は `gh api rate_limit`（core を消費しない）、graphql は `query{rateLimit{remaining resetAt}}` で読む。比較は整数だけで行い、数字でない値は `unknown`。

| 資源 | 最小残量 |
|------|----------|
| core | 1 リポジトリあたり 25 回 × リポジトリ数 + 500（退避 7 + ruleset 数、Step 1 の権限確認、適用・差分確認の書き込み・読み直し、検証、復旧の余裕を含む見積り） |
| graphql | バッチ数（= ceil(リポジトリ数 / 10)）× 20 + 500 |

`bulk-rate-gate.md` の一括適用フェンスは、この式にリポジトリ数 `REPO_COUNT` を代入した値を `rate` に渡す（固定の下限にしない）。

秒数や `unknown` が出たら待機ループには入らず、リセット時刻と不足量を報告して止める。残量ゲートは 4.2 の明示承認の代わりにならない。

## 呼び出し回数（読み取り）

測定: 2026-12-06。`dev/setup-repo-guards/tools/compare-rest-graphql.sh` が `gh` を記録用ラッパーで包んで数えた（`rate_limit` の差分は他の消費で揺れるため使わない）。

| 方式 | 4 リポジトリ（ruleset は branch 1 件。うち 1 件は branch と tag の 2 件） | 1 リポジトリあたり |
|------|-----------------------------------------------|------------------|
| 従来（REST） | REST 16 回 | `repos/{repo}`・ruleset 一覧・ruleset 詳細（branch の件数）・classic BP の 4 回前後（Step 0 と検証節の重複と `gh repo view` の GraphQL 1 回を除く） |
| GraphQL | GraphQL 1 回（cost 8） | cost 2（10 リポジトリで cost 20） |

## 新旧の突き合わせ

`compare-rest-graphql.sh` は、同じリポジトリで従来の REST（Step 0 の `repos/{repo}`・検証節の ruleset 一覧・マージ設定・3 軸スイープ・classic BP の有無）と
`guards-scan.sh scan` の結果を `jq -S` で正規化して `diff` する。PUT・PATCH・POST・DELETE は呼ばない。

| リポジトリ（公開） | 結果 |
|-------------------|------|
| `Fandhe-AI/agent-cli-skills`（branch 1 件） | 一致 |
| `Fandhe-AI/fandhe-backend`（branch 1 件と tag 1 件。tag は sweep に入らない） | 一致 |
| `Fandhe-AI/actions`（branch 1 件・strict true） | 一致 |
| `Fandhe-AI/template-skills` | 一致 |

private リポジトリ名と退避内容はここに書かない。

## 未検証の経路

- Organization source の ruleset: 組織の ruleset が 0 件で実測できない。GraphQL では写さず REST へ回す（上の表）。
- classic BP が present の 200 経路: 実例が無く、`app_id` と GraphQL の対応を確かめていない。present のリポジトリだけ REST で読む。
- `unknown`・`limit` の出力は、偽 `gh`（`dev/setup-repo-guards/tests/`）で固定している。実際の 502・429 では測っていない。
