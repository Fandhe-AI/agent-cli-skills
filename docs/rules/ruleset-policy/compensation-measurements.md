# 補償策が成立しないリポジトリ（実測記録）

`.claude/rules/ruleset-policy.md` から逐語で移した実測記録（測定日 2026-08-17）。要点は rule 本体にある。

### 補償策が成立しないリポジトリ（実測記録）

測定日: 2026-08-17。測定コマンド: `skills/implement-issue-tree/references/automerge-design/base-ci-probe-script.md`
の「補償策の成立確認（base CI プローブ）」節のプローブ手順（対象ブランチは `@<branch>` で
明示。この測定では `@` を省略し既定ブランチへフォールバックした形で実行した。既定ブランチは
`defaultBranchRef` から解決、head sha は HTTP status で存在確認、`event == "push"` の
件数のみを読む）。判定不能は green にも不成立にも倒さず、判定不能のまま記録して再測する。

**注記（対象ブランチと既定ブランチ）**: 本記録は各リポの**既定ブランチに対する測定**であり、
`args.branch` に非既定ブランチを指定する運用（`implement-issue-tree` の `branch` 引数で
`release/1.0` 等を指定するケース）では対象ブランチ基準での再測が必要になる
（Issue #362 でプローブを既定ブランチ決め打ちから対象ブランチ検査へ是正済み。フォールバック
形の挙動 — `@branch` 省略時に既定ブランチへフォールバックする経路 — は従来と同一のため、
`push_total == 0` という以下の判定自体は今回の変更で影響を受けず、既定ブランチについての
5 行の判定は再測不要）。

実測時点で 5 リポジトリすべて既定ブランチの head に `push` イベントの run が 0 件
（`push_total == 0`）であり、判定表の「補償策不成立」に該当した（503 等の判定不能は
発生せず、いずれも決定的に判定できた）。加えて `.github/workflows/*.yml` の
`push:` トリガ有無を横断確認し、「push トリガ workflow が構造的に無い」場合と
「push トリガ workflow はあるが `paths` フィルタでこの head では起動しなかった」場合を
区別した（前者はどの head でも恒久的に補償策不成立、後者は該当 push があれば成立し得る）。

**注記（`.yml`/`.yaml` 拡張子）**: この測定時点の横断確認は `.github/workflows/*.yml` のみを
対象にしており、GitHub Actions が同様に認識する `.yaml` 拡張子の workflow ファイルは確認して
いない（自動マージ設計側の必須 workflow 集合の決め方も同じ理由で `*.yml`/`*.yaml` 両方の確認
を要求するよう修正済み。`skills/implement-issue-tree/references/automerge-design/base-ci-probe-rationale.md` 参照）。
5 リポいずれかに `.yaml` 拡張子の workflow ファイルが存在する場合、この表の判定は再測が必要
になり得る。

**注記（プローブ仕様変更との整合性）**: この記録は「意味的コンフリクト検出に必須な
workflow 集合の被覆確認（`required_missing`）」と「取得上限 100 件到達チェック」を
プローブへ追加する前に取得したものである。両追加は `push_total >= 1` の場合の判定を
より厳格化する変更（必須 workflow が欠けていれば green ではなく補償策不成立へ倒す）
であり、`push_total == 0` の判定（補償策不成立）自体は変更の影響を受けない。5 リポ
すべて `push_total == 0` のため、この表の判定はプローブ仕様変更後も再測なしで有効である。

**注記（必須 workflow 集合の入力形式変更・Issue #363）**: この記録取得後、プローブの必須
workflow 集合の入力形式をカンマ区切り文字列から JSON 配列（`["name1","name2"]`）へ変更した
（GitHub Actions の workflow レベル `name:` にはカンマを含められるため、カンマ区切りでは
区切り文字と衝突し誤分割される）。この変更は入力の**表現形式**のみを変えるものであり、
判定ロジック（`push_total` の算出・`required_missing` の判定）自体には影響しない。5 リポ
すべて `push_total == 0` のため、この表の判定は入力形式変更後も再測不要である。再測・新規
測定を行う場合は新形式（JSON 配列）でプローブを実行すること。

**注記（集計対象の必須集合限定・Issue #364）**: この記録取得後、プローブの `failed`/
`incomplete`/`unknown` の集計対象を「対象ブランチへの push run 全件（`$p`）」から
「必須 workflow 集合の run のみ（`$rp`。`workflowDatabaseId` を必須集合の `id` と突き合わせて
抽出）」へ限定し、必須 run 件数を示す `required_push_total` を出力へ追加した（必須外の
`paths` フィルタ付き軽量 workflow 等が `skipped`/`neutral` で完了しても green 判定を妨げない
ようにするため）。`push_total`（対象ブランチへの push run 全件。構造的不在検出専用）の意味は
変更していない。5 リポすべて `push_total == 0`（push run 自体が 0 件で `$p` も `$rp` も
空集合）であり、集計対象の限定は `push_total >= 1` の場合の判定にのみ影響するため、この表の
判定はこの変更後も再測不要である。

| リポジトリ | 判定 | 理由 | 判断 |
|-----------|------|------|------|
| `Fandhe-AI/actions` | 補償策不成立 | `.github/workflows/*.yml` に `push:` トリガが無い（構造的不在） | 補償策 適用外。`autoMerge: true` は非推奨。使う場合は `skills/implement-issue-tree/references/automerge-design/base-ci-probe-verdict.md` の「補償策の成立確認（base CI プローブ）」節にある「不成立時の扱い（3 択・順に推奨）」の 3.（「補償策 適用外」であることを記録したうえで、ラン完了後に base を最新化した状態での検証を最低 1 回実施する）を必須とする |
| `Fandhe-AI/private-repo-11` | 補償策不成立 | `.github/workflows/*.yml` に `push:` トリガが無い（構造的不在） | 同上 |
| `Fandhe-AI/private-repo-13` | 補償策不成立 | `.github/workflows/*.yml` に `push:` トリガが無い（構造的不在） | 同上 |
| `Fandhe-AI/private-repo-17` | 補償策不成立 | `.github/workflows/*.yml` に `push:` トリガが無い（構造的不在） | 同上 |
| `Fandhe-AI/private-repo-06` | 補償策不成立 | `push:` トリガを持つ workflow は存在する（`deploy-api.yml` 等）が、いずれも `paths` フィルタ付きで実測 head の変更内容では起動しなかった（`push_total == 0`） | 補償策 適用外（現状の head では）。`autoMerge: true` は非推奨。使う場合は `skills/implement-issue-tree/references/automerge-design/base-ci-probe-verdict.md` の「補償策の成立確認（base CI プローブ）」節にある「不成立時の扱い（3 択・順に推奨）」の 3.（「補償策 適用外」であることを記録したうえで、ラン完了後に base を最新化した状態での検証を最低 1 回実施する）を必須とする。他 4 リポと異なり、`paths` に該当する変更が push された head では補償策が成立し得るため、再測の意義が高い |

リポジトリ構成は変わるため、この記録は測定日時点のスナップショットであり、`autoMerge`
運用を開始・再開するたびに再測する。該当 5 リポへの push トリガ CI 追加（判定表の
不成立時の扱い 1.）は別リポジトリの構成変更であり本リポジトリの変更では実施できない
（追跡は Issue で行う）。
