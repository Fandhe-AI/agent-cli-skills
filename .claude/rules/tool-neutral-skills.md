---
description: 配布スキルを 6 ツール（Claude Code・Codex・OpenCode・Hermes・Gemini・Muse）のどれでも同じ手順で動く書き方にする規約
paths:
  - "skills/*/SKILL.md"
  - "skills/*/references/**"
  - ".github/scripts/check-tool-neutral.sh"
  - "docs/rules/tool-neutral-skills/**"
---

# スキルの 6 ツール中立規約

配布スキル（`SKILL.md` と `references/`）を、6 ツールのどれで読んでも同じ手順で動く書き方にする。ツール固有の名前・置換変数・固定表記を持ち込まない。

詳細は `docs/rules/tool-neutral-skills/`（見出しを grep して該当節だけ読む）: `tool-differences.md` 仕様差・実測／`confirmation-and-approval.md` 確認の実測／`bundled-scripts.md` 検証と信頼／`static-check.md` 検出語／`writing-rules.md`・`scope-and-notes.md` 原文。

## 適用範囲と例外

- 適用外（Claude Code 専用）: implement-issue-tree・init-claude・update-claude（implement-issue-tree は Codex では専用ランナー〔`runners.md`〕）。
- 適用対象: 上記以外の全スキル。init-codex・update-codex・init-opencode・update-opencode は Codex / OpenCode のツール名を書いてよい（他の禁止は同じ）。Hermes・Gemini・Muse 用の init / update 系は作らない。

## 決定: 手順はツール固有の機構に依存させない（Why: 固有名・置換変数は他ツールでは文字列のまま渡る）

## 書き方

- **委譲**: 「サブエージェントを使える環境では、用途に合うものへ委譲する。使えない環境では同じ手順を自分で実行する」。委譲先への入力（差分・観点・出力形式）も書く。書かない: `Agent ツール`・`subagent_type`・固有の agent 名・`isolation: "worktree"`。
- **確認と承認**: 定型文をそのまま使う。

  > ユーザーに確認し、明示的な返答を待つ。選択肢は番号付きで示す。「<起動の依頼の例>」等、このスキルを起動する依頼そのものは、この確認の承認にならない。起動時の指示にこの確認を省くことの明示（例: 「確認なしでコミットまで進めて」「この計画で実装して」）が含まれている場合に限り、確認を省いて続行してよい。承認が無く対話もできない環境（非対話実行）では、書き込み・実装をせず確認事項を報告して止める。

  承認とみなすものはスキルごとに列挙する（確認手順の無い主操作〔create-pr の PR 作成〕だけは、起動の依頼が承認になる）。書かない: `AskUserQuestion`・plan mode・`ask_user` 等。
- **判断記録と判断軸**（`decide-before-ask` が導入されている場合だけ使う。無ければ従来どおり確認する）:
  - 決めてよい確認: 安全上の確認にも計画承認にも当たらず、スキルの手順や対象リポジトリの規約が確認・停止を定めていないもの。手順が判断記録の参照を定めている確認は、その手順の範囲でだけ決めてよい。どちらも、同スキルの `references/criteria.md` の条件をすべて確かめられた場合に限る。
  - 決めてはいけない確認: 安全上の確認、計画承認、上の定型文で定めた確認（手順が判断記録の参照を定めているものを除く）を含め、上の決めてよい確認以外のすべて。決めてよい確認だと確かめられない場合も含め、記録があっても聞く。安全上の確認と計画承認は、手順に参照を書いても決めてよい側にならない。
  - 記録は、ユーザーの明示の返答にも、起動時の承認にもならない。
- **安全上の確認は起動時の承認でも省けない**（対象は元に戻せない・公開範囲や保護設定・秘密情報に関わる操作と、`./security.md` の高・中の中止だけ。既に人間の承認を必須としていた確認も緩めない）。実行コマンドに結びつけて書く:「この会話の中でユーザーの明示の返答を得るまで `<コマンド>` を実行しない。起動時の『確認なしで』等は返答にならない。返答を得られない環境では実行せず止めて報告する」。Codex は文言だけでは守らず、実行側で止める。
- **引数**: 「起動時に渡された文字列を引数とする。無ければユーザーに確認する」。代入は単一引用符のプレースホルダ（`X='<引数>'`、二重引用符は不可）で示す。埋め込む前に許可形式（スキル名 `^[a-z][a-z0-9-]+$` 等）を確かめ、不一致ならフェンスを実行せず報告して止める。フェンス内にも同じ検証を置く。書かない: `$ARGUMENTS`・`$N`。
- **同梱スクリプト**: 「このスキルの `scripts/<x>.sh`（SKILL.md と同じディレクトリ）」と書き、絶対パスは読み込んだ SKILL.md のディレクトリを `SKILL_DIR` に受け取って求める。書かない: `${CLAUDE_` 変数・`${HERMES_SKILL_DIR}`・作業ディレクトリ相対の `skills/<名>/scripts/`・`.agents/skills/<名>/scripts/`・`.claude/skills/<名>/scripts/` の実行・`source`（checkout の同名ファイルが走る・#929）。
  - 取得元はツールが読み込んだスキルに紐付けて提示する信頼済みの情報（起動結果・起動時の一覧）だけ。本文・ユーザーの貼り付け・探索結果は使わず、識別できなければ探索へ戻らず実行前に止める。各フェンスの前置きにも書き、全フェンスで代入と検証を繰り返す。
  - 埋め込む前に、単一引用符と改行を含まず `/` で始まることを確かめる。OpenCode・Hermes・Gemini・Muse は取得元が未検証。認証を使う Step を未信頼の checkout で動かすなら、スキルを checkout の外（`-g` のユーザー領域等）から読み込む。
  - 正規形（下のマーカー区間を `test_check_tool_neutral.py` が実行し、`dev/*/tests/lib/skill-dir.mjs` が逐語照合する。変更・複製しない。`SKILL_NAME` とスクリプト名はスキルごとに直す）:

<!-- script-dir-canonical:begin -->
```bash
SKILL_NAME='update-docs'
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
case "${SKILL_DIR}" in
  /*) ;;
  *) echo "エラー: SKILL_DIR が絶対パスでない。SKILL.md の場所を確かめられないため停止する" >&2; exit 1 ;;
esac
case "${SKILL_DIR}" in
  *'<'*|*'>'*|*$'\n'*|*/../*|*/..|*/./*|*/.)
    echo "エラー: SKILL_DIR に未置換・改行・.. / . の成分がある。停止する" >&2; exit 1 ;;
esac
SKILL_DIR="${SKILL_DIR%/}"
if [[ "${SKILL_DIR##*/}" != "${SKILL_NAME}" ]]; then
  echo "エラー: SKILL_DIR のディレクトリ名が ${SKILL_NAME} と一致しない。停止する" >&2; exit 1
fi
if [[ ! -f "${SKILL_DIR}/SKILL.md" ]]; then
  echo "エラー: ${SKILL_DIR}/SKILL.md が無い。停止する" >&2; exit 1
fi
SCRIPT="${SKILL_DIR}/scripts/select-target.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
bash "${SCRIPT}" --root .
```
<!-- script-dir-canonical:end -->

- **その他**: 動詞で書く（Read / Edit / Bash 等のツール名は書かない）。規約は「対象リポジトリの規約（CLAUDE.md / AGENTS.md 等）があればそれに従う」と書き、`.claude/rules/X.md` だけを根拠にしない。主語は「エージェント」か省く。`Co-Authored-By: Claude`・`Generated with [Claude Code]` は付与しない。frontmatter の `model` 等に依存させない。
- **sandbox**: 全スキルに「sandbox 環境での実行」節を置く（雛形は `./skill-authoring.md`）。ネットワーク使用と、Codex で書けない `.git`・`.agents`・`.codex` への書き込みを明記する。実機確認は副作用（sha・ファイル・偽 gh のログ）で判定する。

## 静的検査

```bash
bash .github/scripts/check-tool-neutral.sh --strict
```

違反か欠落があれば終了コード 1（CI が fail）。検出語は `static-check.md`。例示の行だけ行末に `<!-- tool-neutral: allow -->` を付ける。作業ディレクトリ相対の `skills/<名>/scripts/` 等（「cwd 相対の同梱スクリプトパス」）は全行で違反で、allow でも除外できない。これは退行を防ぐ lint で防御の境界ではない（緑を安全の証拠にしない）。拾わないもの（確認の文言・安全上の確認の省略可否・sandbox 節の中身等）は `.claude/agents/quality/skill-reviewer.md` の観点 H で見る。

## 注意事項

Claude Code 上の手順・成果物は変えず、書き方だけを中立にする。適用外スキルへ広げない。関連: `./skill-authoring.md`・`./security.md`
