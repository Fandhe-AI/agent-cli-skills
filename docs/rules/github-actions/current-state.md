# キャッシュの現状（2026-10-11 時点）の原文

`.claude/rules/github-actions.md` の「現状」節から逐語で移した。スナップショットなので、キャッシュを追加・変更するときに現状と照らして更新する。

## キャッシュ方針

### 現状（2026-10-11 時点。軽量ランナーへ移した job は 2026-12-10 時点）

- 現在 GitHub Actions のキャッシュは使っていない（0 件・0 B）。追加する場合はこの節に従う。
- `ci.yml` の `js-tests`（matrix 3 shard）/ `py-tests` と `update-external-drift.yml` の `drift` は
  GitHub ホステッドの `ubuntu-latest` で動く（`js-tests` の 3 shard 化は 2026-11-28 時点）。
  `ci.yml` の `structure` / `js-tests-complete` と `main-red-notify.yml` の `notify` は軽量ランナーの
  public 用（`gha-light-public`）で動く（2026-12-10 に移した）。
  `setup-node` / `setup-python` に `cache:` は指定しておらず、ルートに lockfile も無い。
  依存のインストールは `py-tests` / `drift` の `pip install 'PyYAML==6.0.2'` だけ。
- 呼び出している `Fandhe-AI/actions` の reusable workflow（`lint-docs.yml` / `ai-review.yml` /
  `update-external.yml`）も、確認時点（`Fandhe-AI/actions@3a41f93`）ではキャッシュを使っていない。
  `@latest` 参照のため変わり得る。
