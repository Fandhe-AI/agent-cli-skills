# skill-reviewer の検証観点（A・F・H）

`.claude/agents/quality/skill-reviewer.md` の「検証観点」から、観点 A・F・H の行を原文のまま移した。レビューの前（Step 1）に Read する。読めないときは判定不能として報告し、停止する。観点 B〜E・G は agent 本体にある。

| 観点 | 確認内容 |
|------|---------|
| A. frontmatter | `name` が存在し kebab-case でディレクトリ名と一致（❌ なし・不正形式）。`description` が存在し、役割と発火フレーズ（「〜して」「〜する」「〜など」）を含み、`description-style.md` の長さ（推奨 400 字以内・上限 1,024 字）に収まる（⚠️ 役割だけの 1 文でトリガー語が無い・フレーズなし。文数は長さ内で役割とトリガー語が揃えばよい）。`model` が `haiku` / `sonnet` / `opus`（❌ 不正値）。YAML として妥当（❌ パースエラー相当） |
| F. 規約整合 | Conventional Commits（`type(scope): subject`）を使うスキルが正しく説明している。セキュリティチェック（OWASP Top 10・ハードコードされたシークレット）が必要なスキルに組み込まれている。承認フローが必要な場面（実装・破壊的操作）に承認ステップがある。`--no-verify` 禁止など既定の禁止事項に反しない |
| H. 6 ツール中立 | `tool-neutral-skills.md` に従う。ツール固有の名前・置換変数・固定表記への依存、委譲のフォールバックと入出力形式、確認と承認（明示の返答を待つ・起動時の明示の承認があれば省略可・判断記録と判断軸は同規約の範囲だけ〔安全上の確認と計画承認は不可〕・非対話なら書き込まずに止める。安全上の確認〔秘密情報検出・セキュリティ問題・破壊的操作〕は省略不可）、「sandbox 環境での実行」節（ネットワーク操作と、Codex 既定 sandbox で書けない `.git`・`.agents`・`.codex` への書き込み）を確認する。疑う語は Agent ツール・`subagent_type`・`AskUserQuestion`・`ExitPlanMode`・`$ARGUMENTS`・`${CLAUDE_SKILL_DIR}`、Hermes・Gemini 固有名（`skill_manage`・`delegate_task`・`activate_skill`・`ask_user` 等）、「Claude が…」の主語、固定の共著者・生成表記。implement-issue-tree・init-claude・update-claude は N/A。init/update の codex・opencode 系は対象のツール名も可 |
