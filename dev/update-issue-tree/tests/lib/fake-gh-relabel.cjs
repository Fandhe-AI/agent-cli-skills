#!/usr/bin/env node
// fake-gh-relabel.cjs — owner-relabel-apply.test.mjs が PATH の先頭に置く偽 gh（実物の gh・認証・ネットワークには届かない）。
//
// apply-owner-relabel.sh が呼ぶ 3 種類だけを答える。ほかは失敗させる:
//   gh api repos/{owner}/{repo}/issues/<n>           → $FAKE_DIR/issues/<n>.json（GET のたびに回数を数える）
//   gh issue edit <n> --body-file <f>                 → 本文を差し替える
//   gh issue edit <n> --remove-label <name>           → ラベルを外す
// 呼び出しは $FAKE_LOG へ JSON Lines で記録する。テストは書き込み系の呼び出しの有無と順序を、この記録で直接確かめる。
// 失敗・食い違いの注入は $FAKE_DIR/cfg.json で行う:
//   failGet: [n]            その番号の GET を失敗させる
//   failGetAfterRemove: n   ラベル除去の後の n の GET を失敗させる
//   failBodyEdit: true      本文の書き込みを失敗させる
//   storeBodyAs: string     書き込まれた本文を別の文字列で保存する（読み直しの不一致）
//   removeNoop: true        ラベル除去が成功終了してもラベルを残す
//   bodyAfterRemove: string ラベル除去と同時に本文を差し替える（前提が読めなくなる再現）
//   mutateOnGet: {n, at, set}  n の at 回目の GET で保存済みの issue に set を反映する（並行編集の再現）
'use strict'
const fs = require('node:fs')
const path = require('node:path')
// パイプへの write は非同期で、process.exit が未送出の分を捨てて出力が途中で切れる（Linux の 8192 B 級のパイプ）。同期書き込みにする
for (const st of [process.stdout, process.stderr]) st._handle?.setBlocking?.(true)

const dir = process.env.FAKE_DIR
const argv = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(argv) + '\n')
const cfgPath = path.join(dir, 'cfg.json')
const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {}
const stPath = path.join(dir, 'state.json')
const st = fs.existsSync(stPath) ? JSON.parse(fs.readFileSync(stPath, 'utf8')) : { gets: {}, removed: false }
const save = () => fs.writeFileSync(stPath, JSON.stringify(st))
const fileOf = (n) => path.join(dir, 'issues', `${n}.json`)
const load = (n) => JSON.parse(fs.readFileSync(fileOf(n), 'utf8'))
const fail = (m) => { process.stderr.write(`fake-gh-relabel: ${m}\n`); process.exit(1) }

let m
if (argv[0] === 'api' && argv.length === 2 && (m = /^repos\/\{owner\}\/\{repo\}\/issues\/([1-9][0-9]*)$/.exec(argv[1]))) {
  const n = Number(m[1])
  st.gets[n] = (st.gets[n] || 0) + 1
  if (cfg.mutateOnGet && cfg.mutateOnGet.n === n && cfg.mutateOnGet.at === st.gets[n] && fs.existsSync(fileOf(n))) {
    fs.writeFileSync(fileOf(n), JSON.stringify({ ...load(n), ...cfg.mutateOnGet.set }))
  }
  save()
  if ((cfg.failGet || []).includes(n)) fail('injected GET failure')
  if (st.removed && cfg.failGetAfterRemove === n) fail('injected GET failure after remove')
  if (!fs.existsSync(fileOf(n))) fail('HTTP 404')
  process.stdout.write(fs.readFileSync(fileOf(n), 'utf8'))
  process.exit(0)
}
if (argv[0] === 'issue' && argv[1] === 'edit' && /^[1-9][0-9]*$/.test(argv[2] || '')) {
  const n = Number(argv[2])
  const iss = load(n)
  if (argv[3] === '--body-file' && argv.length === 5) {
    if (cfg.failBodyEdit) fail('injected body edit failure')
    const body = fs.readFileSync(argv[4], 'utf8')
    iss.body = cfg.storeBodyAs !== undefined ? cfg.storeBodyAs : body
    fs.writeFileSync(fileOf(n), JSON.stringify(iss))
    process.exit(0)
  }
  if (argv[3] === '--remove-label' && argv.length === 5) {
    if (!cfg.removeNoop) iss.labels = iss.labels.filter((l) => l.name !== argv[4])
    if (cfg.bodyAfterRemove !== undefined) iss.body = cfg.bodyAfterRemove
    st.removed = true
    save()
    fs.writeFileSync(fileOf(n), JSON.stringify(iss))
    process.exit(0)
  }
}
fail(`unsupported: ${argv.join(' ')}`)
