# 入れる前に効果を測る・self-hosted での注意の原文

`.claude/rules/github-actions.md` の「2. 入れる前に効果を測る」から逐語で移した。rule 本体は要点だけを持つ。

## キャッシュ方針

### 2. 入れる前に効果を測る

- キャッシュを足す・残す前に、ジョブログで効果を確かめる（依存のダウンロード件数〔pnpm の
  `downloaded` 等〕、依存の再ビルド数、復元にかかった秒数）。復元にかかる時間が節約できる時間を
  上回るなら入れない。
- self-hosted runner ではツールチェーンやパッケージストア・ビルド出力先がジョブをまたいで残る
  ことがあり、GitHub のキャッシュが無意味（復元時間だけかかる）な場合がある。本リポジトリの CI は
  現在 GitHub ホステッドだが（ai-review の review ジョブだけは provider 専用の self-hosted ランナー。
  `ai-review-multi.yml` の呼び出し先で動き、キャッシュの対象外。これとは別枠で、軽量ランナーの public 用
  〔`gha-light-public`〕は、AI レビューの gate / preflight / post_feedback の wrapper の `post-feedback-runner`・
  `gate-runner`〔承認済み 2026-12-09〕と、軽量の job の `runs-on: gha-light-public`〔条件は Fandhe-AI/actions の
  `docs/runner-policy.md` §3。承認済み 2026-12-10〕に使ってよい。資格情報を持たずキャッシュも使わない）、
  ジョブを self-hosted へ移すときは特に確かめる。実例: ある repo は
  pnpm キャッシュの復元に 1 ジョブ平均 75 秒かけていたが `downloaded 0` で効果ゼロだったため撤去
  した。別の repo は `Swatinem/rust-cache` が `./target` を保存対象にしていたが runner の
  `CARGO_TARGET_DIR` が別の場所で registry しか保存されておらず、後処理が共有 `CARGO_HOME` の
  crate も消していたため撤去した。
