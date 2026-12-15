# 一括更新後の検証の導入・判定表・復旧の原文

`.claude/rules/ruleset-policy.md` の「一括更新後の検証（3 軸 + classic BP）」の導入・手順 A / B の要約・判定表・復旧から、縮める前の原文を逐語で移した。判定表と fail-closed の要点は rule にもある。

## 一括更新後の検証（3 軸 + classic BP）

**この節は「strict 以外の必須構成」表（7 項目）の代替ではない。** 複数リポジトリへの ruleset
一括 PUT、required check 名変更に伴う PUT、`setup-repo-guards` の一括適用のたびに、7 項目表の
上に重ねて実行する**最小回帰スイープ**である。`PUT /repos/{o}/{r}/rulesets/{id}` は
`required_status_checks.parameters` を丸ごと置換する仕様のため、strict だけを変更したつもりでも
`integration_id` 束縛のような他フィールドが黙って落ち得る。束縛欠落は fail-closed のため危険側
ではないが、G0 (v-b) が `issuer-unbound` で辞退して自動マージが**静かに**止まる。strict と
`bypass_actors` の 2 軸だけを見ていると、この停止が「全 green」に見えてしまう。

3 軸で実測する: **strict** / **`bypass_actors`** / **`integration_id` 残存**。加えて classic
branch protection の `strict` も本ファイル冒頭の適用範囲に含まれるため、手順 B で別枠に掃く。

既定ブランチ名を `main` に決め打ちしない。`gh repo view` の `defaultBranchRef` から解決する。

### 手順 A: 全 branch ruleset のスイープ

PUT した ruleset 単体だけを見ず、`GET /repos/{o}/{r}/rulesets` で branch target の全 ruleset を列挙して
1 件ずつ掃く。`source_type` で repo 側・org 側のエンドポイントを振り分け（org 継承を repo 側で引くと 404 で
clean に見える）、`total` と `unbound` を必ず併記する。コマンドと実行例は
`docs/rules/ruleset-policy/bulk-update-verification.md`。

### 手順 B: classic branch protection を別枠で掃く

`/rulesets` 系は classic の設定を返さない。既定ブランチを解決し、存在確認は終了コードでなく HTTP status で行う
（403 等は判定不能で green に倒さない）。コマンドと実行例は同ファイル。

### 判定表

| 軸 | green 条件 | fail 時に起きること |
|----|-----------|-------------------|
| strict | ruleset `false` / classic `false` or `none` | 並列ランが収束せず自動マージが実質停止 |
| bypass_actors | 全 branch ruleset で `0` | G0 が `server-enforcement-missing` で辞退 |
| integration_id 残存 | `unbound` が空、かつ `total >= 1` | G0 (v-b) が `issuer-unbound` で辞退し**静かに**自動マージ停止 |
| classic BP | 未設定（404）、または設定ありで strict false + `app_id` 束縛あり | classic のみのリポは `classic-unsupported` で辞退 |

`total == 0` は「未束縛 0 件」ではなく required check 未設定（7 項目表の失格状態）。空配列の
`join` で両者を混同しない。403 等の判定不能ステータスは green に倒さず「判定不能」と記録する。

### 未束縛検出時の復旧

required checks を GitHub App 発行の check-run に統一し、ruleset へ `integration_id` を設定して
PUT し直す。PUT は `GET` した ruleset JSON の `required_status_checks` パラメータのみを差し替えて
送る（既存の「How to apply」の記述と同じ手順。丸ごと新規オブジェクトを組み立てて送らない）。
