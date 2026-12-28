# 経路 B: 退避と案内（Codex のセッション内で書き込めないとき）

Step 5 の経路 A（承認による昇格）が拒否された・要求できなかったときだけ読む。生成物を書き込み可能な `<target>/_/codex-setup/` に書き、移動と導入のコマンドをユーザーに提示して実行してもらう。守る条件（既存の退避先は使わない・自分が作ったファイルだけを消す・`rm -rf` を使わない・ユーザーの実行完了まで Step 6 へ進まない等）は SKILL.md の Step 5 に要約がある。`<target>` は対象リポジトリのルート、`<skill-dir>` は SKILL.md があるディレクトリ。

## 1. 退避先へ書く

```bash
STAGE="<target>/_/codex-setup"
ASSETS="<skill-dir>/assets"

# 既に存在する退避先は以前の作業や利用者のファイルを含み得るため使わない（ユーザーに確認して中断する）
[ ! -e "${STAGE}" ] || { echo "退避先が既に存在する: ${STAGE}"; exit 1; }
mkdir -p "${STAGE}/.codex/hooks" "${STAGE}/.codex/rules" "${STAGE}/.codex/agents"
cp "${ASSETS}/hooks/agent-guard.sh" "${ASSETS}/hooks/codex-pretooluse.sh" \
   "${ASSETS}/hooks/codex-session-start.sh" "${STAGE}/.codex/hooks/"
cp "${ASSETS}/codex/hooks.json" "${STAGE}/.codex/hooks.json"
cp "${ASSETS}/codex/rules/agent-guard.rules" "${STAGE}/.codex/rules/"
cp "${ASSETS}/codex/agents/"*.toml "${STAGE}/.codex/agents/"
```

`AGENTS.md` はリポジトリ直下で書き込める場合が多いため、Step 4-2 のとおり直接書く。書き込めない場合だけ、
`--target` を `${STAGE}/AGENTS.md` にして書き、移動を案内する（既存の AGENTS.md があるときは上書き移動せず、
利用者に `agents-md-block.sh` の実行を案内する）。

## 2. 既存の `.codex/` があるとき

Step 4-1 が途中まで成功してから 4-4 で拒否された場合など、`<target>/.codex/` が既にあることがある。
このとき `mv _/codex-setup/.codex .codex` はしない（`.codex/.codex/` に入り反映されない）。
ディレクトリ単位では動かさず、ファイル単位で次の分岐にする。移動前に必ず宛先の有無を確認し、`mv -n` には頼らない
（BSD と GNU で戻り値が異なる）。

| 宛先の状態 | 動作 |
|-----------|------|
| 無い | 宛先の親を作って移動する |
| 有り・内容が同一 | 退避側のファイルを捨てる |
| 有り・内容が異なる | 移動せず差分を提示し、上書きするかを利用者が判断する（agent ファイルは既存を保持してスキップし、退避側のファイルは削除する。失敗には数えない） |

## 3. 反映（ユーザーが実行する）

ユーザーに提示するコマンド（ユーザー自身が、権限のある端末で実行する）。

```bash
cd "<target>"
rc=0
place() {   # $1=退避側のファイル $2=宛先。移動または同一なら 0、差分ありなら 1
  [ -e "$1" ] || return 0   # 退避側が無い（配置済み）なら何もしない
  if [ ! -e "$2" ]; then
    mkdir -p -- "$(dirname -- "$2")" && mv -- "$1" "$2"
  elif cmp -s -- "$1" "$2"; then
    rm -f -- "$1"
  else
    echo "差分あり（移動しない）: $2"; diff -u -- "$2" "$1"; return 1
  fi
}
S="_/codex-setup/.codex"
for f in agent-guard.sh codex-pretooluse.sh codex-session-start.sh; do
  place "${S}/hooks/${f}" ".codex/hooks/${f}" && chmod +x ".codex/hooks/${f}" || rc=1
done
place "${S}/hooks.json" ".codex/hooks.json" || rc=1
place "${S}/rules/agent-guard.rules" ".codex/rules/agent-guard.rules" || rc=1
for a in "${S}/agents/"*.toml; do
  [ -e "${a}" ] || continue
  d=".codex/agents/$(basename -- "${a}")"
  if [ -e "${d}" ] && ! cmp -s -- "${a}" "${d}"; then
    echo "既存を保持（スキップ・退避側は削除）: ${d}"   # 利用者の編集を守る。失敗には数えない
    rm -f -- "${a}"   # 退避側は不要。残すと後始末の rmdir が失敗する
  else
    place "${a}" "${d}" || rc=1
  fi
done
[ "${rc}" -eq 0 ] || echo "差分のあるファイルは未反映。内容を確認し、上書きするなら手動で mv する"

# ワークフロースキルの導入（未導入のものだけ -s を付ける）
SKILLS_CLI_VERSION="1.12.2"   # Step 4-4 と同じ固定版
skill_args=()
for s in create-commit create-pr create-issue implement-issue implement-issue-tree \
         implement-review implement-review-pr update-docs comment-code manage-worktrees dev-principles decide-before-ask; do
  [ -e ".agents/skills/${s}" ] || skill_args+=(-s "${s}")
done
if [ "${#skill_args[@]}" -eq 0 ]; then :
elif node -e 'process.exit(JSON.parse(require("fs").readFileSync("skills-lock.json","utf8")).version===1?0:1)' 2>/dev/null; then
  echo "エラー: skills-lock.json が version 1。add は lock 全体を書き換えるため停止する。先に同期 PR か skills@${SKILLS_CLI_VERSION} update で version 2 へ移行する（update は手元の改変を上書きし得るので差分を確認する）。" >&2
else
  npx --yes "skills@${SKILLS_CLI_VERSION}" add Fandhe-AI/agent-cli-skills "${skill_args[@]}" -a codex -a opencode -y
fi
```

## 4. 後始末

```bash
# 自分が作ったパスだけを 1 つずつ消し、深い方から rmdir する（空でなければ rmdir は失敗して残る）
# AGENTS.md は、退避先へ書いた場合だけ存在する
rm -f -- "<target>/_/codex-setup/AGENTS.md"
rmdir "<target>/_/codex-setup/.codex/hooks" "<target>/_/codex-setup/.codex/rules" \
      "<target>/_/codex-setup/.codex/agents" "<target>/_/codex-setup/.codex" 2>/dev/null
rmdir "<target>/_/codex-setup" 2>/dev/null
rmdir "<target>/_" 2>/dev/null
```
