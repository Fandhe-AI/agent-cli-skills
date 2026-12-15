# SSRF（原文）

`.claude/rules/security.md` の「SSRF」節の原文を逐語で移した。rule 本体は要点だけを持つ。

## SSRF（Server-Side Request Forgery）

`WebFetch` ツールを使用する場合:

- 許可ドメインを明示する（例: `github.com`・`docs.github.com`）
- ユーザー入力の URL をそのまま `WebFetch` に渡さない
- 内部ネットワーク・特殊用途アドレスへのアクセスを禁止する:
  - プライベート IP（RFC 1918 全域: `10.0.0.0/8`・`172.16.0.0/12`・`192.168.0.0/16`）
  - loopback（`localhost`・`127.0.0.0/8`・IPv6 `::1`）
  - link-local（`169.254.0.0/16`・IPv6 `fe80::/10`）・IPv6 ULA（`fc00::/7`）
  - クラウドメタデータエンドポイント（`169.254.169.254`・`metadata.google.internal` 等）
- 上記の拒否はホスト名の字面だけでなく、**名前解決後の IP とリダイレクト先の URL** にも同じ基準で適用する（DNS リバインディング・リダイレクト経由の迂回を防ぐ）
