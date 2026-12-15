# フリート実測（`.claude/skills` 配下エントリの mode 構成）

`.claude/rules/skill-vendoring-layout.md` から逐語で移した実測記録（2026-08-18）。方針（混在を許容・配置統一の移行はしない）は rule 本体にある。

## フリート実測（2026-08-18・非 archived 120 リポ中 `.claude/skills` を持つ 32 リポ）

**`.claude/skills` ディレクトリ自体は全 32 リポで `040000`（実ディレクトリ）である。**
差が出るのはその**配下エントリ**（`.claude/skills/<name>`）の mode であり、混在が既に多数派である。

| 配下エントリの構成 | 件数 | リポジトリ |
|------------------|------|-----------|
| 全て symlink（`120000`） | 14 | `actions` `automation` `private-repo-07` `private-repo-08` `private-repo-09` `private-repo-05` `fandhe-backend` `fandhe-frontend` `fandhe-multi-platform` `private-repo-10` `private-repo-12` `private-repo-17` `rust-ai-library` `private-repo-01` |
| 混在（`040000` と `120000`） | 16 | `agent-cli-skills` `agent-reference-skills` `private-repo-04` `articles` `private-repo-06` `ideas` `private-repo-11` `private-repo-13` `private-repo-03` `private-repo-14` `private-repo-16` `private-repo-18` `template-articles` `template-frontend-react_router` `template-ideas` `private-repo-19` |
| 全て実ディレクトリ（`040000`） | 2 | `private-repo-02` `private-repo-15` |

「3 リポだけが実ディレクトリで他 19 リポは symlink」という当初の整理は**実測と一致しない**。
混在は特定リポの事故ではなく、フリート全体で常態である。

`npx skills update <name> --project` は対象スキルの実体だけを `.agents/skills/<name>/` へ移し
`.claude/skills/<name>` をそこへの symlink に張り替えるため、CLI 経由で個別更新したスキルだけ
配置が変わる。`private-repo-11` #204 / `private-repo-08` #15 で実際にそうなっており、
この状態を正として受け入れる（revert しない）。

