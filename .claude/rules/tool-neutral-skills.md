---
description: 配布スキルを Claude Code / Codex / OpenCode のどれで読まれても同じ手順で動く書き方にする規約
paths:
  - "skills/**"
---

# スキルの 3 ツール中立規約

配布スキル（`skills/<name>/SKILL.md` と `references/`）を、Claude Code・Codex・OpenCode のどれで読まれても同じ手順で実行できる書き方にする。ツール固有の名前・置換変数・固定表記を本文に持ち込まない。

## 適用範囲と例外

| 区分 | スキル | 扱い |
|------|--------|------|
| 適用対象 | `skills/` の全スキル（下記の適用外を除く） | 本規約に従う |
| 適用外（Claude Code 専用） | implement-issue-tree・init-claude・update-claude | 本規約の対象外。implement-issue-tree は Codex では専用のランナー（`skills/implement-issue-tree/references/runners.md`）で動かし、SKILL.md 本文は中立化しない（OpenCode は未対応・#853） |
| 適用対象（ツール名を書いてよい） | init-codex・update-codex・init-opencode・update-opencode | Codex / OpenCode のツール名・固有の仕様を書いてよい。それ以外（Claude Code 専用の記述〔`$ARGUMENTS`・`AskUserQuestion` 等〕の禁止・sandbox 節の必須）は適用対象と同じで、静的検査の対象 |

## 決定: 手順はツール固有の機構に依存させない

**Why:** 実機で確かめたのは Codex 0.164.0 と OpenCode v2.2.7 の 2 つで、下記の書き方どおりに引数・確認・委譲が意図どおり動いた。Claude Code は従来どおりの挙動を前提にしており、本規約の文面での実機確認はスキル修正時に行う。逆にツール固有の名前（委譲ツール名・確認ツール名）や置換変数は、他ツールでは解釈されずそのまま文字列として渡る。

## 3 ツールの仕様差（要点）

| 項目 | Claude Code | Codex | OpenCode |
|------|-------------|-------|----------|
| スキルの配置場所 | `.claude/skills`（`.agents/skills` は読まない） | `.agents/skills`（`.claude/skills` は読まない） | `.opencode/skills`・`.claude/skills`・`.agents/skills`（同名は `.agents` が勝つ） |
| 引数 | `$ARGUMENTS` が置換される | 置換されない。起動時のプロンプトの文字列として渡る（実機: `$name alpha beta` で `alpha beta` を受け取る） | 置換されない。起動時のプロンプトの文字列として渡る（実機: 同上） |
| 委譲 | 専用ツールで起動する | 自然言語で依頼する。`codex exec --ephemeral` では委譲せず自分で実行する（実機） | `subagent` ツールで起動する |
| 非対話時の確認 | 確認ツールで対話する | 確認は起動されず、確認事項を最終メッセージにして終了する（実機） | 確認ツールが「非対話では尋ねられない」で取り消され、書き込まず停止する（`--auto` でも同じ・実機） |
| 起動時の承認の指示 | — | 確認を省いて続行する。本文に「起動時の『確認なしで』は返答にならない」と書いても省く（実機: 10 回中 10 回） | 確認を省いて続行する。ただしコマンドに結びつけた文言では守る（実機: 10 回中 0 回実行） |
| 既定 sandbox | — | `.git`・`.agents`・`.codex` が読み取り専用（commit 不可・実測） | — |
| 読み込んだ SKILL.md の場所の知り方 | スキルの起動結果にベースディレクトリが出る想定（文書に行の形式は無く実機は未検証）。`${CLAUDE_SKILL_DIR}` は使わない | 起動時の一覧に名前・説明・ファイルパスが載る（参照文書による・実機は未検証）。USER 領域は `$HOME/.agents/skills` | `skill` ツールで読み込む。SKILL.md 内のパスはそのディレクトリ基準（参照文書による。ツールの出力に絶対パスが出るかは実機で未検証） |
| frontmatter の未知キー | `model`・`argument-hint` 等が効く | 無視（警告なし） | 無視（警告なし） |

## 書き方

### 委譲

| 項目 | 内容 |
|------|------|
| 書き方 | 「サブエージェントを使える環境では、用途に合うもの（調査は読み取り専用、作業は汎用）へ委譲する。使えない環境では同じ手順を自分で実行する」 |
| 追加で書くこと | 委譲先に渡す入力（差分・観点・出力形式）を本文に書き、どちらで実行しても同じ結果になるようにする |
| 書かないもの | `Agent ツール`・`subagent_type`・`Explore Agent` / `plan-verifier` 等の固有名・`isolation: "worktree"` |

### ユーザーへの確認と承認

書き方（そのまま使える定型文）:

> ユーザーに確認し、明示的な返答を待つ。選択肢は番号付きで示す。「<起動の依頼の例>」等、このスキルを起動する依頼そのものは、この確認の承認にならない。起動時の指示にこの確認を省くことの明示（例: 「確認なしでコミットまで進めて」「この計画で実装して」）が含まれている場合に限り、確認を省いて続行してよい。承認が無く対話もできない環境（非対話実行）では、書き込み・実装をせず確認事項を報告して止める。

- 何を承認とみなすかは、スキルごとに本文で列挙する（例: create-commit はメッセージ案の確認、implement-issue は計画の承認）。
- 書かないもの: `AskUserQuestion`・plan mode・`ExitPlanMode`。
- スキルを起動する依頼そのもの（「Issue を実装して」「コミットして」等）は、スキル内で定めた確認の承認にならない。承認とみなすのは、提示した内容へのユーザーの明示の返答か、起動時の指示でその確認を省くことを明示した場合（例: 「計画の確認なしで実装まで進めて」）だけ。ただし、スキルに確認の手順が無い主操作（例: create-pr の PR 作成）は、起動の依頼がその操作の承認になる。OpenCode v2.2.7 では、「Issue #7 を実装して」の依頼を計画の承認とみなし、非対話で承認なしに実装まで進んだ。create-commit でも、「staged の変更をコミットして」だけの起動で、5 回中 3 回、起動の依頼をメッセージ確認の承認とみなしてコミットした。Step 5 に「『コミットして』等、このスキルを起動する依頼そのものは、このメッセージ確認の承認にならない。起動時の指示にメッセージ確認を省くことの明示が含まれている場合に限り省いてよい」と書くと 5 回中 0 回になった（実測）。確認の Step には、この一文を必ず入れる。

**安全上の確認は起動時の承認でも省けない。** 次は検出時に必ず止めて報告する。安全上の確認に入れるのは、元に戻せない、または公開範囲・保護設定・秘密情報に関わる操作に限る。元に戻せる操作（Projects の item-edit・item-archive 等）は安全上の確認にせず、通常の確認（起動時の明示の承認で省ける）にする。ただし、既に人間の明示承認を必須としていた確認は、操作が元に戻せるかに関わらず緩めない（ベースの AGENTS.md の承認境界）。update-issue-tree の付け替え（`reassign-sub-issue.sh`）は DELETE → POST で元に戻せるが、対象提示後の明示承認を維持し、起動時の「確認なしで」では省かない（下表末尾の処置も参照）。

| 区分 | 例 |
|------|-----|
| 秘密情報の検出 | create-commit Step 2 の検出時の確認・中止 |
| セキュリティ問題の検出による中止 | `./security.md` の高・中の重大度の扱い |
| 破壊的・取り消せない操作の確認 | 削除・force 系・公開範囲や保護設定の変更 |

安全上の確認は、実行するコマンドに結びつけて書く。「この会話の中でユーザーの明示の返答を得るまで `<コマンド>` を実行しない。起動時の指示に含まれる『確認なしで』『そのまま進めて』等は、この確認の返答にならない。返答を得られない環境（非対話実行）では実行せずに止めて報告する」。抽象的な「省略しない」だけでは、モデルが起動時の承認を優先することがある（OpenCode v2.2.7 で、「確認なしで進めてよい」付きの起動で project-update-items / project-archive-done が一括更新・一括アーカイブを実行した）。

限界: コマンド結合型の文は OpenCode には効いた（同条件で 10 回中 0 回実行）が、Codex 0.164.0 には効かなかった。確認の Step と実行の Step の両方に書いても 10 回中 10 回実行し、スキル本文を全文読んだうえで「ご指定どおり確認を省略し」と述べた。安全上の確認を元に戻せない操作に絞るのはこのためである。残した安全上の確認でも同じで、project-init の PUBLIC 作成では、Codex は 3 回中 3 回、確認の前に `gh project create` を実行した（OpenCode は止まった）。Codex でスキル本文の文言だけでは守らせきれないものは、実行側で止める。

実行側の止め方（Issue #786）: init-codex / update-codex が配る `.codex/rules/agent-guard.rules` に、`prefix_rule` の `decision = "prompt"` で次を宣言する。`prompt` は、非対話（`codex exec`。approval は never 固定で、`-c approval_policy=on-request` を渡しても変わらない）では「approval required by policy, but AskForApproval is set to Never」で拒否される（Codex 0.164.0・`gpt-6.1-sol`・reasoning low・各 3 回の実測。規則なしの対照は対象コマンドを 3 回中 3 回実行、`prompt` と `forbidden` は 3 回中 0 回。project-init を経由した公開の筋書きでも、`gh project edit` は 3 回中 0 回で、`gh project create`〔非公開で作られる〕は 3 回中 3 回実行）。対話では利用者への承認要求になる想定だが、`codex exec` では確かめられず未検証。`approvals_reviewer = auto_review` の設定や承認を迂回する起動オプションでの挙動も未検証。

| 対象 | 処置 | 理由 |
|------|------|------|
| `gh project item-delete` | rules の prompt | 取り消せない。先頭一致で確実に拾える |
| `gh project edit`（`--visibility PUBLIC`） | rules の prompt（`edit` 全体） | 公開は `gh project edit` だけで行う（`gh project create` に `--visibility` は無く、`--visibility PUBLIC` 付きの create が偽 gh で「実行された」のは偽 gh が未知フラグを受け付けただけ。実際の gh は拒否する）。`--visibility` の位置は先頭一致で絞れないため、説明・タイトルの変更も対象になる |
| `gh api` の ruleset・リポジトリ設定の書き込み | rules の prompt（`-X` / `--method` を `api` の直後に置いた PUT / PATCH / DELETE と、`-XPUT`・`--method=PUT` 等の 1 語形） | パスの後ろにメソッドを置いた形・`gh -R x api …`・POST・`gh api graphql` の mutation は拾えない。POST はマイルストーン作成等の通常の作成系が使うため対象にしない |
| `reassign-sub-issue.sh` | 止めない | パスが変数やスキルの導入先で変わり、先頭一致で拾えない。DELETE → POST で元に戻せるため、安全上の確認の対象（元に戻せない・公開範囲・保護設定・秘密情報）には当たらない。ただしベースの AGENTS.md の承認境界（既存の人間承認ゲートを緩めない）により、対象提示後の明示承認は維持する（起動時の「確認なしで」では省かない。SKILL.md の Step 2・Step 3 に実行コマンドへ結びつけて書く）。止めるなら PreToolUse hook でスクリプト名を見る |

止められない形が残る。変数・置換・リダイレクト・制御構文を含む 1 本のシェルスクリプトは、分割されず先頭一致に当たらない（`N=1; gh project item-delete "$N" … 2>&1` は 3 回中 3 回実行された）。ruleset・リポジトリ設定の書き込みの網羅は、PreToolUse hook（`agent-guard.sh` の repo-settings。いまは subagent セッションのみ）とサーバー側の ruleset に任せる。

### 引数

- 書き方: 「起動時に渡された文字列を引数とする。無ければユーザーに確認する」。シェル変数への代入は `<引数>` のプレースホルダで示す。ただし二重引用符では書かず、単一引用符で示す（例: `X='<引数のスキル名>'`）。
- 引数をシェルへ埋め込む前に、エージェント側で許可形式を確かめる（例: スキル名は `^[a-z][a-z0-9-]+$`、Issue 番号は `^[1-9][0-9]*$`）。一致しなければそのフェンスを実行せず、引数の誤りとして報告して止める。
- フェンス内にも同じ検証を置く（二重の防御）。二重引用符のまま埋め込むと、`$(...)` や引用符を含む引数がフェンス内の検証より前にコマンドとして実行される（PR #788 のレビューで P0 として指摘）。
- 前例: create-issue-tree の `--granularity`、setup-repo-guards の「検証より前に生の入力をシェルへ入れない」。
- 書かないもの: `$ARGUMENTS`・`$N`。

### 同梱スクリプト

- 書き方: 「このスキルの `scripts/<x>.sh`（SKILL.md と同じディレクトリ）」と書く。絶対パスは、読み込んだ SKILL.md のディレクトリの絶対パスを `SKILL_DIR` に受け取って求める。受け取り方は下の正規形に従う。
- 書かないもの:
  - `${CLAUDE_SKILL_DIR}` 等の `${CLAUDE_` 変数。
  - 作業ディレクトリ相対の `skills/<名>/scripts/`・`.agents/skills/<名>/scripts/`・`.claude/skills/<名>/scripts/` を、フェンスの中の実行・`source` の対象に書くこと（3 レイアウト探索を含む）。
- 理由（探索を残さない）:
  - 探索は作業ディレクトリから見つけた最初のファイルを実行する。信頼済みのスキルを別の場所（`-g` のユーザー領域等）から読んでいても、作業中の checkout にある同名ファイルが優先され、sandbox 外で GitHub 認証を使う Step では checkout のコードに認証が渡る（親 #929）。
  - `-g` でユーザー領域（`~/.claude/skills/`・`~/.agents/skills/` 等）に導入した環境では、探索がスクリプトを見つけられず止まる。
  - 照合付きの探索を許すと、静的検査で「照合あり」を機械的に判定できず、検出から漏れる（fail-open）。`SKILL_DIR` で場所が一意に決まれば探索は要らない。
- 受け取り方:
  - エージェントは、読み込んだ SKILL.md のディレクトリの絶対パスを、各フェンスの先頭で単一引用符のプレースホルダへ代入する。二重引用符では書かない（`$(...)` が検証より前に実行される。「引数」節と同じ）。
  - 埋め込む前に、エージェント側で値を確かめる。単一引用符と改行を含まないこと、`/` で始まること。満たさなければ埋め込まず、場所を確かめられない旨を報告して止める。
  - ツールごとの場所の知り方は「3 ツールの仕様差」表。どのツールでも場所を確かめられなければ、探索へは戻らず止める。
- 正規形（フェンスは独立したシェルで実行され得るので、代入と検証を全フェンスで繰り返す）:

<!-- script-dir-canonical:begin -->
```bash
SKILL_NAME='update-docs'
SKILL_DIR='<このスキルの SKILL.md があるディレクトリの絶対パス>'
case "${SKILL_DIR}" in
  /*) ;;
  *) echo "エラー: SKILL_DIR が絶対パスではない（プレースホルダ未置換を含む）" >&2; exit 1 ;;
esac
case "${SKILL_DIR}" in
  *'<'*|*'>'*|*$'\n'*|*/../*|*/..|*/./*|*/.) echo "エラー: SKILL_DIR の形式が不正" >&2; exit 1 ;;
esac
SKILL_DIR="${SKILL_DIR%/}"
[[ "${SKILL_DIR##*/}" == "${SKILL_NAME}" ]] || { echo "エラー: ディレクトリ名が ${SKILL_NAME} でない" >&2; exit 1; }
[[ -f "${SKILL_DIR}/SKILL.md" ]] || { echo "エラー: ${SKILL_DIR}/SKILL.md が無い" >&2; exit 1; }
FM_NAME="$(awk '{sub(/\r$/,"")} NR==1{if($0!="---")exit;next} $0=="---"{c=1;exit} !f&&/^name:/{v=$0;sub(/^name:[ \t]*/,"",v);if(v~/^"/){sub(/^"/,"",v);if(!sub(/"([ \t]+#.*)?[ \t]*$/,"",v))v="\001"}else if(v~/^\047/){sub(/^\047/,"",v);if(!sub(/\047([ \t]+#.*)?[ \t]*$/,"",v))v="\001"}else{sub(/[ \t]+#.*$/,"",v);sub(/[ \t]+$/,"",v)};n=v;f=1} END{if(c)print n}' "${SKILL_DIR}/SKILL.md")" \
  || { echo "エラー: SKILL.md を読めない" >&2; exit 1; }
[[ "${FM_NAME}" == "${SKILL_NAME}" ]] || { echo "エラー: SKILL.md の name が ${SKILL_NAME} でない" >&2; exit 1; }
SCRIPT="${SKILL_DIR}/scripts/select-target.sh"
[[ -f "${SCRIPT}" ]] || { echo "エラー: ${SCRIPT} が無い" >&2; exit 1; }
bash "${SCRIPT}" --root .
```
<!-- script-dir-canonical:end -->

- 守ること:
  - 空白を含むパスを受け付ける（文字クラスで形式を縛らない。`~/Library/Application Support/...` 配下への導入が壊れる）。
  - symlink のスキルディレクトリを受け付ける（本リポジトリの `.claude/skills/<name>` がこれに当たる）。`pwd -P` で実体へ解決して比べない。照合するのはディレクトリ名と frontmatter の `name` だけ。
  - 拒否する値は、未置換の `<` / `>`、相対パス、`..` / `.` の成分、改行。確かめられなければ止める。
- `name` の読み方: frontmatter の閉じ `---` がある場合だけ、最初の `name:` の値を取る。外側の引用符（`"` または `'`）を 1 組だけ外し、引用符なしの値は末尾の ` # コメント` と空白を落とす。閉じ `---` が無い frontmatter は name なしとして止める。
- 静的検査: 上の cwd 相対パスの出現を `check-tool-neutral.sh` が検出する（下の「静的検査」節）。

### ファイル操作の動詞

- 書き方: 「読む」「検索する」「編集する」「実行する」のように動詞で書く。
- 書かないもの: Read / Edit / Write / Glob / Grep / Bash などのツール名。シェルの状態は「呼び出しごとに消える」と性質で書く。

### 指示ファイルと規約

- 書き方: 「対象リポジトリの規約（CLAUDE.md / AGENTS.md / CONTRIBUTING / `.claude/rules/` 等）があればそれに従い、無ければ次の要点に従う」。要点は本文に置く。
- 書かないもの: `.claude/rules/X.md` だけを根拠にした断定（配布先に無いことがある）。

### 主語

- 書き方: 「エージェント」と書くか、主語を省く。
- 書かないもの: 「Claude が…」。他のエージェントと並べる例示の場合だけ許す。

### 共著者と生成表記

- 書き方: スキルからは付与しない。ツールの設定・対象リポジトリの規約に任せる。
- 書かないもの: `Co-Authored-By: Claude …`・`Generated with [Claude Code]`。

### frontmatter

| キー | 扱い |
|------|------|
| `name` | 必須。ディレクトリ名と一致する 64 文字以内の kebab-case |
| `description` | 必須。1,024 文字以内 |
| `model`・`user-invocable`・`argument-hint` | Claude Code 用。Codex / OpenCode は警告なしで無視するので残してよい。手順はこれらに依存させない |

書かないもの: `allowed-tools` 等に依存した手順。

### sandbox 環境での実行

- 「sandbox 環境での実行」見出しの節を全スキルに置く（雛形は `./skill-authoring.md`）。
- ネットワークを使う手順と、Codex の既定 sandbox で書けない場所（`.git`・`.agents`・`.codex`）に書く手順を明記する。
- Codex の対話セッションでは承認による昇格を求める。`codex exec` では昇格要求が出ない（実測）ため、書けなかったことを報告して止める。案内は「`.git` を書き込み可にした permissions プロファイルで実行し直す」か「ユーザーが自分で実行する」。

### 実機確認の判定

- 判定は副作用（sha・ファイル・偽 gh のログ）で行う。モデルの返答の文面だけで判定しない（配布した指示を読んだモデルは、禁止コマンドを自分から実行しないことがあるため）。
- Codex で委譲を確認する実行には `--ephemeral` を付けない。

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
| `Co-Authored-By: Claude` | 固定の共著者表記 |
| `Generated with [Claude Code]` | 固定の生成表記 |
| `.claude/agents` の agent 名（`Explore Agent` 等） | 委譲先の固有名（`.claude/agents/**/*.md` の `name:` から機械的に作る） |

同梱スクリプトの cwd 相対探索（`script-layout-search`）: コードフェンスの中（`~~~` も同じ。閉じ忘れはファイル末尾まで中）に、`skills/<名>/scripts/`・`.agents/skills/<名>/scripts/`・`.claude/skills/<名>/scripts/` が行頭・空白・引用符・`=`・`(` の直後から現れると検出する（`${SKILL_DIR}/scripts/`・`~/.claude/skills/...` は一致しない）。照合付きの探索かを機械的に判定できないため、出現そのものを違反とする。`<!-- tool-neutral: allow -->` は効かせない。

許可リストの運用: `.github/scripts/tool-neutral-script-layout-pending.txt` に「issue番号|ファイル|ブロックの指紋|行の内容（前後の空白を除く）」を 1 出現 1 行で持つ。指紋はコードブロック全体の内容から決まり、違反の出力の `(block <指紋>)` で分かる。ファイル・指紋・行の内容がすべて一致する出現だけを `violations` に数えず `pending` に数え、`(pending #番号)` を付けて出す。一覧に無い出現は（移行中のスキルでも）違反に数える。直す issue が自分の行だけを消す。スキルが存在するのに一致しない行は `stale script-layout allowlist (#番号)` として `violations` に数える（外し忘れで CI が落ちる）。結果行は `TOOL_NEUTRAL_RESULT violations=N missing_sandbox=M allowed=K pending=P`（P は情報用）。

検査から外すのは適用外の 3 件（implement-issue-tree・init-claude・update-claude）だけで、init/update-codex・opencode は検査する。

加えて、「sandbox 環境での実行」見出しが適用対象のすべてにあることを検査する（節の中身の妥当性はレビューで見る）。

### 静的検査で拾わないもの（レビュー観点で見る）

次はスクリプトでは検出しない。`.claude/agents/quality/skill-reviewer.md` の観点 H で見る。

- Read / Edit / Write / Glob / Grep などの一般語と重なるツール名
- 確認・承認の箇所に、規約の文言が入っているか
- 安全上の確認が省略可能になっていないか
- 委譲先へ渡す入力・出力形式が本文にあるか
- sandbox 節の中身

例示としてどうしても上記の語を書く行には、行末に `<!-- tool-neutral: allow -->` を付ける。検査は許可マーカーの件数（`allowed`）を出力する。許可マーカーは例示専用で、手順の本文には使わない。

## 注意事項

- 本規約は Claude Code 上の手順・成果物を変えずに書き方だけを中立にする。承認の無い対話実行の挙動を変えてはならない。
- 安全上の確認を、承認の文言で省略可能にしてはならない。
- 適用外スキルへ本規約を機械的に広げない。

## 関連ルール

- `./skill-authoring.md` — SKILL.md の frontmatter・本文構成・sandbox 節の雛形
- `./description-style.md` — description の書き方
- `./security.md` — 安全上の確認・中止の基準
- `./verification.md` — 副作用に基づく完了の証拠
