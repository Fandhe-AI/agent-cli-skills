# ai-review の provider 別チェックと coveredChecks

`.claude/rules/ruleset-policy.md` から逐語で移した詳細。必須にするのは gate 1 本だけという要点は rule 本体にある。

### ai-review の provider 別チェックと coveredChecks

本リポジトリの ai-review は `Fandhe-AI/actions` の `ai-review-multi.yml`（`@latest`）を呼ぶ。codex と
antigravity が provider 専用の self-hosted ランナーでレビューし、集約ジョブ `ai-review / ai-review-gate`
が両方の成功を `needs` で集約する。local LLM（`ai-review / local-llm / *`）の結果も gate の判定に含まれる:
gate を落とすのは、local LLM が最後まで完走して P0/P1（ブロック対象）の指摘を出したときだけで、時間切れ・接続不可・
未完了・失敗・取り消し・skipped・`local-llm: false`・結果が読めない・codex と antigravity の終了後 30 分以内に結果が出ない
場合は「未実施」として通す（30 分を過ぎてから出た P0/P1 は止めない）。local-llm は gate の `needs` に入れず、gate の
ステップが同じ run の local LLM の結果を最大 30 分ポーリングで読む（`Fandhe-AI/actions#512`。オーナー決定 2026-12-08）。
self-hosted の例外（review ジョブに閉じる）の適用条件は
[Fandhe-AI/actions `ai-review/docs/runner-exception.md`](https://github.com/Fandhe-AI/actions/blob/main/ai-review/docs/runner-exception.md)
を正とし、ここには書き写さない。`preflight`・`post_feedback`・`ai-review-gate` はこの例外の対象外で、別枠の限定的な許可として
wrapper の `post-feedback-runner`・`gate-runner` に軽量ランナーの public 用（`gha-light-public`）を明示してよい
（承認済み 2026-12-09。条件は Fandhe-AI/actions の `docs/runner-policy.md` §3 を正とする）。同じ別枠で、軽量の job
（条件は同 §3）は `runs-on: gha-light-public`（単独のラベル）にしてよい（承認済み 2026-12-10）。いずれも review ジョブの
例外とは別で、`self-hosted` などほかのセルフホストのラベルの禁止は変わらない。

- **必須にするのは `ai-review / ai-review-gate`（`integration_id` 15368）の 1 本だけ**（オーナー決定
  2026-12-06・12-07）。provider 別の `ai-review / codex|antigravity|local-llm / *` は required に入れない。
  provider の追加・削除は呼び出し先の変更だけで起き、列挙すると追随のたびに ruleset の PUT が要るため。
  provider 別を足して G0 を通す運用には戻さない。
- 「PR HEAD の全 context を required に載せる」（autoMerge G0）の例外は、この provider 別チェックだけである。
  autoMerge で実行するときは `args.coveredChecks` で gate が代表するチェックとして宣言し、G0 の client-only
  と checks 段の判定から外す（Fandhe-AI/agent-cli-skills#1126）。宣言（JSON はこのまま。`externalChecks` は
  ruleset の `integration_id` が 15368 以外の context で、現在は無い）:
  `"externalChecks": []` と
  `"coveredChecks": [{"gate": {"app": "github-actions", "context": "ai-review / ai-review-gate"}, "covers": ["ai-review / codex / *", "ai-review / antigravity / *", "ai-review / local-llm / *"]}]`
- 除外が効く条件: gate が required に App ID 束縛で載り、HEAD で success し、PR が `.github` を変えて
  いないとき。どれかを満たさなければ従来どおり辞退する（fail-closed）。宣言の無い実行と、`coveredChecks`
  を持たない版の implement-issue-tree でも止まる（スキルは `update-external.yml` の「エージェントスキルを
  最新に更新」PR で入る）。
- 除外の根拠は人の判断: gate が `needs` で代表するのは codex・antigravity で、local LLM の結果は gate のステップが
  同じ run からポーリングで読んで判定に含める（`needs` には入れない）ため、local LLM の check-run 自体は gate が代表する。
  gate の `needs` の中身・ポーリングの扱いは呼び出し先（`ai-review-multi.yml@latest`）の版で変わり、G0 は
  検出できない（残るリスクは `skills/implement-issue-tree/references/args-reference/covered-checks.md` の `coveredChecks` の R1・R2・R6）。その変更は
  `Fandhe-AI/actions` 側のレビューと `multi-gate.test.mjs` で扱う。
