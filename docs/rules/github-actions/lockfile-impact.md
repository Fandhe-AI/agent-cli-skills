# 配布物の lockfile と利用側への影響の原文

`.claude/rules/github-actions.md` の「配布物の lockfile と利用側への影響」から逐語で移した。rule 本体は要点だけを持つ。

## キャッシュ方針

### 配布物の lockfile と利用側への影響

- `skills/` 配下は利用側リポジトリへ `.agents/skills/` 等として取り込まれる。配布物に lockfile
  （`Cargo.lock` / `pnpm-lock.yaml` / `package-lock.json` 等）を含める・変更すると、利用側の
  `hashFiles('**/…lock…')` のような再帰 glob に混入し、利用側の依存が変わらなくてもキャッシュ
  キーが変わる（2026-10-11 に agent-reference-skills の make スキルのサンプル `Cargo.lock` /
  `pnpm-lock.yaml` で実際に発生）。利用側はルートの lockfile だけをハッシュすべきである（4 と同じ）。
- 配布物に lockfile を追加・変更する PR では、利用側のキャッシュキーが変わり得ることを PR 本文に
  書く。2026-10-11 時点で本リポジトリの `skills/` 配下に lockfile は無い。
