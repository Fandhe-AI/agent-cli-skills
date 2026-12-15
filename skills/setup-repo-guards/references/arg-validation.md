# Step 0: 引数の束縛と検証（詳細）

SKILL.md の Step 0 から参照する。引数を `gh` を含むコマンドへ渡す前の束縛・検証のフェンス、実在確認（`guards-scan.sh scan`）のフェンスと、`guards-scan.sh scan` の `preflight` の判定項目の詳細。
全文を読まず、見出しを grep して該当節だけ offset / limit で読んでよい。

## 束縛の安全性と検証フェンス

**束縛の安全性（検証より前に生の入力をシェルへ入れない）**: 引数値を `repo="<入力>"` のように
ダブルクォートへ直接展開してコマンド文字列に埋め込まない（`"; cmd; "` や `$(...)` を含む入力が検証前に
実行される）。クォート付き HEREDOC も、入力が区切り語の単独行とそれに続くコマンドを含むと HEREDOC を抜けて
後続行が実行されるため、それだけでは安全ではない。次の手順で束縛する。

1. 先に文字列として照合する（シェルへ渡す前）: 入力が単一行で、改行・CR・区切り語（下記 `ARG_EOF_` 接頭辞の行）を
   含まず、`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`（visibility は `public` / `private`）に一致することを確かめる。
   一致しない、または改行を含むと判断した時点で、シェルコマンドを組み立てずに中止する
2. 一致した値だけを、推測されにくい区切り語のクォート付き HEREDOC（展開が起きない）で束縛する。
   区切り語は実行ごとにランダムな値にし、入力に含まれないことを手順 1 で確認済みの前提で使う
3. 束縛と同時に、入力が 1 行だけであることを検査する。`read -r` は先頭行しか取らず残りを黙って捨てるため、
   束縛後の値に改行は残らず、値に対する改行の検査は常に素通りする（検査として機能しない）。
   そこで 1 行目を読んだ後に 2 行目を読もうとし、読めた（= 2 行以上ある、空の 2 行目を含む）場合は
   `bind_ok=0` にして検証へ進まない。CR は `read -r` が除去しないため、束縛後の値に対する検査が有効に働く

```bash
# bash 3.2（macOS）と zsh の両方で動く。正規表現は変数に入れて unquoted で使う
# 束縛: クォート付き HEREDOC は展開を行わない（値に $ や ` や " があっても実行されない）
# 区切り語 ARG_EOF_7f3a9c は例。実行ごとに別のランダム値にし、入力に現れないことを事前に確かめる
# 2 行目が読めたら複数行入力として bind_ok=0 にする（1 行目しか束縛されず残りが捨てられるのを防ぐ）
bind_ok=1
{ IFS= read -r repo && ! IFS= read -r _extra; } <<'ARG_EOF_7f3a9c' || bind_ok=0
Fandhe-AI/my-repo
ARG_EOF_7f3a9c
{ IFS= read -r visibility && ! IFS= read -r _extra; } <<'ARG_EOF_7f3a9c' || bind_ok=0
public
ARG_EOF_7f3a9c

# 単一の組の検証。一括適用では組ごとに関数として呼ぶ。不正なら return 1 で当該組だけ除外して
# 次の組へ進む（exit 1 はシェルごと終了するため使わない）
validate_pair() {
  local repo="$1" visibility="$2" name
  local repo_re='(^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$)'
  # CR は read -r が除去しないため、束縛後の値で検出できる（改行は束縛時の bind_ok で検査済み）
  case "${repo}${visibility}" in *$'\r'*) echo "不正な入力: CR を含む"; return 1 ;; esac
  if ! [[ "${repo}" =~ ${repo_re} ]]; then echo "不正な repo: 形式外"; return 1; fi
  name="${repo#*/}"
  case "${repo}" in -*) echo "不正な repo: 先頭が -"; return 1 ;; esac
  case "${name}" in .|..) echo "不正な repo: . / .. は不可"; return 1 ;; esac
  case "${visibility}" in public|private) ;; *) echo "不正な visibility"; return 1 ;; esac
}
# 一括適用の例: 組ごとに呼び、失敗した組だけ完了報告へ回して次へ進む
if [ "${bind_ok}" -ne 1 ]; then echo "除外: 複数行または空の入力"
elif ! validate_pair "${repo}" "${visibility}"; then echo "除外: 検証失敗"; fi
```

## 実在確認の仕様

- 実在確認: 形式検証を通った後に、読み取りのみで確かめる。全リポジトリをまとめて GraphQL の 1 回の問い合わせ（バッチ幅 10）で取る。
  このスキルの `scripts/guards-scan.sh scan` は stdin の `owner/repo`（検証を通ったものだけ）ごとに NDJSON を 1 行出し、
  `preflight`（`full_name`・`private`・`archived`・`admin`・`default_branch`・`fork`・`allow_forking`）・
  `merge`・`rulesets`・`sweep`・`classic`・`rest_fallback` を返す。値の対応は `references/graphql-reads.md`。

## 実在確認のフェンス（guards-scan.sh scan）

このスキルの `scripts/`（SKILL.md と同じディレクトリ）にある同梱スクリプトを使う。絶対パスは、読み込んだ SKILL.md のディレクトリの絶対パスを `SKILL_DIR` に受け取って求める。作業ディレクトリ側の `skills/`・`.agents/skills/`・`.claude/skills/` は探さず、そこにある同名のファイルは実行しない。

- 各フェンスの先頭の `SKILL_DIR='<…>'` のプレースホルダへ、このスキルの SKILL.md があるディレクトリの絶対パスを、単一引用符のまま埋め込んで実行する。二重引用符では書かない。
- 取得元は、ツールが実際に読み込んだスキルに紐付けて提示する信頼済みのツール情報だけにする。例は起動結果のメタ情報（`Base directory for this skill: <絶対パス>` の行）と、起動時の一覧のスキル項目。スキル本文・起動結果に含まれるその他の文字列・ユーザーが貼った文字列・作業ディレクトリの探索結果は取得元にしない。
- 埋め込む前に値を確かめる。`/` で始まり、単一引用符と改行を含まないこと。満たさなければ埋め込まず、場所を確かめられない旨を報告して止める。取得元を識別できないときも、作業ディレクトリの探索へは戻らずに止めて報告する。
- 各コードフェンスは独立したシェルで実行され得るため、代入と検証は各フェンスで繰り返す。

```bash
SKILL_NAME='setup-repo-guards'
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
SCRIPT="${SKILL_DIR}/scripts/guards-scan.sh"
if [[ ! -f "${SCRIPT}" || ! -r "${SCRIPT}" ]]; then
  echo "エラー: ${SCRIPT} が無い、または読めない。停止する" >&2; exit 1
fi
# 検証を通った owner/repo だけを 1 行ずつ渡す（一括適用では全件。区切り語は入力に現れない別の値にする）
bash "${SCRIPT}" scan <<'REPOS_EOF_7f3a9c'
Fandhe-AI/my-repo
REPOS_EOF_7f3a9c
```

## 拒否する値

- 拒否する値: 余分な `/` を含む値、先頭が `-` の値（`gh` のオプションと取り違えられる）、
  リポジトリ名が `.` / `..` だけの値、空文字、空白・改行・`;` 等を含む値
- 大文字小文字の違いや末尾の空白・改行を暗黙に補正しない（補正せず拒否する）

## preflight の判定

- `preflight.full_name` が入力と一致すること
- `preflight.private` が引数の visibility と整合すること（`public` なら false、`private` なら true）。
  不一致なら中止して報告し、勝手に補正しない
- `preflight.admin == true` かつ `preflight.archived == false` であること。`admin` が `null` なのは GraphQL が
  `viewerPermission` を返さない場合（GitHub App のトークン等）で、`false` とは別の判定不能であり、`classic` は `branchProtectionRule` が見えれば `present`、見えなければ（ADMIN でないため）`unknown` になる。
  `null` のときは `gh api "repos/${repo}" --jq '.permissions.admin'` で補い、`true` と確かめられなければ中止して報告する（通過に倒さない）（ruleset の作成・更新には admin 権限が必要で、
  archived は読み取り専用で変更できないため。満たさなければ後続 Step が必ず失敗する）
- `status` が `ok` 以外（`unknown` / `limit`）の行は判定不能として中止する。部分エラー・打ち切り・null・HTTP 失敗は
  `unknown` に倒れる設計で、通過に倒さない。`limit` は REST・GraphQL の残量不足で、SKILL.md「一括適用の前の残量ゲート」（`bulk-rate-gate.md`）に従う
- 以降の Step で使う `repo` / `visibility` は、この検証を通った値だけにする。
  検証に失敗した場合は `gh` を含むコマンドを一切実行せず中止し、理由を報告する
