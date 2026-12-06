// 保存済みの状態ファイルを持つランの偽の応答（state:load と state:load-verify）。runScript の override から使う。
// ファイル名が `*.test.mjs` に一致しないため node --test の glob には拾われない（テストが import するライブラリ）。
import { importDefinitions } from './stub-run.mjs'
import { stateVerifyReply } from './signed-output.mjs'
import { noNote } from './state-project.mjs'

const h = await importDefinitions(['sha256Hex', 'canonicalJson'], 'saved-state')

/** saved: 項目番号（文字列キー）→ 状態の項目。ホストの照合（note を除いた射影のハッシュ）を通る応答を返す関数 (label, prompt) => 応答か undefined */
export function savedStateOverride(saved) {
  const keys = Object.keys(saved).sort()
  const verify = {
    fileExists: true,
    hashes: Object.fromEntries(keys.map((k) => [k, h.sha256Hex(h.canonicalJson(noNote(saved[k])))])),
    noteHashes: Object.fromEntries(keys.map((k) => [k, typeof saved[k]?.note === 'string' ? h.sha256Hex(saved[k].note) : ''])),
    keysSha256: h.sha256Hex(h.canonicalJson(keys)),
    keysCount: keys.length,
    highWaterBytes: 0,
    highWaterVersion: 2,
  }
  return (label, prompt) => {
    if (label === 'state:load') return { ok: true, fileExisted: true, items: structuredClone(saved), highWaterBytes: 0, highWaterVersion: 2 }
    if (label === 'state:load-verify') return stateVerifyReply(prompt, verify)
    return undefined
  }
}
