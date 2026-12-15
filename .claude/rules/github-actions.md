---
description: >
  GitHub Actions のキャッシュ方針。容量上限と課金・導入前の効果測定・保存は main への push だけ・
  ルートの lockfile だけをハッシュ・PR チェックリスト・配布物の lockfile の影響を定める。
paths:
  - ".github/workflows/**"
  - "skills/**/*.lock"
  - "skills/**/*-lock.yaml"
  - "skills/**/*-lock.json"
  - "docs/rules/github-actions/**"
---

# GitHub Actions 規約

## キャッシュ方針

ワークフローにキャッシュ（`actions/cache`、`actions/setup-node` / `actions/setup-python` の `cache:` 入力など）を追加・変更・削除するときに従う。

詳細は `docs/rules/github-actions/`（見出しを grep して必要な節だけ読む）: `current-state.md` 現状の記録（キャッシュ 0 件・runner の種別）／`effect-measurement-examples.md` 効果測定と self-hosted の注意の原文／`cache-key-design.md` キー設計の原文と事故例／`lockfile-impact.md` 配布物の lockfile の原文／`cache-rules-original.md` 前提・保存・サイズ・計測・チェックリストの原文。現状は 2026-10-11 時点でキャッシュを使っていない（0 件・0 B）。追加する場合はこの節に従う。

### 1. 前提（容量と課金）

- リポジトリあたりの上限は 10GB（Org 設定も 10GB）。超えると最終アクセスの古い順に追い出され、7 日間アクセスの無いものは削除される。
- Org の Actions 予算は $0 で、超過時は停止する。10GB を超える上限は使えない（上げると超えた時点でキャッシュが読み取り専用になる）。上限・予算の変更はユーザーが判断し、エージェントは変更しない。

### 2. 入れる前に効果を測る

- 足す・残す前に、ジョブログで効果を確かめる（依存のダウンロード件数〔pnpm の `downloaded` 等〕・依存の再ビルド数・復元にかかった秒数）。復元時間が節約できる時間を上回るなら入れない。
- self-hosted runner ではツールチェーンやストア・ビルド出力先がジョブをまたいで残ることがあり、GitHub のキャッシュが無意味になる場合がある。ジョブを self-hosted へ移すときは特に確かめる。ai-review の review ジョブ（provider 専用の self-hosted）はキャッシュの対象外。軽量ランナーの public 用（`gha-light-public`）は、資格情報を持たずキャッシュも使わない。許可の範囲と実例は `effect-measurement-examples.md`。

### 3. 保存は main（デフォルトブランチ）への push だけ

- PR から保存したキャッシュは `refs/pull/<N>/merge` スコープに入り、その PR からしか読めないが、上限は共有するので main のキャッシュを追い出す。
- `actions/cache` は `actions/cache/restore`（全イベント）と `actions/cache/save` に分け、save 側を main への push に限る。action は commit SHA で固定し、版をコメントに書く。

```yaml
- id: cache
  uses: actions/cache/restore@<SHA> # vX.Y.Z
  with:
    path: <path>
    key: <prefix>-${{ hashFiles('<ルートの lockfile>') }}
    restore-keys: <prefix>-
# ... 依存の導入・ビルド・テスト ...
- if: github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.cache.outputs.cache-hit != 'true'
  uses: actions/cache/save@<SHA> # vX.Y.Z
  with:
    path: <path>
    key: ${{ steps.cache.outputs.cache-primary-key }}
```

- `setup-node` の `cache: npm` / `pnpm`、`setup-python` の `cache: pip` などの一体型は PR でも保存する。使うなら効果とサイズを見積もるか、restore / save の分割に置き換える。

### 4. キーの設計

- 中身のハッシュ（lockfile 等）をキーにし、`github.sha` / `github.run_id` など毎回変わる値は入れない（入れるなら `restore-keys` の前方一致で直近を拾い、保存は main に限る）。
- `hashFiles('**/package-lock.json')` のような再帰 glob は使わず、ルートの lockfile（ビルド対象に入るものだけ）を指定する。`.agents/skills/*/samples/**` 等のサンプル lockfile が混入し、依存が変わらないのにキーが変わって全キャッシュを作り直す事故が複数リポで起きた（実例は `cache-key-design.md`）。本リポジトリも `.agents/skills/` に vendored スキルを持つ。
- ビルド成果物やツールをキャッシュするなら、キーにツールチェーンの版（Node / Python の版、`rustc -vV` の commit-hash 等）を入れる。入れないと runner イメージ更新後も古い成果物に exact hit し続け、毎回全再ビルドになる。
- `restore-keys` で前方一致を許す。ただし別の版の成果物を復元すると不整合になるものは完全一致だけにする。

### 5. サイズを抑える

- 1 世代の合計が 10GB に余裕をもって収まるようにする（1 件のサイズ × 種別 × OS で見積もる）。保存対象は依存・ツールに絞り、自リポジトリのビルド成果物や再生成が速いものは除く。

### 6. 追い出されても hit する設計

- 毎回読まれる main の最新キャッシュは最後まで残る。キー切替時に古い世代が追い出されても、新しい世代が保存済みならミスにならない。これを保てていれば上限を上げる必要はない。

### 7. 計測コマンド

```bash
gh api repos/Fandhe-AI/agent-cli-skills/actions/cache/usage  # 件数・合計サイズ
gh cache list -R Fandhe-AI/agent-cli-skills -L 100  # key・サイズ・ref
```

- ジョブログでは `Cache restored from key:`（primary key と一致なら exact、それ以外は partial）・`Cache not found`・`Cache saved with key:` を見る。
- 不要なキャッシュの削除は `gh cache delete <id>`。共有状態なので、対象の key・ref を確認してから消す。

### 8. PR チェックリスト

キャッシュを追加・変更する PR では、次を確認したことを PR 本文に書く。

- [ ] 効果をジョブログで測った（2）
- [ ] 保存は main への push だけ（3）
- [ ] キーは中身のハッシュで、再帰 glob・毎回変わる値を含まない。成果物ならツールチェーンの版を含む（4）
- [ ] 1 世代の合計サイズを見積もった（5）

### 配布物の lockfile と利用側への影響

- `skills/` 配下は利用側リポジトリへ `.agents/skills/` 等として取り込まれる。配布物に lockfile（`Cargo.lock` / `pnpm-lock.yaml` / `package-lock.json` 等）を含める・変更すると、利用側の再帰 glob の `hashFiles` に混入し、依存が変わらなくてもキャッシュキーが変わる（2026-10-11 に agent-reference-skills で発生）。利用側はルートの lockfile だけをハッシュすべき（4 と同じ）。
- 配布物に lockfile を追加・変更する PR では、利用側のキャッシュキーが変わり得ることを PR 本文に書く。2026-10-11 時点で本リポジトリの `skills/` 配下に lockfile は無い。
