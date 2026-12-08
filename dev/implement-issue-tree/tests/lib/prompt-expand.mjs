// プロンプト取得の呼び出し文（promptCallText の出力）を、prompts/<name>.md の本文へ展開するテスト補助（Issue #1186）。
// src 形（sha256 が目印 @@PROMPT_SHA256:<name>@@）と dist 形（16 進 64 桁。ファイルと照合し、食い違えば throw）の両方を扱う。
// トークンの導出はビルダーの promptToken が唯一の定義で、ここでは再実装しない。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promptToken, PROMPTS_DIR } from '../../scripts/build-workflow.mjs'

export { PROMPTS_DIR }
export const TOKEN_LABEL = '読了トークン（promptToken に返す値）: '
const TOKEN_RE = /^読了トークン（promptToken に返す値）: ([0-9a-f]{16})\n$/m
const CMD_RE = /^bash '[^'\n]*\/scripts\/run-verified\.sh' --prompt (@@PROMPT_SHA256:([a-z0-9][a-z0-9-]*)@@|[0-9a-f]{64}) ([a-z0-9][a-z0-9-]*)$/
const OPEN_RE = /^==== \{\{([a-z][a-zA-Z0-9]*)\}\} ====$/

/** 本文（改行で終わる）の末尾に正しいトークン行を付けたファイル内容を返す（fixture 作成用） */
export function promptFileText(body) {
  if (!body.endsWith('\n')) throw new Error('本文は改行で終える')
  return `${body}${TOKEN_LABEL}${promptToken(body)}\n`
}

/**
 * text 中の取得の呼び出し（前置き 1 行・コマンド行・値の区画）を展開後の本文に差し替える。呼び出しが無ければ text をそのまま返す。
 * 戻り値の token はファイル末尾のトークン（呼び出しが無ければ null）。promptsDir の既定は実リポジトリの prompts/（環境変数 IIT_TEST_PROMPTS_DIR でテストが差し替える）。
 */
export function expandPromptCall(text, { promptsDir = process.env.IIT_TEST_PROMPTS_DIR ?? PROMPTS_DIR } = {}) {
  const lines = text.split('\n')
  const ci = lines.findIndex((l) => CMD_RE.test(l))
  if (ci < 0) return { text, token: null }
  const m = CMD_RE.exec(lines[ci])
  const name = m[3]
  if (m[2] !== undefined && m[2] !== name) throw new Error(`目印の名前とコマンドの名前が違う: ${m[2]} / ${name}`)
  const buf = readFileSync(join(promptsDir, `${name}.md`))
  if (m[2] === undefined && createHash('sha256').update(buf).digest('hex') !== m[1]) throw new Error(`prompts/${name}.md の sha256 がコマンド行と一致しない`)
  const body = buf.toString('utf8')
  const vars = {}
  let end = ci + 1
  for (;;) {
    const o = end < lines.length ? OPEN_RE.exec(lines[end]) : null
    if (!o) break
    const close = lines.indexOf(`==== {{/${o[1]}}} ====`, end + 1)
    if (close < 0) throw new Error(`値の区画が閉じていない: ${o[1]}`)
    vars[o[1]] = lines.slice(end + 1, close).join('\n')
    end = close + 1
  }
  const start = ci > 0 && lines[ci - 1].startsWith('【プロンプト取得】') ? ci - 1 : ci
  const expanded = body.replace(/\{\{([a-z][a-zA-Z0-9]*)\}\}/g, (all, k) => (Object.hasOwn(vars, k) ? vars[k] : all)).replace(/\n$/, '')
  const t = TOKEN_RE.exec(body)
  return { text: [...lines.slice(0, start), expanded, ...lines.slice(end)].join('\n'), token: t ? t[1] : null }
}

/** 素のオブジェクトの応答に、展開で得たトークンを足す（promptToken を自分のキーに持つ応答は触らない。欠かせる・誤らせる試験は promptToken: undefined などを明示する） */
export function withPromptToken(reply, token) {
  if (token && typeof reply?.then === 'function') return reply.then((r) => withPromptToken(r, token))
  return token && reply && typeof reply === 'object' && !Array.isArray(reply) && !Object.hasOwn(reply, 'promptToken') ? { ...reply, promptToken: token } : reply
}

/** prompts/<name>.md の末尾の読了トークン（生成物に埋め込まれる期待値と同じ） */
export function promptFileToken(name, promptsDir = PROMPTS_DIR) {
  const t = TOKEN_RE.exec(readFileSync(join(promptsDir, `${name}.md`), 'utf8'))
  if (!t) throw new Error(`prompts/${name}.md に読了トークン行が無い`)
  return t[1]
}

/** fix.md の展開後の本文から、もう一方のモードだけの節（`値 mode が <mode> のとき:` から次の `共通:` または別モードの見出しの手前まで）を除く */
export function withoutModeSection(text, mode) {
  return text.replace(new RegExp(`^値 mode が ${mode} のとき:\\n[\\s\\S]*?(?=^(?:共通|値 mode が \\w+ のとき):)`, 'gm'), '')
}
