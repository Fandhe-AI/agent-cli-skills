// 書き出す文の秘密情報の検出とメールアドレスの置き換え。import に副作用は無い。
// - パターンは create-commit Step 2 (a) と同じ考え方。プレースホルダの除外はしない（伏せすぎる側へ倒す）
// - 検出は網羅的でない。量指定子には上限を付ける（ReDoS 対策）
// 詳細: ../../references/extract-decisions.md

/** 秘密情報と判定するパターン。1 つでも一致すれば文全体を伏せる。 */
const SECRET_PATTERNS = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,200}/,
  /gh[pousr]_[A-Za-z0-9]{20,200}/,
  /github_pat_[A-Za-z0-9_]{20,200}/,
  /AKIA[0-9A-Z]{16}/,
  /xox[baprs]-[A-Za-z0-9-]{1,200}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY/,
  // JWT は 2 つ目の区切りまでで判定する。
  /eyJ[A-Za-z0-9_=-]{8,4096}\.eyJ[A-Za-z0-9_=-]{8}/,
  /[a-zA-Z][a-zA-Z0-9+.-]{0,30}:\/\/[^\s/@:]{1,2000}:[^\s/@]{1,2000}@/,
  // 代入形（鍵名 + 区切り + 値）。
  /(?:password|passwd|secret|client_secret|api_?key|[a-z_]{0,40}token|aws_secret_access_key|private_?key)["'`]?\s{0,20}[:=]\s{0,20}\S{8}/i,
]

const EMAIL = /[A-Za-z0-9._%+-]{1,256}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g
export const EMAIL_MARK = '[メールアドレス]'

/** 文を検査する。
 * - 戻り値: 秘密情報があれば `{ secret: true, text: null }`。無ければメールアドレスを置き換えた text */
export function mask(value) {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(value))) return { secret: true, text: null }
  return { secret: false, text: value.replace(EMAIL, EMAIL_MARK) }
}

// 偽の値は連結で組み立てる（リテラルだとコミット時の検査に掛かる）。
const FILL = 'a1B2'.repeat(10)
export const FAKE_SECRETS = Object.freeze([
  ['s', 'k-', FILL],
  ...['p', 'o', 'u', 's', 'r'].map((kind) => ['gh', `${kind}_`, FILL]),
  ['github', '_pat_', FILL],
  ['AK', 'IA', 'ABCD'.repeat(4)],
  ...['b', 'a', 'p', 'r', 's'].map((kind) => ['xo', `x${kind}-`, '0000-fake']),
  ['AI', 'za', FILL.slice(0, 35)],
  ...['', 'RSA ', 'EC ', 'OPENSSH ', 'PGP '].map((kind) => ['BEGIN ', kind, 'PRIVATE', ' KEY']),
  ['ey', 'J', FILL, '.ey', 'J', FILL, '.', FILL],
  ['postgres:', '//user', ':', 'pw@host/db'],
  ...[
    'password', 'passwd', 'secret', 'client_secret', 'api_key', 'apikey', 'GITHUB_TOKEN',
    'aws_secret_access_key', 'private_key', 'privatekey',
  ].map((name) => [name, '=', FILL]),
  ['"token', '": "', FILL],
].map((parts) => parts.join('')))

const FAKE_EMAIL = ['someone', '@', 'example.invalid'].join('')
const PLAIN = [
  'CI が全て成功したら squash でマージする',
  // sk- の直前が英数字の語は伏せない。
  ['task', '-run-the-whole-suite-before-merging を実行する'].join(''),
  'トークンの更新手順を確認する',
  'owner/repo の main へ直接 push しない',
]

/** mask が偽の値を伏せ、普通の文を変えないことを確かめる。1 つでも外れたら例外。 */
export function assertMaskWorks(candidate) {
  const hidden = FAKE_SECRETS.every((sample) => {
    const result = candidate(`例 ${sample} 以上`)
    return result?.secret === true && result.text === null
  })
  const replaced = candidate(`連絡先 ${FAKE_EMAIL} へ`)
  const kept = PLAIN.every((text) => {
    const result = candidate(text)
    return result?.secret === false && result.text === text
  })
  if (!hidden || !kept || replaced?.secret !== false || replaced.text !== `連絡先 ${EMAIL_MARK} へ`) {
    throw new Error('マスクの自己テストに失敗した')
  }
}
