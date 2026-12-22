# `_/` の無視の診断と追記

Step 2 の診断と、承認後の追記で使う詳細。

シェルのコマンドは、パス・承認の値をソースへ埋め込まず環境変数（`SKILL_DIR`・`TARGET`・`VIA_TEMP`・`APPROVED` のうち使うもの）で渡して実行する（引用符・改行を含むパスでシェル構文を注入されないため）。

## `_/` の無視の診断

`_/`（worktree・計画・一時ファイルの置き場）ディレクトリ全体が git に無視されているか（`_/worktrees/` だけの無視では足りない）を、`_/` 自体と `_/` 配下の通常名の探査パス（`_/.` で始まる名前は `_/.*` のような単一ファイルの無視に当たるため使わない）の全部が無視されるかで確かめる。`git check-ignore` の終了コードで判定する（`.gitignore` を grep しない）。`-v` 付きは否定パターンでも終了コード 0 を返すため、状態の判定には `-q` を使い、無視元を読むのは無視されているときだけにする。終了コードが 0・1 以外なら検査失敗として止める（fail-closed）。

```bash
TARGET="${TARGET:?環境変数 TARGET に対象リポジトリの絶対パスを渡す}"
case "${TARGET}" in
  /*) ;;
  *) echo "エラー: 絶対パスでない（${TARGET}）。停止する" >&2; exit 1 ;;
esac
case "${TARGET}" in
  *'<'*|*'>'*|*$'\n'*) echo "エラー: 未置換・改行を含むパスがある。停止する" >&2; exit 1 ;;
esac
for PROBE in '_/' '_/ignore-probe' '_/worktrees/ignore-probe'; do
  rc=0
  git -C "${TARGET}" check-ignore -q --no-index -- "${PROBE}" || rc=$?
  case "${rc}" in
    0) ;;
    1) echo "propose: _/ が無視されていない。.gitignore への 1 行の追補を提案する"; exit 0 ;;
    *) echo "エラー: check-ignore が失敗した（終了コード ${rc}）。無視の判定を中断する" >&2; exit 1 ;;
  esac
done
PROBE='_/ignore-probe'
LINE="$(git -C "${TARGET}" check-ignore -v --no-index -- "${PROBE}")" || { echo "エラー: 無視元を読めない。停止する" >&2; exit 1; }
if [ "${LINE%%:*}" = '.gitignore' ]; then
  echo "ok: リポのトップの .gitignore で無視されている。追補は不要"
else
  echo "propose: 無視元が .gitignore でない（info/exclude 等）。チームで共有されないため .gitignore への追補を提案する"
fi
```

`propose:` のときは、`.gitignore` の末尾へ `_/` を 1 行足す提案を、承認を求める提示（構成案・ギャップ一覧）に含める。`ok:` のときは何もしない。

## `_/` の追記

承認を得たときだけ、`.gitignore` の末尾に `_/` を 1 行足す。承認が無い、または対話できない環境では書かずに、提案を報告して止める。コミットはしない。

```bash
TARGET="${TARGET:?環境変数 TARGET に対象リポジトリの絶対パスを渡す}"
case "${TARGET}" in
  /*) ;;
  *) echo "エラー: 絶対パスでない（${TARGET}）。停止する" >&2; exit 1 ;;
esac
case "${TARGET}" in
  *'<'*|*'>'*|*$'\n'*) echo "エラー: 未置換・改行を含むパスがある。停止する" >&2; exit 1 ;;
esac
APPROVED="${APPROVED:?環境変数 APPROVED に yes か no を渡す}"
case "${APPROVED}" in
  yes) ;;
  no) echo "追記しない（承認が無い）。提案だけ報告する"; exit 0 ;;
  *) echo "エラー: APPROVED は yes か no。停止する" >&2; exit 1 ;;
esac
GI="${TARGET%/}/.gitignore"
if [ -L "${GI}" ] || { [ -e "${GI}" ] && [ ! -f "${GI}" ]; }; then
  echo "エラー: .gitignore が symlink か通常ファイルでない。書かずに停止する" >&2; exit 1
fi
if [ -s "${GI}" ] && [ -n "$(tail -c 1 "${GI}")" ]; then
  printf '\n' >> "${GI}" || exit 1
fi
printf '%s\n' '_/' >> "${GI}" || exit 1
echo "追記した: ${GI}（コミットはしない）"
```
