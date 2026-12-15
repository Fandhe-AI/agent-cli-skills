---
description: context（トークン）を増やさない予算規約。SKILL.md・references・CLAUDE.md・rules・MEMORY.md のサイズ上限、書き方、作業習慣。
---

# context 予算規約

スキル起動・新規セッションのたびに SKILL.md・CLAUDE.md・paths 無しの rules・MEMORY.md が全文 context へ入る。増やさない。根拠・雛形・実測は `../../docs/context-budget.md`。

| 対象 | 予算 |
|------|------|
| SKILL.md | 上限 30 KB・目標 20 KB・500 行以下。超える正当な理由（テストが逐語照合する区間等）は PR に書く |
| references 1 ファイル | 目安 30 KB。超えるなら節ごとにファイル分割。分割できなければ冒頭に「全文を読まない・見出しを grep して該当節だけ offset/limit で読む」 |
| CLAUDE.md | 20 KB 以下 |
| paths 無しの rules | 1 本 5 KB 以下・合計 30 KB 以下。特定パスの作業でしか要らない rule には `paths:` を付ける |
| MEMORY.md | 1 行 150 字以内・合計 12 KB 以下。詳細は個別ファイル |

## 書き方

- SKILL.md は「概要＋参照索引」だけ。目的・使いどころ・手順の骨格・止める条件・承認境界と、「どの場面でどの `references/<主題>.md` を読むか」の 1 行索引を置く。
- 詳細は `references/<主題>.md` に主題ごと（30 KB 以内）へ分ける。`skill-details.md` のような単一の巨大ファイルへ集約しない（全文を読まれて削減にならない）。
- 経緯・Issue/PR 番号つきの理由・実測記録・長い判定表・コード例は SKILL.md・CLAUDE.md に書かず references/docs へ置く（経緯はコミット・PR 本文）。
- 1 行 1,500 字超の段落を作らない。CLAUDE.md のツリーは 1 行 1〜2 行の要約。

## 作業習慣（main と全 agent）

- 巨大ファイルは全文 Read せず `grep -n '^#'` と offset/limit で必要な節だけ読む。同じファイルを繰り返し読まない。
- 調査は subagent に委譲し、報告は要点のみ（ログ全文を貼らない）。大きい出力は一時ディレクトリのファイルに受け（書けない環境では分割して表示し）、終了コード・件数・失敗と警告の箇所を必ず確認する。ファイルは全文 Read せず `grep -n` と offset/limit で読み、使い終えたら消す。絞るのは呼び出し元への報告だけ。

## 守り方

新しい CI チェックは追加しない（オーナー判断）。規約と PR レビューで守る。既存の超過は、そのファイルを触る PR で予算内へ寄せる。
