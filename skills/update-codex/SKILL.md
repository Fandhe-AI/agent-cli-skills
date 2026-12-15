---
name: update-codex
description: >
  既存の Codex 体系（AGENTS.md 管理区間・.codex の hooks / rules / agents・スキル 9 件）を診断し承認後に追補。
  「codex 体系アップデート」「.codex 充実させて」「Codex 整備して」で使用。利用者の hooks・agent は消さない。
  新規は init-codex、OpenCode は update-opencode、Claude Code は update-claude、ai-review 用 AGENTS.md は setup-repo-guards。
model: opus
user-invocable: true
argument-hint: "<対象リポジトリのパス（省略時はカレントディレクトリ）>"
---

# update-codex

既存の Codex 体系を診断し、理想形との差分をギャップ一覧で提示して、ユーザーが承認した項目だけを追補する。
対象は次のとおり。

- `AGENTS.md` の管理区間（`agent-cli-skills:agents-md:start` から `end` まで）
- `.codex/hooks.json`（自エントリだけを追加・更新し、利用者が足したエントリは順序を含めて変えない）
- `.codex/hooks/*.sh` と `.codex/rules/agent-guard.rules`（`assets/` との差分）
- `.codex/agents/*.toml`（無いものだけ追加候補）
- ワークフロースキル 9 件の導入状況（`.agents/skills/`）

`.codex/` が無いリポジトリには（AGENTS.md の管理区間の有無に関わらず）`init-codex` を使う。OpenCode は `update-opencode`、
Claude Code は `update-claude` の担当で、既存の `.claude/` があってもエラーにしない（併用できる）。

このスキルは実行するエージェントを問わない（Codex・OpenCode・Claude Code のどれからでも実行できる）。
特定のエージェント機構には依存せず、シェルコマンドとファイル操作だけで進める。

## 使い方

```
update-codex [対象リポジトリのパス]
```

パスを省略した場合はカレントディレクトリを対象とする。以降の `<target>` は対象リポジトリのルート、
`<skill-dir>` はこの SKILL.md があるディレクトリ（`assets/` はその直下）を指す。
`assets/` はこのスキルのものだけを参照し、他のスキルのディレクトリは参照しない。

## 前提条件

- `git` が使え、対象が git リポジトリであること（`git -C <target> rev-parse --show-toplevel` で確認）
- `bash` が使えること（`agents-md-block.sh`・`codex-hooks-merge.sh` の実行と hook の起動に使う。無い環境では hook が動かないため、導入を先に案内する）
- `jq` が使えること（`codex-hooks-merge.sh` と hook が使う。無い環境では hook が fail-closed で全コマンドを拒否するため、導入を先に案内する）
- `gh` が使え、認証済みであること（`gh auth status`。このスキル自身は `gh` を使わないが、導入するワークフロースキルが使う）
- `npx` が使えること（スキル追加に使う。`skills` CLI は固定版 `SKILLS_CLI_VERSION` で実行する。値と更新手順は付録を参照）
- `codex` が使えること（検証で `codex execpolicy check` を使う。無い場合も追補は進められるが、その検証は「未検証」と報告する）

## 参照索引

詳細は `references/<主題>.md`（SKILL.md と同じディレクトリ）にある。全文を読まず、見出しを検索して該当節だけを offset / limit で読む。

| 場面 | 読むファイル |
|------|-------------|
| Step 4-2・4-3 で `error-*` が返った・結果語彙と終了コードの対応を確かめる | `references/merge-results.md` |
| Step 4-1 で承認済みの hooks・rules・agents を配置する | `references/apply-assets.md` |
| Step 5 で経路 B（退避と案内）へ切り替える | `references/route-b-staging.md` |
| Step 7 の検証コマンド・期待値・実セッション確認 | `references/verification-steps.md` |
| ガードの残存ギャップを説明する・報告する | `references/guard-limits.md` |
| `SKILLS_CLI_VERSION` を更新する | `references/skills-cli-pin.md` |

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

### Step 2: 既存体系を診断する

診断は**読み取りだけ**で行い、この Step では何も書かない。

```bash
cd "<target>"
ASSETS="<skill-dir>/assets"

ls -d .codex 2>/dev/null || echo ".codex なし"
ls -l AGENTS.md 2>/dev/null || echo "AGENTS.md なし"
grep -c 'agent-cli-skills:agents-md:start' AGENTS.md 2>/dev/null || true
```

`.codex/` が無い場合は、AGENTS.md の管理区間の有無に関わらず `init-codex` を案内して**終了**する（何も書かない）。
`.codex/` があるときだけ診断を続ける。

#### 2-1. AGENTS.md の管理区間

```bash
bash "${ASSETS}/scripts/agents-md-block.sh" \
  --target "<target>/AGENTS.md" --block "${ASSETS}/agents-md-block.md" --check
echo "exit=$?"
```

最終行の `AGENTS_MD_BLOCK_RESULT <語彙>` を読む。

| 語彙 | 意味 | ギャップ |
|------|------|---------|
| `unchanged` | 管理区間が最新 | なし |
| `replaced` | 区間はあるが内容が古い | 差し替え候補 |
| `appended` | AGENTS.md はあるが区間が無い | 追記候補 |
| `created` | AGENTS.md が無い | 新規作成候補 |
| `error-*` | マーカー片方・2 組以上・フェンス閉じ忘れ・シンボリックリンク等 | ファイルを変えずに原因を報告して中断 |

`replaced` のときは、現在の区間の全文（`start` から `end` までの行）と `assets/agents-md-block.md` を並べて提示する
（区間の中身は管理対象で、手で編集した内容は差し替えで消えるため、見せて承認を取る）。
`--check` が `replaced` を返した時点で区間は最新と異なるので、行単位の差分を厳密に取る必要はなく、区間全文の提示で足りる。

#### 2-2. `.codex/hooks.json`

```bash
bash "${ASSETS}/scripts/codex-hooks-merge.sh" \
  --target "<target>/.codex/hooks.json" --template "${ASSETS}/codex/hooks.json" --check
echo "exit=$?"
```

最終行の `CODEX_HOOKS_MERGE_RESULT <語彙>` を読む。

| 語彙 | 意味 | ギャップ |
|------|------|---------|
| `unchanged` | 自エントリが最新 | なし |
| `added` | 自エントリが無い（または一部だけ無い） | 追加候補 |
| `updated` | 自エントリの内容が違う | 更新候補 |
| `created` | hooks.json が無い | 新規作成候補 |
| `error-matcher` | 自エントリ `codex-pretooluse.sh` が matcher `^Bash$` 以外のグループにある（exit 4） | ファイルを変えずに停止。利用者の matcher は書き換えない。該当グループの matcher を確認して手で直すか、自エントリを `^Bash$` のグループへ移すよう案内して中断 |
| `error-*`（上記以外） | 不正な JSON・型の不整合・自エントリの重複・symlink 等 | ファイルを変えずに原因を報告して中断 |

自エントリは、`command` が `.codex/hooks/codex-pretooluse.sh` または `.codex/hooks/codex-session-start.sh` を
含むハンドラ。それ以外は利用者のエントリとして一切変えない。更新前に、利用者のエントリ数を控える
（Step 7 で同じ値であることを確認する）。

```bash
jq '[.hooks[]?[]?.hooks[]? | select(((.command // "") | tostring
      | (contains(".codex/hooks/codex-pretooluse.sh") or contains(".codex/hooks/codex-session-start.sh"))) | not)] | length' \
  "<target>/.codex/hooks.json"
```

hooks.json が無いときはこの控えは 0 とする。

#### 2-3. hooks スクリプトと rules

```bash
for f in agent-guard.sh codex-pretooluse.sh codex-session-start.sh; do
  if [ -f ".codex/hooks/${f}" ]; then
    cmp -s "${ASSETS}/hooks/${f}" ".codex/hooks/${f}" && echo "同一: ${f}" || echo "差分あり: ${f}"
  else
    echo "なし: ${f}"
  fi
done
if [ -f .codex/rules/agent-guard.rules ]; then
  cmp -s "${ASSETS}/codex/rules/agent-guard.rules" .codex/rules/agent-guard.rules \
    && echo "同一: agent-guard.rules" || echo "差分あり: agent-guard.rules"
else
  echo "なし: agent-guard.rules"
fi
```

「差分あり」のファイルは、`diff -u .codex/hooks/<f> "${ASSETS}/hooks/<f>"` の結果を示す。
利用者が手で変更している可能性があるため、差し替えは差分を提示して承認を取る（Step 3 で個別に確認する）。
「なし」のファイルは追加候補。

#### 2-4. agents

```bash
for a in researcher implementer reviewer; do
  if [ -f ".codex/agents/${a}.toml" ]; then
    cmp -s "${ASSETS}/codex/agents/${a}.toml" ".codex/agents/${a}.toml" \
      && echo "同一: ${a}.toml" || echo "差分あり: ${a}.toml"
  else
    echo "なし: ${a}.toml"
  fi
done
ls .codex/agents 2>/dev/null
```

- 無い標準 agent（`researcher.toml`・`implementer.toml`・`reviewer.toml`）だけを追加候補にする
- 既存の同名ファイルは**差分を示すだけで上書きしない**。利用者が望んだ場合に限り、利用者自身が反映する
- 上記 3 つ以外の agent ファイルは利用者のものとして触れない

#### 2-5. ワークフロースキル 9 件

```bash
for s in create-commit create-pr create-issue implement-issue implement-issue-tree \
         implement-review implement-review-pr update-docs comment-code; do
  [ -e ".agents/skills/${s}" ] && echo "導入済み: ${s}" || echo "未導入: ${s}"
done
cat skills-lock.json 2>/dev/null | head -20 || true
```

未導入のものだけを追加候補にする。導入済みのスキルは入れ直さない。

#### 2-6. trust 状態（案内のみ）

hook は project trust と `/hooks` での hook trust の両方が揃うまで黙って skip される。
trust の状態はこのスキルが読み書きせず、確認方法を案内するだけにする（Step 6）。

### Step 3: ギャップ一覧を提示して承認を得る

診断結果を次の表で**ユーザーに提示し、承認を得てから**次の Step へ進む。承認なしでは何も書かない。
項目ごとに承認・見送りを確認し、承認された項目だけを実行する。

| 区分 | 現状 | 提案 | 破壊性 |
|------|------|------|--------|
| AGENTS.md 管理区間 | 診断の語彙（created / appended / replaced / unchanged） | 作成・追記・差し替え | `replaced` は区間内の手編集が消える。区間の外は変えない |
| hooks.json | 診断の語彙（created / added / updated / unchanged） | `codex-hooks-merge.sh` で自エントリのみ追加・更新 | 利用者エントリは変えない（空白の整形のみ変わり得る） |
| hooks スクリプト | なし / 差分あり / 同一 | 追加、または差分提示のうえ差し替え | 差し替えは手編集が消える。差分を見せて承認 |
| rules | なし / 差分あり / 同一 | 追加、または差分提示のうえ差し替え。旧版（force push と `--no-verify` の forbidden だけ）からの差し替えでは、取り消せない操作・公開範囲や設定の変更（`gh project item-delete`・`gh project edit`・`gh api` の PUT / PATCH / DELETE）の prompt が加わる | 同上。非対話の Codex では、この prompt により `gh project edit`（PRIVATE や説明だけの変更を含む）と `gh api` の PUT / PATCH / DELETE も拒否される。差し替えは `agent-guard.rules` 全体で、利用者が足した規則は消える。利用者の規則は別名の `.rules` ファイルに置く（このスキルは `agent-guard.rules` だけを扱い、他の `.rules` は触れない） |
| agents | 無いもの / 差分ありのもの | 無いものだけ追加。差分ありは提示のみ | なし（上書きしない） |
| スキル | 未導入の一覧 | 未導入のものだけ `.agents/skills/` に追加 | なし（既存は触れない） |
| trust | 案内のみ | Step 6 の操作を案内 | なし |

ギャップ一覧には次も明記する。

- 書き込み経路: Codex のセッション内で実行している場合、`.codex/`・`.agents/` は読み取り専用のため
  権限昇格の承認を求める（Step 5）
- ガードは best-effort の攻撃面削減で、承認境界ではない（注意事項参照）
- 実行しない項目（ギャップなし・見送り）も表に残し、何を変えないかが分かるようにする

### Step 4: 承認された項目を追補する

承認後、承認された項目だけを次の順で実行する。実行している環境で分岐する。

- OpenCode・Claude Code・端末から実行している場合: この Step のコマンドで直接書く
- Codex のセッション内で実行している場合: 書き込みを伴う各コマンドを権限昇格つきで要求する（経路 A）。
  拒否された・要求できなかった場合は Step 5 の経路 B（退避と案内）へ切り替える

#### 4-1. hooks スクリプトと rules を配置する

承認された分だけ配置する。差し替えを承認されなかったファイルは触れない。

```bash
ASSETS="<skill-dir>/assets"
TARGET="<target>"
```

以降の Step 4 のフェンスでもこの `ASSETS`・`TARGET` を使う。

配置のコマンドは `references/apply-assets.md` を実行する（承認された名前だけを列挙・許可リスト外は警告して処理しない・agent は上書きしない）。

- `hooks.json` の `command` は `$(git rev-parse --show-toplevel)` から解決するため、パスの書き換えは不要
- `command` にトークン・パスワードを埋め込まない。入力をそのまま展開しない
- 利用者が置いた `.codex/hooks/` 内の他のスクリプトには触れない（`chmod` も承認済みファイルだけに行う）

#### 4-2. hooks.json を更新する

hooks.json は**手で編集しない**。必ず `codex-hooks-merge.sh` で更新する。

```bash
bash "${ASSETS}/scripts/codex-hooks-merge.sh" \
  --target "${TARGET}/.codex/hooks.json" --template "${ASSETS}/codex/hooks.json"
echo "exit=$?"
```

最終行の結果語彙と終了コードで判定する。
終了コード 0 は成功。1 は引数の誤りで見直す。2 は入出力・前提の問題で、原因を報告して中断する（`error-changed` は別の作業が終わってから 1 回だけ再実行し、続けて出るなら中断）。
4 は内容の不整合（`error-matcher` を含む）で、ファイルは変わっていない。利用者の matcher は書き換えず、手で直すよう案内して中断する。表は `references/merge-results.md`。

`error-*` が返ったら、以降の項目へ進まず、原因と対処を報告して**中止**する。

#### 4-3. AGENTS.md の管理区間を書く

```bash
bash "${ASSETS}/scripts/agents-md-block.sh" \
  --target "${TARGET}/AGENTS.md" --block "${ASSETS}/agents-md-block.md"
echo "exit=$?"
```

終了コードの扱いは Step 4-2 と同じ（`error-markers` / `error-fence` / `error-block-marker` は 4 で、手で直すよう案内して中断）。表は `references/merge-results.md`。

32768 バイトを超えると stderr に警告が出る（Codex は AGENTS.md を合計 32 KiB までしか読まない）。
警告が出たら報告に載せる。元の本文のバイトは変わらない（追記時は区間の前に区切りの空行を 1 行入れる）。

#### 4-4. 承認された未導入のワークフロースキルを追加する

```bash
cd "<target>"
# skills CLI (vercel-labs/skills) は固定版でのみ実行する（未固定 npx はレジストリ
# 乗っ取り時の任意コード実行経路になる）。正の定義箇所・更新手順は付録を参照。
SKILLS_CLI_VERSION="1.5.23"   # 正の定義箇所。更新手順は付録を参照

# Step 3 で承認された未導入スキル名だけを入れる（承認結果からエージェントが埋める。
# 例: create-commit だけ承認したなら (create-commit)。全件を並べない・承認なしなら空にする）
approved_skills=(create-commit)
known_skills=" create-commit create-pr create-issue implement-issue implement-issue-tree implement-review implement-review-pr update-docs comment-code "

skill_args=()
for s in "${approved_skills[@]}"; do
  case "${known_skills}" in
    *" ${s} "*) ;;
    *) echo "警告: 標準 9 スキルに無い名前のため処理しない: ${s}" >&2; continue ;;
  esac
  if [ -e ".agents/skills/${s}" ]; then
    echo "導入済みのためスキップ: ${s}"
  else
    skill_args+=(-s "${s}")
  fi
done

if [ "${#skill_args[@]}" -eq 0 ]; then
  echo "承認されたスキルは追加不要（承認なし、またはすべて導入済み）"
else
  npx --yes "skills@${SKILLS_CLI_VERSION}" add Fandhe-AI/agent-cli-skills "${skill_args[@]}" -a codex -a opencode -y || {
    echo "エラー: skills@${SKILLS_CLI_VERSION} の実行が失敗した（該当版の不存在・レジストリ障害・書き込み拒否等、原因は問わない）。未固定 npx へのフォールバックは行わない。原因を確認してから再実行する。" >&2
    exit 1
  }
fi
```

- `approved_skills` は Step 3 で承認されたスキル名だけをエージェントが埋める。配列に無いものは未導入でも追加しない。標準 9 スキルに無い名前は警告して処理しない（経路 B の同名配列も同じ）
- `-a codex -a opencode` は `.agents/skills/<name>` の実体だけを作り、既存の `.claude/skills/` には触れない。
  Claude Code 側は `init-claude` / `update-claude` の担当
- `skills-lock.json` は（エントリが既に残っていれば変わらないことがあるが）更新される場合があり、各エントリに `skillPath` があることを確認する

### Step 5: Codex のセッション内で実行している場合の書き込み経路

Codex の既定 sandbox は `.git`・`.agents`・`.codex` を読み取り専用にする。Codex のセッション内で実行している場合、
Step 4-1・4-2・4-4 の書き込みは拒否され得る。OpenCode・Claude Code・端末から実行している場合は、この Step を飛ばして直接書く。

**経路 A（主）: 承認による昇格。** 書き込みを伴うコマンド（`mkdir -p`・`cp`・`codex-hooks-merge.sh`・`npx ... add`）を
権限の昇格つきで要求し、ユーザーの承認を得て実行する。書き込みが成功したら Step 6 へ進む。

**経路 B（代替）: 退避と案内。** 昇格が拒否された・要求できなかった場合は、承認済みの生成物を書き込み可能な
`<target>/_/codex-setup/` に書き、移動とスキル導入のコマンドをユーザーに提示して実行してもらう。
hooks.json は既存ファイルのコピーに対してマージを実行し、結果をユーザーが置き換える。

経路 B に切り替えるときは `references/route-b-staging.md` を読んでから実行する。要点は次のとおり。

- 既存の `_/codex-setup/` は使わず確認して中断する。退避するのは承認済みのファイルだけで、作ったパスを記録する
- ディレクトリ単位で動かさず、承認済みのファイルだけをファイル単位で反映する。差分ありは移動せず提示し、承認済みの更新は利用者が `APPLY_DIFF=1` で再実行したときだけ置き換える（agent ファイルは置き換えない）
- 反映（承認済みスキルの追加を含む）は利用者が自分で、権限のある端末で実行する。後始末のコマンドも同じファイルにある

提示後は、ユーザーが実行を終えたと伝えるまで Step 6 以降へ進まない。実行後に Step 7 の検証を行う。

**後始末。** 経路 B で `_/codex-setup/` を使った場合、ユーザーの反映が済んだら、**自分が作ったファイルだけ**を個別に削除し、
空になったディレクトリだけ `rmdir` で消す。`rm -rf` は使わない。`_/` 配下に他の内容があれば残す。
記録に無いファイルが残ったディレクトリは `rmdir` が失敗して残る。残ったファイルは利用者のものとして触れず、報告に書く。

`_/codex-setup/` が `.gitignore` に入っているかを確認し、入っていなければコミット対象に含めないよう案内する。

### Step 6: trust を案内する

hook は **project trust** と `/hooks` での **hook trust** の**両方**が揃うまで、**黙って skip される**。
hook スクリプトや hooks.json を更新すると、更新した hook は再承認するまで実行されない場合がある。
このスキルは trust を**自分では書かず、承認もしない**。ユーザー自身が次のどちらかを行うよう案内する。

1. `${CODEX_HOME:-$HOME/.codex}/config.toml` に対象プロジェクトの trust を追記する（`CODEX_HOME` が設定されていればそちらが有効。ユーザーが自分で編集する）

   ```toml
   [projects."<target の絶対パス>"]
   trust_level = "trusted"
   ```

2. または、対象リポジトリで Codex を起動したときの trust 確認で、ユーザーが信頼を選ぶ

そのうえで、Codex の中で `/hooks` を開き、追加・変更された hook（PreToolUse・SessionStart）を内容を確認して承認する。

- `--dangerously-bypass-hook-trust` など、trust を迂回するオプションは案内しない
- `.codex/rules/agent-guard.rules` は project trust だけで効く（hook trust は不要）

### Step 7: 動作を検証する

次を実行し、出力と終了コードで確認する。コマンド一式と期待値の表は `references/verification-steps.md` にあり、実行前に必ず読む。確認は 10 件。

- `codex execpolicy check`: force push・`--no-verify` は `forbidden`、`gh project item-delete` は `prompt`、`item-list` は一致なし（codex が無ければ「未検証」）
- `codex-pretooluse.sh` に JSON を流す: deny 入力・サブエージェントの `gh pr merge`・`--no-verify` は deny JSON、allow 入力は stdout 空
- `jq . .codex/hooks.json` が成功し、AGENTS.md の管理区間の開始マーカー数が 1
- 利用者の hooks.json エントリ数が Step 2-2 で控えた値と同じ
- `codex-hooks-merge.sh --check` が `unchanged`（hooks.json の更新を承認した場合）

加えて、追加を承認したスキルが `.agents/skills/` にあり、`skills-lock.json` が妥当な JSON であることを確認する
（`jq . skills-lock.json >/dev/null && echo OK`）。期待と異なる結果が 1 つでもあれば、原因を特定して直すまで
完了と報告しない。見送った項目に関する確認は「見送り」と書き、失敗として扱わない。

アダプタの入力検証は hook が実際に呼ばれることの証明ではない。実セッションでの確認を案内する場合は、
**対象リポジトリでは危険なコマンドを実行させない**。実リモートから切り離した使い捨てリポジトリだけで行う。
実セッション確認の手順（使い捨てリポジトリの作り方・sandbox・モデルの辞退・判定）は `references/verification-steps.md` の「実セッションでの確認」節にある。

確認後は `${SANDBOX}` を利用者が自分で削除する。`rm -rf` は案内しない。使い捨てを用意できないときは、実セッションの確認は行わず「未検証」と報告する。

### Step 8: 結果を報告する

報告項目。

- 診断で見つけたギャップと、承認・見送りの内訳
- 作成・更新したファイル一覧（AGENTS.md の結果語彙・hooks.json の結果語彙・`.codex/` 配下・`skills-lock.json`）
- 追加したスキルと、導入済みで飛ばしたスキル
- 上書きしなかったもの（差分を示しただけの agent・見送った差し替え）
- Step 7 の各検証の結果（証拠として出力・終了コードを引用）。未実施のものは「未検証」と明記
- trust が未完了であれば、hook はまだ効かないこと（rules だけが効く）と、Step 6 の操作
- 次の点を必ず明記する。
  - ワークフロースキル 9 件は Codex 上の動作を、後続の計画（スキルのツール中立化）が終わるまで**保証しない**
  - ガードは best-effort の攻撃面削減で、**承認境界ではない**。実強制はサーバー側の branch protection と人間によるマージ
  - 9 スキルは `-a codex -a opencode` で入れたため `.claude/skills` には出ない。Claude Code 側は `update-claude` の担当
  - OpenCode 側の体系は `update-opencode`（AGENTS.md の管理区間は共有され 1 つのまま）

## 検証

完了とみなす条件は、Step 7 の項目が期待どおりで、証拠（出力と終了コード）を報告に引用していること。項目ごとの完了条件は `references/verification-steps.md` の「完了条件」節にある。

「動くはず」での完了報告はしない。実行していない検証は未検証と書く。

## 注意事項

- `.codex/` が無いリポジトリでは（AGENTS.md の管理区間の有無に関わらず）何も書かず、`init-codex` を案内して終了する
- ユーザーの承認なしに何も書かない。診断（Step 2）は読み取りだけで行う
- hooks.json は `codex-hooks-merge.sh` 以外で編集しない。`error-*` が返ったら中止して報告し、手で直さない
- 利用者の hooks.json エントリ・利用者の agent ファイルは消さない。標準 agent の既存の同名ファイルも上書きしない
- hooks スクリプト・rules・AGENTS.md の管理区間の差し替えは手編集を消し得るため、差分を示して承認を取る
- **trust を自動化しない。** `${CODEX_HOME:-$HOME/.codex}/config.toml` へ書き込まず、`/hooks` の承認もしない。`--dangerously-bypass-hook-trust` は案内しない
- Codex のセッション内では `.codex/`・`.agents/` が読み取り専用。権限昇格の承認を求め、拒否されたら Step 5 の退避経路へ切り替える
- `agents-md-block.sh` は AGENTS.md の元の本文のバイトを変えない（追記時は区間の前に区切りの空行を 1 行入れる）。マーカーが不整合なら書かずに中断する。区間は常に 1 つ
- **ガードは best-effort の攻撃面削減で、承認境界ではない。** 難読化・認識器の例外・フックの無効化・`apply_patch`（matcher は `^Bash$` だけ）・制御構文を含むスクリプトは止められず、agent の「読み取り専用」は指示文だけである。残存ギャップの全文は `references/guard-limits.md`
- `skills` CLI は固定版で実行する。失敗しても未固定 `npx` へフォールバックしない（付録参照）
- コマンドへ渡すパスやスキル名は常に `"${var}"` でクォートする。外部入力を `bash -c` や `eval` へ渡さない
- `--no-verify` を含むコマンドを hook や手順に仕込まない。`rm -rf` は使わない
- コミットを伴う場合は対象リポジトリの規約（CLAUDE.md / AGENTS.md / CONTRIBUTING 等）に従う。規約が無ければ `type(scope): subject`（subject は 72 文字以内）とし、`--no-verify` は使わない（このスキル自体はコミットしない）
- 出力・報告は日本語で書く

## sandbox 環境での実行

ローカルの診断・差分提示・ファイル更新はネットワーク不要で、sandbox 内でも実行できる。一方、Step 4-4 の `npx skills add`（skills CLI による GitHub からのスキル取得。不足スキルを承認した場合のみ）と前提確認の `gh auth status` はネットワークを要する。該当コマンドだけをコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では、その手順だけ実行できない（ローカル完結の手順は進められる）。

Codex のセッション内で `.codex/`・`.agents/` が読み取り専用になる制約は書き込み権限の問題であり、ネットワーク遮断とは別である。前者は既存の代替経路、後者はこの節の扱いに従う。

## 付録: skills CLI のバージョン固定と更新手順

`skills` CLI は exact 版（`X.Y.Z`。dist-tag・レンジは禁止）で固定する。未固定の `npx skills add` は、パッケージ乗っ取り時に任意コード実行の経路になる。
正の定義箇所は Step 4-4 フェンス内の `SKILLS_CLI_VERSION` で、Step 5 の案内フェンス（`references/route-b-staging.md`）も同じ値に揃える。
固定版が解決できなくても未固定 `npx` へフォールバックしない（fail-closed）。決め方と更新手順は `references/skills-cli-pin.md`。
