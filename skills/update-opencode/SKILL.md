---
name: update-opencode
description: >
  既存の OpenCode 体系を診断し差分を承認後に追補。「opencode 体系アップデート」「.opencode 充実させて」「opencode.jsonc 更新して」で使用。
  対象は opencode.jsonc の deny 規則・plugin ガード・.opencode/agents・AGENTS.md 管理区間・スキル 12 件。
  新規は init-opencode、Codex は update-codex、Claude Code は update-claude。利用者の規則・agent は消さない。
model: opus
user-invocable: true
argument-hint: "<対象リポジトリのパス（省略時はカレントディレクトリ）>"
---

# update-opencode

既存の OpenCode 体系を診断し、理想形との差分を一覧で提示して、ユーザーが承認した項目だけを追補する。
診断の対象は次の 5 つ。

- `AGENTS.md` の管理区間（日本語出力・Conventional Commits・`--no-verify` 禁止・計画承認後の実装）
- 設定ファイル（`permissions` / `policies` の deny 規則。補助の宣言層）
- ガード（`.opencode/hooks/agent-guard.sh` と `.opencode/plugins/agent-guard/index.js`。主判定）
- `.opencode/agents/*.md`（標準サブエージェント。researcher / implementer / reviewer）
- ワークフロースキル 12 件（`.agents/skills/` と `skills-lock.json`）

利用者が足した規則・agent・設定は消さない。OpenCode の設定も `.opencode/agents`・`.opencode/plugins`・`.opencode/hooks` も無いリポジトリでは `init-opencode` を使う。
Codex は `update-codex`、Claude Code は `update-claude` の担当で、既存の `.claude/` があってもエラーにしない（併用できる）。

このスキルは実行するエージェントを問わない（Codex・OpenCode・Claude Code のどれからでも実行できる）。
特定のエージェント機構には依存せず、シェルコマンドとファイル操作だけで進める。
Codex のセッション内では書き込みが sandbox に拒否され得るため、その場合は Step 5-5 の経路で進める。

## 使い方

```
update-opencode [対象リポジトリのパス]
```

パスを省略した場合はカレントディレクトリを対象とする。以降の `<target>` は対象リポジトリのルート、
`<skill-dir>` はこの SKILL.md があるディレクトリ（`assets/` はその直下）を指す。
`assets/` はこのスキルのものだけを参照し、他のスキルのディレクトリは参照しない。

## 前提条件

- `git` が使え、対象が git リポジトリであること
- `bash`・`jq`・`node` が使えること（plugin が `bash` を spawn してガードを実行する。ガードが `jq` を、設定のマージが `node` を使う。`jq` が無いとガードが fail-closed で全 shell コマンドを拒否するため、導入を先に案内する）
- `gh` が使え、認証済みであること（`gh auth status`。ワークフロースキルが使う）
- `npx` が使えること（スキル補完に使う。`skills` CLI は固定版 `SKILLS_CLI_VERSION` で実行する。値と更新手順は付録を参照）
- `opencode` が使えること（検証で `opencode debug config` / `opencode debug agents` を使う。無い場合も追補は進められるが、その検証は「未検証」と報告する）

## フロー

### Step 1: 前提を確認する

```bash
for c in git bash jq node gh npx opencode; do
  command -v "$c" >/dev/null 2>&1 && echo "ok: $c" || echo "missing: $c"
done
gh auth status
git -C "<target>" rev-parse --show-toplevel
```

`git`・`bash`・`jq`・`node`・`gh`・`npx` のどれかが無い、または `gh` が未認証なら、導入または `gh auth login` を案内して中断する。
`opencode` だけが無い場合は続行し、報告に「debug config / debug agents の検証は未実施」と書く。
以降の `<target>` には `git rev-parse --show-toplevel` が返したルートを使う。

### Step 2: 既存の体系を調査する

```bash
cd "<target>"
for f in opencode.jsonc opencode.json .opencode/opencode.jsonc; do
  [ -e "$f" ] && echo "設定あり: $f" || echo "設定なし: $f"
done
ls -a .opencode 2>/dev/null || echo ".opencode なし"
ls .opencode/agents 2>/dev/null || echo ".opencode/agents なし"
ls -l AGENTS.md 2>/dev/null || echo "AGENTS.md なし"
ls .agents/skills 2>/dev/null || echo ".agents/skills なし"
head -20 skills-lock.json 2>/dev/null || true
```

**OpenCode の設定（`opencode.jsonc`・`opencode.json`・`.opencode/opencode.jsonc`）も、`.opencode/agents`・`.opencode/plugins`・
`.opencode/hooks` も、どれも無い**場合は、`init-opencode` を案内して終了する（このスキルは何も書かない。init-opencode の中断条件と対称）。

設定ファイルが複数ある場合は、実際に効くものを対象にし、その旨を利用者に提示する。

| 状況 | 対象にする設定 |
|------|---------------|
| `.opencode/opencode.jsonc` がある | これ。`opencode.jsonc` を**全上書き**するため、直下の設定は効かない |
| 直下の `opencode.jsonc` だけがある | これ |
| 直下の `opencode.json` だけがある | これ |
| 直下に `opencode.jsonc` と `opencode.json` が両方ある | どちらが効くか断定せず、利用者に確認する（下記のとおり読み込まれているソースと件数は確かめられるが、優先関係は断定しない） |
| 設定が 1 つも無く `.opencode/` だけがある | 直下の `opencode.jsonc` を新規作成する |

以降、対象の設定ファイルのパスを `<config>` と書く。

`opencode debug config --standalone` の出力は設定ソースごとの配列で、全文は表示・保存しない。件数だけ確かめる jq と読み方は `references/diagnose.md` の「debug config の読み方」。
配列でない出力や jq の失敗は「検証不能」であり、0 件とは読まない。

### Step 3: 診断する（読み取りのみ）

次のコマンドはどれも何も書かない。

診断コマンド (a)〜(e)（AGENTS.md の管理区間・設定・ガードと plugin・agents・12 スキルの導入状況を、assets との `--check` と `cmp` で調べる）は、`references/diagnose.md` の「Step 3 の診断コマンド」を読んで実行する。結果語彙の表は同ファイルの「Step 3 の結果語彙」。要点は次のとおり。

- (a) `created` / `appended` / `replaced` は追補が必要、`unchanged` は最新。(b) `created` / `merged`（0）は不足の追補（(b') は scope を worktree にした同じ診断）（`merged` は各配列の末尾へ足す）、`unchanged`（0）は追加なし。`--check` は書かない
- (a) の `error-*` はファイルが変わっておらず、原因を報告してこの項目を対象外にする。(b) の `needs-manual`（3）は自動では書かない（Step 5-2）。(b) の `error-*`（1）/ `error-usage`（2）は中止して報告する

### Step 4: ギャップ一覧を提示して承認を得る

診断結果を次の表で**ユーザーに提示し、承認を得てから**次の Step へ進む。**承認なしでは何も書かない。**
項目ごとに承認を取り、承認された項目だけを実行する。

| 区分 | 現状 | 追補の内容 | 備考 |
|------|------|-----------|------|
| AGENTS.md | (a) の語彙 | 管理区間の作成・追記・差し替え | 区間の外は変えない |
| 設定 | (b) の語彙・対象 `<config>` | 不足する deny 規則を末尾へ追加（`--scope rules`） | 下記の追加位置を明示する |
| worktree 置き場 | (b') の語彙・グローバル設定の有無・`_/` の無視 | `worktree.directory: "_/worktrees"` を追加（`--scope worktree`） | 好みの項目なので設定と別に承認を取る。既存の値は変えない。グローバル設定より優先される |
| ガード | 不在 / 差分 / 一致 | 不在なら追加。差分があれば差分を提示して差し替えの可否を問う | 利用者が変更している可能性がある |
| plugin | 不在 / 差分 / 一致 | 同上 | 同上 |
| agents | 不在のものだけ | 不在の agent を追加 | 既存の同名ファイルは上書きしない。差分は提示のみ。利用者の agent は触らない |
| スキル | 未導入のもの | 未導入のものだけ導入 | 導入済みは入れ直さない |

ギャップ一覧には次を必ず明記する。

- **設定の追加位置**: 追加する deny 規則は `permissions` / `policies` の**各配列の末尾**に置く。
  OpenCode は**最後に一致した規則が勝つ**ため、末尾に置いた deny は、利用者が先に書いた allow より**優先される**。
  利用者の規則の件数と順序は変えない。自分の規則が既にあっても、その後ろに利用者の規則があれば末尾へ再追加する（語彙は `merged`）。
  この優先関係を承認前に利用者へ伝え、了承を得る
- 設定の追加は `opencode-config-merge.mjs` だけで行い、手で編集しない
- **edit の deny が加わる**: 配る deny 規則には、ガード本体・plugin・設定ファイルへの `edit` の deny が含まれる。追加後は main のエージェントも、write・edit・patch のツールでこれらを書き換えられなくなる（このスキルのシェルコマンドは対象外）。承認前に利用者へ伝える（対象パスは `references/guard-gaps.md` の「承認前に伝える edit の deny の対象」）
- ガードは best-effort の攻撃面削減で、承認境界ではない（注意事項参照）
- 12 スキルは `.claude/skills` には出ない（Claude Code 側は `update-claude` の担当）
- OpenCode の組み込みスキル ID（`opencode`・`report`・`browser`）と同名のスキルは警告なしで上書きされる。12 スキルは該当しない

差分の提示には `diff -u "<assets の該当ファイル>" "<target の該当ファイル>"` を使う。出力に秘密が含まれていないかを確認してから見せる。

### Step 5: 追補する

承認された項目だけを、次の順で実行する。Codex のセッション内で実行している場合は、書き込みを伴う各コマンドを
権限昇格つきで要求し、拒否されたら Step 5-5 の経路へ切り替える。OpenCode・Claude Code・端末から実行している場合は直接書く。
実行前に、設定に既存の規則がある場合は件数と順序の基準値を控える（Step 6 で使う）。

更新前の件数とハッシュを控える手順（`proj_info`・`rules_of` を定義して件数とハッシュだけを出すコマンド）は、書き込みの前に `references/verification.md` の「Step 5 の更新前の控え」を読んで実行する。

設定ファイルがまだ無い（Step 3 (b) が `created`）場合は該当要素が無いため、この取得は行わず、更新前を「件数 0・空」として Step 6 の 7) を省く。

`opencode debug config` の出力にはグローバル設定（`~/.config/opencode` など）由来の秘密が含まれ得る。
**全文を表示・保存しない。** 上のように `jq` で件数とハッシュだけを抜き出す。
`opencode` が無い場合や `debug config` の取得に失敗した場合は、設定ファイルが `jq` で読める形式（コメントなしの JSON）のときだけファイルから同じ射影で控える。
それも失敗したら「更新前: 未取得」と出して更新は続け、Step 6 の 7) は「検証不能（更新前を取得できなかった）」とする。一致とは扱わない。

#### 5-1. AGENTS.md の管理区間

```bash
bash "<skill-dir>/assets/scripts/agents-md-block.sh" \
  --target "<target>/AGENTS.md" --block "<skill-dir>/assets/agents-md-block.md"
echo "exit=$?"
```

結果語彙と終了コードの表は `references/apply-results.md` の「5-1」。`created` / `appended` / `replaced` / `unchanged`（0）は成功。`error-usage`（1）は引数の誤りでコマンドを見直す。
`error-block-unreadable` / `error-block-empty` / `error-symlink` / `error-target` / `error-io`（2）は原因を報告して中断する。`error-markers` / `error-fence` / `error-block-marker`（4）はファイルが変わっておらず、手で直すよう案内して中断する。`error-changed`（2）は読み込み後に AGENTS.md が他で書き換えられたため上書きせずに止めた状態（ファイルは変わっていない）で、別の作業が終わってから 1 回だけ再実行し、続けて出るなら原因を報告して中断する。

32768 バイトを超えると stderr に警告が出る。出たら報告に載せる。

#### 5-2. 設定（opencode-config-merge.mjs）

```bash
node "<skill-dir>/assets/scripts/opencode-config-merge.mjs" \
  --target "<config>" --template "<skill-dir>/assets/opencode/opencode.jsonc" \
  --scope "<rules|worktree|all>"
echo "exit=$?"
```

`--scope` は Step 4 で承認された項目だけを渡す（両方なら `all`、片方なら `rules` か `worktree`）。結果語彙と終了コードの表は `references/apply-results.md` の「5-2」。`created` / `merged` / `unchanged`（0）は成功。`error-usage`（2）はコマンドを見直す。`error-changed`（1）は 5-1 と同じく 1 回だけ再実行し、続けて出るなら中断する。その他の `error-*`（1）は中止して原因を報告し、手で書き直して続行しない。
`needs-manual`（3）は何も書かれていない。貼り方は `references/apply-results.md` の「5-2」（コメントや末尾カンマを書き戻すと消えるため止める）。

#### 5-3. ガード・plugin・agents

配置コマンド（`place` 関数でガード・plugin を追加または差し替え、標準 agent を不在のものだけ追加する）は、`references/apply-place.md` の「5-3 の配置コマンド」を読んで実行する。`approved_add`・`approved_replace`・`approved_agents` は Step 4 で承認された項目の名前だけをエージェントが埋める（承認なしなら空のまま・全件を並べない）。

- plugin は `import.meta.url` から `../../hooks/agent-guard.sh` を解決するため、相対配置を崩さない
- 差し替えは `diff -u` を見せて承認された名前だけを `approved_replace` に入れる。承認がなければ配列は空のままで、ガード・plugin のどちらにも触れない（`chmod +x` もガードを配置したときだけ走る）
- `approved_add`・`approved_replace`・`approved_agents` と 5-4 の `approved_skills` は、Step 4 で承認された項目の名前だけをエージェントが埋める。配列に無いものは、不在・未導入でも追加しない。既知の名前（ガード・plugin の `guard` / `plugin`、標準 3 agent、標準 12 スキル）に無い名前は警告して処理しない
- 既存の同名 agent は上書きしない。差分は提示するだけで、取り込むかは利用者が決める。利用者が作った別名の agent には触れない
- `ask` は使わない（`--auto` 下で自動承認されるため、deny だけを使う）
- 秘密情報（トークン・パスワード）をどのファイルにも書かない

#### 5-4. ワークフロースキルの補完

承認されたスキルのうち未導入のものだけを導入する（承認リストと未導入項目の共通部分）。承認されていないスキル・導入済みのスキルは触れない。

```bash
cd "<target>"
# skills CLI (vercel-labs/skills) は固定版でのみ実行する（未固定 npx はレジストリ
# 乗っ取り時の任意コード実行経路になる）。
SKILLS_CLI_VERSION="1.12.2"   # 正の定義箇所。更新手順は付録を参照

# Step 4 で承認された未導入スキル名だけを入れる（承認結果からエージェントが埋める。
# 例: create-commit だけ承認したなら (create-commit)。全件を並べない・承認なしなら空にする）
approved_skills=(create-commit)
known_skills=" create-commit create-pr create-issue implement-issue implement-issue-tree implement-review implement-review-pr update-docs comment-code manage-worktrees dev-principles decide-before-ask "

skill_args=()
for s in "${approved_skills[@]}"; do
  case "${known_skills}" in
    *" ${s} "*) ;;
    *) echo "警告: 標準 12 スキルに無い名前のため処理しない: ${s}" >&2; continue ;;
  esac
  if [ -e ".agents/skills/${s}" ]; then
    echo "導入済みのためスキップ: ${s}"
  else
    skill_args+=(-s "${s}")
  fi
done

if [ "${#skill_args[@]}" -eq 0 ]; then
  echo "承認されたスキルは追加不要（承認なし、またはすべて導入済み）"
elif node -e 'process.exit(JSON.parse(require("fs").readFileSync("skills-lock.json","utf8")).version===1?0:1)' 2>/dev/null; then
  echo "エラー: skills-lock.json が version 1。add は lock 全体を書き換えるため停止する。先に同期 PR か skills@${SKILLS_CLI_VERSION} update で version 2 へ移行する（update は手元の改変を上書きし得るので差分を確認する）。" >&2
  exit 1
else
  npx --yes "skills@${SKILLS_CLI_VERSION}" add Fandhe-AI/agent-cli-skills "${skill_args[@]}" -a codex -a opencode -y || {
    echo "エラー: skills@${SKILLS_CLI_VERSION} の実行が失敗した（該当版の不存在・レジストリ障害等、原因は問わない）。未固定 npx へのフォールバックは行わない。原因を確認してから再実行する。" >&2
    exit 1
  }
fi
```

- `-a codex -a opencode` は `.agents/skills/<name>` の実体だけを作り、既存の `.claude/skills/` には触れない
- `skills-lock.json` が更新され、各エントリに `skillPath` があることを確認する

#### 5-5. Codex のセッション内で実行している場合の書き込み経路

Codex の既定 sandbox は `.git`・`.agents`（`npx skills add` の書き込み先）・`.codex` を読み取り専用にする。`.opencode/` や
`opencode.jsonc` も、sandbox の設定によっては書き込みを拒否され得る。Codex のセッション内で実行している場合、
5-1〜5-4 の書き込みコマンド（`mkdir -p`・`cp`・`agents-md-block.sh`・`npx ... add`）は権限の昇格つきで要求し、
ユーザーの承認を得て実行する。拒否された・要求できなかった場合は、実行できなかったコマンドをそのままユーザーに提示し、
権限のある端末で実行してもらう。ユーザーが実行を終えたと伝えるまで Step 6 へ進まず、実行後に Step 6 の検証を行う。
OpenCode・Claude Code・端末から実行している場合は、この節を飛ばして直接書く。

### Step 6: 動作を検証する

次を実行し、出力と終了コードで確認する。`debug config` は全文を表示・保存しない。

検証コマンド（1〜7）と期待値の表は、実行前に `references/verification.md` の「Step 6 の検証コマンドと期待値」を読んで実行する。要点は次のとおり。

- 1) 設定の残存（`permissions_deny_shell`・`policies_deny` が 1 以上、`permissions_deny_edit` が 7 以上）、2) 承認した agent が見える、3)〜5) ガードの deny / allow / サブエージェントのマージ deny、6) 管理区間が 1 つ、7) 更新前の利用者の規則が先頭に保たれている（`7) 一致`）
- `7) 不一致` / `7) 検証不能`（更新前を取得できなかった場合を含む）は完了としない。不一致は `<config>` を直接読んで原因を特定するまで完了と報告しない
- `検証不能` は「同一」ではなく未検証で、出力の形・`<config>` のパスを直して再実行する。`debug config` は全文を表示・保存しない

加えて、追加を承認したスキルが `.agents/skills/` にあり、`skills-lock.json` が妥当な JSON であること（`jq . skills-lock.json >/dev/null && echo OK`）を確認する。
標準 3 agent・12 スキルの全件存在は要求しない。承認されなかった項目は検証の対象外として「見送り」と書き、失敗として扱わない（未承認の項目を入れて埋めない）。`opencode` が無く 1) 2) 7) を実行できなかった場合は「未検証」と書く。`検証不能` と出た項目も未検証として扱い、合格と書かない。

3)〜5) は plugin を介さずガードを直接検査するもので、plugin が実セッションで呼ばれることの証明ではない。実セッションでの確認を案内する場合は、**対象リポジトリでは危険なコマンドを実行させない**。実リモートから切り離した使い捨てリポジトリだけで行い（手順は `references/verification.md` の「実セッションでの確認」）、使い捨てを用意できないときは「未検証」と報告する。`rm -rf` は案内しない。

### Step 7: 結果を報告する

- ギャップ一覧と、承認・見送り・対象外の別
- 追加・更新したファイル（AGENTS.md の結果語彙・設定の結果語彙・`.opencode/` 配下・`skills-lock.json`）
- 差し替えなかった差分（agent・ガード・plugin）と、その差分の要約
- Step 6 の各検証の結果（出力・終了コードを引用）。未実施のものは「未検証」と明記
- 次の点を明記する。
  - 追加した deny 規則は各配列の末尾にあり、最後に一致した規則が勝つため、利用者の allow より優先される
  - ガード本体・plugin・設定ファイルへの `edit` は deny される（main のエージェントにも効く）。変えたいときは人間が端末・エディタで行う
  - ワークフロースキル 12 件は OpenCode 上の動作を後続の計画（スキルのツール中立化）が終わるまで**保証しない**
  - ガードは best-effort の攻撃面削減で、**承認境界ではない**。実強制はサーバー側の branch protection と人間によるマージ
  - Codex にも同じ体系を入れるなら `init-codex` / `update-codex`（AGENTS.md の管理区間は共有され 1 つのまま）

## 検証

完了とみなす条件は、承認された項目について Step 6 の確認が期待どおりで、証拠を報告に引用していること。

- `opencode debug config --standalone` の出力のうち `<config>` に対応する要素の jq 抜粋で deny 規則が残り、更新前の利用者の規則が先頭に保たれている（`検証不能` は不合格）
- `opencode debug agents --standalone` が終了コード 0 で、承認した agent が見える（見送った agent は「見送り」と報告し失敗にしない）
- ガードが force push で deny、通常コミットで allow、サブエージェントのマージで deny を返す
- AGENTS.md の管理区間の開始マーカー数が 1
- `opencode-config-merge.mjs --check` が `unchanged`（`needs-manual` 経由で手で追加した場合も含む）
- 追加を承認したスキルが `.agents/skills/` にあり、`skills-lock.json` が妥当（見送ったスキルは「見送り」と報告し失敗にしない）

「動くはず」での完了報告はしない。実行していない検証は未検証と書く。

## 注意事項

- ユーザーの承認なしに何も書かない。承認された項目だけを実行する
- 設定は必ず `opencode-config-merge.mjs` で更新する。手で編集しない。`needs-manual` では利用者が手で追加し、`--check` で `unchanged` を確認する。`error-*` は中止して報告する
- ガード・plugin の差し替えは差分を提示して承認を取る。既存の同名 agent は上書きしない。利用者の agent は触らない
- Step 2・Step 4 と重なる要点（`init-opencode` への案内・追加する deny の位置・`.opencode/opencode.jsonc` の優先）は各 Step に従う。注意事項の原文は `references/guard-gaps.md` の「Step 2・Step 4 と重なる注意事項」
- 設定の更新・未知キーの扱い・`agents-md-block.sh` の区間の性質・読み取り専用 agent の shell 不可の詳細は `references/guard-gaps.md` の「書き込み経路と設定更新の注意」
- ガード・plugin・設定ファイルは `edit` の deny の対象で、write・edit のツールでは書けない。OpenCode のセッション内でこのスキルを実行するエージェントは、記載のシェルコマンド（`cp`・`node opencode-config-merge.mjs`）だけで書く。拒否されたら、そのコマンドを利用者に提示して端末で実行してもらう（deny を外す設定変更はしない）
- **`opencode debug config` の全文を表示・保存しない。** グローバル設定由来の秘密が含まれ得る。`jq` で件数・ハッシュ・プロジェクト由来のキーだけを抜き出す（`ask` は `--auto` で自動承認されるため使わない）
- 読み取り専用の agent の配布版は、秘密情報系のファイル（`.env` 系・鍵・認証情報など）の `read` も権限で deny する。この deny が入るのは新しく追加する agent だけで、導入済みの agent は上書きしないため入らない。照合は大文字小文字を区別するため、読み取りの deny は秘密情報の完全な遮断ではなく事故を減らす層である。対象の一覧・実測・限界は `references/guard-gaps.md` の「読み取り専用 agent の read deny の範囲と限界」
- **ガードの残存ギャップ**: メインセッションの `$'...'` による難読化・シェルでの設定の書き換え・文字列照合で見抜けない形（base64 復元・変数間接呼び出し・ブレース / glob 展開）は通る。ガードは best-effort であり、承認境界ではない。個別の例外・検出の範囲・拾えないもの・plugin の同期待ち時間の上限（1 つの shell 実行で合計 10 秒）は `references/guard-gaps.md` の「ガードの残存ギャップ」「plugin の同期待ち時間の上限」
- ガードは `jq` が無い・入力を読めない・plugin から呼べないときに deny へ倒れる（fail-closed）
- `skills` CLI は固定版で実行する。失敗しても未固定 `npx` へフォールバックしない（付録参照）
- コマンドへ渡すパスやスキル名は常に `"${var}"` でクォートする。外部入力を `bash -c` や `eval` へ渡さない
- `--no-verify` を含むコマンドを plugin や手順に仕込まない
- コミットを伴う場合は対象リポジトリの規約（CLAUDE.md / AGENTS.md / CONTRIBUTING 等）に従う。規約が無ければ `type(scope): subject`（subject は 72 文字以内）とし、`--no-verify` は使わない（このスキル自体はコミットしない）
- 出力・報告は日本語で書く

## sandbox 環境での実行

ローカルの診断・差分提示・ファイル更新はネットワーク不要で、sandbox 内でも実行できる。一方、Step 5-4 の `npx skills add`（skills CLI による GitHub からのスキル取得。不足スキルを承認した場合のみ）と前提確認の `gh auth status` はネットワークを要する。該当コマンドだけをコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では、その手順だけ実行できない（ローカル完結の手順は進められる）。

書き込み制限（既存の代替経路の対象）はネットワーク遮断とは別の問題であり、それぞれの記述に従う。

## 付録: skills CLI のバージョン固定と更新手順

固定版の決め方・更新手順・Why は `references/skills-cli-pin.md`。要点は、exact 版のみ（`X.Y.Z`。dist-tag・`^` / `~` レンジは禁止）で、正の定義箇所は Step 5-4 フェンス内の `SKILLS_CLI_VERSION` の 1 箇所だけ、更新後は `node --test dev/update-opencode/tests/*.test.mjs` で検証すること。

**fail-closed**: 固定版が解決できない場合（該当版の不存在・レジストリ障害等どの原因でも）は `npx` が非ゼロ終了し停止する。未固定 `npx skills add` へのフォールバック再試行は行わない。

## 参照索引

`references/` は `<skill-dir>`（この SKILL.md があるディレクトリ）の直下にあり、`<target>` の `references/` ではない。各ファイルは全文を読まず、見出しを grep して該当節だけ offset/limit で読む。

| 場面 | 読むファイル |
|------|-------------|
| Step 2 の `debug config` の読み方、Step 3 の診断コマンドと結果語彙 | `references/diagnose.md` |
| Step 3 の `_/` の無視の診断 | `references/ignore-underscore.md` |
| Step 5-1・5-2 の結果語彙と終了コードの表 | `references/apply-results.md` |
| Step 5-3 のガード・plugin・agents の配置コマンド | `references/apply-place.md` |
| Step 5 の更新前の控え、Step 6 の検証コマンド・期待値、実セッションでの確認 | `references/verification.md` |
| edit の deny の対象、read deny の範囲、ガードの残存ギャップ、書き込み経路の注意 | `references/guard-gaps.md` |
| skills CLI の固定版の決め方と更新手順 | `references/skills-cli-pin.md` |
