# edit の deny・read deny・ガードの残存ギャップ

update-opencode の SKILL.md から移した詳細。該当する節だけを読む（見出しを grep して offset/limit で読む）。

## 承認前に伝える edit の deny の対象

- **edit の deny が加わる**: 配る deny 規則には、ガード本体・plugin・設定ファイルへの `edit`（`*.opencode/hooks/*`・`*.opencode/plugins/*`・`*.opencode/plugin/*`（単数形も OpenCode v2.2.7 が plugin として読み込む）・`opencode.jsonc`・`*/opencode.jsonc`・`opencode.json`・`*/opencode.json`。先頭の `*` は、サブディレクトリから起動したときの `../.opencode/...` や絶対パスにも一致させるため）の deny が含まれる。
  追加後は main のエージェントも、write・edit・patch のツールでこれらを書き換えられなくなる（このスキルのシェルコマンドは対象外）。承認前に利用者へ伝える

## 書き込み経路と設定更新の注意（注意事項から移した詳細）

- **`opencode debug config` の全文を表示・保存しない。** グローバル設定由来の秘密が含まれ得る。`jq` で件数・ハッシュ・プロジェクト由来のキーだけを抜き出す
- 未知キーは黙って消える。更新後は `debug config` でキーの残存を必ず確認する。`ask` は `--auto` で自動承認されるため使わない
- `agents-md-block.sh` は AGENTS.md の管理区間の外をバイト単位で変えない。マーカーが不整合なら書かずに中断する。区間は常に 1 つ
- 読み取り専用の agent（researcher / reviewer）は shell を使えない

## Step 2・Step 4 と重なる注意事項

- OpenCode の設定も `.opencode/agents`・`.opencode/plugins`・`.opencode/hooks` も無いリポジトリでは何も書かず `init-opencode` を案内する
- 追加する deny は各配列の末尾に置く。最後に一致した規則が勝つため、利用者の allow より優先される。承認前に必ず説明する
- `.opencode/opencode.jsonc` は `opencode.jsonc` を全上書きする。実際に効く 1 つだけを対象にし、両方を作らない

## 読み取り専用 agent の read deny の範囲と限界

- 読み取り専用の agent（researcher / reviewer）の配布版は、`.env` 系・`.envrc`・`.npmrc`・`.netrc`・`.git-credentials`・`.pypirc`・`*.pem`・`*.key`・`*.p12`・`*.pfx`・SSH 秘密鍵（`id_rsa`・`id_ed25519` と `id_rsa_<名前>` の形）・名前が `credentials` / `credentials.json` のファイルの `read` も権限で deny する（OpenCode v2.2.7 の実機で、`.npmrc`・`*.pem`・`.aws/credentials`・`.envrc`・`.netrc`・`.git-credentials`・`.pypirc`・`.ssh/id_rsa`・`.ssh/id_ed25519`・`*.key`・`*.p12`・`*.pfx` の read が `Permission denied: read` になり、`src/credentials_service.ts`・`src/keyboard.ts`・`.ssh/id_rsa.pub` は読めることを確認した）。**この deny が入るのは、このスキルが新しく追加する agent だけ**で、導入済みの researcher / reviewer は上書きしないため入らない。既存の agent に入れたいときは、利用者が `.opencode/agents/` の該当ファイルへ `read` の deny を足す（配布版の `researcher.md` の `permissions` が見本）。`*credentials*` や `*id_rsa*` のように広げないのは、名前に含むだけのソース・公開鍵まで止めて調査を妨げるため（`id_rsa_work.pub` のように `id_rsa_` で始まる公開鍵は止まる）。
  - **大文字小文字は区別して照合される**（v2.2.7 の実機で、`.env` の deny が `.ENV`・`.eNv` の read を止めないことを確認した。`[eE]` のような文字クラスの glob も効かなかった）。大文字小文字を区別しないファイルシステム（macOS・Windows の既定）では、`.env` を `.ENV` と綴るだけで deny をすり抜けて同じファイルを読める。配布する deny は実在しうる代表的な変種（`*.ENV`・`*.ENV.*`・`*.Env`・`*.Env.*`・`*.PEM`）だけを足しており、任意の綴り（`.eNv` など）は止められない。この限りで読み取りの deny は秘密情報の完全な遮断ではなく、事故を減らす層と位置づける
  - 上記以外の秘密のファイル（`.NETRC` などの大文字の変種、`*.jks`・`*.kdbx` など）は対象外で、必要なら `.opencode/agents/` の deny に利用者が足す

## plugin の同期待ち時間の上限

- plugin がガードを同期実行して待つ時間は、1 つの shell 実行（resources の全件）で合計 10 秒まで（1 回は 5 秒まで）。超えたら残りのコマンドは実行せず deny にする。待っている間は OpenCode 全体のイベントループが止まるため、件数に比例して固まるのを防ぐ上限である

## ガードの残存ギャップ

- **ガードの残存ギャップ**:
  - メインセッションでの `$'...'` による難読化は通る（難読化の拒否はサブエージェントのみ）
  - サブエージェントでの `$'...'` の拒否は、`grep -c '^hi$' f` のように単一引用符の末尾の `$` で閉じる形だけを例外にする（解析器とは独立の認識器で判定する）。例外はコマンド全体が許可リストの先頭語（`grep`・`rg`・`wc`・`head`・`tail`・`cut`・`tr`・`uniq`・`ls`・`cat`・`echo`・`jq` 等、引数を評価せず外部コマンドも起動しないもの。算術式を評価する組み込みの `test`・`[`・`printf` は含めない）の単純コマンドか `|` のパイプラインを `;`・`&&`・`||`・改行でつないだ形で、引数が素の語・`'…'`・`$`・バッククォート・`\`・`!` を含まない `"…"` の連結、`$` で終わる `'…'` の直後が空白・行末・`|` だけ、リダイレクトの先が素の語のときに限る（連結した形では `echo` の段も不可）。`|&`・`&`・末尾の `;`・`$(`・バッククォート・代入の前置き・パス付きの先頭語・`sed` / `awk` / `perl` / `find` / `xargs` / `env` / `git` 等が 1 つでもあれば、従来どおり `$'` を 1 つでも含めば拒否する
  - サブエージェントの `gh pr merge` の拒否は、コマンド全体が厳格な文法に一致する `gh pr create|comment` の単純コマンド 1 つのときだけ、`--body` / `-b` / `--title` / `-t` の値と標準入力の heredoc の本文にある merge の語を通す（解析器とは独立の認識器で判定する）。値は記号を限った素の語・`'…'`・`$`・バッククォート・`\` を含まない `"…"`、または最後の引数としての `"$(cat <<'EOF'` 改行 本文 `EOF` 改行 `)"`。この形の本文は、各行が区切り子で始まらず、`\`・`${`・`$[`・`$'`・`$"`・`<<` を含まず、引用符は同じ行で対になり、括弧は行内で釣り合い、括弧のある行に `#` を置かない（bash 3.2 は本文も括弧・引用符として数え、`$'…'` `$"…"` も解釈するため）。標準入力の heredoc（`--body-file - <<'EOF'`）は本文の文字が自由で、終端の行がコマンドの末尾。別のコマンド・前置語（`env` 等）・`-R` の前置・CR・`<<-`・値の外の merge の語がある形は従来どおり拒否する
  - フックの無効化・alias の定義・設定ファイルの取り込みと編集（`-c` / `--config-env` / `git config` の `core.hooksPath`・`alias.*`・`include.path`・`includeIf.*.path`、`git config -e` / `--edit` / `edit`、先頭の `HUSKY=0` / `HUSKY_SKIP_HOOKS=1`）は検出して deny する。拾えないのは、利用者の設定ファイルに既にある alias・`include.path`・`GIT_CONFIG_*` 環境変数・`SKIP=`・別の呼び出しで export 済みの `HUSKY`
  - `bash -c` / `sh -c` / `eval`・shell へ渡すヒアドキュメントと here-string・ダブルクォート内の `$(…)` とバッククォート・引用符なしヒアドキュメント本文の `$(…)`・`env -S` の値は、同じ解析器で再帰的に検査する（深さ 8・件数 512 を超える・ヒアドキュメントの区切り子が無い・置換の閉じが無いときは deny）。拾えないのは、パイプで shell へ渡す文字列・`bash -c "$(cat <<EOF …)"` のように生成した文字列
  - ガード本体・plugin・設定ファイルの保護は `edit` の deny（write・patch を含む）と plugin の edit 判定が担う。シェルでの書き換え（`echo … >`・`sed -i`・`cp`・`mv` 等）は止めない。シンボリックリンク経由の書き換えも検証していない。`.opencode/tool(s)/`・`command(s)/`・`agents/`・`skills/` は edit の deny の対象外（v2.2.7 の実機では tool(s)・command(s) は読み込まれず実行もされなかった。agents と skills は利用者が育てる前提の資産）。`plugins` に任意のディレクトリを列挙する設定は `opencode.jsonc` の保護に頼る。配布先の git の差分で気づく運用に頼る
  - base64 復元・変数間接呼び出し・ブレース / glob 展開などの文字列照合で見抜けない形は通る。`permissions` / `policies` は字面一致のため順序違いは拾えない（plugin が止める）
