# worktree の置き場（`.claude/worktrees/`）を前提にしている箇所の棚卸し

ルート #1295 の Phase 1 で、worktree の置き場を `<main>/.claude/worktrees/` から `<main>/_/worktrees/` へ移す。移す前に、旧パスを前提にしているコード・テスト・docs を洗い出し、「直す／両対応／残す」に分けた。後続の #1306（Codex ランナーの作成先）、#1299 / #1302 / #1305（manage-worktrees）、#1297（WorktreeCreate / WorktreeRemove フックの実測）、Phase 3 の #1321〜#1323 が、この一覧を作業範囲の根拠にする。

## 基準と検索の方法

- 基準コミット: `6822fd695baace8b20bb6ee1e6e4a2ae96baad0d`（origin/main）。行番号はこの時点の値。兄弟イシューが並行して変えるので、使う前に下のコマンドで再取得する。
- 検索は追跡ファイルだけを走査する `git grep` で行う（リポジトリ全体）。

```sh
git grep -n -e 'claude/worktrees'
git grep -n -e "'.claude', 'worktrees'" -e '".claude", "worktrees"'
git grep -n -e 'maxResidualWorktree' -e 'info/exclude' -e 'ISOLATION_WORKTREE_PREFIX' -e 'selectNestedLinkedWorktreePaths'
```

- `.claude/worktrees/` 配下の複製（隔離 worktree そのもの。未追跡で `.git/info/exclude` により無視される）は、`git grep` が追跡ファイルしか見ないため自然に対象外になる。作業ディレクトリ自体が複製の下にあるので、`grep -r` や `rg` で親を辿らない。
- join 形（`'.claude', 'worktrees'`）は多数ヒットする。字面の `claude/worktrees` だけでは拾えない箇所（`worktree.mjs:223,304` など）があるので、2 本目のコマンドも必ず併用する。

## 区分の判定基準

| 区分 | 基準 |
|------|------|
| 直す | worktree を作る箇所（作成先の決定・親ディレクトリの mkdir）と、それを固定するテスト・説明 |
| 両対応 | 既存の worktree を受け入れる・検証する・除外する箇所。移行前のランが残した `.claude/worktrees/` 直下の worktree も掃除・復旧の対象として扱い続けるため、新旧どちらの親も許す形にする。パスの字面に依存した除外もここに入る |
| 残す | 置き場に依存しない実装。Claude Code 本体の既定を説明する外部文書の複製。任意の例示パス |
| #1297 待ち | Claude Code の Workflow（`isolation: 'worktree'`）が作る worktree の位置に依存する箇所。スクリプトはこのパスを自分では作らないので、移せるかは #1297 の実測で決まる |
| 生成物 | `skills/implement-issue-tree/scripts/implement-issue-tree.js` は `dev/implement-issue-tree/scripts/build-workflow.mjs` が生成する。手で直さず、src を直してからビルドし直す |

テストは、固定しているコードと同じ区分にする。

## 直す（作成先。担当 #1306）

| ファイル | 行 | 理由 |
|----------|-----|------|
| `skills/implement-issue-tree/runner/lib/worktree.mjs` | 5,223,304 | 契約コメント・`worktreeNames` の path・親の mkdir |
| `skills/implement-issue-tree/runner/README.md` | 78 | 作成先の説明 |
| `skills/implement-issue-tree/references/runners.md` | 96 | 作成先の説明 |
| `dev/implement-issue-tree/tests/runner-worktree.test.mjs` | 57,58,70,197,303,392,538,729,754 | 作成先の固定 |
| `dev/implement-issue-tree/tests/runner-agent-host.test.mjs` | 192,199,200,211,214,227,235,243,713,855,857,864 | 作成先を前提にしたスタブ・期待値 |
| `dev/implement-issue-tree/tests/runner-run.test.mjs` | 508,511 | 同上 |
| `dev/implement-issue-tree/tests/runner-e2e-stub.test.mjs` | 88,127,170 | 同上 |
| `dev/implement-issue-tree/tests/runner-units.test.mjs` | 355 | 同上 |

`runner/lib/agent-host.mjs` にはパスの字面が無く、`mainRoot` を親として `createWorktree` へ渡すだけなので、`worktree.mjs` の変更に追従する。

## 両対応（受け入れ・検証・除外。旧残骸の掃除と復旧のため）

| ファイル | 行 | 理由 | 担当 |
|----------|-----|------|------|
| `skills/implement-issue-tree/runner/lib/cleanup-host.mjs` | 25,114,123,124,125,131 | 掃除対象を `.claude/worktrees` 直下に限定し、親が symlink でないことを検査している。`_/worktrees` にも同じ検査を掛ける | #1306 |
| `skills/implement-issue-tree/runner/lib/recover-git.mjs` | 11,63,69,74,75,76 | 復旧の書き込み先を同じ直下に限定している。同上 | #1306 |
| `skills/implement-issue-tree/runner/adapters/codex.mjs` | 189,200,201 | 受け入れ側の判定 | #1306 |
| `skills/implement-issue-tree/runner/README.md` | 85,120,123 | recover-prep と掃除の説明 | #1306 |
| `skills/implement-issue-tree/references/recovery/residual-and-stranded.md` | 9,36,37 | 手順の `du` / `ls` を両方の親を見る形にする | #1306 |
| `dev/implement-issue-tree/scripts/implement-issue-tree.src.js` | 5025,5027,5034 | `ISOLATION_WORKTREE_PREFIX` と `diffMainWorktreeUntracked` が字面で未追跡を除外する。このリポジトリは `.gitignore` に `_/` があり `_/worktrees/` は報告されないが、下流では保証されないので `_/worktrees/` も除外する。Claude ランナーが実際にどこへ作るかは #1297 待ち | #1297 / #1306 |
| `dev/implement-issue-tree/tests/runner-cleanup-host.test.mjs` | 55,59,212,222,225,234,235,237,261,270,290,311,329,344,379,396,400,409,432,452,501,589 | cleanup-host の固定 | #1306 |
| `dev/implement-issue-tree/tests/runner-recover-git.test.mjs` | 28,32,45,60,83,94,97,100,108,109 | recover-git の固定 | #1306 |
| `dev/implement-issue-tree/tests/runner-codex-adapter.test.mjs` | 305,638,698,701,919 | codex の受け入れ判定の固定 | #1306 |
| `dev/implement-issue-tree/tests/runner-agent-host.test.mjs` | 753,757,765,766,768,780,785,789,793,796,797,800,807,814,820,824,936 | 掃除・復旧経路の固定（192〜864 の作成先系の行とは別） | #1306 |
| `dev/implement-issue-tree/tests/recover-prep-host.test.mjs` | 143 | recover-prep の固定 | #1306 |
| `dev/implement-issue-tree/tests/temp-file-placement.test.mjs` | 246,249,251,256,258,260 | 未追跡除外の固定 | #1297 / #1306 |

## #1297 待ち（Workflow が作る隔離 worktree の位置）

| ファイル | 行 | 理由 |
|----------|-----|------|
| `dev/implement-issue-tree/scripts/implement-issue-tree.src.js` | 4113,4837 | コメントが「isolation worktree は `<main>/.claude/worktrees/<runId>-N` に作られる」と説明している。ロジック（`selectNestedLinkedWorktreePaths`）は置き場に依存しないので残し、説明だけを #1297 の実測後に直す |

## 生成物

| ファイル | 行 | 理由 |
|----------|-----|------|
| `skills/implement-issue-tree/scripts/implement-issue-tree.js` | 5027 | src の 5027 から生成される。src を直してビルドし直す |

## 残す（置き場に依存しない。根拠つき）

| 対象 | ファイル:行 | 根拠 |
|------|-------------|------|
| `selectNestedLinkedWorktreePaths` と、その例示パス | `dev/implement-issue-tree/tests/main-worktree-nested-exclusion.test.mjs` 5,68,69,74,106,127,128,130 | 判定は `<main>/` 接頭辞だけを見る。`_/worktrees/` もメイン配下なので、二重計上の除外はそのまま効く。例示パス・コメントは書き換えなくても正しさに影響しない |
| `maxResidualWorktrees` / `maxResidualWorktreeBytes` | `skills/implement-issue-tree/SKILL.md` 70,71,124、`references/args-reference/worktree-limits.md`、`references/recovery/worktree-delete.md` 25,30,32 | 観測は `scanOrphanWorktrees`（`git worktree list --porcelain`）で置き場に依存しない |
| `worktree-remove.sh` / `scripts/lib/worktree-remove-lib.sh` | `dev/implement-issue-tree/tests/worktree-remove-unit.test.mjs` 86,93、`dev/implement-issue-tree/tests/lib/worktree-remove-suite.mjs` 489,1222 | `.claude/worktrees` の字面は無い。保護はメイン worktree の判定（`WR_MAIN`）と入力検証（`wr_valid_path`）で行う。lock 理由の照合は Claude Code 由来の名前の形を見るだけで位置ではない。テストの 86,93 は任意の例示パス、489,1222 は任意のネスト位置 |
| `runner/lib/agent-host.mjs` | 全体 | 字面が無い |
| `.git/info/exclude` | - | `**/.claude/worktrees/` はこの clone のローカル設定で、追跡されたコードはどこも書いていない |
| 上流文書の複製 | `.agents/skills/anthropic-claude-code/references/sessions/worktrees.md` 9,28,38、同 `settings/cli-reference.md` 143、同 `getting-started/glossary.md` 66、`.agents/skills/anthropic-claude-code-extend/references/tools/tools-reference.md` 91、同 `subagents/agent-view.md` 82 | Claude Code 本体の既定の説明。同期で更新される複製なので手で直さない |
| `skills/sync-skills-lock/**` の `worktrees` | - | `.git/worktrees/`（git の管理領域）のこと |

## 暗黙の依存（字面の検索では見つからない）

`/repo/_/worktrees/wf_x-1` のように `_` を含む絶対パスが、パス検証を通るかを確かめた。

| 検証 | 場所 | 結果 |
|------|------|------|
| `sanitizeWorktreePath` | src 1503（`/^\/[a-zA-Z0-9][a-zA-Z0-9\-_./ ]*$/`） | 先頭の `/` の直後だけ英数字を要求し、以降は `_` を許す。通る |
| `wr_valid_path` | `scripts/lib/worktree-remove-lib.sh` | `/[A-Za-z0-9]*` と `*[!A-Za-z0-9._/\ -]*`。`_` は許可文字なので通る |
| `path_allowed` | `scripts/measure-residual-bytes.sh` | `/[!A-Za-z0-9]*` を拒み、`[!A-Za-z0-9/_.${sp}-]` 以外を許す。`_` は許可文字なので通る |

注意点は 2 つ。メイン worktree 自体が `/_` で始まるパスにある場合は、先頭の英数字要求で拒まれる（今回の対象外）。`cleanup-host.mjs` と `recover-git.mjs` は、親ディレクトリそのものが symlink でないことを `.claude/worktrees` について検査しているので、両対応では同じ検査を `_/worktrees` にも掛ける。

## 下流への申し送り

- このリポジトリは追跡された `.gitignore` の `_/` で `_/worktrees/` を無視する。下流では保証されない（init-claude / init-codex の雛形は `_/` の ignore を保証しない）。ignore の保証は Phase 3（#1321〜#1323）で扱う。
- 実際の移行（作成先の変更・両対応の実装）は #1306 ほかの担当で、本書は範囲を示すだけで何も変えない。

## 決着（Phase 3・2026-12 時点）

上の本文と表は基準コミット時点の記録で、書き換えない。未決着だった項目の結果は次のとおり。

- **直す・両対応**: #1306（PR #1333）で済んだ。作成先は `_/worktrees/`。旧置き場は、掃除と復旧の対象として `WORKTREE_PARENTS` などで受け入れ続ける。確認は冒頭の 2 本の `git grep` で行い、「直す」の残りが 0 件であることを見る。
- **#1297 待ち**: #1326・#1346 の実測（`docs/worktree-hook-probe.md`）で決着した。Claude Code の Workflow の隔離 worktree は既定の `.claude/worktrees/` のままで、フックは雛形に入れない。src.js のコメントは「Claude Code では `.claude/worktrees/`、Codex ランナーでは `_/worktrees/`」という事実の説明なので、「残す」に移す。
- **下流への申し送り（`_/` の ignore）**: 次のスキルで扱った。
  - init-claude / update-claude（#1347）: `_/` の無視の診断と承認後の追記。テストは `gitignore-underscore`。
  - init-opencode（#1332）: `worktree.directory` と check-ignore による提案。
  - init-codex / update-codex（#1349）: AGENTS.md の管理区間で `_/` の無視を提案する指示。診断手順そのものは未対応（#1349 で対象外にした）。
