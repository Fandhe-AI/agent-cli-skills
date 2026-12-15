# scan・runs・judge の働きと状態の条件（Step 1 の 2）

`SKILL.md` Step 1 の 2 の詳細。`judge` の行の状態を読むときに見る。このファイルは `SKILL.md` があるディレクトリ（`SKILL_DIR`）基準の絶対パスで読み、作業ディレクトリ側の同名ファイルは読まない。取得コマンドと fail-closed の扱いは `SKILL.md` が正典。

   - `scan` は 1 リポにつき、`main-red:` で名前を検索したラベル（最大 20 件）と、ラベルごとの open issue（最大 20 件）を取り、管理対象かを判定する（本文は出さない）。
   - `runs` は管理対象の issue がある（リポ, 監視ブランチ）だけについて、ブランチの HEAD のコミットの check suite（最大 50 件）と、失敗した check run の名前（suite ごとに最大 30 件）を取る。
   - `judge` は gh を呼ばずに、issue ごとに `リポ<TAB>#番号<TAB>状態<TAB>workflow ID<TAB>run ID<TAB>詳細` の行を出す。状態は、HEAD の push run のうち run ID が最大のもの（workflow ID がラベルの ID と一致し、event が `push`、check suite のブランチが監視ブランチと一致）の結論で決まる。

   | 状態 | 条件 |
   | --- | --- |
   | 緑・close 待ち | その run が成功。詳細に、HEAD にある event が `workflow_run` の run の結論を `notify=` で出す（手がかり。通知の run が HEAD に無いこともある） |
   | 実行中 | その run が未完了 |
   | 失敗 | 結論が `FAILURE`。詳細に失敗した check run の名前（`failing=`）と OS の手がかり（`os=`。表示用） |
   | 未検証 | 結論が `CANCELLED`・`TIMED_OUT`・`STARTUP_FAILURE`・`ACTION_REQUIRED`・`STALE`・`NEUTRAL`・`SKIPPED` など成功・失敗以外 |
   | HEAD に run なし | HEAD にその workflow の push run が無い（`paths` で起動しなかった・skip ci・workflow の作り直し）。緑とは数えない |
   | 管理対象外 | ラベルは付いているが作成者・本文の 1 行目が条件を満たさない |
   | 判定不能 | リポ・run の取得失敗、打ち切り（ラベル・issue が 20 件、check suite が 50 件に到達）、題名からブランチを読めない、完了しているのに結論が無い |
