# CLAUDE.md の Rules 表で短縮した行の原本

| ファイル | 対象 | 概要 |
|---------|------|------|
| `ruleset-policy.md` | setup-repo-guards / implement-issue-tree / ruleset を変更する全作業（`gh api` だけの作業でも変更の前に必ず読む。`paths:` に掛からない作業があるため） | ブランチ ruleset 方針（`strict_required_status_checks_policy` は必ず false・required check の `integration_id` 束縛・条件付きチェックを required にしない・一括更新後の 3 軸 + classic BP 検証） |
| `skill-vendoring-layout.md` | downstream リポジトリの構成を触る全作業 | スキル配置方針（`.claude/skills` の symlink / 実ディレクトリ混在を許容・配置統一の移行はしない・同期除外は対象限定入力で行う） |
| `github-actions.md` | `.github/workflows/` を変更する作業 / `skills/` の lockfile を変更する作業 | GitHub Actions のキャッシュ方針（容量上限と課金の前提・効果測定・保存は main への push だけ・ルートの lockfile だけをハッシュ・PR チェックリスト・配布物の lockfile が利用側のキャッシュキーに与える影響） |
| `tool-neutral-skills.md` | skill-author / skill-reviewer / `skills/*/SKILL.md`・`skills/*/references/**` を編集する全作業（`paths:` もこの 2 つと `check-tool-neutral.sh`・`docs/rules/tool-neutral-skills/**`） | 6 ツール中立の書き方（Claude Code / Codex / OpenCode / Hermes Agent / Gemini CLI / Muse Code で同じ手順になる定型文・委譲・確認と承認・引数・sandbox 節・同梱スクリプトは読み込んだ SKILL.md の場所（`SKILL_DIR`）から実行）。`.github/scripts/check-tool-neutral.sh` による静的検査 |
