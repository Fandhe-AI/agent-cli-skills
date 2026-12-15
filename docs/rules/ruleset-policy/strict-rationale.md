# strict を false にする理由と strict = false で残るリスク

`.claude/rules/ruleset-policy.md` の「strict は必ず false にする」から逐語で移した説明。規約（strict は必ず false・戻さない）は rule 本体にある。

**Why:** `true` にすると 1 件マージするたびに、同じ base を持つ他の open PR がすべて
「base が古い」状態になり `BLOCKED` へ落ちる。`implement-issue-tree` は `parallel >= 2` で
複数 PR を同時に走らせるため、base 更新 → 全チェック再実行 → その間に別の PR がマージ、
というループで収束しなくなり、自動マージが実質成立しない。並列度を上げるほど悪化する。

strict はセキュリティ要件ではない。「チェックが現在の base に対して走ったか」という**鮮度**の
制御であって、「誰がマージ条件を迂回できるか」という**bypass 不能性**の制御ではないため、
外しても G0（サーバー側強制の実測）の主張 —「共有 `gh` 認証のどのエージェントが直接マージを
試みてもサーバーが同条件で拒否する」— は成立する。実際 `implement-issue-tree` の G0 (i-c) と
サーバー側 auto-merge サンプルの G8 は、いずれも strict を要件から外している。

- strict = false で残るリスクは「古い base に対して成功したチェックのままマージされ、
  マージ後の base が壊れ得る」ことのみ。テキストコンフリクトは merge-exec が `mergeable` を
  自己取得して `CONFLICTING` を検出し `not-mergeable` で終端するため通らない。
  意味的コンフリクトは**ラン完了後にベースブランチの CI が green であることを確認**して補う。
  **ただしこの補償はマージ先ブランチへの push で CI が起動するリポジトリでのみ成立する**
  （成立確認の手順・判定表は
  `skills/implement-issue-tree/references/automerge-design/base-ci-probe-script.md`（手順）と
  `skills/implement-issue-tree/references/automerge-design/base-ci-probe-verdict.md`（判定表）の「補償策の成立確認（base CI プローブ）」節を参照。`./compensation-measurements.md` の
  「補償策が成立しないリポジトリ（実測記録）」も参照）
