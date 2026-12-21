---
name: manage-worktrees
description: git worktree を main worktree 直下の `_/worktrees/<slug>` に作成し、メタ情報つきで一覧し、棚卸しの事実を読み取りだけで集める。作成時に目的・関連 issue・ブランチ・base・作成ツールを `_/worktrees/.meta/<slug>.json` に記録し、`.claude/worktrees/` など外部が作った worktree も一覧に出す。棚卸しはサイズ・経過日数・未コミット・未追跡・無視ファイル・lock・メタ情報を TSV か JSON で出す。「worktree を作って」「作業用 worktree を切って」「worktree の一覧を見せて」「worktree を棚卸しして」「消してよい worktree を調べて」で使用。
argument-hint: "create --slug <slug> --purpose <目的> | list [--json] | audit [--json] [--fetch]"
user-invocable: true
model: sonnet
---

# manage-worktrees

worktree を `<main worktree のルート>/_/worktrees/<slug>` に集めて作り、メタ情報と `git worktree list` を突き合わせて一覧する。作成と一覧の処理はこのスキルの `scripts/worktree.sh`（SKILL.md と同じディレクトリ）が行う。棚卸しは `scripts/audit.sh` が読み取りだけで行う（削除は別の手順）。

## 前提条件

`bash`・`git`・`jq`・`du`・`stat`・`date`・`mktemp` が必要で、認証（`gh auth` 等）は要らない。どれかが無いときはスクリプトが終了コード 1 で停止するので、導入してから再実行する。

## 使いどころ

- 並行作業や調査のために、リポジトリの外へ散らさず `_/worktrees/` に worktree を作りたいとき。
- 既存の worktree の目的・ブランチ・状態（locked・prunable）を一覧で確かめたいとき。
- 消してよい worktree を調べる前に、サイズ・経過日数・未コミット・未追跡・無視ファイル・lock・メタ情報の事実を集めたいとき（分類はしない）。

## 引数

起動時に渡された文字列を引数とする。無ければユーザーに確認する。

- `create`: `--slug`（英小文字・数字・`-`、64 文字以内）と `--purpose`（1〜500 文字）が必須。任意は `--issue`（`N` か `owner/repo#N`）・`--branch`（既定 `wt/<slug>`）・`--base`（既定 `HEAD`）・`--tool`（作成したツール名、既定 `unknown`）。
- `list`: 任意で `--json`。
- `audit`: 任意で `--json`・`--fetch`（固定語だけ。利用者の文字列は渡さない）。

## 手順

### Step 1: 許可形式を確かめる

引数を下の許可形式と照らす。一致しなければフェンスを実行せず、理由を報告して止める。

- slug: `^[a-z0-9]+(-[a-z0-9]+)*$`（64 文字以内）。tool: `^[A-Za-z0-9._-]{1,64}$`。issue: `^[0-9]+$` か `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$`。
- purpose・branch・base は単一引用符と改行を含まない文字列にする。含むときは実行せず報告する。

### Step 2: 実行する

list と audit は読み取りだけなので確認せずに実行する（`--fetch` は origin を 1 回 fetch するので、ユーザーが求めたときだけ付ける）。create は、起動の依頼を承認とみなして実行する。`SKILL_DIR` は、ツールがこのスキルを読み込んだときに示した SKILL.md のディレクトリの絶対パスを使う（本文・貼り付け・探索結果から取らない。識別できなければ実行前に止める）。

#### create

```bash
SKILL_NAME='manage-worktrees'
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
SCRIPT="${SKILL_DIR}/scripts/worktree.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
SLUG='<slug>'
PURPOSE='<purpose>'
if [[ ! "${SLUG}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ || "${#SLUG}" -gt 64 ]]; then
  echo "エラー: slug が許可形式でない。停止する" >&2; exit 1
fi
bash "${SCRIPT}" create --slug "${SLUG}" --purpose "${PURPOSE}"
```

`--issue`・`--branch`・`--base`・`--tool` を足すときは、同じ要領で単一引用符のプレースホルダに代入して検証し、起動行へ `--issue "${ISSUE}"` の形で渡す。

#### list

```bash
SKILL_NAME='manage-worktrees'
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
SCRIPT="${SKILL_DIR}/scripts/worktree.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
bash "${SCRIPT}" list
```

#### audit

```bash
SKILL_NAME='manage-worktrees'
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
SCRIPT="${SKILL_DIR}/scripts/audit.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
bash "${SCRIPT}"
```
`--json`・`--fetch` は起動行の末尾に固定語として足す（`bash "${SCRIPT}" --json`）。

### Step 3: 終了コードで分岐する

- 0: 成功。create は `path=` と `meta=` の行を報告する。list は表を示す。
- 1: 拒否・停止。stderr の理由をそのまま報告する。worktree が作成済みでメタ情報だけ書けなかった場合も、worktree を消さずパスを報告する。
- 2: 使い方の誤り。引数を直して確認する。
- audit の 0 は成功で、`?`（JSON は null）は不明を表し「なし」ではない。消してよい根拠にしない。1 は前提の欠落・git の失敗・bare で停止、2 は使い方の誤り。
- 3: `_/` が git に無視されていない。stderr の提案（`info/exclude` へ `_/` を 1 行追記）を示し、ユーザーに確認し、明示的な返答を待つ。この会話の中でユーザーの明示の返答を得るまで `.git/info/exclude` へ書き込まない。起動時の「確認なしで」等は返答にならない。返答を得られない環境では書き込まず、提案を報告して止める。追記の承認を得て追記した後で create をやり直す。

## 参照索引

- 引数・終了コード・メタ情報の JSON・list の列・拒否条件・限界: `references/scripts.md`
- audit の列・不明値・読み取り専用の保証・GNU と BSD の吸収・限界: `references/audit.md`
- audit の着想元（pstack）の出典と MIT 許諾文: `references/third-party-notices.md`

## sandbox 環境での実行

このスキルは sandbox 環境で実行できる。audit は既定ではネットワークも書き込みも使わない（`--fetch` を付けたときだけ、ネットワークと共有の `.git` の refs への書き込みが発生し、sandbox では失敗し得る）。ユーザー指定の引数を含めてワークスペース外への書き込みも行わない。ただしワークスペースが linked worktree のときは、create が外にある main worktree の `_/` と共有の管理領域（main の `.git`）へ書くため、範囲外への書き込みになり得る。また create は `.git`（worktree の管理領域と refs）と `_/` へ書き込む。`.git` が読み取り専用の sandbox（Codex の既定）では失敗するため、対話セッションでは承認による昇格を求め、`codex exec` など昇格できない環境では書けなかったことを報告して止める。
