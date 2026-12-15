# 5-3 ガード・plugin・agents の配置コマンド

update-opencode の SKILL.md から移した詳細。該当する節だけを読む（見出しを grep して offset/limit で読む）。
`ASSETS`・`TARGET` と `approved_*` 配列は Step 4 で承認された項目に合わせてエージェントが埋める。

## 5-3 の配置コマンド

```bash
ASSETS="<skill-dir>/assets"
TARGET="<target>"

# Step 4 で承認された項目の名前だけをエージェントが埋める（承認なしなら空のまま。全件を並べない）。
# approved_add: 不在のガード・plugin の追加（名前は guard / plugin）
# approved_replace: 差分があり、差し替え（上書き）が承認されたガード・plugin（名前は guard / plugin）
# approved_agents: 不在の標準 agent の追加（名前は researcher / implementer / reviewer）
# 例: ガードの追加と researcher だけ承認したなら approved_add=(guard) approved_agents=(researcher)
approved_add=()
approved_replace=()
approved_agents=()

# place <guard|plugin> <add|replace>: add は不在のときだけ配置し、replace は上書きする
place() {
  local src dst
  case "$1" in
    guard)  src="${ASSETS}/hooks/agent-guard.sh"; dst="${TARGET}/.opencode/hooks/agent-guard.sh" ;;
    plugin) src="${ASSETS}/opencode/plugins/agent-guard/index.js"; dst="${TARGET}/.opencode/plugins/agent-guard/index.js" ;;
    *) echo "警告: ガード・plugin に無い名前のため処理しない: $1" >&2; return 0 ;;
  esac
  if [ "$2" = add ] && [ -e "${dst}" ]; then
    echo "既存のため追加しない（差し替えは approved_replace で承認する）: $1"; return 0
  fi
  mkdir -p "$(dirname "${dst}")" && cp "${src}" "${dst}" || return 1
  if [ "$1" = guard ]; then chmod +x "${dst}"; fi
  echo "配置した: $1 ($2)"
}
for k in "${approved_add[@]}"; do place "${k}" add; done
for k in "${approved_replace[@]}"; do place "${k}" replace; done

for a in "${approved_agents[@]}"; do
  case "${a}" in
    researcher|implementer|reviewer) ;;
    *) echo "警告: 標準 agent に無い名前のため処理しない: ${a}" >&2; continue ;;
  esac
  mkdir -p "${TARGET}/.opencode/agents"
  # 既存は上書きしない（不在のものだけ追加する）
  [ -e "${TARGET}/.opencode/agents/${a}.md" ] || cp "${ASSETS}/opencode/agents/${a}.md" "${TARGET}/.opencode/agents/${a}.md"
done
```
