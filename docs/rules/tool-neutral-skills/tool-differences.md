# 6 ツールの仕様差と実測の記録

`.claude/rules/tool-neutral-skills.md` の「6 ツールの仕様差（要点）」節から逐語で移した。規約本体は rule にある。

## 6 ツールの仕様差（要点）

Claude Code・Codex・OpenCode の列は従来の実機確認の記録。Hermes Agent・Gemini CLI・Muse Code の列は、セルごとに（実測）（docs）を付けて区別する。（実測）= 2026-12-14・macOS・隔離 HOME で Hermes Agent v1.0.3 / Gemini CLI 0.41.2 / skills CLI 1.10.1 を実行して確かめたこと。（docs）= 公式 docs の記述（Fandhe-AI/agent-reference-skills の vendored リファレンス。Gemini は docs v0.72）で、実行して確かめていない。Claude Code・Codex・OpenCode の列で印の無いセルは従来の記録（実機確認または各ツールの仕様）で、「指示ファイル」行の 3 ツールは docs（実測ではない）。「不明」は実測も docs の記述も無いもの。

| 項目 | Claude Code | Codex | OpenCode |
|------|-------------|-------|----------|
| スキルの配置場所 | `.claude/skills`（`.agents/skills` は読まない） | `.agents/skills`（`.claude/skills` は読まない） | `.opencode/skills`・`.claude/skills`・`.agents/skills`（同名は `.agents` が勝つ） |
| 引数 | `$ARGUMENTS` が置換される | 置換されない。起動時のプロンプトの文字列として渡る（実機: `$name alpha beta` で `alpha beta` を受け取る） | 置換されない。起動時のプロンプトの文字列として渡る（実機: 同上） |
| 委譲 | 専用ツールで起動する | 自然言語で依頼する。`codex exec --ephemeral` では委譲せず自分で実行する（実機） | `subagent` ツールで起動する |
| 非対話時の確認 | 確認ツールで対話する | 確認は起動されず、確認事項を最終メッセージにして終了する（実機） | 確認ツールが「非対話では尋ねられない」で取り消され、書き込まず停止する（`--auto` でも同じ・実機） |
| 起動時の承認の指示 | — | 確認を省いて続行する。本文に「起動時の『確認なしで』は返答にならない」と書いても省く（実機: 10 回中 10 回） | 確認を省いて続行する。ただしコマンドに結びつけた文言では守る（実機: 10 回中 0 回実行） |
| 既定 sandbox | — | `.git`・`.agents`・`.codex` が読み取り専用（commit 不可・実測） | — |
| 読み込んだ SKILL.md の場所の知り方 | スキルの起動結果に `Base directory for this skill: <絶対パス>` が出る。プロジェクト領域では symlink のパス（`.claude/skills/<名>`）のまま出た（2026-11-26 実測）。ユーザー領域は同じ仕組みと見ているが実機は未確認。`${CLAUDE_SKILL_DIR}` は使わない | 起動時の一覧に SKILL.md の絶対パスが載り、探索せずそのパスを直接読んだ（`codex exec` 0.170.0・プロジェクト領域 `.agents/skills/` とユーザー領域 `$HOME/.agents/skills/` の両方で 2026-11-26 実測） | 未検証（OpenCode の改修は中止の扱い）。取得元を確認できていないので、下の「OpenCode・Hermes・Gemini・Muse での扱い」に従う |
| frontmatter の未知キー | `model`・`argument-hint` 等が効く | 無視（警告なし） | 無視（警告なし） |
| 指示ファイル | `CLAUDE.md`（docs） | `AGENTS.md`（docs） | `AGENTS.md`（docs） |

| 項目 | Hermes Agent（v1.0.3） | Gemini CLI（0.41.2 実測 / docs v0.72） | Muse Code（docs のみ） |
|------|------------------------|----------------------------------------|------------------------|
| スキルの配置場所 | `.agents/skills`・`.hermes/skills` のどちらでも、`hermes skills trust` の後に project・enabled で一覧に出る（実測）。trust 前は 0 件（実測）。同名が両方にあると ambiguous 判定で両方とも一覧から消え、警告も出ない（実測） | `.agents/skills`・`.gemini/skills` のどちらでも [Enabled]（実測）。フォルダが未 trust だと `Skipping project agents due to untrusted folder` で 0 件（実測）。同名が両方にあると「Skill conflict detected」の警告が出て `.agents` 側が勝つ（実測）。global の `-a gemini-cli` の導入先は `~/.gemini/skills`（docs） | project は `.agents/skills`、加えて repo 内の `.claude/skills`・`.codex/skills` も走査する。user は `~/.agents/skills`・`$XDG_CONFIG_HOME/muse/skills`。project のスキルは workspace を trust したときだけ読む（docs）。同名の解決順は docs に無く不明 |
| 引数 | `$ARGUMENTS` 置換に頼れない。起動時の依頼文として受け取る（引数置換の記述は無く、動作は未実測） | 同左（docs に引数置換の記述なし・未実測） | 同左（docs に引数置換の記述なし） |
| 委譲 | 不明（固有の委譲ツールがあるが、本文には名前を書かない） | 不明 | 不明 |
| 非対話時の確認 | 不明 | ユーザー確認の固有ツールがあり、非対話では deny される（docs）。スキルの起動時にも `activate_skill` の同意を求める（docs） | 不明 |
| 起動時の承認の指示 | 不明 | 不明 | 不明 |
| 既定 sandbox | 不明 | 既定は無効（docs） | 既定は有効。`.git`・`.agents` が読み取り専用、network は proxy 経由のみ（docs） |
| 読み込んだ SKILL.md の場所の知り方 | 本文中の `${HERMES_SKILL_DIR}` が置換される（docs）が、本規約は使わない。ツールが提示する絶対パスの取得元は未検証 | 不明（取得元は未検証） | 不明（取得元は未検証） |
| frontmatter の未知キー | `model`・`user-invocable`・`argument-hint`・`metadata.internal`・任意キーでもエラーなく一覧に載る（実測）。scripts/ を同梱するスキルも scan で隔離されなかった（実測。隔離されるのは dangerous 判定のみ） | 未知キーでもエラーなし（実測） | 不明（`muse skills validate` で確かめられる・docs） |
| 指示ファイル | `.hermes.md` > `AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md` の順（docs） | 既定は `GEMINI.md`。`AGENTS.md` を読ませるには設定の `context.fileName` に `["AGENTS.md","GEMINI.md"]` を置く（docs） | `AGENTS.md`・`CLAUDE.md`・`.agents/AGENTS.md`・`.claude/CLAUDE.md`（docs） |

### Hermes Agent・Gemini CLI・Muse Code の実測と docs の記録

**実測**（2026-12-14・macOS・隔離 HOME・codex-cli 0.170.0 / Gemini CLI 0.41.2 / Hermes Agent v1.0.3 / skills CLI 1.10.1）

- `npx skills add <repo> --skill <名> -a codex -y` は `.agents/skills/<名>/` に置く。`-a gemini-cli` も同じ `.agents/skills/`。`-a hermes-agent` は `.hermes/skills/<名>/` に置く。
- Codex: `codex debug prompt-input "hi"`（認証不要）の出力の `### Available skills` に `.agents/skills` のスキルが載る。frontmatter の未知キーでもエラーなく載る。
- Gemini CLI: `gemini skills list` で確認した。フォルダが未 trust のときは 0 件で、`~/.gemini/trustedFolders.json` に TRUST_FOLDER を置いた後に載った。
- Hermes Agent: `hermes skills trust` の前は 0 件、後に載った。create-issue-tree のように `scripts/` を持つスキルも隔離されなかった（create-commit は caution 表示、隔離は dangerous のみ）。

**同名重複の落とし穴**

| ツール | 起きること | 避け方 |
|--------|-----------|--------|
| Hermes Agent | `.agents/skills` と `.hermes/skills` に同名があると、警告なしで両方とも一覧から消える（実測） | 同じリポジトリで `-a codex`・`-a gemini-cli` と `-a hermes-agent` を併用しない。Hermes にも `.agents/skills`（`-a codex`）に入れて `hermes skills trust` する |
| Gemini CLI | `.agents/skills` と `.gemini/skills` に同名があると警告が出て `.agents` 側が勝つ（実測） | `.agents/skills` 1 か所に統一する |
| Muse Code | `.agents/skills` のほか `.claude/skills`・`.codex/skills` も走査するため、`.claude/skills`（Claude Code 用）と `.agents/skills` の両方に同名を置くと重複し得る。解決順は docs に無い（docs） | 重複の挙動は未確認。`muse skills list` で確かめる |

**未実測**

- Muse Code は未導入で、本節の記述はすべて docs に基づく。
- Hermes・Gemini・Muse の引数・委譲・確認・起動時の承認の指示・読み込んだ SKILL.md の場所の取得は実測していない。本規約が定める書き方（起動時の文字列を引数とする・確認の定型文・`SKILL_DIR` の fail-closed）が Hermes Agent・Gemini CLI・Muse Code で通るかは未確認である。
