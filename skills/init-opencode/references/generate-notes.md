# Step 4-1: 設定とガードの配置の補足

Step 4-1 で `opencode.jsonc`・plugin・agents を配置するときの背景。`opencode.jsonc` の宣言層の効き方、`edit` の deny の対象パス、コメントを書かない理由、plugin の作りを確かめたいときに読む。配置のコマンドと守る条件は SKILL.md の Step 4-1 にある。下の「コメントと plugin の作り」節の原文にある「この SKILL.md に置く」は、移動後はこのファイルを指す。

## `opencode.jsonc` の宣言層

- `opencode.jsonc` は補助層で、plugin（主判定）が読み込めない状態でも典型形の force push と `--no-verify` だけは止める。字面一致のため `git push origin main --force` のような順序違いは通る（plugin が止める）。末尾の ` *` は引数なしにも一致する（v2.2.7 の実機で、`permissions` と `policies` のどちらでも `git push --force`・`git commit --no-verify` の引数なしの形が拒否されることを確認した）。`--force-with-lease` / `--force-if-includes` も既存コミットを消せるため止める

## `edit` の deny の対象パス

- `opencode.jsonc` には、ガード本体・plugin・設定ファイルへの `edit` の deny（`*.opencode/hooks/*`・`*.opencode/plugins/*`・`*.opencode/plugin/*`（単数形も OpenCode v2.2.7 が plugin として読み込む）・`opencode.jsonc`・`*/opencode.jsonc`・`opencode.json`・`*/opencode.json`。先頭の `*` は、サブディレクトリから起動したときの `../.opencode/...` や絶対パスにも一致させるため）も入る。
  `edit` は write・patch のツールにも掛かるため、エージェントがこれらを置換してガードを無効にする経路を塞ぐ。deny は main のエージェントにも効く。
  このスキルや `update-opencode` が資産を更新する経路は、上の `cp`・`mkdir` とスクリプトなどシェルコマンドだけで、`edit` の deny の対象外である。

## コメントと plugin の作り

- 生成する `opencode.jsonc` にはコメントを書かない。コメントがあると、後から利用者が規則を足したときに `update-opencode` の自動マージが `needs-manual`（手動経路）になるため、説明はこの SKILL.md に置く
- plugin は package.json も import も要らない素の object export。`ask` は使わない（`--auto` 下で自動承認されるため、deny だけを使う）

## `worktree.directory`

- 雛形は `"worktree": { "directory": "_/worktrees" }` を持つ。OpenCode が作る新しいローカル worktree の親ディレクトリで、未設定だとリポジトリの外（OpenCode のデータディレクトリ）に作られる。既存の worktree は動かない。
- 相対パスの基準は、公式ドキュメントでは「プロジェクトの保存済みの canonical checkout」。実測（OpenCode v2.5.1、使い捨てリポジトリと XDG 4 変数の隔離、`opencode api --standalone worktree.create`。body は `{"projectID": ..., "name": ...}`）で、リポジトリのルート・サブディレクトリ・既存のリンク worktree の中の 3 か所から呼んだ結果、作成先はどれも `<main>/_/worktrees/<name>` だった。基準は cwd ではなく canonical checkout である。
- `opencode debug config --standalone` では、プロジェクトの設定ファイルのソースに `worktree.directory` が `_/worktrees` のまま残る（グローバルのソースは `null`）。未知キーは黙って捨てられるため、検証で確かめる（`verification.md`）。
- プロジェクトの設定は、グローバル設定の `worktree.directory` より優先される。
- `_/` が git に無視されていないと、worktree が未追跡として見える。`git -C "<target>" check-ignore -q _/worktrees/probe` で確かめ、無視されていなければ `.gitignore` か `.git/info/exclude` への追記を**提案するだけ**にする。
- worktree だけを断られたとき: 配置前に `worktree` キーを除いた設定を生成して置く（承認前に未承認の項目を書かない）。雛形はコメントなしの JSON なので `jq 'del(.worktree)' "${ASSETS}/opencode/opencode.jsonc" > "${TARGET}/opencode.jsonc"` で作れる。いったん配置して後から消す手順は使わない（`opencode.jsonc` への `edit` は deny されるためエージェントは消せず、`update-opencode` の `--scope rules` は既存キーを削除しない）。
