---
name: create-issue-tree
description: >
  Phase 分割された GitHub Issue ツリーを新規作成するスキル。「イシューツリー作って」「タスクを Phase 別に Issue 化」「Issue ツリーを起票して」で使用。
  要件・タスク一覧を受け取り、タスク分解（既定 2h 粒度・--granularity で変更可）→ Phase 分割 → ルート（トラッキング）issue → Phase 親 issue → 子 issue の階層を sub_issues API で紐付け。
  phase ラベル付与・ルート issue 本文の Phase 別表生成まで自動化。任意の phase 指定で部分起票にも対応。
  ツリーの棚卸し・更新は update-issue-tree、実装消化は implement-issue-tree を参照。
model: opus
user-invocable: true
argument-hint: "<要件テキストまたはファイルパス> [--phase <phase番号>] [--root <既存ルートissue番号>] [--milestone <milestone名>] [--granularity <時間>]"
---

# create-issue-tree

要件・タスク一覧から Phase 分割された GitHub Issue ツリーを新規作成する。
ルート（トラッキング issue）→ Phase 親 issue → issue → sub-issue の 4 階層を構築し、implement-issue-tree が post-order DFS で消化できる構造を維持する。

ルート issue 本文の運用ルール「実行順は sub-issues リスト順が正」は既定では post-order の**優先度**に留まり、並列実行時に後続 Phase が前 Phase を追い越す余地がある。Phase 完了を厳密に順序保証したい場合は implement-issue-tree 実行時に `phaseGate: true` を指定する（implement-issue-tree の SKILL.md 参照）。

## 使い方

引数としてタスク要件テキストまたはファイルパスを渡す。  
`--phase` オプションで特定 Phase のみ起票することもできる（大規模ツリーを段階的に起票する場合）。  
2 回目以降の部分起票では `--root` で既存ルート issue 番号を渡し、同じツリーに継ぎ足す
（指定しないと新しいルート issue が重複作成される）。  
`--milestone` オプションで起票する issue 全件に割り当てる GitHub Milestone を指定できる
（`--root` 指定時は省略可。既存ルートの milestone を自動継承する）。
`--granularity` オプションで 1 issue に収める実装時間の上限を指定できる。
`2h`・`4h`・`1h` のように正整数+時間単位（`h`）で指定する。優先順位は
**`--granularity` 明示 > `--root` 指定時の既存ルート issue 本文マーカー > 既定 `2h`** の順
（Step 1 で確定）。決定した値はルート issue 本文へ `<!-- granularity: Nh -->` として
永続化され、同じルートに対する `update-issue-tree` 実行時に継承される。

```
create-issue-tree "ユーザー認証機能を実装する"
create-issue-tree requirements.md
create-issue-tree requirements.md --phase 2 --root 123
create-issue-tree requirements.md --milestone "v2.0"
create-issue-tree requirements.md --granularity 4h
```

## 前提条件

- `gh` CLI がインストールされ、認証済みであること（`gh auth status` で確認）
- 対象リポジトリへの Issue 書き込み権限があること

## フロー

### Step 1: 要件を分析してタスクを分解する

入力テキストまたはファイルから要件を読み込み、以下の観点でタスクを分解する。

- **粒度基準: 1 issue は実装 `${GRANULARITY}`（既定 2h・`--granularity` で変更可）程度に収める。** 超えると判断した場合は sub-issue に再分解する
- **人手タスクの判定:** `owner:human` は、人の行為でしか受け入れ条件を満たせない issue だけに付ける。判定が曖昧なものは下の確認提示でユーザーに聞く。基準は次のとおり。

<!-- owner-criteria:start -->
`owner:human` を付けるもの:

- 人の操作が要る実機や物理機材での作業、エージェントが触れない環境での操作（本文が人の担当と明記しているものを含む。エージェントが操作できる機材での測定の自動実行は付けない側）
- 外部の人や組織（法務、取引先、利用者）とのやり取り（依頼の送付と返答の受け取りを含む）
- 取り消せない操作、公開範囲、法務、費用に関わる決定
- 秘密情報や支払い情報の入力、本人の認証
- 依頼者が受け入れ条件に明示した人の承認（元に戻せる判断でも）

`owner:human` を付けないもの:

- 手順書、記録票、比較材料の作成
- 調査、測定の自動実行、結果の整理、文書や spec への反映（人の作業の結果を使うなら、その issue を `## 前提` に書く。本文に人の段と書かれていても同じ）
- 公開範囲・法務・費用のいずれにも関係しない、元に戻せる技術判断（既定案と根拠を本文へ記録して進める。人の承認が明示されたものは、判断材料の作成と承認を別 issue に分ける）

判定に迷う場合は、受け入れ条件を「人の行為」と「それ以外」に分けられるかを先に確かめる。分けられるなら分割する（最後の判定だけが人の行為なら、その判定を別 issue に切り出す）。受け入れ条件から実施者を読み取れない場合は `owner:human` として扱う。
<!-- owner-criteria:end -->

- **協働タスク:** 人とエージェントの協働は `owner:joint` とする。判定が曖昧なものは下の確認提示でユーザーに聞く。ラベルは付けた issue 本人にだけ効き、子孫へは継承されない。人の行為とそれ以外に分けた作業は、同じ親の sub-issue にせず別の子 issue として起票し、issue ごとに上の基準で判定する。人手の作業の結果を使う issue は、spec の `depends_on` / `depends_on_children` / `depends_on_issues` に人手 issue を書く（スクリプトが `## 前提` を組み立てる）。sub-issue を持つ child の依存は sub-issue へ継承されないので、sub-issue 自身に `depends_on_children` で書く。owner ラベルは sub-issue ごとに上の基準で判定して付け、sub-issue を持つ issue には付けない（親の値を sub-issue へ複写しない。Step 5 のスクリプトは sub-issue を持つ子に owner を指定した spec を拒否する）。判定が異なる作業は同じ親の sub-issue にせず、Phase 親の直下に別の子 issue として並べ、spec の `depends_on` で依存を結ぶ。`implement-issue-tree` の `skipLabels` で自動実装の対象外にできる（Step 4 の案内と次のアクション参照）
- **人の決定の扱い:** 利用者が決めて記録する型の事項は、決定だけの issue を作らず、下の確認で起票前にまとめて聞く。確認に載せるのは、取り消せない決定、公開範囲・法務・費用に関わる決定（元に戻せる形でも聞く）、依頼者が受け入れ条件に明示した人の承認のうち、起票の時点で方針や選択肢として回答できるものである。人の承認が明示された判断は、元に戻せる技術判断であっても確認に載せる（下の技術判断の例外より優先する）。確認で聞くのは起票前に回答できる決定（方針・選択肢の選択）で、回答は、その決定を使う issue の本文の `## 決定事項` 節へ「- 事項: 決定内容（根拠）」の形で書く。`## 決定事項` に書くのは対象リポジトリの閲覧者に共有してよい要約だけにし、秘密情報、支払い情報、個人情報、非公開の契約や取引条件は転載しない。機密の根拠はアクセス制御された場所で扱い、issue には「根拠は非公開」とだけ書く。成果物や判断材料を見てから行う承認は、上の判定基準のとおり、判断材料の作成と承認を別 issue に分け、承認の issue を `owner:human` にし、判断材料の issue を承認の issue の spec の `depends_on` / `depends_on_issues` に書く（承認の対象と分け方は確認の一覧に示してよいが、承認そのものの回答は起票の条件にしない）。公開範囲・法務・費用のいずれにも関係せず、依頼者が人の承認を求めていない、元に戻せる技術判断は確認に載せず、エージェントが既定案と根拠を `## 決定事項` へ書いて進める。人に聞くと定めた決定（上に挙げたすべて）で回答を得られない場合（非対話実行を含む）は、推測で進めず、書き込まずに確認事項を報告して止める。止める対象は起票の時点で回答できる決定だけで、成果物や判断材料を見てから行う承認の回答は含めない

`--granularity` の値は代入前にエージェント側でも同じ正規表現（`^[1-9][0-9]*h$`）で検証し、
不一致なら**このフェンスを実行せず**ユーザーに再指定を求める（未信頼値を生成済みシェルへ
埋め込まない）。優先順位は使い方節のとおり、**`--granularity` > ルートのマーカー > 既定 2h** の順。

```bash
# --granularity で渡された時間を実際の値で代入する（実行時にエージェントが置き換える）
# 例: --granularity 4h が指定された場合 → GRANULARITY_ARG="4h" / 未指定の場合は空文字
GRANULARITY_ARG="<--granularity で渡された時間（未指定なら空文字）>"
# --root で渡された Issue 番号（未指定なら空文字）。Step 2.5 で ROOT_NUMBER として
# OPEN 検証込みで正式に確定する前に、粒度継承の参照のためここでも読む
ROOT_ARG="<--root で渡された Issue 番号（未指定なら空文字）>"

if [[ -n "${GRANULARITY_ARG}" ]]; then
  GRANULARITY="${GRANULARITY_ARG}"
  GRANULARITY_SOURCE="--granularity 引数"
elif [[ -n "${ROOT_ARG}" ]]; then
  # ルート本文の取得失敗とマーカー不在は分離する。取得失敗は「粒度を既定へ倒さず中止」する
  # （gh issue view 自体の失敗を || true で握り潰すと、権限エラー・issue 不在等を
  # 「マーカーなし」と誤読して既定 2h へサイレントに倒れてしまうため）
  ROOT_BODY=$(gh issue view "${ROOT_ARG}" --json body --jq '.body') \
    || { echo "エラー: ルート issue #${ROOT_ARG} の本文を取得できません。粒度を既定へ倒さず中止します。"; exit 1; }
  # 既存ルート本文の <!-- granularity: Nh --> マーカーから継承する。マーカーが無ければ既定 2h
  # （|| true は grep のマーカー不在にのみ掛かる。gh issue view 自体の失敗は上で既に処理済み）
  ROOT_GRANULARITY=$(printf '%s\n' "${ROOT_BODY}" \
    | grep -oE '<!-- granularity: [1-9][0-9]*h -->' | head -1 | grep -oE '[1-9][0-9]*h' || true)
  if [[ -n "${ROOT_GRANULARITY}" ]]; then
    GRANULARITY="${ROOT_GRANULARITY}"
    GRANULARITY_SOURCE="ルート issue #${ROOT_ARG} のマーカー"
  else
    GRANULARITY="2h"
    GRANULARITY_SOURCE="既定値"
  fi
else
  GRANULARITY="2h"
  GRANULARITY_SOURCE="既定値"
fi

# 許可する構文は正整数 + h のみ（例: 1h / 2h / 4h）。引用符・空白・コマンド置換・0h・単位なしは
# ここで拒否する（ROOT_GRANULARITY はマーカー抽出時点で同じ正規表現を通しているが、
# GRANULARITY_ARG はユーザー入力の生値のため、代入元によらずこの検証を必ず通す）
if ! printf '%s' "${GRANULARITY}" | grep -qE '(^[1-9][0-9]*h$)'; then
  echo "エラー: --granularity の値 '${GRANULARITY}' は不正です（許可: 正整数+h、例 2h）。中止します。"
  exit 1
fi

# 確定値と由来を必ず出力する（既定 2h と読み替えないことをここで可視化する）
echo "粒度基準: ${GRANULARITY}（由来: ${GRANULARITY_SOURCE}）"
```

以降の Step は Step 1 で出力された `GRANULARITY` の値を使う（既定 2h と読み替えない）。

- 各タスクの依存関係・実行順を把握する。人手タスクに依存する実装タスクは、spec の `depends_on` / `depends_on_children` / `depends_on_issues` に人手 issue を書き、本文の `## 前提` 節の行頭 `- #N` はスクリプトが足す（Step 4 参照）。依存される issue は担当ラベル（`owner:*` の有無）にかかわらず先に起票する。そのため依存される issue を spec の前の位置に置く（既存の issue なら `depends_on_issues` に番号を書く）。判断材料の作成と人の承認を分けた場合は、判断材料 → 承認（`owner:human`）→ 承認結果を使う作業の順に置く
- タスク数を集計し、Phase 分割の要否を判断する（目安: 10 件超で Phase 分割を検討）

`--phase` オプションが指定されている場合は、確認事項を作る前に対象 Phase を確定し、該当 Phase のタスクのみを対象とする。人に決めてもらう事項は、その Phase で起票する issue が使う決定だけを聞き、起票の条件にする（範囲外の Phase だけが使う決定が未回答でも止めない）。

分解結果と「人に決めてもらう事項」の一覧（各事項に選択肢と推奨案を付ける。無ければ「なし」）をユーザーに提示し、Phase 構成・issue 数・人に決めてもらう事項について確認する。明示的な返答を待つ。選択肢は番号付きで示す。人に決めてもらう事項は起票の時点で回答できる決定に限り、成果物や判断材料を見てから行う承認は、承認の対象と分け方だけを一覧に示し、その回答を起票の条件にしない。「Issue ツリーを作って」等、このスキルを起動する依頼そのものは、この確認の承認にならない。起動時の指示にこの確認を省くことの明示（例: 「確認なしで進めてよい」）が含まれている場合に限り、Phase 構成・issue 数の確認、曖昧な人手タスクの確認、暫定の `owner:human` 判定の確認を省いて続行してよい。承認が無く対話もできない環境では、書き込みをせず確認事項を報告して止める。起動時の指示に Phase 構成・issue 数を了承する旨（例: 「この構成で起票して」）があれば、Phase 構成・issue 数の確認と上記の曖昧な人手タスクの確認だけを承認済みとみなす（人に決めてもらう事項は含まない）。ただし、受け入れ条件から実施者を読み取れず `owner:human` にした判定は暫定であり、起動時の指示に確認を省くことの明示が無ければ、該当 issue とラベル案を起票前のこの確認に含める（了承の旨だけでは省かない。確認も省略の明示も無い非対話実行では、上記のとおり書き込まず報告して止める）。人に決めてもらう事項は、回答か推奨案を採る旨の指示がある場合だけ決定済みとする（了承の旨だけでは決定済みにならない）。確認を省くことの明示でも人に決めてもらう事項は省けず、事項ごとの回答か推奨案を採る旨の指示がそろうまで、書き込まずに止める（非対話実行では確認事項を報告して止める）。milestone の変更・指定や Phase 親の再利用などの以降の確認は、それぞれの箇所の定めに従う（了承は引き継がない）。

### Step 2: Phase 構成を設計する

タスク数・依存関係をもとに Phase を設計する。

- Phase は独立して開発可能な単位で分割する（例: Phase 1 基盤・Phase 2 機能・Phase 3 改善）
- 各 Phase に親 issue タイトル（Conventional Commits 形式推奨）を割り当てる
- 全体をまとめるルート（トラッキング）issue のタイトルを決定する
  - 例: `chore(global): 全 open issue の Phase 別トラッキング (YYYY-MM-DD)`

タスクが少数（Phase 分割不要）の場合はルート issue + 子 issue の 2 階層構成にする。

### Step 2.5: milestone を決定する

このツリーに割り当てる GitHub Milestone を決定する。ルート・Phase 親・子・sub-issue の
全件に同一 milestone を適用する（ツリー単位で 1 milestone）。

`--root` が指定されている場合は、ここで先に `ROOT_NUMBER` を設定し、milestone の
継承・書き込みを行う前に OPEN 状態を検証する（closed なルートの milestone を
書き換えてから中断する事故を防ぐ。Step 3 側では再代入・再検証しない）。

```bash
# --root で渡された Issue 番号を実際の値で代入する（実行時にエージェントが置き換える）
# 例: --root 123 が指定された場合 → ROOT_NUMBER="123" / --root 未指定の場合 → ROOT_NUMBER=""
ROOT_NUMBER="<--root で渡された Issue 番号（未指定なら空文字）>"

# --root 指定時のみ: OPEN でなければ milestone 操作より前に中止する
# （新規ツリー作成で ROOT_NUMBER が空の場合はこの検証をスキップする）
if [[ -n "${ROOT_NUMBER}" ]]; then
  ROOT_STATE=$(gh issue view "${ROOT_NUMBER}" --json state --jq '.state')
  if [[ "${ROOT_STATE}" != "OPEN" ]]; then
    echo "エラー: ルート issue #${ROOT_NUMBER} は OPEN ではありません (state: ${ROOT_STATE})。中止します。"
    exit 1
  fi
fi
```

**milestone 非運用リポジトリのガード**: `--milestone` が明示されていない場合、リポジトリに
milestone が 1 件も存在しなければ（closed 含む）milestone 非運用リポジトリとみなし、
以降の確認をすべてスキップして `MILESTONE` は空のまま Step 3 へ進む
（milestone を使わないリポジトリの起票フローに確認を増やさない）。

```bash
MILESTONE_COUNT=$(gh api "repos/{owner}/{repo}/milestones?state=all" --jq 'length')
# MILESTONE_COUNT が 0 かつ --milestone 未指定なら、このステップの残りをスキップする
```

優先順位は **`--milestone` > `--root` からの継承 > ユーザーへの確認** の順。

- `--milestone` が指定されている場合: その値をそのまま `MILESTONE` として使用する
  （`--root` も同時指定されている場合、ルート側の milestone より `--milestone` を優先する。
  ルート側と異なる値の場合は、ルートの milestone も合わせて更新してよいかユーザーに確認する
  （起動時の指示にルートの milestone の変更・継承の指定があるときだけ確認を省ける。それ以外は対話なら確認し、非対話なら更新せず報告して止める）。
  更新しないと回答された場合はツリー内で milestone が混在する点を伝えたうえで続行する）
- `--milestone` 未指定かつ `--root` 指定時: 既存ルートの milestone を自動継承する
  （milestone が取得できた場合のみユーザーへの確認は不要）

  ```bash
  MILESTONE=$(gh issue view "${ROOT_NUMBER}" --json milestone --jq '.milestone.title // empty')
  ```

  `MILESTONE` が空（既存ルートに milestone が未設定）の場合は自動継承とみなさず、
  「どちらも未指定の場合」と同じユーザー確認フローへ進む（リポジトリに milestone が
  存在するのにサイレントに milestone なしで進行しない。milestone が 1 件もない場合は
  冒頭の非運用ガードが先に働くため、この確認には到達しない）。

- どちらも未指定の場合、または `--root` 指定時に継承すべき milestone が空だった場合:
  milestone を割り当てるかユーザーに確認する（起動時の指示に milestone の指定または不要の明示があれば確認を省ける。無ければ対話なら聞き、非対話では書き込まずに報告して止める）。
  割り当てる場合はオープン中の milestone 一覧を提示して選ばせるか、新規 milestone 名の
  入力を受け付けて `MILESTONE` に設定する。割り当てないと回答されたら `MILESTONE` は
  空のまま Step 3 以降へ進む（issue は milestone なしで作成される）。

  ```bash
  gh api "repos/{owner}/{repo}/milestones" --jq '.[] | select(.state=="open") | .title'
  ```

  ユーザーが一覧にない新規 milestone 名を入力した場合、`gh issue create --milestone` は
  既存の milestone 名しか受け付けないため、使用前に milestone 自体を作成する。
  同名の closed milestone が既に存在すると作成が 422（already_exists）で失敗するため、
  その場合は reopen するか別名にするかをユーザーに確認する（選択なので、起動時の指示に指定が無ければ対話なら聞き、非対話では作成せず報告して止める）。

  ```bash
  gh api --method POST "repos/{owner}/{repo}/milestones" -f "title=${MILESTONE}"
  ```

  `--root` 指定時に継承すべき milestone が空でこのフローに合流した場合、決定した
  `MILESTONE` を既存ルート issue にも反映する（子だけ milestone が付き、ルートが
  未設定のまま残る不整合を防ぐ）。

  ```bash
  if [[ -n "${ROOT_NUMBER}" && -n "${MILESTONE}" ]]; then
    gh issue edit "${ROOT_NUMBER}" --milestone "${MILESTONE}"
  fi
  ```

### Step 3: ルート（トラッキング）issue を作成する

ルート issue はツリー全体の進捗を管理するトラッキング issue として作成する。**ルート issue 自体には phase ラベルは付与しない**（Phase 親以下の issue にのみ付与する）。

**`--root` 指定時は新規作成をスキップする。** `--phase` での 2 回目以降の部分起票で
ルート issue を重複作成しないため、Step 2.5 で設定・OPEN 検証済みの `ROOT_NUMBER` を
そのまま再利用する（ここで再代入・再検証しない）。

`--root` 未指定の場合のみ、以下でルート issue を新規作成する。
表のプレースホルダー行は `scripts/merge-root-body.sh`（Step 6 の `--root` 経路）が追記位置として読む。
文言を変えるときは同スクリプトの awk とテスト (n) を合わせて直す。

```bash
# MILESTONE が空でなければ --milestone を付与する（Step 2.5 で決定済み）
ROOT_ARGS=(--title "chore: 全 open issue の Phase 別トラッキング ($(date +%Y-%m-%d))")
if [[ -n "${MILESTONE}" ]]; then
  ROOT_ARGS+=(--milestone "${MILESTONE}")
fi

# gh issue create は issue URL を stdout に出力する（--json 非対応）。URL 末尾から番号を抽出する
ROOT_URL=$(gh issue create "${ROOT_ARGS[@]}" \
  --body "$(printf '<!-- granularity: %s -->\n' "${GRANULARITY}"; cat <<'EOF'
## 概要

全 open issue を Phase 別に 1 ツリーへ整理する。各 Phase 親 issue を sub-issues として紐付け。

## Phase 別実装計画

| Phase | 親 issue | 直下 | 総 open 件数 |
|-------|----------|------|-------------|
| (作成後に更新) | | | |

## 運用

- 新規 issue は起票時に Phase 親へ紐付ける
- 実行順は sub-issues リスト順が正
- closed 親の下に open issue を残置しない
- implement-issue-tree が post-order DFS で消化可能な構造を維持する
EOF
)")
ROOT_NUMBER=$(printf '%s' "${ROOT_URL}" | grep -oE '([0-9]+$)')
echo "ルート issue: ${ROOT_NUMBER}"
```

### Step 4: Phase 親・子 issue・sub-issue の spec を書く

Phase ごとに、起票する Phase 親・子 issue・sub-issue を JSON の spec にまとめる。起票と紐付けは Step 5 で
このスキルの `scripts/create-phase-issues.sh`（SKILL.md と同じディレクトリ）が spec を読んで行う。

**spec はファイル作成（ファイルを書く操作）で書き、シェルを通さない。** 題名・本文をシェルのフェンスへ
書き込まない（二重引用符では `$(...)` が評価され、引用符付き heredoc でも本文に終端と同じ行があれば
後ろがコマンドとして実行される）。spec と Step 5 の状態ファイルは、リポジトリにコミットしない場所
（OS の一時ディレクトリ等）に、英数字と `._/-` だけのパスで置く。パスはルート番号・Phase 番号と作成時刻を
含めて 1 回だけ決め、途中で止まったときの再実行でも同じパスを使う
（例: `/tmp/create-issue-tree-123-phase-1-20261124T1030.spec.json` と同名の `.state.jsonl`）。

```json
{
  "milestone": "v2.0",
  "phase": {
    "title": "feat(phase-1): Phase 1 基盤整備",
    "body": "## 概要\n\nこの Phase の実装タスクをまとめる親 issue。\n"
  },
  "children": [
    {
      "title": "chore: 本番環境の API キーを発行して登録する",
      "body": "## 概要\n\n管理画面で API キーを発行し、本番の secret に登録する。\n\n## 受け入れ条件\n\n- [ ] 本番の secret に登録されている\n",
      "owner": "owner:human"
    },
    {
      "title": "feat: 認証 API を実装する",
      "body": "## 概要\n\nログインとトークン検証の API を実装する。\n",
      "owner": "",
      "subs": [
        { "title": "feat: トークン検証を実装する", "body": "## 受け入れ条件\n\n- [ ] 期限切れを拒否する\n", "owner": "", "depends_on_children": [0] },
        { "title": "feat: ログイン API を実装する", "body": "## 受け入れ条件\n\n- [ ] 成功時にトークンを返す\n", "owner": "", "depends_on": [0], "depends_on_children": [0] }
      ]
    },
    {
      "title": "docs: 認証の使い方を書く",
      "body": "## 概要\n\n認証 API の使い方を README に書く。\n",
      "depends_on": [1],
      "depends_on_issues": [123]
    }
  ]
}
```

| キー | 内容 |
|------|------|
| `milestone` | Step 2.5 で決めた `MILESTONE`（割り当てないなら `""` か省略）。Phase 親・子・sub-issue の全件に付く |
| `phase` | Phase 親を新設するときの題名と本文。題名は `feat(phase-N):` で始める（再実行・棚卸しで Phase 親として見つけるため）。ルート直下に同じ Phase の open な親があれば再利用し、`phase` は使わない |
| `children` | Phase 親の直下に並べる子 issue（1 件以上・並べた順に起票し、sub-issues リストもこの順になる） |
| `title` / `body` | 題名（空・改行・256 文字超は不可）と本文（空・60000 文字超は不可） |
| `owner` | `""`（省略と同じ）/ `"owner:human"` / `"owner:joint"` のどれか |
| `depends_on` | 依存する先行要素の添字。child では先行する child、sub では同じ親の先行する sub（自分以降の添字は不可） |
| `depends_on_children` | sub だけに書く。依存する child の添字（その sub の親 child より前の child に限る。例は人手の child への依存） |
| `depends_on_issues` | 依存する既存 issue の番号（ツリー外の issue や、先に起票した別 Phase の issue） |

`depends_on` / `depends_on_children` / `depends_on_issues` と `subs` は、省略したときだけ空の配列とみなす。
書くときは配列にする（`null`・`false`・`0`・`""`・`{}` は拒否する）。
| `subs` | 粒度基準（既定 2h・`--granularity`）を超える child の sub-issue。sub の下にはさらに分解しない |

**owner の決め方:** Step 1 の基準で issue ごとに判定する。**sub-issue を持つ child の `owner` は `""` にし**、
sub-issue ごとにそれぞれの判定を書く（親の値を複写しない。ラベルは付けた issue 本人にだけ効く）。
sub-issue を持つ child に owner を書いた spec はスクリプトが拒否する。

**依存の書き方:** 人手タスクに依存する実装タスク等は、`depends_on` / `depends_on_children` / `depends_on_issues`
に依存先を書く。スクリプトが作成時に得た番号から、本文の末尾に `## 前提` 節を足し、行頭に `- #N`（依存先の番号）を
依存の数だけ書く。書式は `implement-issue-tree` の依存宣言（見出し節の行頭の `#N`）に合わせてある。
番号が要るため、依存される issue を担当ラベルにかかわらず先に起票する（Step 1 参照）。spec では `children` の前の位置に置く。

**親の依存は子へ継承されない。** `implement-issue-tree` は sub-issue を持つ child を実装せず、sub-issue だけを
実装する。sub-issue を持つ child に書いた依存は、その sub-issue の着手を待たせない。先行する child（人手の
作業等）の結果を使うのは sub-issue なので、依存は sub-issue の `depends_on_children` に書く（上の例では
API キーの登録〔`children[0]`〕を、2 つの sub-issue がそれぞれ `depends_on_children: [0]` で持つ）。

本文には依存を書かない。`implement-issue-tree` は本文の次の表現（コード・引用の外）も依存として読むため、
スクリプトはこれらを含む本文を拒否する。言い換えるか、依存として spec の配列に書く。

- 依存の見出し（`## 前提`・`## 依存`・`## 依存関係`・`## Depends on`・`## Dependencies`・`## Blocked by`）
- `Depends on #N`・`blocked by #N`（否定の `not depends on #N` 等は除く）
- タスク ID（`A-1` のような英大文字と数字の ID）に続く「の完了後」「を踏まえ」「が完了して」等と、ID の前に置く
  `after A-1`・`requires A-1`・`builds on A-1`
- 「前の工程」「前工程」（「前の工程（A-1）」のように括弧で ID を続ける形を含む）

タスク ID と「前の工程」の表現は、「関連」「参考」「任意」「not」等の否定・参照の語を含む行では
`implement-issue-tree` と同じく読まれない（`Depends on #N` はその行でも読まれる）。タスク ID の判定は
実際の兄弟の ID ではなく ID の形で行うので、実物の抽出より広く拒否する（`UTF-8 を前提`・`SHA-256 の後`・
`requires TLS-1.3` 等も拒否される。「UTF-8 で扱う」のように語順を変えるか、ID をコードの `` ` `` で囲む）。
番号は spec に書いた順ではなく、重複を除いた番号の昇順で並ぶ。添字と番号は `0`・`5` のような整数の表記で書く
（`0.0`・`5.0` 等の表記は使わない）。`depends_on: [0, 1]`（作成時の番号が #201・#202）と
`depends_on_issues: [123]` を持つ子の本文の末尾は次のようになる。

```markdown
## 前提

- #123
- #201
- #202
```

**本文の注意:** コードフェンス（```` ``` ```` / `~~~`）は閉じる。閉じていないと末尾の `## 前提` がフェンスの中に
入り、依存として読まれないため、スクリプトが拒否する。

人手 issue を同じツリーに置くのは、`implement-issue-tree` を `skipLabels` 付きで回す前提である。付けずに回すと人手 issue も自動実装の対象になる。

全 Phase を起票する場合は Phase ごとに spec と状態ファイルを分け、Step 5 を Phase の数だけ実行する。

### Step 5: スクリプトで起票して紐付ける

このスキルの `scripts/create-phase-issues.sh` に Step 4 の spec を渡して実行する。スクリプトは最初の書き込みの
前に spec の全件（型・題名・owner の値・依存の添字・コードフェンス・本文の依存の表現）を検証し、1 つでも不正なら
gh を 1 回も呼ばずに止まる。通ったら `phase:N` ラベルと spec が使う owner ラベルを確保し、下から順に
起票・紐付けする（child を作る → その sub-issue を作って child へ紐付ける → child を Phase 親へ紐付ける →
全 child が済んでから、新設した Phase 親をルートへ紐付ける）。途中で止まっても、子の揃っていない Phase 親や
child はルートから辿れる位置に出ない。

Phase 親は、ルート直下の open で、題名が `feat(phase-N):` で始まり `phase:N` ラベルを持つ issue があれば
再利用する（closed な親は再利用しない）。タイトル規約が `feat(phase-N):` と異なるツリーでは自動判定に頼らず、
候補をユーザーに提示して再利用すべき Phase 親を確認し、その番号を `PHASE_NUMBER_ARG` に入れる
（起動時の指示に指定が無ければ対話なら聞き、非対話では書き込まずに報告して止める）。再利用する Phase 親に
milestone が無ければ、スクリプトが spec の `milestone` を設定する（別の milestone が付いていれば変えずに知らせる）。

各コードフェンスは独立したシェルで実行され得るため、値は単一引用符のプレースホルダで示し、フェンスの中で
形式を検証する。エージェントは置き換える前にも同じ形式（番号は `^[1-9][0-9]*$`、Phase は `^[0-9]+$`、
パスは `^[A-Za-z0-9._/-]+$`）を確かめ、合わなければこのフェンスを実行せず引数の誤りとして報告して止める。

```bash
# 実行時にエージェントが単一引用符の中を実際の値へ置き換える（二重引用符にしない）
ROOT_NUMBER='<ルート issue 番号>'
PHASE='<Phase 番号 N>'
SPEC_FILE='<Step 4 で書いた spec のパス>'
STATE_FILE='<状態ファイルのパス（再実行でも同じパス）>'
PHASE_NUMBER_ARG='<再利用する Phase 親の番号（自動判定に任せるなら空文字）>'

[[ "${ROOT_NUMBER}" =~ ^[1-9][0-9]*$ ]] || { echo "エラー: ROOT_NUMBER は正整数にする" >&2; exit 1; }
[[ "${PHASE}" =~ ^[0-9]+$ ]] || { echo "エラー: PHASE は数字にする" >&2; exit 1; }
[[ -z "${PHASE_NUMBER_ARG}" || "${PHASE_NUMBER_ARG}" =~ ^[1-9][0-9]*$ ]] \
  || { echo "エラー: PHASE_NUMBER_ARG は正整数か空文字にする" >&2; exit 1; }
for P in "${SPEC_FILE}" "${STATE_FILE}"; do
  [[ "${P}" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "エラー: パスは英数字と ._/- だけにする: ${P}" >&2; exit 1; }
done

CREATE_PHASE_ISSUES=""
for CANDIDATE in \
  "skills/create-issue-tree/scripts/create-phase-issues.sh" \
  ".agents/skills/create-issue-tree/scripts/create-phase-issues.sh" \
  ".claude/skills/create-issue-tree/scripts/create-phase-issues.sh"; do
  # 存在確認は -f のみ（vendoring で実行ビットが落ちても bash 経由で起動できる）
  if [[ -f "${CANDIDATE}" ]]; then
    CREATE_PHASE_ISSUES="${CANDIDATE}"
    break
  fi
done
if [[ -z "${CREATE_PHASE_ISSUES}" ]]; then
  echo "エラー: create-phase-issues.sh が見つからない（3 レイアウトいずれにも存在しない）" >&2
  exit 1
fi

ARGS=(--root "${ROOT_NUMBER}" --phase "${PHASE}" --spec "${SPEC_FILE}" --state "${STATE_FILE}")
if [[ -n "${PHASE_NUMBER_ARG}" ]]; then
  ARGS+=(--phase-number "${PHASE_NUMBER_ARG}")
fi

# echo を最終コマンドにしない。非ゼロ終了はそのままフェンスの終了ステータスにする
status=0
bash "${CREATE_PHASE_ISSUES}" "${ARGS[@]}" || status=$?
if (( status != 0 )); then
  echo "exit=${status}" >&2
  exit "${status}"
fi
```

**終了コード**（成功時の stdout 最終行は `result=created root=<n> phase=<N> phase_number=<n> children=<k>`。エラーメッセージは stderr）

| exit | 意味 | GitHub への書き込み |
|------|------|-------------------|
| 0 | 全件を起票・紐付けし、Phase 親がルートに紐付いた | あり |
| 1 | 引数・spec・状態ファイルの不正（不正の一覧を stderr に出す）、状態ファイルが spec・引数と食い違う、状態ファイルのロックが既にある、状態ファイルのリポジトリが今回の対象リポジトリと違う、`PHASE_NUMBER_ARG` がルート直下の open な issue でない、状態ファイルの Phase 親が閉じられた・ルートから外された、Phase 親が無いのに spec に `phase` が無い | なし |
| 2 | 前提不備（`gh`・`jq` が無い） | なし |
| 3 | GitHub 操作の失敗（対象リポジトリの確定・読み取り・ラベルの確保・issue 作成・番号の抽出・紐付け・状態ファイルへの追記） | 途中まであり得る |

**途中で止まったら、原因を直して同じ spec と同じ状態ファイルで再実行する。** 状態ファイルには作成した issue の
番号が 1 件ずつ記録されており、記録済みの issue は作り直さず、紐付け済みの組は POST しない。spec の作成済みの
要素を書き換えたり、要素を減らしたり、作成済みの child の sub-issue の件数を変えたり（葉で作った child に
sub-issue を足すことを含む）、milestone を変えたりすると、食い違いとして exit 1 で止まる。再実行で変えてよいのは
未作成の要素の修正と、`children` の末尾への child の追加、未作成の child への sub-issue の追加だけ。別の起票（同じ Phase への後日の継ぎ足し等）では新しい状態ファイルを使う。exit 3 で stderr に
「番号を取り出せない」「状態ファイルへ追記できない」と出た場合は、その issue がどこにも紐付かずに残るので、
再実行の後に閉じる。

スクリプトは最初の gh 呼び出しで `gh repo view` から対象リポジトリ（ホスト・owner・リポジトリ名）を 1 回だけ決め、
以降の gh 呼び出しすべてで明示する。決めたリポジトリは状態ファイルの 1 行目に記録し、再実行で別のリポジトリ
（別の checkout・`GH_REPO` の変更等）になっていれば、書き込まずに exit 1 で止まる。再実行は最初と同じ
リポジトリの checkout で行う。再実行では、状態ファイルの Phase 親も今回の読み取りで確かめ直す。閉じられた親、
ルートから外された親（再利用した既存の親）、閉じられた新設の親の下へは起票せず、exit 1 で止まる。

実行中は状態ファイルの隣に `<状態ファイル>.lock` のディレクトリを作り、同じ状態ファイルでの並行実行を拒否する
（後から起動した方は gh を呼ばずに exit 1）。ロックは成否によらず終了時に消える。強制終了等でロックが残ると
「別の実行中か、異常終了の残り」と出て止まるので、中の `owner` に書かれた pid の実行が動いていないことを
確かめてから、そのロックのディレクトリを消して再実行する。

このフェンスで代入した値は Step 6 のフェンスへ引き継がれないことがある。Step 6 のプレースホルダには、`PHASE` に
今回の Phase 番号、`PHASE_NUMBER`（Phase 親 issue 番号）にスクリプトの最終行の `phase_number=` の値を入れる。

### Step 6: ルート issue 本文を Phase 別表で更新する

全 issue の作成が完了したら、ルート issue 本文の Phase 別表を実際の issue 番号・件数で更新する。

**`--root` での部分起票では本文を全置換しない。** 既存ルートの本文には先行 Phase の表が
含まれるため、現在の本文を取得し、今回起票した Phase の行・セクションのみを追記・更新した
本文で `gh issue edit` する。全置換は新規作成（`--root` 未指定）時のみ行い、その生成は `scripts/create-root-body.sh` に、
`--root` 時のマージは `scripts/merge-root-body.sh` に任せる（本文生成ロジックを SKILL.md へ書かない）。
Step 3 の雛形のままのルート（Step 6 到達前に中断した起票の再実行）でも、表のプレースホルダー行
`| (作成後に更新) |` を今回の Phase 行へ置き換えて完走する。

`--root` 指定時は `scripts/merge-root-body.sh` が既存本文を取得し、今回の Phase 行・セクションを
実ツリーから生成してマージする（Issue #556）。各コードフェンスは独立したシェルで実行され得るため、
このフェンスは Step 5 と同形にスクリプトを 3 レイアウトから自己完結的に解決する。前のフェンスで代入した値は
残っていないことがあるため、ROOT_NUMBER（ルート issue 番号）・GRANULARITY（Step 1 で確定した粒度）・
PHASE（Step 5 で起票した Phase 番号 N）・PHASE_NUMBER（その Phase 親 issue 番号。Step 5 の最終行の
`phase_number=` の値）は単一引用符のプレースホルダで示し、フェンスの中で形式を検証する。エージェントは
置き換える前にも同じ形式（番号は `^[1-9][0-9]*$`、Phase は `^[0-9]+$`、粒度は `^[1-9][0-9]*h$`）を確かめ、
合わなければこのフェンスを実行せず引数の誤りとして報告して止める。

```bash
# 実行時にエージェントが単一引用符の中を実際の値へ置き換える（二重引用符にしない）
ROOT_NUMBER='<ルート issue 番号>'
GRANULARITY='<Step 1 で確定した粒度（例: 2h）>'
PHASE='<Step 5 で起票した Phase 番号 N>'
PHASE_NUMBER='<Step 5 の最終行 phase_number= の値>'

[[ "${ROOT_NUMBER}" =~ ^[1-9][0-9]*$ ]] || { echo "エラー: ROOT_NUMBER は正整数にする" >&2; exit 1; }
[[ "${GRANULARITY}" =~ ^[1-9][0-9]*h$ ]] || { echo "エラー: GRANULARITY は正整数+h にする（例: 2h）" >&2; exit 1; }
[[ "${PHASE}" =~ ^[0-9]+$ ]] || { echo "エラー: PHASE は数字にする" >&2; exit 1; }
[[ "${PHASE_NUMBER}" =~ ^[1-9][0-9]*$ ]] || { echo "エラー: PHASE_NUMBER は正整数にする" >&2; exit 1; }
: "${ROOT_NUMBER:?ROOT_NUMBER 未設定}" "${GRANULARITY:?GRANULARITY 未設定}" \
  "${PHASE:?PHASE 未設定}" "${PHASE_NUMBER:?PHASE_NUMBER 未設定}"

MERGE_ROOT_BODY=""
for CANDIDATE in \
  "skills/create-issue-tree/scripts/merge-root-body.sh" \
  ".agents/skills/create-issue-tree/scripts/merge-root-body.sh" \
  ".claude/skills/create-issue-tree/scripts/merge-root-body.sh"; do
  # 存在確認は -f のみ（vendoring で実行ビットが落ちても bash 経由で起動できる）
  if [[ -f "${CANDIDATE}" ]]; then
    MERGE_ROOT_BODY="${CANDIDATE}"
    break
  fi
done
if [[ -z "${MERGE_ROOT_BODY}" ]]; then
  echo "エラー: merge-root-body.sh が見つからない（3 レイアウトいずれにも存在しない）" >&2
  exit 1
fi

# echo を最終コマンドにしない。非ゼロ終了はそのままフェンスの終了ステータスにする
status=0
bash "${MERGE_ROOT_BODY}" --root "${ROOT_NUMBER}" --granularity "${GRANULARITY}" \
  --phase "${PHASE}" --phase-number "${PHASE_NUMBER}" || status=$?
if (( status != 0 )); then
  echo "exit=${status}" >&2
  exit "${status}"
fi
```

**終了コード**（成功時の stdout 最終行は `result=merged root=<n> phase=<N>`。エラーメッセージは stderr）

| exit | 意味 | 本文の更新 |
|------|------|-----------|
| 0 | 既存本文へ今回の Phase 分をマージし `gh issue edit` が成功 | あり |
| 1 | 引数不正（`--root`・`--phase-number` は正整数、`--phase` は数字、`--granularity` は `^[1-9][0-9]*h$`）、既存本文・Phase 親・sub_issues・子孫の取得失敗、追記位置なし・Phase 行を出力不可、プレースホルダー残り・検査失敗、一時ファイル作成失敗 | なし |
| 2 | 前提不備（`tree-lib.sh` を読み込めない、`gh`・`jq` が無い） | なし |
| その他 | `gh issue edit` 自身の終了コード | 不明（実状態を確認する） |

マージの不変条件: Phase 行・セクションは実ツリー（sub_issues API）からのみ作り、先行 Phase の表・自由記述は保持する /
issue タイトルは非信頼データとして `&` `<` `>` バッククォート・バックスラッシュ・`|` を HTML 文字参照へ変換し改行を空白にする / プレースホルダーが残る本文では
`gh issue edit` しない（fail-closed）/ 一時ファイルは成否によらず削除する / granularity マーカーは常に
GRANULARITY で書き直す / update-issue-tree の管理マーカー区間があれば内側だけを置換し、`<details>` 内（退避節）は対象外 /
マーカーが 1 組でない・除外後も同名見出しが複数ある・`<details>` が閉じていない本文は中止する（行内・行末の `</details>` も閉じとして数えるが、除外〔素通し〕にするのは `<details>` の内側で始まる行・開いたまま終わる行・行頭が素の `<details>` / `</details>` の行だけで、表行・見出しの行頭以外のタグ文字列は置換対象のまま。表行・見出しが開いたまま終わる場合も中止する。管理マーカー区間の内側〔マーカーが無ければ本文全体。コードフェンス内を除く〕にバッククォート・`<!--`・`-->`・バックスラッシュを含む行、または許可していない HTML タグ〔`<details>` `</details>` `<summary>` `</summary>` の属性の無い素の形を取り除いたあとに `<` が残る行。属性付きの `<details>`・`<span>`・`<br>` 等〕を含む行があれば、タグが文字か構造か判定できないため exit 1 で中止する。`>` 単独は中止しない）。詳細は `scripts/merge-root-body.sh` 冒頭コメントを参照。

`--root` 未指定（新規作成）の場合は `scripts/create-root-body.sh` が実ツリーから本文を生成して更新する
（Issue #555）。ヘルパー（`list_subs` 等）は両経路とも `scripts/tree-lib.sh` を共用する。

同じ形式で、ROOT_NUMBER と GRANULARITY を単一引用符のプレースホルダで示し、フェンスの中で形式を検証する
（置き換える前にエージェントも同じ形式を確かめる）。

```bash
# 実行時にエージェントが単一引用符の中を実際の値へ置き換える（二重引用符にしない）
ROOT_NUMBER='<ルート issue 番号>'
GRANULARITY='<Step 1 で確定した粒度（例: 2h）>'

[[ "${ROOT_NUMBER}" =~ ^[1-9][0-9]*$ ]] || { echo "エラー: ROOT_NUMBER は正整数にする" >&2; exit 1; }
[[ "${GRANULARITY}" =~ ^[1-9][0-9]*h$ ]] || { echo "エラー: GRANULARITY は正整数+h にする（例: 2h）" >&2; exit 1; }
: "${ROOT_NUMBER:?ROOT_NUMBER 未設定}" "${GRANULARITY:?GRANULARITY 未設定}"

CREATE_ROOT_BODY=""
for CANDIDATE in \
  "skills/create-issue-tree/scripts/create-root-body.sh" \
  ".agents/skills/create-issue-tree/scripts/create-root-body.sh" \
  ".claude/skills/create-issue-tree/scripts/create-root-body.sh"; do
  # 存在確認は -f のみ（vendoring で実行ビットが落ちても bash 経由で起動できる）
  if [[ -f "${CANDIDATE}" ]]; then
    CREATE_ROOT_BODY="${CANDIDATE}"
    break
  fi
done
if [[ -z "${CREATE_ROOT_BODY}" ]]; then
  echo "エラー: create-root-body.sh が見つからない（3 レイアウトいずれにも存在しない）" >&2
  exit 1
fi

# echo を最終コマンドにしない。非ゼロ終了はそのままフェンスの終了ステータスにする
status=0
bash "${CREATE_ROOT_BODY}" --root "${ROOT_NUMBER}" --granularity "${GRANULARITY}" || status=$?
if (( status != 0 )); then
  echo "exit=${status}" >&2
  exit "${status}"
fi
```

**終了コード**（成功時の stdout 最終行は `result=updated root=<n> phases=<k>`。エラーメッセージは stderr）

| exit | 意味 | 本文の更新 |
|------|------|-----------|
| 0 | 本文を生成し `gh issue edit` が成功 | あり |
| 1 | 引数不正（`--root` は正整数・`--granularity` は `^[1-9][0-9]*h$`）、sub_issues 取得失敗、Phase 親 0 件、Phase 番号決定不可、子孫取得失敗、プレースホルダー残り・検査失敗、Phase 行数不一致、一時ファイル作成失敗 | なし |
| 2 | 前提不備（`tree-lib.sh` を読み込めない、`gh`・`jq` が無い） | なし |
| その他 | `gh issue edit` 自身の終了コード | 不明（実状態を確認する） |

生成の不変条件: 表は実ツリー（sub_issues API）からのみ作る / issue タイトルは非信頼データとして
`&` `<` `>` バッククォート・バックスラッシュ・`|` を HTML 文字参照へ変換し改行を空白にする /
プレースホルダーが残る本文では `gh issue edit` しない
（fail-closed）/ 一時ファイルは成否によらず削除する。詳細は `scripts/create-root-body.sh` 冒頭コメントを参照。

### Step 7: 作成結果を報告する

```
## create-issue-tree 完了レポート

### ルート issue
- #N: タイトル

### Phase 別作成サマリー
| Phase | 親 issue | 起票数 |
|-------|----------|-------|
| Phase 1 | #N | N 件 |

### 作成した issue 一覧
- #N: タイトル（Phase 1 / 親: #M）
...

### 次のアクション
- 実装消化: implement-issue-tree スキルに ルート issue 番号を渡す。`owner:human` / `owner:joint` を使った場合は `skipLabels: ["owner:human","owner:joint"]`（待ち一覧をルートへ通知するなら `notifyBlocked: true` も）を付ける
- ツリー更新: update-issue-tree スキルでトラッキング issue を棚卸しする
```

## 検証

- ルート issue の sub-issues に各 Phase 親 issue が列挙されていることを確認する
- 各 Phase 親 issue の sub-issues に子 issue が列挙されていることを確認する
- `gh issue view "${ROOT_NUMBER}"` でルート issue 本文の Phase 別表が正しく生成されていることを確認する
- `gh issue view "${ROOT_NUMBER}" --json body --jq .body` に `<phaseN_number>`・`#N`・`(作成後に更新)`・素の `N` セルが残っていないことを確認する（残っていれば Step 6 を再実行する）
- `MILESTONE` を割り当てた場合、`gh issue view <N> --json milestone --jq '.milestone.title'`
  でルート・Phase 親・子いずれも `${MILESTONE}` と一致することを確認する

```bash
# sub-issues は 1 ページ最大 100 件。100 件超のツリーは末尾のページネーション
# ループで全件確認する（以下は per_page=100 で先頭ページのみ。件数が 100 未満なら全件）

# ルート直下の sub-issues を確認
gh api "repos/{owner}/{repo}/issues/${ROOT_NUMBER}/sub_issues?per_page=100" --jq '.[].number'

# Phase 親直下の sub-issues を確認
gh api "repos/{owner}/{repo}/issues/${PHASE_NUMBER}/sub_issues?per_page=100" --jq '.[].number'

# phase ラベルの同期確認（Phase 親・子 issue にラベルが付いているか確認）
gh api "repos/{owner}/{repo}/issues/${PHASE_NUMBER}/sub_issues?per_page=100" \
  --jq '.[] | {number: .number, labels: [.labels[].name]}'

# ページネーション例（全 sub-issues を取得）
PAGE=1
while true; do
  RESULT=$(gh api \
    "repos/{owner}/{repo}/issues/${PHASE_NUMBER}/sub_issues?per_page=100&page=${PAGE}")
  COUNT=$(echo "${RESULT}" | jq 'length')
  echo "${RESULT}"
  if [ "${COUNT}" -lt 100 ]; then break; fi
  PAGE=$((PAGE + 1))
done
```

- sub-issue を持つ子に owner ラベルが付いていないこと、owner ラベルが spec で指定した issue にだけ付いていることを、上の labels の出力で確認する

## よくある失敗

| 問題 | 回避策 |
|------|--------|
| `--root` を指定せず 2 回目の部分起票でルート issue が重複作成される | 2 回目以降は必ず `--root <既存ルートissue番号>` を渡す |
| 題名・本文をシェルのフェンスへ書き、`$(...)` やバッククォート・heredoc の終端と同じ行が実行される | 題名・本文は Step 4 の spec にファイル作成で書き、Step 5 のスクリプトに渡す |
| 起票が途中で止まり、やり直しで issue が二重にできる | 原因を直して同じ spec と同じ状態ファイルで Step 5 を再実行する（作成済みは再利用され、紐付け済みは POST されない） |
| sub-issue を持つ子に `owner:human` を書いて spec が拒否される | 子の `owner` は `""` にし、sub-issue ごとに判定して書く |
| `--root` 追記時に既存ルートの milestone が未設定なのに気づかず milestone なしで起票してしまう | リポジトリに milestone が存在する場合、Step 2.5 は継承結果が空ならユーザー確認フローへ自動的に合流する（確認で milestone を選ぶとルート issue にも反映される）。milestone が 1 件もない非運用リポジトリでは非運用ガードによる milestone なし起票が正常動作 |
| closed 親の下に open issue が残置される | Phase 親を close する前に全子 issue の close を確認する |
| Step 6 の本文を手書きのプレースホルダーのまま `gh issue edit` してルート本文が雛形で上書きされる | 実ツリーから表を生成する `scripts/create-root-body.sh`（新規作成）・`scripts/merge-root-body.sh`（`--root`）を使う。検査ガードに引っかかったら本文を送らず中止される |
| Step 6 到達前に中断し、雛形のままのルートが残った | `--root <ルート番号>` を付けて再実行する。プレースホルダー行は今回の Phase 行へ置き換わる |
| 人手 issue（`owner:*`）を置いたツリーを `skipLabels` なしで `implement-issue-tree` に渡し、人手 issue まで自動実装の対象になる | `skipLabels: ["owner:human","owner:joint"]` を付けて実行する。ラベルは本人だけに効き子孫へ継承されない |
| `--granularity` に `2 h`・`2`・`0h` 等を渡して中断される | 正整数+h 形式（`^[1-9][0-9]*h$`。例: `2h`・`4h`）で指定する |

## 注意事項

- **1 issue は粒度基準（既定 2h・`--granularity` で変更可）程度に収める。** 超えると判断した場合は sub-issue に分解する
- issue タイトルは Conventional Commits 形式を推奨（`feat:`・`fix:`・`chore:` 等）
- `--phase` 指定で部分起票した場合、別 Phase の追加起票では **必ず `--root <既存ルートissue番号>` を渡す**（Step 3 の新規作成をスキップして既存ツリーへ継ぎ足し、Step 6 も全置換せず既存本文へ差分追記する）。起票後は update-issue-tree に同じルート issue 番号を渡して棚卸しする
- ページネーション: sub-issues が 100 件を超える場合は `per_page=100&page=N` でページングして全件取得する
- Step 6 の本文生成は新規作成が `scripts/create-root-body.sh`、`--root` マージが `scripts/merge-root-body.sh`。本文生成ロジックを SKILL.md へ書き戻さない（肥大とヘルパー重複の再発防止）
- シェルコマンドの変数は必ず `"${var}"` でクォートする（コマンドインジェクション対策）
- Step 4・Step 5 の起票と紐付けは `scripts/create-phase-issues.sh`。題名・本文は spec のファイルにだけ書き、シェルのフェンスへ書き戻さない。`phase:N`・owner ラベルの事前作成、`gh issue create` の URL からの番号抽出（`--json` 非対応）、sub_issues API へ渡す database id（issue 番号ではない）の取得はスクリプトが行う
- 人手タスクは `owner:human` / `owner:joint` ラベルで区別し、sub-issue を持つ issue には付けない。依存する実装 issue は spec の `depends_on` / `depends_on_children` / `depends_on_issues` に書き（sub-issue の依存は sub-issue 自身に書く）、`## 前提` 節の行頭 `- #N` はスクリプトが足す。`implement-issue-tree` は `skipLabels` 付きで呼ぶ（Step 1・Step 4 参照）

## sandbox 環境での実行

このスキルはネットワーク越しの GitHub 操作（`gh repo view` / `gh issue create` / `gh label create` / `gh api .../sub_issues`）を必須とする。該当コマンドはコマンド単位で sandbox 無効にして実行する。ネットワーク遮断を解除できない環境では実行できない。`.git`・`.agents`・`.codex` へ書く手順は無い。Step 4 の spec と Step 5 の状態ファイルは OS の一時ディレクトリ等のリポジトリ外に置く（ワークスペース外への書き込み。状態ファイルは再実行に使うため残す）。Step 5 のスクリプトは状態ファイルの隣にロックのディレクトリ（`<状態ファイル>.lock`）を作り、終了時に消す。Step 5・Step 6 のスクリプトは一時ファイルを `mktemp` で作り（OS の一時ディレクトリ＝ワークスペース外への書き込み）、成否によらず削除する。`codex exec` では昇格要求が出ないため、ネットワークを使えずコマンドを実行できなかったときは、書き込みをせず、できなかった旨を報告して止める。
