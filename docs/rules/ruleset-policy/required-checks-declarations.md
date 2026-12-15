# required status checks 行の宣言（aggregateChecks・pinPaths・coveredChecks）

`.claude/rules/ruleset-policy.md` の「strict 以外の必須構成」表のうち、required status checks 行を逐語で移した。要点は rule 本体にある。

| 項目 | 構成 |
|------|------|
| required status checks | 1 件以上。**PR で必ず実行される** context のみを登録する。集約ジョブ（`if: always()`）だけを required にして配下のジョブを required にしない構成は、`args.aggregateChecks` で集約の名前・workflow の path・blob sha を宣言する（人が `needs` と `if: always()` を確かめた版を宣言し、G0 が HEAD・base の `.github/workflows` の tree oid・blob sha と run の path の一致を実測したときだけ配下の check-run を除く。集約が依存する `.github/workflows` の外のファイル〔スクリプト・composite action〕は任意の `pinPaths` で固定し、宣言漏れは検出できない。`skills/implement-issue-tree/references/args-reference/check-declarations.md`）。gate が代表するジョブ（`needs` の codex・antigravity と、`needs` の外で gate が結果を読む local LLM など。ai-review の provider 別チェック）は `args.coveredChecks` で宣言する（`./ai-review-covered-checks.md` の「ai-review の provider 別チェックと coveredChecks」） |
