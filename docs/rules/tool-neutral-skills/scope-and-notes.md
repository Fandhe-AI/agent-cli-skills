# 適用範囲・決定の理由・正規形の前置き・注意事項の原文

`.claude/rules/tool-neutral-skills.md` の導入・「適用範囲と例外」・「決定」・正規形の前置き・「注意事項」・「関連ルール」から、縮める前の原文を逐語で移した。

配布スキル（`skills/<name>/SKILL.md` と `references/`）を、Claude Code・Codex・OpenCode・Hermes Agent・Gemini CLI・Muse Code のどれで読まれても同じ手順で実行できる書き方にする。ツール固有の名前・置換変数・固定表記を本文に持ち込まない。

## 適用範囲と例外

| 区分 | スキル | 扱い |
|------|--------|------|
| 適用対象 | `skills/` の全スキル（下記の適用外を除く） | 本規約に従う |
| 適用外（Claude Code 専用） | implement-issue-tree・init-claude・update-claude | 本規約の対象外。implement-issue-tree は Codex では専用のランナー（`skills/implement-issue-tree/references/runners.md`）で動かし、SKILL.md 本文は中立化しない（OpenCode は未対応・#853） |
| 適用対象（ツール名を書いてよい） | init-codex・update-codex・init-opencode・update-opencode | Codex / OpenCode のツール名・固有の仕様を書いてよい。それ以外（Claude Code 専用の記述〔`$ARGUMENTS`・`AskUserQuestion` 等〕の禁止・sandbox 節の必須）は適用対象と同じで、静的検査の対象 |
| 対象外（作らない） | Hermes Agent・Gemini CLI・Muse Code 用のセットアップスキル（init / update 系） | セットアップスキルは Claude Code・Codex・OpenCode だけに置く。Hermes・Gemini・Muse へは `-a codex` で `.agents/skills` に入れるだけで読める（README の「Hermes Agent・Gemini CLI・Muse Code での使い方」）ので、専用の体系は作らない |

## 決定: 手順はツール固有の機構に依存させない

**Why:** 実機で確かめたのは Codex 0.164.0 と OpenCode v2.2.7 で、下記の書き方どおりに引数・確認・委譲が意図どおり動いた。Claude Code は従来どおりの挙動を前提にしており、本規約の文面での実機確認はスキル修正時に行う。Hermes Agent・Gemini CLI は 2026-12-14 に一覧への載り方と同名重複だけを実測した（引数・委譲・確認の動作は未実測）。Muse Code は未導入で、公式 docs 由来の記述だけである。逆にツール固有の名前（委譲ツール名・確認ツール名）や置換変数は、他ツールでは解釈されずそのまま文字列として渡る。

- 正規形（下のマーカー区間のフェンスを `.github/scripts/test_check_tool_neutral.py` が抜き出して実行する。`SKILL_NAME` とスクリプト名はスキルごとに直す）:

## 注意事項

- 本規約は Claude Code 上の手順・成果物を変えずに書き方だけを中立にする。承認の無い対話実行の挙動を変えてはならない。
- 安全上の確認を、承認の文言で省略可能にしてはならない。
- 適用外スキルへ本規約を機械的に広げない。

## 関連ルール

- `.claude/rules/skill-authoring.md` — SKILL.md の frontmatter・本文構成・sandbox 節の雛形
- `.claude/rules/description-style.md` — description の書き方
- `.claude/rules/security.md` — 安全上の確認・中止の基準
- `.claude/rules/verification.md` — 副作用に基づく完了の証拠
