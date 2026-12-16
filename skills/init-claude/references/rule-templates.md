# rules の雛形

init-claude の Step 3-3（rules/ を生成する）で使う雛形のうち、SKILL.md の外に置いたもの。

## context-budget.md

context（トークン）の消費を最小にする規約。`paths:` を付けない常時ロードの rule として置く。

- 雛形はこのスキルの `assets/rules/context-budget.md`（SKILL.md と同じディレクトリの下）にある。
- 他の rule と違い、対象リポの言語・構成に合わせて書き換えない。書き写し・要約・整形もしない。文が雛形と違うと、`update-claude` の追補や下流での比較で差分になる。
- 対象リポの `.claude/rules/context-budget.md` へ `cp` でそのまま写し、`cmp` で一致を確かめる。一致しなければ生成を止めて報告する。
- 対象リポに `dotclaude-via-temp` ルールがあれば、`DST` を `_/dotclaude/rules/context-budget.md` にして写し、`cmp` の後に `mv` で `.claude/rules/` へ移す。
- 既に `.claude/rules/context-budget.md` があれば上書きしない（既存の `.claude/` の追補は `update-claude` で行う）。

```bash
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
TARGET='<対象リポジトリのパス>'
case "${SKILL_DIR}" in
  /*) ;;
  *) echo "エラー: SKILL_DIR が絶対パスでない。停止する" >&2; exit 1 ;;
esac
SRC="${SKILL_DIR%/}/assets/rules/context-budget.md"
DST="${TARGET}/.claude/rules/context-budget.md"
if [ ! -f "${SRC}" ]; then
  echo "エラー: 雛形 ${SRC} が無い。停止する" >&2; exit 1
fi
if [ -e "${DST}" ] || [ -L "${DST}" ]; then
  echo "エラー: ${DST} が既にある。上書きせず停止する" >&2; exit 1
fi
mkdir -p "$(dirname "${DST}")" || exit 1
cp "${SRC}" "${DST}" || exit 1
cmp "${SRC}" "${DST}" || { echo "エラー: 写しが雛形と一致しない。停止する" >&2; exit 1; }
```

Step 3-6 で CLAUDE.md の Rules 表を確定するとき、次の 1 行を入れる（列は対象リポの表に合わせる）。

```markdown
| `context-budget.md` | main / 全 agent | context 予算（常時ロードの予算・書き足すときの原則・読み方・委譲・出力の扱い） |
```

## out-of-scope-tracking.md の雛形骨子

```markdown
# 実装対象外の追跡規約

## 目的

実装・レビュー中にスコープ外と判断した事項を放置しない。
後で埋もれるのを防ぐため、発見したタイミングで Issue に記録して追跡可能にする。

## フロー

1. **検出**: 実装・レビュー中にスコープ外と判断した事項をメモする
2. **既存 Issue の確認**:
   ```bash
   gh issue list --search "${KEYWORD}" --state open
   ```
   キーワードは `"${KEYWORD}"` でクォートして渡す。
3. **ユーザーに承認を得る**: 既存 Issue への追記か新規起票かをユーザーと確認する
4. **記録**:
   - 既存 Issue がある場合:

```bash
gh issue comment "${ISSUE_NUMBER}" --body "$(cat <<'EOF'
（本文をここに記述）
EOF
)"
```

   - 存在しない場合: `create-issue-tree` または `create-issue` で適切な親 Issue 配下に起票
5. **元 PR・レビューに切り出し先を記録**: コメントまたは PR 本文に切り出し先の Issue 番号を記載する

## 注意

- ユーザーの承認なしに勝手に Issue を起票しない
- スコープ外の修正を現在の PR に混入させない（別 Issue・別 PR で対処する）
```
