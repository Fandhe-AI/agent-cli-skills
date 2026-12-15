# キーの設計の原文と実例

`.claude/rules/github-actions.md` の「4. キーの設計」から逐語で移した。rule 本体は要点だけを持つ。

## キャッシュ方針

### 4. キーの設計

- 中身のハッシュ（lockfile 等）をキーにし、`github.sha` / `github.run_id` など毎回変わる値は
  入れない。入れる場合は `restore-keys` の前方一致で直近を拾う設計にし、保存は main に限る。
- `hashFiles('**/package-lock.json')` / `hashFiles('**/Cargo.lock')` のような再帰 glob は使わず、
  ルートの lockfile（ビルド対象に本当に入るものだけ）を指定する。`.agents/skills/*/samples/**`
  などスキルのサンプル lockfile が混入し、依存が変わらないのにキーが変わって全キャッシュを
  作り直す事故が fandhe-browser・fandhe-frontend・fandhe-db・fandhe-container・
  template-frontend-react_router で起きた。本リポジトリも `.agents/skills/` に vendored スキルを持つ。
- ビルド成果物やインストール済みツールをキャッシュするなら、キーにツールチェーンの版（Node /
  Python の版、`rustc -vV` の commit-hash 等）を入れる。入れないと runner イメージ更新後も古い
  成果物に exact hit し続け、exact hit では再保存されないため毎回全再ビルドになる（fandhe-db で
  依存 135 crate を毎回再ビルドしていた）。
- `restore-keys` で前方一致を許し、キーが変わっても cold にならないようにする。ただし別の版の
  成果物を復元すると不整合になるものは完全一致だけにする。
