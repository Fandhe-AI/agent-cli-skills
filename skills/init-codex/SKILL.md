---
name: init-codex
description: >
  Codex 体系（AGENTS.md 管理区間・.codex の hooks / rules / agents・スキル 12 件）を初期セットアップ。
  「codex セットアップして」「.codex 作って」「Codex 用に整備して」で使用。--no-verify・force push を hook で止める。
  既存は update-codex、OpenCode は init-opencode、Claude Code は init-claude、ai-review 用 AGENTS.md は setup-repo-guards。
model: opus
user-invocable: true
argument-hint: "<対象リポジトリのパス（省略時はカレントディレクトリ）>"
---

# init-codex

任意のリポジトリに OpenAI Codex 向けの体系を初期セットアップする。作るものは次のとおり。

- `AGENTS.md` の管理区間（日本語出力・Conventional Commits・`--no-verify` 禁止・計画承認後の実装）
- `.codex/hooks.json` と `.codex/hooks/`（PreToolUse の禁止ガードと SessionStart のリマインダー）
- `.codex/rules/agent-guard.rules`（補助の宣言層）と `.codex/agents/*.toml`（標準サブエージェント）
- ワークフロースキル 12 件（`.agents/skills/` と `skills-lock.json`）

既存の `.codex/` があるリポジトリには `update-codex` を使う。OpenCode は `init-opencode`、
Claude Code は `init-claude` の担当で、既存の `.claude/` があってもエラーにしない（併用できる）。

このスキルは実行するエージェントを問わない（Codex・OpenCode・Claude Code のどれからでも実行できる）。
特定のエージェント機構には依存せず、シェルコマンドとファイル操作だけで進める。

## 使い方

```
init-codex [対象リポジトリのパス]
```

パスを省略した場合はカレントディレクトリを対象とする。以降の `<target>` は対象リポジトリのルート、
`<skill-dir>` はこの SKILL.md があるディレクトリ（`assets/` はその直下）を指す。
`assets/` はこのスキルのものだけを参照し、他のスキルのディレクトリは参照しない。

## 前提条件

- `git` が使え、対象が git リポジトリであること（`git -C <target> rev-parse --show-toplevel` で確認）
- `bash` が使えること（`agents-md-block.sh` の実行と hook の起動に使う。無い環境では hook が動かないため、導入を先に案内する）
- `jq` が使えること（hook が判定に使う。無い環境では hook が fail-closed で全コマンドを拒否するため、導入を先に案内する）
- `gh` が使え、認証済みであること（`gh auth status`。このスキル自身は `gh` を使わないが、導入するワークフロースキルが使う）
- `npx` が使えること（スキル導入に使う。`skills` CLI は固定版 `SKILLS_CLI_VERSION` で実行する。値と更新手順は付録を参照）
- `codex` が使えること（検証で `codex execpolicy check` を使う。無い場合も生成は進められるが、その検証は「未検証」と報告する）

## 参照索引

詳細は `references/<主題>.md` にある。読むのは、読み込んだこの SKILL.md と同じディレクトリの `references/` で、作業ディレクトリ側の同名ファイルは読まない。全文を読まず、見出しを検索して該当節だけを offset / limit で読む。

| 場面 | 読むファイル |
|------|-------------|
| Step 4-2 で `error-*` が返った・結果語彙と終了コードの対応を確かめる | `references/merge-results.md` |
| Step 5 で経路 B（退避と案内）へ切り替える | `references/route-b-staging.md` |
| Step 7 の検証コマンドと期待値（「検証コマンド」「期待値」節）・実セッション確認（「実セッションでの確認」節）・完了条件（「完了条件」節） | `references/verification-steps.md` |
| ガードの残存ギャップ・rules の prompt の限界を説明する・報告する | `references/guard-limits.md` |
| `SKILLS_CLI_VERSION` を更新する | `references/skills-cli-pin.md` |
| Step 2 で `_/` の無視を診断する・Step 4-5 で追記する | `references/ignore-underscore.md` |

## フロー

### Step 1: 前提を確認する

```bash
for c in git bash jq gh npx codex; do
  command -v "$c" >/dev/null 2>&1 && echo "ok: $c" || echo "missing: $c"
done
gh auth status
git -C "<target>" rev-parse --show-toplevel
```

`git`・`bash`・`jq`・`npx` のどれかが無ければ、導入を案内して中断する。
`gh` が無い、または未認証の場合は、導入するワークフロースキル（create-pr 等）に必要なので警告し、導入または `gh auth login` を案内して続行する。
`codex` だけが無い場合は続行し、報告に「rules の検証は未実施」と書く。
以降の `<target>` には `git rev-parse --show-toplevel` が返したルートを使う。

### Step 2: 対象リポジトリを調査する

```bash
cd "<target>"
ls -a
ls -d .codex 2>/dev/null || echo ".codex なし"
ls -l AGENTS.md 2>/dev/null || echo "AGENTS.md なし"
grep -c 'agent-cli-skills:agents-md:start' AGENTS.md 2>/dev/null || true
ls .agents/skills 2>/dev/null || echo ".agents/skills なし"
ls -d .claude 2>/dev/null || echo ".claude なし"
cat skills-lock.json 2>/dev/null | head -20 || true
```

把握する情報と扱い。

| 項目 | 扱い |
|------|------|
| 既存の `.codex/` | あれば**中断**し、`update-codex` へ誘導する（このスキルは既存の `.codex/` に書かない） |
| `AGENTS.md` | あれば管理区間の外は変えない。`setup-repo-guards` のレビュー観点集などが入っていてよい。管理区間（`agent-cli-skills:agents-md:start`）が既にあれば中身だけ差し替わる |
| `.agents/skills/` | 12 スキルのうち導入済みのものは入れ直さない（Step 4-4 で差分だけ入れる） |
| `_/` の無視 | `references/ignore-underscore.md` の「`_/` の無視の診断」で確かめる。`propose:` なら Step 3 の構成案に追補の提案を含める |
| `.claude/` | あっても**エラーにしない**。このスキルは `.claude/` に触れない |
| 主要言語・ビルドとテストのコマンド | 構成案の AGENTS.md 追記方針と報告に使う |

### Step 3: 構成案を提示して承認を得る

調査結果をもとに次を一覧で**ユーザーに提示し、承認を得てから**次の Step へ進む。承認なしでは何も書かない。

| 区分 | 作るもの | 補足 |
|------|---------|------|
| AGENTS.md | 管理区間（新規作成・追記・差し替えのどれか） | `agents-md-block.sh --check` で結果語彙を先に示す。管理区間の外は変えない |
| hook | `.codex/hooks/agent-guard.sh`・`codex-pretooluse.sh`・`codex-session-start.sh` と `.codex/hooks.json` | PreToolUse（`^Bash$`）と SessionStart。判定は 1 本の bash スクリプトに集約。サブエージェントには、マージ・承認（マージキュー投入を含む）・リポジトリ設定の変更に加え、認証情報の読み出し（`gh auth token`・環境変数の一覧・`hosts.yml` 等）と `git pull`（引数・引用符内に書いただけでも止める）も止める |
| rules | `.codex/rules/agent-guard.rules` | force push と `--no-verify` の典型形を forbidden に、取り消せない操作・公開範囲や設定の変更（`gh project item-delete`・`gh project edit`・`gh api` の PUT / PATCH / DELETE）を prompt にする補助層。prompt は非対話では拒否になる（実機）。対話では承認要求になる（Codex の参照文書による。実機は未検証） |
| agents | `.codex/agents/` の `researcher.toml`・`implementer.toml`・`reviewer.toml` | model は書かず親を継承する |
| スキル | 未導入のワークフロースキル（12 件のうち） | `.agents/skills/` に導入。Codex 上の動作は保証しない（Step 8 参照） |
| `_/` の無視 | `.gitignore` の末尾に `_/` の 1 行 | Step 2 の診断が `propose:` のときだけ |

構成案には次も明記する。

- 書き込み経路: Codex のセッション内で実行している場合、`.codex/`・`.agents/` は読み取り専用のため
  権限昇格の承認を求める（Step 5）
- trust: project trust と `/hooks` での hook trust はユーザーが自分で行う（Step 6）
- ガードは best-effort の攻撃面削減で、承認境界ではない（注意事項参照）

AGENTS.md の結果語彙を事前に確認する。

```bash
bash "<skill-dir>/assets/scripts/agents-md-block.sh" \
  --target "<target>/AGENTS.md" --block "<skill-dir>/assets/agents-md-block.md" --check
```

最終行の `AGENTS_MD_BLOCK_RESULT <語彙>` が `error-*`（マーカーが片方だけ・2 組以上・フェンス閉じ忘れ・シンボリックリンク等）なら、
ファイルを変えずに原因を報告して中断する。

### Step 4: 生成する

承認後、次の順で生成する。Codex のセッション内で実行している場合は、書き込みを伴う各コマンドを
権限昇格つきで要求する（拒否されたときの経路は Step 5）。

#### 4-1. `.codex/` 一式を配置する

```bash
ASSETS="<skill-dir>/assets"
TARGET="<target>"

mkdir -p "${TARGET}/.codex/hooks" "${TARGET}/.codex/rules" "${TARGET}/.codex/agents"
cp "${ASSETS}/hooks/agent-guard.sh" "${ASSETS}/hooks/codex-pretooluse.sh" \
   "${ASSETS}/hooks/codex-session-start.sh" "${TARGET}/.codex/hooks/"
cp "${ASSETS}/codex/hooks.json" "${TARGET}/.codex/hooks.json"
cp "${ASSETS}/codex/rules/agent-guard.rules" "${TARGET}/.codex/rules/"
cp "${ASSETS}/codex/agents/"*.toml "${TARGET}/.codex/agents/"
chmod +x "${TARGET}/.codex/hooks/"*.sh
```

- `hooks.json` の `command` は `$(git rev-parse --show-toplevel)` から解決するため、パスの書き換えは不要
- `command` にトークン・パスワードを埋め込まない。入力をそのまま展開しない
- agents の `developer_instructions` は、対象リポジトリの言語・構成に合わせて必要なら追記する（承認済みの範囲で）

#### 4-2. AGENTS.md の管理区間を書く

```bash
bash "${ASSETS}/scripts/agents-md-block.sh" \
  --target "${TARGET}/AGENTS.md" --block "${ASSETS}/agents-md-block.md"
echo "exit=$?"
```

最終行の結果語彙と終了コードで判定する。

終了コード 0 は成功（`unchanged` は既に最新）。1 は引数の誤りで、コマンドを見直す。2 は入出力・前提の問題で、原因を報告して中断する。
`error-changed`（読み込んだあとに AGENTS.md が他で書き換えられたため、上書きせずに止めた。ファイルは変わっていない）は、別のエディタ・セッションの作業が終わってから 1 回だけ再実行し、続けて出るなら原因を報告して中断する。
4 はマーカー・フェンスの不整合（`error-markers` / `error-fence` / `error-block-marker`）で、ファイルは変わっていない。手で直すよう案内して中断する。結果語彙と終了コードの表は `references/merge-results.md`。

32768 バイトを超えると stderr に警告が出る（Codex は AGENTS.md を合計 32 KiB までしか読まない）。
警告が出たら報告に載せる。

#### 4-3. 追加の指示を提案する（任意）

調査で把握したビルド・テストのコマンドがあれば、管理区間の**外**への追記をユーザーに提案する。
承認がなければ追記しない。この追記はユーザーが明示承認した別操作であり、`agents-md-block.sh` の「区間の外はバイト不変」の保証が
及ぶ範囲（スクリプト実行時）とは別である。追記後も管理区間のマーカーとその中身は変えない。
管理区間の中身は `assets/agents-md-block.md` から差し替わるため、手で編集しない。

#### 4-4. ワークフロースキルを導入する

12 スキルのうち、`<target>/.agents/skills/<name>` が既にあるものは入れ直さない。未導入のものだけを導入する。

```bash
cd "<target>"
# skills CLI (vercel-labs/skills) は固定版でのみ実行する（未固定 npx はレジストリ
# 乗っ取り時の任意コード実行経路になる）。
SKILLS_CLI_VERSION="1.12.2"   # 正の定義箇所。更新手順は付録を参照

skill_args=()
for s in create-commit create-pr create-issue implement-issue implement-issue-tree \
         implement-review implement-review-pr update-docs comment-code manage-worktrees dev-principles decide-before-ask; do
  if [ -e ".agents/skills/${s}" ]; then
    echo "導入済みのためスキップ: ${s}"
  else
    skill_args+=(-s "${s}")
  fi
done

if [ "${#skill_args[@]}" -eq 0 ]; then
  echo "12 スキルとも導入済み"
elif node -e 'process.exit(JSON.parse(require("fs").readFileSync("skills-lock.json","utf8")).version===1?0:1)' 2>/dev/null; then
  echo "エラー: skills-lock.json が version 1。add は lock 全体を書き換えるため停止する。先に同期 PR か skills@${SKILLS_CLI_VERSION} update で version 2 へ移行する（update は手元の改変を上書きし得るので差分を確認する）。" >&2
  exit 1
else
  npx --yes "skills@${SKILLS_CLI_VERSION}" add Fandhe-AI/agent-cli-skills "${skill_args[@]}" -a codex -a opencode -y || {
    echo "エラー: skills@${SKILLS_CLI_VERSION} の実行が失敗した（該当版の不存在・レジストリ障害・書き込み拒否等、原因は問わない）。未固定 npx へのフォールバックは行わない。原因を確認してから再実行する。" >&2
    exit 1
  }
fi
```

- `-a codex -a opencode` は `.agents/skills/<name>` の実体だけを作り、既存の `.claude/skills/` には触れない。
  このため導入したスキルは Claude Code の一覧には出ない。Claude Code 側は `init-claude` / `update-claude` の担当
- `skills-lock.json` が生成・更新され、各エントリに `skillPath` があることを確認する

#### 4-5. `_/` を無視に追加する

診断が `propose:` で Step 3 で承認されたときだけ、`references/ignore-underscore.md` の「`_/` の追記」で 1 行足す。承認が無い、または対話できない環境では書かずに提案を報告する。コミットはしない。

### Step 5: Codex のセッション内で実行している場合の書き込み経路

Codex の既定 sandbox は `.git`・`.agents`・`.codex` を読み取り専用にする。Codex のセッション内で実行している場合、
Step 4-1 と 4-4 の書き込みは拒否され得る。OpenCode・Claude Code・端末から実行している場合は、この Step を飛ばして直接書く。

**経路 A（主）: 承認による昇格。** 書き込みを伴うコマンド（`mkdir -p`・`cp`・`npx ... add`）を権限の昇格つきで要求し、
ユーザーの承認を得て実行する。承認が得られ、書き込みが成功したら Step 6 へ進む。

**経路 B（代替）: 退避と案内。** 昇格が拒否された・要求できなかった場合は、生成物を書き込み可能な
`<target>/_/codex-setup/` に書き、移動と導入のコマンドをユーザーに提示して実行してもらう。

経路 B に切り替えるときは `references/route-b-staging.md` を読んでから実行する。要点は次のとおり。

- 既存の `_/codex-setup/` は使わず、ユーザーに確認して中断する
- ディレクトリ単位では動かさず、ファイル単位で反映する。宛先に無ければ移動、内容が同一なら退避側を捨て、内容が異なれば移動せず差分を提示して利用者が判断する（agent ファイルは既存を保持して退避側を削除する）
- 反映（ワークフロースキルの導入を含む）は利用者が自分で、権限のある端末で実行する
- `AGENTS.md` はリポジトリ直下で書き込める場合が多いため、Step 4-2 のとおり直接書く。書き込めない場合だけ退避先に書き、既存の AGENTS.md は上書き移動せず、利用者に `agents-md-block.sh` の実行を案内する

提示後は、ユーザーが実行を終えたと伝えるまで Step 6 以降へ進まない。実行後に Step 7 の検証を行う。

**後始末。** 経路 B で `_/codex-setup/` を使った場合、ユーザーの移動が済んだら、**自分が作ったファイルだけ**を個別に削除し、
空になったディレクトリだけ `rmdir` で消す。`rm -rf` は使わない。`_/` 配下に他の内容があれば残す。
後始末のコマンドは `references/route-b-staging.md` の「4. 後始末」節にある。

`_/codex-setup/` が `.gitignore` に入っているかを確認し、入っていなければコミット対象に含めないよう案内する。

### Step 6: trust を案内する

hook は **project trust** と `/hooks` での **hook trust** の**両方**が揃うまで、**黙って skip される**。
このスキルは trust を**自分では書かず、承認もしない**。ユーザー自身が次のどちらかを行うよう案内する。

1. `${CODEX_HOME:-$HOME/.codex}/config.toml` に対象プロジェクトの trust を追記する（`CODEX_HOME` が設定されていればそちらが有効。ユーザーが自分で編集する）

   ```toml
   [projects."<target の絶対パス>"]
   trust_level = "trusted"
   ```

2. または、対象リポジトリで Codex を起動したときの trust 確認で、ユーザーが信頼を選ぶ

そのうえで、Codex の中で `/hooks` を開き、追加された hook（PreToolUse・SessionStart）を内容を確認して承認する。
新規・変更した hook は承認するまで実行されない。

- `--dangerously-bypass-hook-trust` など、trust を迂回するオプションは案内しない
- `.codex/rules/agent-guard.rules` は project trust だけで効く（hook trust は不要）。hook が trust 待ちの間も、
  典型形の禁止と、取り消せない操作の prompt（非対話では拒否。対話では承認要求になる想定で、実機は未検証）は効く

### Step 7: 動作を検証する

次を実行し、出力と終了コードで確認する。

コマンド一式と期待値の表は `references/verification-steps.md` の「検証コマンド」「期待値」節にあり、実行前に必ず読む。確認は次のとおり。

- `codex execpolicy check`: force push・`--no-verify` は `forbidden`、`gh project item-delete` は `prompt`、`item-list` は一致なし（codex が無ければ「未検証」）
- `codex-pretooluse.sh` に JSON を流す: deny 入力・サブエージェントの `gh pr merge`・`--no-verify` は deny JSON、allow 入力は stdout 空
- `jq . .codex/hooks.json` が成功し、AGENTS.md の管理区間の開始マーカー数が 1

加えて、`.agents/skills/` に 12 スキルがあり、`skills-lock.json` が妥当な JSON であることを確認する
（`jq . skills-lock.json >/dev/null && echo OK`）。期待と異なる結果が 1 つでもあれば、
原因（`jq` の有無・パス・配置漏れ）を特定して直すまで完了と報告しない。

アダプタの入力検証は hook が実際に呼ばれることの証明ではない。実セッションでの確認を案内する場合は、
**対象リポジトリでは危険なコマンドを実行させない**。実リモートから切り離した使い捨てリポジトリだけで行う。
初期コミットと bare origin への初回 push を入れておき、force push の拒否を remote の sha で判定できるようにする。

実セッション確認の手順（使い捨てリポジトリの作り方・sandbox・モデルの辞退・判定）は `references/verification-steps.md` の「実セッションでの確認」節にある。

確認後は `${SANDBOX}` を利用者が自分で削除する。`rm -rf` は案内しない。使い捨てを用意できないときは、実セッションの確認は行わず「未検証」と報告する。

### Step 8: 結果を報告する

報告項目。

- 作成・更新したファイル一覧（AGENTS.md の結果語彙・`.codex/` 配下・`skills-lock.json`・`.gitignore`）
- 導入したスキルと、導入済みで飛ばしたスキル
- Step 7 の各検証の結果（証拠として出力・終了コードを引用）。未実施のものは「未検証」と明記
- trust が未完了であれば、hook はまだ効かないこと（rules だけが効く）と、Step 6 の操作
- 次の点を必ず明記する。
  - ワークフロースキル 12 件は Codex 上の動作を、後続の計画（スキルのツール中立化）が終わるまで**保証しない**。導入しただけの状態である
  - ガードは best-effort の攻撃面削減で、**承認境界ではない**。実強制はサーバー側の branch protection と人間によるマージ
  - 12 スキルは `-a codex -a opencode` で入れたため `.claude/skills` には出ない。Claude Code の一覧にも出したい場合は
    `init-claude` / `update-claude` の担当
  - OpenCode にも同じ体系を入れるなら `init-opencode`（AGENTS.md の管理区間は共有され 1 つのまま）
  - 既存体系の差分を後から充実させるなら `update-codex`

## 検証

完了とみなす条件は、Step 7 の 7 項目が期待どおりで、証拠（出力と終了コード）を報告に引用していること。
項目ごとの完了条件は `references/verification-steps.md` の「完了条件」節にある。

「動くはず」での完了報告はしない。実行していない検証は未検証と書く。

## 注意事項

- 既存の `.codex/` があれば中断して `update-codex` を案内する。このスキルは既存の `.codex/` を上書きしない
- ユーザーの構成案承認なしに何も書かない
- **trust を自動化しない。** `${CODEX_HOME:-$HOME/.codex}/config.toml` へ書き込まず、`/hooks` の承認もしない。`--dangerously-bypass-hook-trust` は案内しない
- Codex のセッション内では `.codex/`・`.agents/` が読み取り専用。権限昇格の承認を求め、拒否されたら Step 5 の退避経路へ切り替える
- `agents-md-block.sh` は AGENTS.md の元の本文のバイトを変えない（追記時は区間の前に区切りの空行を 1 行入れる）。マーカーが不整合なら書かずに中断する。区間は常に 1 つ（ユーザーが明示承認した区間外への追記は別操作）
- **ガードは best-effort の攻撃面削減で、承認境界ではない。** 難読化・認識器の例外・フックの無効化・`apply_patch`（matcher は `^Bash$` だけ）・制御構文を含むスクリプトは止められず、agent の「読み取り専用」は指示文だけである。rules の prompt も止められない形がある。残存ギャップと rules の prompt の効果・限界の全文は `references/guard-limits.md`
- `skills` CLI は固定版で実行する。失敗しても未固定 `npx` へフォールバックしない（付録参照）
- コマンドへ渡すパスやスキル名は常に `"${var}"` でクォートする。外部入力を `bash -c` や `eval` へ渡さない
- `--no-verify` を含むコマンドを hook や手順に仕込まない
- コミットを伴う場合は対象リポジトリの規約（CLAUDE.md / AGENTS.md / CONTRIBUTING 等）に従う。規約が無ければ `type(scope): subject`（subject は 72 文字以内）とし、`--no-verify` は使わない（このスキル自体はコミットしない）
- 出力・報告は日本語で書く

## sandbox 環境での実行

ローカルの診断・ファイル配置（`.codex/`・`AGENTS.md` の生成、アダプタの入力検証）はネットワーク不要で、sandbox 内でも実行できる。一方、Step 4-4 の `npx skills add`（skills CLI による GitHub からのスキル取得）と前提確認の `gh auth status` はネットワークを要する。該当コマンドだけをコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では、その手順だけ実行できない（ローカル完結の手順は進められる）。

Codex のセッション内で `.codex/`・`.agents/` が読み取り専用になる制約は書き込み権限の問題であり、ネットワーク遮断とは別である。前者は注意事項の代替経路、後者はこの節の扱いに従う。

## 付録: skills CLI のバージョン固定と更新手順

`skills` CLI は exact 版（`X.Y.Z`。dist-tag・レンジは禁止）で固定する。未固定の `npx skills add` は、パッケージ乗っ取り時に任意コード実行の経路になる。
正の定義箇所は Step 4-4 フェンス内の `SKILLS_CLI_VERSION` で、Step 5 の案内フェンス（`references/route-b-staging.md`）も同じ値に揃える。
固定版が解決できなくても未固定 `npx` へフォールバックしない（fail-closed）。決め方と更新手順は `references/skills-cli-pin.md`。
