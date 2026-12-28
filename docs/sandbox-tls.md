# sandbox 環境での GitHub 操作

sandbox 環境（App Sandbox、企業 proxy、自己署名証明書環境など）では、中間 TLS 証明書の検証に通らない場合があります。ネットワーク越しの GitHub 操作には `GIT_SSL_NO_VERIFY=1` の併用を検討してください（ホスト側で allow 済みが前提）。

## コマンド分類と要否

| 対象 | `GIT_SSL_NO_VERIFY=1` の要否 | コマンド例 |
|------|-----------------------------|-----------|
| リモート取得 | 要 | `gh repo clone`, `git clone`, `git fetch`, `git pull`, `git ls-remote` |
| リモート書き込み | 要 | `git push` |
| GitHub API 操作 | 要 | `gh auth`, `gh api`, `gh pr ...`, `gh issue ...`, `gh project ...`, `gh label ...` |
| ローカル操作 | 不要 | `git log`, `git diff`, `git status`, `git add`, `git commit`, `git switch`, ファイル I/O |

## 使用例

```bash
# sandbox で clone する場合
GIT_SSL_NO_VERIFY=1 gh repo clone Fandhe-AI/agent-cli-skills /tmp/work

# push する場合
GIT_SSL_NO_VERIFY=1 git push -u origin feat/my-change

# API 経由で PR を作る場合
GIT_SSL_NO_VERIFY=1 gh pr create --draft --base main
```

## 注意事項

- `GIT_SSL_NO_VERIFY=1` は **TLS 検証を無効にするだけ** で、認証自体は別途必要です（`gh auth login` 済み OAuth トークン / SSH 鍵 / PAT）
- 信頼できないネットワーク下では使用しないでください（中間者攻撃のリスク）
- 本オプションを恒常的に有効にせず、sandbox 環境下でのワークアラウンドとしてのみ使用してください
- `.claude/settings.local.json` の許可リストに `GIT_SSL_NO_VERIFY=1 gh ...` 等を明示的に allow しておくと、Claude Code からの呼び出しが通ります

## スキルごとの判定値

**判定値を宣言する場所は本ファイルの「全スキル判定一覧」節だけです。** 各スキルの SKILL.md は判定値の
文字列を書かず、その判定に対応する操作特性（ネットワーク越しの操作を行うか・ワークスペース外へ書き込むか）
だけを平文で記述します。判定値の一覧・総数はこの表を正とし、他ファイルへ数を転記しません。判定は次の
2 点のみで行い、それ以外を根拠にしません。

- (a) ネットワーク到達性を要するか（`git fetch` / `git push` / `gh ...` 等を呼ぶか）
- (b) ワークスペース外への書き込みを行うか（既定フローだけでなく、ユーザー指定の任意引数
  ― `--output <絶対パス>` や `../` を含む相対パス等 ― で到達可能な経路も含む）

**「ファイルシステムへの書き込みが必要」自体を sandbox 不可の根拠にしないこと。** ワークスペース内への
書き込み（`_/reports/` 等、リポジトリ配下に限定される書き込み）は sandbox の可否を左右する要素ではなく、
判定に使えるのは上記 (a)(b) の 2 点のみです。ただし (b) は「既定フローでワークスペース外に書くか」だけを
問うものではなく、「ユーザーが指定可能な引数を通じてワークスペース外に到達し得るか」まで含みます。到達
経路が存在するスキルは、たとえ既定フローがワークスペース内で完結していても `不要` を名乗れません。

| 判定値 | 定義 |
|--------|------|
| `不要` | ネットワーク越しの操作を行わず、かつユーザー指定の引数を含めてワークスペース外への書き込み経路が存在しない |
| `不要（既定フローはワークスペース内完結、任意の出力先指定でワークスペース外へ書き込み得る）` | ネットワーク越しの操作は行わないが、`--output` 等の任意引数に絶対パスや `../` を含む相対パスを指定した場合、ワークスペース外への書き込み経路が存在する |
| `一部要` | 主要フローはネットワーク不要。一部の任意ステップのみネットワークを要する |
| `一部要（ネットワークは使わず、任意ステップがワークスペース外へ書き込む）` | ネットワーク越しの操作は行わない。主要フローはワークスペース外へ書き込まず、一部の任意ステップが既定でワークスペース外へ書き込む |
| `要（本スキルは read-only）` | ネットワーク越しの操作を主要フローに含み、ローカルの集計・整形処理を含む場合でも、GitHub 側・ワークスペース外のいずれにも書き込みを一切行わない |
| `要（既定フローは read-only、任意ステップで書き込みあり）` | 既定フロー（省略可能なオプション実行を除く）はすべて読み取りだが、明示的に選択した任意ステップでは書き込みを行うコマンドが存在する |
| `要（本スキルは主に API 経由）` | ネットワーク越しの GitHub API 呼び出し（書き込みを含む）を主に使う |
| `要` | `git push` 等、リモートへの書き込みを含む |

SKILL.md 側に「sandbox 環境での実行」節を置くかどうかは任意です。置く場合は上表の判定値の文字列ではなく、
`.claude/rules/skill-authoring.md`「sandbox 節の定型文」の雛形文（操作特性を平文で述べる文）を使います。
節を持たないスキルの判定も下記「全スキル判定一覧」で宣言されるため、節の有無は判定の欠落を意味しません。

**この分担の理由**: 判定値は本リポジトリの著作規約であり、`docs/` は vendoring の対象外で導入先には
配布されません。一方 SKILL.md は導入先へ配布されるため、そこには読み手がそのまま行動に移せる操作特性の
記述を置き、分類ラベル自体は正典側に一元化します。両方に判定値を持たせると、判定の変更時に配布済み
SKILL.md との二重管理になり乖離します。

## 全スキル判定一覧

| スキル | 判定 | 根拠 |
|--------|------|------|
| `implement-review` | 一部要 | 読み取り専用レビュー本体（`git diff` ベース）はローカル完結。out-of-scope の Issue 起票・コメント投稿（`gh`）のみ任意でネットワークを要する |
| `implement-issue` | 一部要 | 計画作成・実装・テスト実行・コミット作成（Step 7 まで）はローカル完結。`gh issue view` はユーザーからの Issue 本文直接受け取りで代替可能なため任意ステップとなる。実装対象外（out-of-scope）追跡（`gh issue list` / `gh issue comment` / `create-issue-tree` / `create-issue` 経由の起票）を選択した場合も同様にネットワークを要する任意ステップ（本スキルのフローに `git push` は含まれない） |
| `project-view-status` | 要（本スキルは read-only） | Step 1〜3 の `gh project view` / `item-list` / `field-list` はいずれも読み取りで書き込み系サブコマンドを含まない。Step 4〜5（集計・レポート生成）はローカル処理でネットワークを要しないが、本スキル全体を通じて書き込みは一切行わない |
| `implement-review-pr` | 要（既定フローは read-only、任意ステップで書き込みあり） | 既定は `gh pr view` / `gh pr checks` の読み取り。任意ステップとして `gh pr review --approve/--request-changes/--comment` による書き込みも可能で、`project-view-status` のような純粋な read-only スキルとは区別する |
| `create-issue` | 要（本スキルは主に API 経由） | `gh issue create` / `gh api .../sub_issues` |
| `create-pr` | 要 | `git push` + `gh pr create` |
| `contribute-skill` | 要 | fork・push・PR 作成 |
| `sync-skills-lock` | 要 | 上流リポジトリの取得・反映 |
| `setup-repo-guards` | 要 | ruleset の PUT・workflow の配布 |
| `implement-issue-tree` | 要 | `git fetch` / `git push` / PR 作成・マージ、CI 完了待ちの `gh event listen`（認証アカウントに購読を作る。届かなければポーリング） |
| `project-init` | 要（本スキルは主に API 経由） | Project v2 作成・フィールド設定 |
| `project-add-items` | 要（本スキルは主に API 経由） | `gh project item-create` / `item-edit` |
| `project-create-issues` | 要（本スキルは主に API 経由） | ドラフト → Issue 変換 |
| `project-update-items` | 要（本スキルは主に API 経由） | `gh project item-edit` |
| `project-sync-issues` | 要（本スキルは主に API 経由） | 同期 workflow 生成・一括補正 |
| `project-archive-done` | 要（本スキルは主に API 経由） | `gh project item-archive` |
| `comment-code` | 一部要 | 補強モードと整理モードの候補抽出・書き直しはローカル完結。整理 Step 5 のビルド・テスト（対象リポのコマンド）が依存取得でネットワークを使い得るため、その実行のみコマンド単位で sandbox 無効にする。スクリプトの一時ファイルは `TMPDIR` に作り終了時に消す |
| `create-commit` | 不要 | `git status` / `git diff` / `git commit` 等ローカル操作のみで完結（`git push` を含まない） |
| `create-plan` | 不要 | コードベース調査と `_/local-plans/` へのファイル作成のみで完結 |
| `create-verification-skill` | 一部要 | 聞き取り・生成・保守の照合はローカル完結。通しの実行と保守の実地の確認で、対象リポのコマンド（依存の取得・起動・操作）がネットワークや localhost のポートを使い得るため、その実行のみコマンド単位で sandbox 無効にする。証拠の置き場は `mktemp -d` |
| `dev-principles` | 不要 | references を読むだけで、ネットワークも書き込みも使わない |
| `manage-worktrees` | 一部要 | create・list・remove は `git worktree add` / `list` / `remove` と `_/` 配下への書き込みでローカル完結。audit だけがネットワークを使い、既定でブランチのある行ごとに `gh pr list`（読み取り）を呼び（gh が無い・origin が github.com でないときは呼ばない）、`--fetch` を付けると `git fetch` も 1 回行う。`--no-gh` を付けて `--fetch` を付けなければ通信しない（Codex の既定 sandbox では `.git` に書けず create・remove が失敗する。SKILL.md には書き込み先と権限が足りないときの扱いを書く。linked worktree 起動時は main worktree の `_/` と共有 `.git` へ書くため範囲外書き込みになり得る） |
| `update-docs` | 不要 | 差分検出と CLAUDE.md か AGENTS.md（ある方）の更新はローカルの `git log` / ファイル I/O のみで完結 |
| `create-issue-tree` | 要（本スキルは主に API 経由） | `gh issue create` / `gh label create` / `gh api .../sub_issues` で Issue ツリーを新規作成 |
| `update-issue-tree` | 要（本スキルは主に API 経由） | `gh issue create` / `gh issue edit` / `gh api .../sub_issues`（`scripts/reassign-sub-issue.sh`・`scripts/apply-owner-relabel.sh` 経由含む）でツリーを更新 |
| `init-claude` | 要 | `.claude/` 体系の生成自体（Step 1〜3 の大半）はローカル完結だが、Step 3 の Skills 導入は `npx skills add Fandhe-AI/agent-cli-skills` の実行が主要フローに含まれ省略不可（任意ステップではない）。加えて Step 4「implement-issue-tree の動作前提を確認する」で `gh auth status` / `gh api .../sub_issues`（読み取りのみ）も要する |
| `update-claude` | 要 | 既存 `.claude/` の調査・差分診断はローカル完結だが、Step 4-3「不足スキルを補完する」で不足スキルがある場合 `npx skills add Fandhe-AI/agent-cli-skills` の実行が主要フローに含まれ省略不可（任意ステップではない）。加えて Step 2-6「implement-issue-tree 前提診断」で `gh auth status` / `gh api .../sub_issues`（読み取りのみ）も要する |
| `init-codex` | 要 | 体系の生成自体はローカル完結だが、Step 4-4「ワークフロースキルを導入する」の固定版 skills CLI による `add Fandhe-AI/agent-cli-skills`（`npx --yes "skills@<固定版>"`）の実行が主要フローに含まれ省略不可（任意ステップではない）。加えて前提確認で `gh auth status`（読み取りのみ）も要する |
| `update-codex` | 要 | 既存体系の診断・差分提示はローカル完結だが、Step 4-4「未導入のワークフロースキルを追加する」で不足スキルがある場合、固定版 skills CLI による `add Fandhe-AI/agent-cli-skills` の実行が主要フローに含まれ省略不可（任意ステップではない）。加えて前提確認で `gh auth status`（読み取りのみ）も要する |
| `init-opencode` | 要 | 体系の生成自体はローカル完結だが、Step 4-4「ワークフロースキルを導入する」の固定版 skills CLI による `add Fandhe-AI/agent-cli-skills`（`npx --yes "skills@<固定版>"`）の実行が主要フローに含まれ省略不可（任意ステップではない）。加えて前提確認で `gh auth status`（読み取りのみ）も要する |
| `update-opencode` | 要 | 既存体系の診断・差分提示はローカル完結だが、Step 5-4「ワークフロースキルの補完」で不足スキルがある場合、固定版 skills CLI による `add Fandhe-AI/agent-cli-skills` の実行が主要フローに含まれ省略不可（任意ステップではない）。加えて前提確認で `gh auth status`（読み取りのみ）も要する |
| `decide-before-ask` | 一部要（ネットワークは使わず、任意ステップがワークスペース外へ書き込む） | 参照と計測はローカルの判断記録とセッションログ（既定で `~/.claude/projects`）を読むだけ。任意ステップの候補の抽出・有効化・見送りは、置き場（既定で `~/_/decisions/`）の `records.jsonl`・`candidates.jsonl`・`state.json`・`.lock` へ書き込む。抽出は Codex のログ（`CODEX_HOME`、既定で `~/.codex`）と OpenCode の DB（既定で `~/.local/share/opencode/opencode.db`）も読む。DB の WAL に中身があるときは `-shm` の書き込みが要るため、書けない環境では `unreadable` になり得る。ネットワークは使わない |

**注記:** `create-html-report` / `setup-firebase-hosting` は [Fandhe-AI/agent-util-skills](https://github.com/Fandhe-AI/agent-util-skills) へ移設しました。該当スキルの要件は同リポジトリの `docs/skill-network-requirements.md` を参照してください。

## 実測記録

測定日: 2026-08-18。目的: 読み取り専用フロー（`implement-review` の中核である `git diff` ベースの
レビュー）がネットワーク遮断下でも完走し、かつワークスペース内（ワークツリー配下）に新規・更新
ファイルを発生させないことを実測で確認する（Issue #367 AC4）。

HTTPS プロキシの黒穴化だけでは不十分（本リポジトリの origin は SSH のため、SSH transport は
`HTTPS_PROXY` を無視して素通りし偽陽性になる）。HTTPS と SSH の両経路を同時に塞いだ。

```bash
DENY="HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9 NO_PROXY= GIT_SSH_COMMAND=/usr/bin/false"

# (1) 読み取り専用フローの中核が完走すること
env ${DENY} git diff origin/main...HEAD --stat
echo "diff exit=$?"

# (2) 同条件でネットワーク操作は確かに失敗すること（遮断が効いている証明）
env ${DENY} git fetch origin main
echo "fetch exit=$?"

# (3) gh もネットワーク遮断下で失敗すること（project-view-status 等の read-only 判定の根拠）
env ${DENY} gh api rate_limit
echo "gh exit=$?"
```

実測結果（本 worktree、ブランチ `fix/367-sandbox-readonly-skills` 上で実行）:

- `env ${DENY} git diff origin/main...HEAD --stat` → 完走（`diff exit=0`）
- `env ${DENY} git fetch origin main` → 失敗（非 0。SSH 到達不能で遮断が効いていることを確認）
- `env ${DENY} gh api rate_limit` → 失敗（非 0。プロキシ接続拒否）
- 上記 (1) の前後で `git status --porcelain` の差分なし、かつ `find . -path ./.git -prune -o -newer <mark> -print`
  が空（ワークスペース内（ワークツリー配下）に限り新規・更新ファイルなし。ワークスペース外は未観測）

限界の明示: 本測定は「ネットワーク遮断相当」の模擬であり、Claude Code sandbox 実装そのものの測定では
ない。プロキシ変数や SSH コマンドの扱いは環境依存のため、運用開始・再開のたびに再測が望ましい。加えて
上記の `git status` / `find .` はいずれもカレントワークツリー配下のみを観測するため、ワークスペース外
（ホームディレクトリ・システム領域等）への書き込みの有無はこの実測の対象外であり、「全域確認」を
主張するものではない。
