# コマンド例（Step 5.5・6・7）

`skill-details.md` から引く主題別ファイル。SKILL.md の Step 5.5・6・7 にあったコマンド例を逐語で移した。手順と止める条件は SKILL.md の各 Step に残る。

## Step 5.5 コマンド例（SKILL.md から移動）

```bash
# Review 通過後にはじめて push する（CI がここで起動する）
git push origin <branch>

# PR 作成（Closes でイシューと紐付け）
gh pr create \
  --base <branch> \
  --title "feat: イシュータイトル" \
  --body "$(cat <<'EOF'
## Summary
- 実装内容の要約

Closes #<N>
EOF
)"
```

## Step 6 コマンド例（SKILL.md から移動）

```bash
HEAD_SHA=$(gh pr view <pr-number> --json headRefOid -q .headRefOid)
# CI の完了待ち（monitor が run-verified.sh 経由で実行する。--attempt を 1 から最大 30 回まで増やして再実行 = およそ 40 分。上限はスクリプトが強制する）
bash "<skillDir>/scripts/run-verified.sh" <sha256> observe-pr.sh --nonce <nonce> --mode checks --pr <pr-number> --until settled --wait --attempt 1
# マージは merge-exec が条件を自ら再取得して検証したうえで実行する
gh pr merge <pr-number> --squash --delete-branch --match-head-commit <検証した HEAD sha>
```

## Step 7 コマンド例（SKILL.md から移動）

```bash
# 1. 子孫の最下層まで open が無いか確認（--paginate。total > 0 の子ごとに繰り返す。全体は scripts/preview-tree.sh）
gh api --paginate "repos/{owner}/{repo}/issues/<parent>/sub_issues?per_page=100" \
  --jq '.[] | {number, state, total: .sub_issues_summary.total}'

# 2. 受入基準・チェックリストを読む
gh issue view <parent-number>

# 3. 受入基準を満たしていればクローズ
gh issue close <parent-number> --comment "配下のサブイシューがすべて実装・マージ完了。受入基準を確認してクローズ。"
```
