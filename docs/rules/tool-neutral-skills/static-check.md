# 静的検査の検出語・cwd 相対パス・レビュー観点

`.claude/rules/tool-neutral-skills.md` の「静的検査」節から逐語で移した。検査の入口と要点は rule 本体にある。

## 静的検査

`.github/scripts/check-tool-neutral.sh` が、適用対象のスキルの `SKILL.md` と `references/` を検査する。`--strict` では違反か欠落が 1 件以上あると終了コード 1 になり、CI の Skill structure check が fail する。

```bash
bash .github/scripts/check-tool-neutral.sh --strict
```

検出する語:

| 検出語 | 理由 |
|--------|------|
| `Agent ツール` | 委譲の固有ツール名 |
| `subagent_type` | 委譲の固有パラメータ |
| `isolation: "worktree"` | 委譲の固有パラメータ |
| `Bash ツール` | ツール名 |
| `Claude が`・`Claude は` | 主語（`Claude Code が` などの製品名は一致しない） |
| `AskUserQuestion` | 確認の固有ツール名 |
| `ExitPlanMode` | plan mode の固有ツール名 |
| `$ARGUMENTS` | 他ツールでは置換されない |
| `${CLAUDE_` | Claude Code 専用の変数 |
| `skill_manage`・`skill_view`・`skills_list`・`delegate_task` | Hermes Agent 固有のツール名 |
| `${HERMES_SKILL_DIR}` | Hermes Agent 専用の置換変数。他ツールでは置換されない |
| `activate_skill`・`ask_user` | Gemini CLI 固有のツール名 |
| `Co-Authored-By: Claude` | 固定の共著者表記 |
| `Generated with [Claude Code]` | 固定の生成表記 |
| `.claude/agents` の agent 名（`Explore Agent` 等） | 委譲先の固有名（`.claude/agents/**/*.md` の `name:` から機械的に作る） |

検査から外すのは適用外の 3 件（implement-issue-tree・init-claude・update-claude）だけで、init/update-codex・opencode は検査する。

加えて、「sandbox 環境での実行」見出しが適用対象のすべてにあることを検査する（節の中身の妥当性はレビューで見る）。

### cwd 相対の同梱スクリプトパス

作業ディレクトリ相対の `skills/<名>/scripts/`・`.agents/skills/<名>/scripts/`・`.claude/skills/<名>/scripts/`（直前の `./` は 1 段まで含む）は、コードフェンスか散文かを問わず、対象ファイルの全行で違反になる（#929: 作業ディレクトリ側の同名スクリプトが実行され得る）。`${SKILL_DIR}/scripts/` と、`~/`・`$HOME/`・`/` 始まりの絶対パス、`../` 始まりは一致しない。`<!-- tool-neutral: allow -->` でも許可リストでも除外できない。

この検査は書き方の退行を防ぐ lint であり、防御の境界ではない。防御の本体は `SKILL_DIR` 正規形とフェンス内の検証で、検査が緑であることを安全の証拠にしない。等価な別表記（`././`・`//`・`$PWD/` 等の変数前置き・行をまたいで組み立てたパス）は対象外で、レビューで見る。

照合は行単位の正規表現だけで、Markdown やシェルの構文（コードフェンス・インラインコード・引用符・コマンド置換）は解釈しない。そのため、空白の直後に `skills/<名>/scripts/` が来る行は、空白を含む絶対パスの一部であっても違反に数える。この過検出は受け入れ、そう書かないことで避ける（構文を解釈して除外する処理は足さない）。

### 静的検査で拾わないもの（レビュー観点で見る）

次はスクリプトでは検出しない。`.claude/agents/quality/skill-reviewer.md` の観点 H で見る。

- Read / Edit / Write / Glob / Grep などの一般語と重なるツール名
- 確認・承認の箇所に、規約の文言が入っているか
- 安全上の確認が省略可能になっていないか
- 委譲先へ渡す入力・出力形式が本文にあるか
- sandbox 節の中身

例示としてどうしても上記の語を書く行には、行末に `<!-- tool-neutral: allow -->` を付ける。検査は許可マーカーの件数（`allowed`）を出力する。許可マーカーは例示専用で、手順の本文には使わない。cwd 相対の同梱スクリプトパスには効かない。
