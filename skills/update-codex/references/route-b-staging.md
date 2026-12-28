# 経路 B: 退避と案内（Codex のセッション内で書き込めないとき）

Step 5 の経路 A（承認による昇格）が拒否された・要求できなかったときだけ読む。承認済みの生成物を書き込み可能な `<target>/_/codex-setup/` に書き、移動とスキル導入のコマンドをユーザーに提示して実行してもらう。守る条件（既存の退避先は使わない・記録したパスだけを消す・`rm -rf` を使わない・ユーザーの実行完了まで Step 6 へ進まない等）は SKILL.md の Step 5 に要約がある。

## 1. 退避先へ書く

フェンス内の「Step 4-1 と同じ配列」は、`references/apply-assets.md` の配列を指す。

```bash
STAGE="<target>/_/codex-setup"
ASSETS="<skill-dir>/assets"

# 既に存在する退避先は以前の作業や利用者のファイルを含み得るため使わない（ユーザーに確認して中断する）
[ ! -e "${STAGE}" ] || { echo "退避先が既に存在する: ${STAGE}"; exit 1; }
mkdir -p "${STAGE}/.codex/hooks" "${STAGE}/.codex/rules" "${STAGE}/.codex/agents"
MANIFEST="${STAGE}/.created-paths"   # 作ったファイルの記録（後始末で使う）
: > "${MANIFEST}"

# 承認されたファイル名だけを列挙して退避先へ置く（Step 4-1 と同じ配列。見送ったものは外す）
approved_hooks=(agent-guard.sh codex-pretooluse.sh codex-session-start.sh)
approved_rules=(agent-guard.rules)
approved_agents=(researcher implementer reviewer)   # 「なし」の標準 agent だけ

for f in "${approved_hooks[@]}"; do
  case "${f}" in
    agent-guard.sh|codex-pretooluse.sh|codex-session-start.sh) ;;
    *) echo "警告: 標準のhookに無い名前のため処理しない: ${f}" >&2; continue ;;
  esac
  cp "${ASSETS}/hooks/${f}" "${STAGE}/.codex/hooks/${f}" && printf '%s\n' "${STAGE}/.codex/hooks/${f}" >> "${MANIFEST}"
done
for f in "${approved_rules[@]}"; do
  case "${f}" in
    agent-guard.rules) ;;
    *) echo "警告: 標準のrulesに無い名前のため処理しない: ${f}" >&2; continue ;;
  esac
  cp "${ASSETS}/codex/rules/${f}" "${STAGE}/.codex/rules/${f}" && printf '%s\n' "${STAGE}/.codex/rules/${f}" >> "${MANIFEST}"
done
for a in "${approved_agents[@]}"; do
  case "${a}" in
    researcher|implementer|reviewer) ;;
    *) echo "警告: 標準 agent に無い名前のため処理しない: ${a}" >&2; continue ;;
  esac
  cp "${ASSETS}/codex/agents/${a}.toml" "${STAGE}/.codex/agents/${a}.toml" && printf '%s\n' "${STAGE}/.codex/agents/${a}.toml" >> "${MANIFEST}"
done

# hooks.json: 既存のコピーに自エントリだけをマージする（既存が無ければテンプレートから作られる）
if [ -f "<target>/.codex/hooks.json" ]; then
  cp "<target>/.codex/hooks.json" "${STAGE}/.codex/hooks.json"
fi
bash "${ASSETS}/scripts/codex-hooks-merge.sh" \
  --target "${STAGE}/.codex/hooks.json" --template "${ASSETS}/codex/hooks.json"
printf '%s\n' "${STAGE}/.codex/hooks.json" >> "${MANIFEST}"
```

AGENTS.md を退避先へ書いた場合は、そのパス（`${STAGE}/AGENTS.md`）も `${MANIFEST}` に追記する。

`AGENTS.md` はリポジトリ直下で書き込める場合が多いため、Step 4-3 のとおり直接書く。書き込めない場合は、
既存の AGENTS.md を `${STAGE}/AGENTS.md` へコピーしてから `--target "${STAGE}/AGENTS.md"` で書き、置き換えを案内する。

## 2. 反映（ユーザーが実行する）

update では `<target>/.codex/` が既にある。したがって `mv _/codex-setup/.codex .codex` は使わない
（`.codex/.codex/` に入り反映されない）。ディレクトリ単位では動かさず、**承認済みのファイルだけ**をファイル単位で
次の分岐で反映する。ワイルドカードで全件を動かさず、移動前に必ず宛先の有無を確認する（`mv -n` には頼らない。
BSD と GNU で戻り値が異なる）。

| 宛先の状態 | 動作 |
|-----------|------|
| 無い | 宛先の親を作って移動する |
| 有り・内容が同一 | 退避側のファイルを捨てる |
| 有り・内容が異なる | 移動せず差分を提示する。承認済みの更新（hooks・rules・hooks.json）は、差分を確認した利用者が `APPLY_DIFF=1` を付けて再実行したときだけ置き換える。agent ファイルは利用者の編集を守るため、`APPLY_DIFF=1` でも置き換えず、退避側のファイルは削除する |

ユーザーに提示するコマンド（ユーザー自身が、権限のある端末で実行する）。配列には承認済みの名前だけを入れて渡す。

```bash
cd "<target>"
rc=0
place() {   # $1=退避側のファイル $2=宛先 $3=overwrite なら APPLY_DIFF=1 のとき差分ありでも置き換える
  [ -e "$1" ] || return 0   # 退避側が無い（反映済み）なら何もしない
  if [ ! -e "$2" ]; then
    mkdir -p -- "$(dirname -- "$2")" && mv -- "$1" "$2"
  elif cmp -s -- "$1" "$2"; then
    rm -f -- "$1"
  elif [ "${3:-}" = overwrite ] && [ "${APPLY_DIFF:-}" = 1 ]; then
    mv -f -- "$1" "$2"
  else
    echo "差分あり（移動しない）: $2"; diff -u -- "$2" "$1"; return 1
  fi
}
S="_/codex-setup/.codex"
approved_hooks=(agent-guard.sh codex-pretooluse.sh codex-session-start.sh)   # 承認済みだけに書き換える
approved_rules=(agent-guard.rules)
approved_agents=(researcher implementer reviewer)   # 承認された名前だけを入れる

for f in "${approved_hooks[@]}"; do
  case "${f}" in
    agent-guard.sh|codex-pretooluse.sh|codex-session-start.sh) ;;
    *) echo "警告: 標準のhookに無い名前のため処理しない: ${f}" >&2; continue ;;
  esac
  place "${S}/hooks/${f}" ".codex/hooks/${f}" overwrite && chmod +x ".codex/hooks/${f}" || rc=1
done
for f in "${approved_rules[@]}"; do
  case "${f}" in
    agent-guard.rules) ;;
    *) echo "警告: 標準のrulesに無い名前のため処理しない: ${f}" >&2; continue ;;
  esac
  place "${S}/rules/${f}" ".codex/rules/${f}" overwrite || rc=1
done
for a in "${approved_agents[@]}"; do
  case "${a}" in
    researcher|implementer|reviewer) ;;
    *) echo "警告: 標準 agent に無い名前のため処理しない: ${a}" >&2; continue ;;
  esac
  if [ -e "${S}/agents/${a}.toml" ] && [ -e ".codex/agents/${a}.toml" ] \
     && ! cmp -s -- "${S}/agents/${a}.toml" ".codex/agents/${a}.toml"; then
    echo "既存を保持（スキップ・退避側は削除）: .codex/agents/${a}.toml"   # 利用者の編集を守る。失敗には数えない
    rm -f -- "${S}/agents/${a}.toml"   # 退避側は不要。残すと後始末の rmdir が失敗する
  else
    place "${S}/agents/${a}.toml" ".codex/agents/${a}.toml" || rc=1
  fi
done
# hooks.json の更新を承認した場合だけ（マージ済みのコピーで置き換える）
place "${S}/hooks.json" ".codex/hooks.json" overwrite || rc=1
[ "${rc}" -eq 0 ] || echo "差分のあるファイルは未反映。内容を確認し、承認済みの更新なら APPLY_DIFF=1 で再実行する"

# 承認された未導入のワークフロースキルの追加（承認済みかつ未導入のものだけ -s を付ける）
SKILLS_CLI_VERSION="1.12.2"   # Step 4-4 と同じ固定版
# Step 3 で承認された未導入スキル名だけを入れる（承認結果からエージェントが埋める。
# 例: create-commit だけ承認したなら (create-commit)。全件を並べない・承認なしなら空にする）
approved_skills=(create-commit)
known_skills=" create-commit create-pr create-issue implement-issue implement-issue-tree implement-review implement-review-pr update-docs comment-code manage-worktrees dev-principles decide-before-ask "

skill_args=()
for s in "${approved_skills[@]}"; do
  case "${known_skills}" in
    *" ${s} "*) ;;
    *) echo "警告: 標準 12 スキルに無い名前のため処理しない: ${s}" >&2; continue ;;
  esac
  [ -e ".agents/skills/${s}" ] || skill_args+=(-s "${s}")
done
if [ "${#skill_args[@]}" -eq 0 ]; then :
elif node -e 'process.exit(JSON.parse(require("fs").readFileSync("skills-lock.json","utf8")).version===1?0:1)' 2>/dev/null; then
  echo "エラー: skills-lock.json が version 1。add は lock 全体を書き換えるため停止する。先に同期 PR か skills@${SKILLS_CLI_VERSION} update で version 2 へ移行する（update は手元の改変を上書きし得るので差分を確認する）。" >&2
else
  npx --yes "skills@${SKILLS_CLI_VERSION}" add Fandhe-AI/agent-cli-skills "${skill_args[@]}" -a codex -a opencode -y
fi
```

## 3. 後始末

```bash
STAGE="<target>/_/codex-setup"
MANIFEST="${STAGE}/.created-paths"
# 記録したパスだけを 1 件ずつ削除する（ワイルドカードで一括削除しない）
if [ -f "${MANIFEST}" ]; then
  while IFS= read -r p; do
    case "${p}" in "${STAGE}/"*) rm -f -- "${p}" ;; esac   # 退避先の外は消さない
  done < "${MANIFEST}"
  rm -f -- "${MANIFEST}"
fi
rmdir "${STAGE}/.codex/hooks" "${STAGE}/.codex/rules" "${STAGE}/.codex/agents" "${STAGE}/.codex" 2>/dev/null
rmdir "${STAGE}" 2>/dev/null
rmdir "<target>/_" 2>/dev/null
```
