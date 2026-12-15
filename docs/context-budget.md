# context 予算の根拠と雛形

`.claude/rules/context-budget.md`（常時ロードされる要点）の詳細。守る手段は規約と PR レビューで、CI チェックは足さない（オーナー判断）。

## なぜ予算が要るか

スキルを起動すると SKILL.md が、セッションを始めると CLAUDE.md・`paths:` の無い rules・MEMORY.md が全文 context へ入る。読まれる量は書いた量に比例し、手順に不要な経緯・実測記録・判定表は毎回の token になる。実測（2026-12）では次の肥大があった。

| 対象 | 実測 | 予算 |
|------|------|------|
| `implement-issue-tree` の SKILL.md | 約 227 KB | 上限 30 KB・目標 20 KB |
| CLAUDE.md | 約 36 KB（Repository Structure だけで約 25 KB） | 20 KB 以下 |
| `paths:` 無しの rules 合計 | 約 62 KB | 合計 30 KB 以下・1 本 5 KB 以下 |
| MEMORY.md | 約 24 KB | 合計 12 KB 以下・1 行 150 字以内 |

既存の超過は一括では直さない。そのファイルを触る PR で、`paths:` を付ける・節を `docs/` や references へ移す・要約にする、のいずれかで予算へ寄せる。

## 書き方

### 何をどこへ書くか

| 内容 | 置き場所 |
|------|----------|
| 目的・使いどころ・手順の骨格・止める条件・承認境界 | SKILL.md |
| 手順の詳細・判定表・コード例・長い契約 | `references/<主題>.md` |
| 経緯・Issue/PR 番号つきの「なぜそうなったか」 | コミット・PR 本文（必要なら `docs/`） |
| 実測記録・測定日つきの表 | `docs/` か references（SKILL.md・CLAUDE.md には書かない） |
| ディレクトリ構成の詳細 | `docs/repo-structure-details.md`（CLAUDE.md のツリーは要約） |

### SKILL.md の構成（概要＋参照索引）

SKILL.md は読む順に迷わせない薄い入口にする。詳細を読むかどうかは、索引の 1 行を見て決められるようにする。

1. 概要: 目的・使いどころ・入出力。
2. 手順の骨格: Step ごとに 1〜数行。止める条件（中止・エスカレーション）と承認境界（ユーザー承認が要る操作）は骨格に残す。詳細が要る Step では索引の項目を指す。
3. 索引: 末尾か該当 Step に、場面と読む references を 1 行ずつ並べる。

骨格の例:

```markdown
# <skill-name>

<目的と使いどころを 2〜3 行>

## 手順
1. Step 1 <要点>（承認前に実装しない）
2. Step 2 <要点>。判定が割れたら止めて報告する（詳細は索引の「判定表」）

## 参照索引

| 場面 | 読むファイル |
|------|-------------|
| 引数の意味・既定値を確認するとき | `references/args.md` |
| 失敗した run から復旧するとき | `references/recovery.md` |
```

- 索引は SKILL.md の索引節か `references/README.md` のどちらかに置く。ファイル名は主題が分かる名前にする（`args.md`・`recovery.md` など）。
- references は主題ごとに 1 ファイル 30 KB 以内。`DETAIL.md`・`skill-details.md` のような単一の巨大ファイルへ集約しない。全文を読まれると削減の意味が無くなる（`implement-issue-tree` の `skill-details.md` は 221 KB だった）。
- どうしても 30 KB を超える reference は、冒頭に「全文を読まない・見出しを grep して該当節だけ offset/limit で読む」と書く。

## 作業時の習慣

- 巨大ファイルは全文 Read せず、`grep -n '^#' <file>` で見出しを出し、`offset`/`limit` で必要な節だけ読む。
- 同じファイルを繰り返し読まない。必要な箇所は 1 回で読み切り、要点を計画に写す。
- 調査は subagent に委譲し、要約だけ受け取る。subagent の報告は要点のみで、ログ全文を貼らない。
- 大きい出力（`gh`・`git log`・テストログ）は要約するか `| head` で絞る。
- 移設先を作るときは節ごとにファイルを分ける（巨大な移設先は元のファイルと同じ問題を再生産する）。
