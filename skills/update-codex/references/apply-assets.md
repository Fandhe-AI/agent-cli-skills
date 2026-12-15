# Step 4-1: hooks スクリプト・rules・agents の配置コマンド

承認された項目があるときだけ読む。`<skill-dir>` は SKILL.md があるディレクトリ、`<target>` は対象リポジトリのルート。配列には Step 3 で承認された名前だけを入れる。許可リスト（`case`）に無い名前は警告して処理しない。

```bash
ASSETS="<skill-dir>/assets"
TARGET="<target>"

mkdir -p "${TARGET}/.codex/hooks" "${TARGET}/.codex/rules" "${TARGET}/.codex/agents"

# Step 3 で承認されたファイル名だけを列挙する（例は全件承認の場合。見送ったものは配列から外す・空にしてよい）
approved_hooks=(agent-guard.sh codex-pretooluse.sh codex-session-start.sh)
approved_rules=(agent-guard.rules)
approved_agents=(researcher implementer reviewer)   # 「なし」の標準 agent だけを入れる

for f in "${approved_hooks[@]}"; do
  case "${f}" in
    agent-guard.sh|codex-pretooluse.sh|codex-session-start.sh) ;;
    *) echo "警告: 標準のhookに無い名前のため処理しない: ${f}" >&2; continue ;;
  esac
  cp "${ASSETS}/hooks/${f}" "${TARGET}/.codex/hooks/${f}"
  chmod +x "${TARGET}/.codex/hooks/${f}"
done
for f in "${approved_rules[@]}"; do
  case "${f}" in
    agent-guard.rules) ;;
    *) echo "警告: 標準のrulesに無い名前のため処理しない: ${f}" >&2; continue ;;
  esac
  cp "${ASSETS}/codex/rules/${f}" "${TARGET}/.codex/rules/${f}"
done
# agent は既存の同名ファイルを上書きしない（既存なら飛ばす）
for a in "${approved_agents[@]}"; do
  case "${a}" in
    researcher|implementer|reviewer) ;;
    *) echo "警告: 標準 agent に無い名前のため処理しない: ${a}" >&2; continue ;;
  esac
  dst="${TARGET}/.codex/agents/${a}.toml"
  [ -e "${dst}" ] || cp "${ASSETS}/codex/agents/${a}.toml" "${dst}"
done
```
