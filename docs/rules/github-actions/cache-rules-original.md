# 前提・保存・サイズ・計測・PR チェックリストの原文

`.claude/rules/github-actions.md` の「キャッシュ方針」の導入、1（前提）・3（保存）・5〜8 から、縮める前の原文を逐語で移した。

## キャッシュ方針

ワークフローにキャッシュ（`actions/cache`、`actions/setup-node` / `actions/setup-python` の
`cache:` 入力など）を追加・変更・削除するときに従う。

### 1. 前提（容量と課金）

- リポジトリあたりの上限は 10GB（Org 設定も 10GB）。超えると最終アクセスの古い順に追い出され、
  7 日間アクセスの無いものは削除される。
- Org の Actions 予算は $0 で、超過時は停止する。そのため 10GB を超える上限は使えない
  （上げると 10GB を超えた時点でキャッシュが読み取り専用になる）。上限・予算の変更はユーザーが
  判断する。エージェントは変更しない。

### 3. 保存は main（デフォルトブランチ）への push だけ

- PR から保存したキャッシュは `refs/pull/<N>/merge` スコープに入り、その PR からしか読めない。
  それでも上限は共有するため、main のキャッシュを追い出す。
- `actions/cache` は `actions/cache/restore`（全イベント）と `actions/cache/save` に分け、save 側を
  main への push に限る。action は既存ワークフローと同じく commit SHA で固定し、版をコメントに書く。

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

- `setup-node` の `cache: npm` / `cache: pnpm`、`setup-python` の `cache: pip` などの一体型は
  PR でも保存する。使うなら PR で保存される前提で効果とサイズを見積もるか、restore / save の
  分割に置き換える。

### 5. サイズを抑える

- 1 世代の合計が 10GB に余裕をもって収まるようにする。キャッシュ種別を増やすときは
  1 件のサイズ × 種別 × OS を見積もる。
- 保存対象は依存・ツールに絞り、自リポジトリのビルド成果物や再生成が速いものは保存前に除く。

### 6. 追い出されても hit する設計

- 上限に達しても、毎回読まれる main の最新キャッシュは最後まで残る（最終アクセスの古い順に
  追い出されるため）。キー切替時に古い世代が追い出されても、新しい世代が保存済みならミスに
  ならない。この状態を保てていれば上限を上げる必要はない。

### 7. 計測コマンド

```bash
gh api repos/Fandhe-AI/agent-cli-skills/actions/cache/usage  # 件数・合計サイズ
gh cache list -R Fandhe-AI/agent-cli-skills -L 100  # key・サイズ・ref
```

- ジョブログでは `Cache restored from key:`（primary key と一致なら exact、それ以外は partial）・
  `Cache not found`・`Cache saved with key:` を見る。
- 不要になったキャッシュの削除は `gh cache delete <id>`。共有状態なので、対象の key・ref を
  確認してから消す。

### 8. PR チェックリスト

ワークフローにキャッシュを追加・変更する PR では、次を確認したことを PR 本文に書く。

- [ ] 効果をジョブログで測った（2）
- [ ] 保存は main への push だけ（3）
- [ ] キーは中身のハッシュで、再帰 glob・毎回変わる値を含まない。成果物ならツールチェーンの版を含む（4）
- [ ] 1 世代の合計サイズを見積もった（5）
