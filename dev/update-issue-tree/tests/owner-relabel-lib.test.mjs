// owner-relabel-lib.test.mjs — `## 前提` 節の判定と追記の純粋関数（owner-relabel-lib.sh）の表の単体検査。
//
// gh も時刻も使わない関数なので、bash で source して本文ファイルを渡し、戻り値と出力を直接見る。
// 追記は「既存の行を 1 行も失わない」ことを、出力から追記した行を除いた結果が入力と一致するかで確かめる。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackTmp } from './lib/tmp-track.mjs'

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills', 'update-issue-tree', 'scripts', 'owner-relabel-lib.sh')
const dir = trackTmp(mkdtempSync(join(tmpdir(), 'owner-relabel-lib-')))
let seq = 0

// fn: declared | missing | add。bash は PATH 上のもの（5.x）と /bin/bash（3.2）の両方で同じ結果になる。
function call(fn, body, nums, bash = 'bash') {
  const f = join(dir, `body${seq++}.md`)
  writeFileSync(f, body)
  const r = spawnSync(bash, ['-c', 'source "$1" && "orl_$2" "$3" "$4"', '_', LIB, fn, f, nums], { encoding: 'utf8' })
  return { rc: r.status, out: r.stdout, err: r.stderr }
}

const BASH = ['bash', '/bin/bash']

for (const bash of BASH) {
  const t = (name, fn) => test(`[${bash}] ${name}`, () => fn(bash))

  t('節が無ければ末尾へ節ごと足し、既存の行は変えない', (b) => {
    const body = '## 概要\n\n本文\n'
    assert.equal(call('declared', body, '12', b).rc, 1)
    const r = call('add', body, '12 34', b)
    assert.equal(r.rc, 0)
    assert.equal(r.out, '## 概要\n\n本文\n\n## 前提\n\n- #12\n- #34\n')
  })

  t('空の本文には節だけを作る', (b) => {
    assert.equal(call('add', '', '5', b).out, '## 前提\n\n- #5\n')
  })

  t('節があればその節の最後の項目の直後へ足し、後続の節を動かさない', (b) => {
    const body = '## 前提\n\n- #1\n\n## 変更内容\n\n- x\n'
    const r = call('add', body, '2', b)
    assert.equal(r.out, '## 前提\n\n- #1\n- #2\n\n## 変更内容\n\n- x\n')
  })

  t('節が空なら見出しの後ろへ空行を挟んで足す', (b) => {
    const r = call('add', '## 前提\n\n## 次\n', '9', b)
    assert.equal(r.out, '## 前提\n\n- #9\n\n## 次\n')
  })

  t('節の末尾が地の文なら空行を挟んで足す', (b) => {
    const r = call('add', '## 前提\n\n先に人の作業が要る。\n', '9', b)
    assert.equal(r.out, '## 前提\n\n先に人の作業が要る。\n\n- #9\n')
  })

  t('宣言済みの番号は足さず、未宣言の番号だけを足す（重複させない）', (b) => {
    const body = '## 前提\n\n- #12\n'
    assert.equal(call('declared', body, '12', b).rc, 0)
    assert.equal(call('missing', body, '12 34', b).out.trim(), '34')
    const r = call('add', body, '12 34', b)
    assert.equal(r.out, '## 前提\n\n- #12\n- #34\n')
    assert.equal(call('add', body, '12', b).out, body)
  })

  t('#12 は #123 と区別する（前方一致で宣言済みと誤判定しない）', (b) => {
    const body = '## 前提\n\n- #123\n'
    assert.equal(call('declared', body, '12', b).rc, 1)
    assert.equal(call('add', body, '12', b).out, '## 前提\n\n- #123\n- #12\n')
  })

  // 許可リスト方式: 数えるのは「行頭 3 字以内の空白 + -/*/+ + 空白 + #N + 行末までの空白」の行だけ。番号以外の文字がある行は
  // 除外語かどうかを問わず数えない（語を個別に追うと、case folding の字のように漏れが出る）。
  t('番号以外の文字がある行は宣言に数えない（除外語・説明文・何であっても。許可リスト）', (b) => {
    for (const line of ['- #12 （関連）', '- #12 参考', '- #12 optional', '- #12 see also', '- #12 note about x', '- #12 日本語の説明 é', '- #12 optıonal', '- #12 İ', '- #12 <!-- 手順書 -->']) {
      assert.equal(call('declared', `## 前提\n\n${line}\n`, '12', b).rc, 1, line)
      // 数えなかった番号は独立した行として追記され、読み直しで宣言済みになる
      const out = call('add', `## 前提\n\n${line}\n`, '12', b).out
      assert.equal(out, `## 前提\n\n${line}\n- #12\n`, line)
      assert.equal(call('declared', out, '12', b).rc, 0, line)
    }
  })

  t('行頭の箇条書きだけを宣言とみなす（地の文中の #N は数えない）', (b) => {
    assert.equal(call('declared', '## 前提\n\n#12 を先に片付ける\n', '12', b).rc, 1)
    assert.equal(call('declared', '## 前提\n\n- 先に #12\n', '12', b).rc, 1)
    assert.equal(call('declared', '## 前提\n\n* #12\n', '12', b).rc, 0)
  })

  t('`## 前提条件` は別の節で、前提の節とみなさない', (b) => {
    const body = '## 前提条件\n\n- #12\n'
    assert.equal(call('declared', body, '12', b).rc, 1)
    assert.equal(call('add', body, '12', b).out, '## 前提条件\n\n- #12\n\n## 前提\n\n- #12\n')
  })

  t('別の節に書かれた #N は前提に数えない', (b) => {
    assert.equal(call('declared', '## 前提\n\n- #1\n\n## 変更内容\n\n- #12\n', '12', b).rc, 1)
  })

  t('コードフェンス内の見出しを節と誤認しない（節が無いものとして末尾へ足す）', (b) => {
    const body = '## 概要\n\n```md\n## 前提\n\n- #12\n```\n'
    assert.equal(call('declared', body, '12', b).rc, 1)
    const r = call('add', body, '12', b)
    assert.equal(r.out, `${body}\n## 前提\n\n- #12\n`)
  })

  t('コードフェンス内の `- #N` は宣言に数えない', (b) => {
    const body = '## 前提\n\n```\n- #12\n```\n'
    assert.equal(call('declared', body, '12', b).rc, 1)
  })

  t('節の途中のフェンス内の見出しで節を打ち切らない', (b) => {
    const body = '## 前提\n\n- #1\n\n```\n## 例\n```\n\n- #2\n\n## 次\n'
    assert.equal(call('declared', body, '2', b).rc, 0)
    assert.equal(call('add', body, '3', b).out, '## 前提\n\n- #1\n\n```\n## 例\n```\n\n- #2\n- #3\n\n## 次\n')
  })

  t('~~~ のフェンスも同じに扱う', (b) => {
    assert.equal(call('declared', '## 前提\n\n~~~\n- #12\n~~~\n', '12', b).rc, 1)
  })

  t('閉じていないフェンスは何も出さず戻り値 4', (b) => {
    for (const fn of ['declared', 'missing', 'add']) {
      const r = call(fn, '## 前提\n\n```\n- #12\n', '12', b)
      assert.equal(r.rc, 4, fn)
      assert.equal(r.out, '', fn)
    }
  })

  t('`## 前提` が複数あれば戻り値 4（書き込み先を決められない）', (b) => {
    for (const fn of ['declared', 'add']) {
      const r = call(fn, '## 前提\n\n- #1\n\n## 前提\n\n- #2\n', '3', b)
      assert.equal(r.rc, 4, fn)
      assert.equal(r.out, '', fn)
    }
  })

  t('CRLF の本文では追記行も CRLF にし、既存の行の CR を保つ', (b) => {
    const body = '## 前提\r\n\r\n- #1\r\n\r\n## 次\r\n'
    assert.equal(call('declared', body, '1', b).rc, 0)
    assert.equal(call('add', body, '2', b).out, '## 前提\r\n\r\n- #1\r\n- #2\r\n\r\n## 次\r\n')
  })

  t('追記しても既存の行は 1 行も失われない（追記行を除くと入力と一致する）', (b) => {
    const body = '前置き\n\n# 見出し\n## 前提\n\n- #7\n文\n### 小見出し\n- x\n\n## 末尾\n- y'
    const r = call('add', body, '8 9', b)
    assert.equal(r.rc, 0)
    const kept = r.out.split('\n').filter((l) => !(l === '- #8' || l === '- #9'))
    // 追記時に足される空行は最大 1 つ。入力の行は順序を保って全部含まれる
    let j = 0
    for (const l of body.split('\n')) {
      while (j < kept.length && kept[j] !== l) j++
      assert.ok(j < kept.length, `行が失われた: ${JSON.stringify(l)}`)
      j++
    }
  })

  t('題名や本文のシェル特殊文字を含む行をそのまま保つ（展開しない）', (b) => {
    const body = '## 概要\n\n$(touch pwned) `id` "q" \'s\' ; rm -rf x\n'
    const r = call('add', body, '3', b)
    assert.ok(r.out.includes('$(touch pwned) `id` "q" \'s\' ; rm -rf x\n'))
  })
}

// ---- HTML コメント・宣言の形・CR・空の入力 ----
for (const bash of BASH) {
  const t = (name, fn) => test(`[${bash}] ${name}`, () => fn(bash))

  t('複数行の HTML コメント内の宣言を数えない', (b) => {
    const body = '<!--\n- #12\n-->\n## 概要\n'
    assert.equal(call('declared', body, '12', b).rc, 1)
    assert.equal(call('add', body, '12', b).out, `${body}\n## 前提\n\n- #12\n`)
    // 節の途中のコメント内の宣言は数えず、コメントの外の宣言は数える
    const mid = '## 前提\n\n<!--\n- #99\n-->\n- #12\n'
    assert.equal(call('declared', mid, '12', b).rc, 0)
    assert.equal(call('declared', mid, '99', b).rc, 1)
  })

  // declared-deps.sh はコメントを知らず、コメント内の見出しで節を閉じ、コメント内のフェンスで以降を隠す。
  // コメントとして読み飛ばすと節の範囲が食い違うので、複数行コメントの中に見出しかフェンス開始があれば止める。
  t('複数行コメントの中の見出し・フェンス開始は戻り値 4（何も出さない。add も書かない）', (b) => {
    const bodies = [
      '## 前提\n<!--\n## x\n-->\n- #5\n',
      '<!--\n## 前提\n-->\n## 前提\n\n- #5\n',
      '## 前提\n## 実装 <!--\n-->\n- #5\n', // コメントを開く行そのものが見出し
      '## 前提\n<!--\n```\n-->\n- #5\n',
      '## 前提\n<!--\n~~~\n-->\n- #5\n',
      '<!--\n```\n-->\n## 前提\n- #5\n', // 節より前のコメント
      '<!--\n~~~\n-->\n## 前提\n- #5\n',
      '## 前提\n<!--\n   ```ts\n-->\n- #5\n',
      '## 前提\n<!--\nx\n--> <!--\n## y\n-->\n- #5\n', // `-->` の後の再開
      '## 前提\n<!--\nx\n--> <!--\n```\n-->\n- #5\n',
      '## 前提\r\n<!--\r\n## x\r\n-->\r\n- #5\r\n',
    ]
    for (const body of bodies) {
      for (const fn of ['declared', 'missing', 'add']) {
        const r = call(fn, body, '5', b)
        assert.equal(r.rc, 4, `${fn} ${JSON.stringify(body)}`)
        assert.equal(r.out, '', `${fn} ${JSON.stringify(body)}`)
      }
    }
    // 陽性対照: 見出しもフェンスも含まないコメントは、複数行でも止まらない
    assert.equal(call('declared', '## 前提\n<!--\nメモ\n-->\n- #5\n', '5', b).rc, 0)
  })

  t('`-->` の後ろの `<!--` を次のコメントの開始として読む', (b) => {
    // 再開したコメントの中の宣言は数えない（再開を見落とすとコメントの外として 0 になる）
    assert.equal(call('declared', '## 前提\n<!--\nx\n--> <!--\n- #5\n-->\n', '5', b).rc, 1)
    assert.equal(call('declared', '## 前提\n<!--\nx\n--> <!-- y -->\n- #5\n', '5', b).rc, 0)
    // 再開したまま閉じなければ閉じ忘れ
    assert.equal(call('declared', '## 前提\n- #5\n<!--\nx\n--> <!--\ny\n', '5', b).rc, 4)
  })

  t('情報文字列にバッククォートを含む ``` もフェンスの開始（declared-deps.sh の fenceof と同じ）', (b) => {
    // 開始を見落とすと、フェンス内の `- #5` を宣言として数えてしまう。閉じていなければ止める
    assert.equal(call('declared', '## 前提\n```a`b\n- #5\n', '5', b).rc, 4)
    assert.equal(call('declared', '## 前提\n``` `x`\n- #5\n```\n', '5', b).rc, 1)
    assert.equal(call('declared', '## 前提\n``` `x`\n```\n- #5\n', '5', b).rc, 0)
    // 閉じは、同じ字で長さが足り、残りが ` ~ と空白だけ
    assert.equal(call('declared', '```\n```~\n- #5\n## 前提\n- #5\n', '5', b).rc, 0)
  })

  t('同じ行で閉じるコメントは通常の本文として扱う', (b) => {
    assert.equal(call('declared', '<!-- メモ -->\n## 前提\n\n- #12\n', '12', b).rc, 0)
    assert.equal(call('declared', '## 前提\n\n- #12 <!-- 手順書 -->\n', '12', b).rc, 1, '番号の後ろに字がある行は数えない')
    assert.equal(call('declared', '## 前提\n\n<!-- a --> <!-- b -->\n- #12\n', '12', b).rc, 0)
  })

  t('宣言の行頭インデントは 3 字以内（4 字・タブは宣言でない）', (b) => {
    assert.equal(call('declared', '## 前提\n\n   - #12\n', '12', b).rc, 0)
    assert.equal(call('declared', '## 前提\n\n    - #12\n', '12', b).rc, 1)
    assert.equal(call('declared', '## 前提\n\n\t- #12\n', '12', b).rc, 1)
    // 追記は宣言として数えられる位置・形に出る
    assert.equal(call('declared', call('add', '## 前提\n\n    - #12\n', '12', b).out, '12', b).rc, 0)
  })

  t('番号の後ろは行末までの空白だけ（`- #5 後`・`- #5)`・`- #5abc`・`- #5.1` は宣言でない）', (b) => {
    for (const line of ['- #5', '- #5 ', '- #5\t', '-\t#5', '   * #5  ', '+ #5']) {
      assert.equal(call('declared', `## 前提\n\n${line}\n`, '5', b).rc, 0, JSON.stringify(line))
    }
    assert.equal(call('declared', '## 前提\r\n\r\n- #5 \r\n', '5', b).rc, 0, 'CRLF と行末の空白')
    for (const line of ['- #5 後', '- #5)', '- #5,', '- #5\t後', '- #5abc', '- #5.1', '- #5.', '- #5-x', '- #5_', '-#5', '- 5', '- ##5']) {
      assert.equal(call('declared', `## 前提\n\n${line}\n`, '5', b).rc, 1, line)
    }
    // 宣言でない行しか無い本文へは、番号を新しい行として足す
    assert.equal(call('add', '## 前提\n\n- #5abc\n', '5', b).out, '## 前提\n\n- #5abc\n- #5\n')
  })

  t('LF を伴わない CR を含む本文は戻り値 4（CRLF は許す）', (b) => {
    for (const fn of ['declared', 'missing', 'add']) {
      for (const body of ['## 前提\r\r- #12\r', '## 前提\n\n- #1\rx\n- #12\n', '## 前提\r\n\r\n- #1\rx\r\n']) {
        const r = call(fn, body, '12', b)
        assert.equal(r.rc, 4, `${fn} ${JSON.stringify(body)}`)
        assert.equal(r.out, '', fn)
      }
    }
    assert.equal(call('declared', '## 前提\r\n\r\n- #12\r\n', '12', b).rc, 0)
  })

  // awk はレコード末尾の LF を外してから CR を落とすので、本文の最後の単独 CR（LF が続かない CR）は CRLF と同じに見える。
  // 追記の経路ではその CR の後ろに LF を補い、本文を書き換えてしまうので、awk に渡す前に末尾のバイトで止める。
  t('本文の末尾が単独 CR（LF が続かない）なら戻り値 4、CRLF で終わる本文と CR を含まない本文は通す', (b) => {
    const n = '12'
    const m = '34'
    for (const fn of ['declared', 'missing', 'add']) {
      for (const body of [`## 前提\r\n\r\n- #${n}\r`, `## 前提\n\n- #${n}\r`, `## 前提\n\n- #${n}\n\r`, `## 前提\n\n- #${n}\n\nあ\r`, `## 前提\n\n- #${n}\n\n\u0001\r`, `## 前提\n\n- #${n}\n\n\u007f\r`, `${'あ\n'.repeat(30000)}\r`, '\r']) {
        const r = call(fn, body, n, b)
        assert.equal(r.rc, 4, `${fn} ${JSON.stringify(body)}`)
        assert.equal(r.out, '', `${fn} ${JSON.stringify(body)}`)
        assert.match(r.err, /末尾/, `${fn} ${JSON.stringify(body)}`)
      }
    }
    // 陽性対照: 末尾が CRLF・LF・改行なし（CR なし）の本文は止めない
    assert.equal(call('declared', `## 前提\r\n\r\n- #${n}\r\n`, n, b).rc, 0)
    assert.equal(call('declared', `## 前提\n\n- #${n}`, n, b).rc, 0)
    assert.equal(call('add', `## 前提\r\n\r\n- #${n}\r\n`, m, b).out, `## 前提\r\n\r\n- #${n}\r\n- #${m}\r\n`)
  })

  // macOS の BSD awk は行を NUL で切り捨てる（`- #5\0 related` を `- #5` と読む）。依存抽出は NUL の後ろも読むので、
  // lib だけが宣言済みと判定する本文になる。NUL を含む本文は awk に渡す前に戻り値 4 で止める。
  t('NUL を含む本文は戻り値 4・何も出さない（awk が行を切り捨てて宣言済みと読まない）', (b) => {
    for (const fn of ['declared', 'missing', 'add']) {
      for (const body of ['## 前提\n- #5\0 related\n', '## 前提\0junk\n- #5\n', '\0', '## 前提\n- #5\n\0', '## 概要\0\n']) {
        const r = call(fn, body, '5', b)
        assert.equal(r.rc, 4, `${fn} ${JSON.stringify(body)}`)
        assert.equal(r.out, '', fn)
        assert.match(r.err, /NUL/, fn)
      }
    }
    // 陽性対照: NUL を除いた同じ本文は宣言済みになる（検査が本文全体を拒否していない）
    assert.equal(call('declared', '## 前提\n- #5\n', '5', b).rc, 0)
  })

  // NUL 以外の制御文字（CR を除く）は BSD awk も依存抽出もただの字として読み、行の区切りも変えない（差分テストで固定）。
  // 拒否はせず、番号以外の文字がある行として宣言に数えないだけ。
  t('NUL 以外の制御文字は止めず、それを含む行は宣言に数えない（追記すれば宣言済みになる）', (b) => {
    for (const ch of ['\x01', '\x08', '\x0b', '\x0c', '\x1b', '\x7f']) {
      const body = `## 前提\n- #5${ch}\n`
      assert.equal(call('declared', body, '5', b).rc, 1, JSON.stringify(ch))
      const r = call('add', body, '5', b)
      assert.equal(r.rc, 0, JSON.stringify(ch))
      assert.equal(r.out, `${body}- #5\n`, JSON.stringify(ch))
      assert.equal(call('declared', `## 前提\n${ch}\n- #5\n`, '5', b).rc, 0, `制御文字だけの行の後ろの宣言: ${JSON.stringify(ch)}`)
    }
  })

  t('番号の並びが空（空白だけを含む）なら宣言済みとせず戻り値 2・何も出さない', (b) => {
    for (const nums of ['', ' ', '  ']) {
      for (const fn of ['declared', 'missing', 'add']) {
        const r = call(fn, '## 前提\n\n- #12\n', nums, b)
        assert.equal(r.rc, 2, `${fn} ${JSON.stringify(nums)}`)
        assert.equal(r.out, '', fn)
      }
    }
    // 陽性対照: 番号があれば宣言済み
    assert.equal(call('declared', '## 前提\n\n- #12\n', '12', b).rc, 0)
  })

  t('awk 本体（ORL_AWK）が空なら失敗にする', (b) => {
    const f = join(dir, `body${seq++}.md`)
    writeFileSync(f, '## 前提\n\n- #12\n')
    for (const fn of ['declared', 'missing', 'add']) {
      const r = spawnSync(b, ['-c', 'source "$1" && ORL_AWK="" && "orl_$2" "$3" "$4"', '_', LIB, fn, f, '12'], { encoding: 'utf8' })
      assert.equal(r.status, 2, fn)
      assert.equal(r.stdout, '', fn)
    }
    const unset = spawnSync(b, ['-c', 'set -u; source "$1" && unset ORL_AWK && orl_declared "$2" 12', '_', LIB, f], { encoding: 'utf8' })
    assert.equal(unset.status, 2)
  })
}

// ---- 継続行を伴う項目・番号以外の文字がある項目を宣言に数えない ----
// 依存抽出（declared-deps.sh のフィルタ）は、項目の継続行を結合してコードスパンを取り除いてから除外語を判定し、jq の (?i) は
// Unicode の case folding を使う。lib は「宣言済みとした番号は必ず依存になる」側にだけずれるので、継続行を伴う項目と、
// 番号以外の文字がある項目は宣言に数えない（許可リスト）。数えないだけなので、不足は独立した `- #N` の追記で補い、読み直しで確認できる。
for (const bash of BASH) {
  const t = (name, fn) => test(`[${bash}] ${name}`, () => fn(bash))
  const H = '## 前提\n'

  t('継続行（字下げ・lazy・除外語・複数行）を伴う項目は宣言に数えない', (b) => {
    for (const text of [
      '- #5\n  続きの説明',
      '- #5\n続きの説明',
      '- #5\n    続き',
      '- #5\n\t続き',
      '- #5\n  続き 1\n  続き 2\n続き 3',
      '- #5\n  参考資料は別紙',
      '- #5\nsee also x',
      '- #5\n<!-- メモ -->',
      '- #6\n  続き\n- #5\n  続き',
    ]) {
      assert.equal(call('declared', `${H}${text}\n`, '5', b).rc, 1, text)
    }
  })

  t('継続行ではない行（空行・次の項目・引用・見出し・フェンス・節の末尾）が続く項目は宣言に数える', (b) => {
    for (const text of ['- #5', '- #5\n\n  続き', '- #5\n- #6', '- #5\n> 引用', '- #5\n## 次', '- #5\n```\nx\n```', '- #6\n  続き\n- #5']) {
      assert.equal(call('declared', `${H}${text}\n`, '5', b).rc, 0, text)
    }
    assert.equal(call('declared', '## 前提\r\n- #5\r\n\r\n  続き\r\n', '5', b).rc, 0, 'CRLF の空行も継続を閉じる')
    assert.equal(call('declared', '## 前提\r\n- #5\r\n  続き\r\n', '5', b).rc, 1, 'CRLF の継続行')
  })

  t('継続行を伴う項目へ追記すると、独立した項目が足され、読み直しで宣言済みになる（既存の行は変えない）', (b) => {
    const body = `${H}- #5\n  参考資料は別紙\n`
    const r = call('add', body, '5', b)
    assert.equal(r.rc, 0)
    assert.equal(r.out, `${body}\n- #5\n`)
    assert.equal(call('declared', r.out, '5', b).rc, 0)
    const lazy = call('add', `${H}- #5\n続き\n\n## 次\n`, '5 6', b)
    assert.equal(lazy.out, `${H}- #5\n続き\n\n- #5\n- #6\n\n## 次\n`)
    assert.equal(call('declared', lazy.out, '5 6', b).rc, 0)
  })

  t('バッククォートを含む項目の行は宣言に数えない（コードスパンを除いた結果が除外語になる形を拾えないため）', (b) => {
    for (const line of ['- #5 no`x`t', '- #5 関`x`連', '- #5 `x` を待つ', '- #5 `', '- #5 se`x`e also']) {
      assert.equal(call('declared', `${H}${line}\n`, '5', b).rc, 1, line)
    }
    assert.equal(call('add', `${H}- #5 no\`x\`t\n`, '5', b).out, `${H}- #5 no\`x\`t\n- #5\n`)
  })

  t('case folding の字・ドットなしの i・İ を含む行も、番号以外の文字がある行として宣言に数えない', (b) => {
    for (const line of ['- #5 ſee also', '- #5 unneceßary', '- #5 unneceẞary', '- #5 ﬆ', '- #5 \u212a', '- #5 ﬁ', '- #5 ﬃ', '- #5 optıonal', '- #5 İ', '- #5 İnone', '- #5 日本語の説明 é']) {
      assert.equal(call('declared', `${H}${line}\n`, '5', b).rc, 1, line)
      assert.equal(call('declared', call('add', `${H}${line}\n`, '5', b).out, '5', b).rc, 0, `追記後は宣言済み: ${line}`)
    }
  })
}

// ---- 依存宣言の件数の上界（orl_deps_bound） ----
// 数え方の各項を 1 つずつ固定する。実際の抽出件数を下回らないことは owner-relabel-differential.test.mjs が実物のフィルタで確かめる。
const BT = '\x60'
for (const bash of BASH) {
  test(`[${bash}] 依存宣言の件数の上界: 番号・タスク ID・前の工程を数え、同じものは 1 件、バッククォートに接するものは 1 つずつ数える`, () => {
    for (const [body, want] of [
      ['', 0],
      ['## 概要\n\n### 手順\n本文 2026-11-25 v1-2 utf-8 # 5\n', 0], // 見出しの #・日付・小文字の語は数えない
      ['- #1\n- #2、#3,#4\n関連 #5\n', 5], // 依存でない言及も数える（除外語を追わない）
      ['- #1 #1\n- #1\n', 1],
      ['```\n#1\n```\n<!-- #2 -->\n', 2], // フェンスとコメントの内側も数える
      ['#1and#2', 2],
      [`#${BT}a${BT}1 #${BT}b${BT}2`, 2], // 依存抽出はコードスパンを取り除いてつなぐので #1・#2 になる
      [`#1${BT}a${BT}2 #1${BT}a${BT}3`, 2], // #12・#13 になる（見た目の番号は 1 種類）
      ['AB-1 の後\n（AB-2-3）\n', 2],
      ['AB-1 AB-1\n', 1],
      ['xAB-1 AB-1x ab-1 A B-1\n', 1], // 前後に字が続くものはタスク ID の形でない（数えるのは B-1）
      [`AB${BT}x${BT}-1 AB-${BT}x${BT}2 の後`, 2], // AB-1・AB-2 になる
      [`AB-${BT}x${BT}1 AB-${BT}x${BT}1 AB-${BT}x${BT}1`, 3], // 同じ形でも 1 つずつ
      [`TASK${BT}a b${BT}-97${BT}-${BT}-6 の後`, 3], // TASK-97-6 になる（バッククォートを含む語は `-` の数だけ数えるので多めになる）
      [`AB-1${BT}AB-2 の後`, 2], // 組にならないバッククォートは ID の切れ目
      ['前の工程を受ける\n', 1],
      [`前${BT}x${BT}段を使う\n`, 1],
      [`前の工${BT}x${BT}程と前段\n`, 1],
      ['- #1\r\n- #2\r\nAB-1\r\n', 3],
    ]) {
      const r = call('deps_bound', body, '', bash)
      assert.equal(r.rc, 0, `${JSON.stringify(body)}: ${r.err}`)
      assert.equal(r.out, `${want}\n`, JSON.stringify(body))
    }
    // ファイルを読めなければ失敗する（0 件と言わない）
    const none = spawnSync(bash, ['-c', 'source "$1" && orl_deps_bound "$2"', '_', LIB, join(dir, 'nonexistent.md')], { encoding: 'utf8' })
    assert.notEqual(none.status, 0)
    assert.equal(none.stdout, '')
    // NUL を含む本文は数えない（BSD awk が行を NUL で切り捨て、後ろの番号を数え落とす）
    for (const body of ['#1\0#2 #3\n', '\0', 'x\n\0\n- #1\n']) {
      const r = call('deps_bound', body, '', bash)
      assert.notEqual(r.rc, 0, JSON.stringify(body))
      assert.equal(r.out, '', JSON.stringify(body))
    }
  })
}

// ---- 直接の循環の検査（orl_refers） ----
// 対象の番号は応答の number ではなく、呼び出し側が検証した --issue の値を受け取る。応答の number が 5.0 だと jq の tostring は
// "5.0" になり、本文の #5 を見落とす。
const refersOk = spawnSync('jq', ['--version']).status === 0
for (const bash of BASH) {
  test(`[${bash}] 直接の循環: 対象の番号は引数で受け取り、応答の number が 5.0 でも #5 を ref と判定する`, { skip: !refersOk && 'jq が無い' }, () => {
    const refers = (body, target, num) => {
      const p = join(dir, `prereq${seq++}.json`)
      const t = join(dir, `target${seq++}.json`)
      writeFileSync(p, `{"number":20,"body":${JSON.stringify(body)}}`)
      writeFileSync(t, target)
      const r = spawnSync(bash, ['-c', 'source "$1" && orl_refers "$2" "$3" "$4"', '_', LIB, p, t, num], { encoding: 'utf8' })
      return { rc: r.status, out: r.stdout }
    }
    for (const target of ['{"number":5.0,"title":"x"}', '{"number":5,"title":"x"}', '{"number":"5","title":"x"}', '{"title":"x"}']) {
      assert.deepEqual(refers('先に #5 を終える', target, '5'), { rc: 0, out: 'ref\n' }, target)
      assert.deepEqual(refers('先に #005 を終える', target, '5'), { rc: 0, out: 'ref\n' }, target)
      assert.deepEqual(refers('先に #50 を終える', target, '5'), { rc: 0, out: 'none\n' }, target)
    }
    // 番号が正整数でなければ判定できない（none と言わない）
    for (const num of ['', '0', '05', '5.0', 'x']) {
      const r = refers('#5', '{"number":5,"title":"x"}', num)
      assert.notEqual(r.rc, 0, JSON.stringify(num))
      assert.equal(r.out, '', JSON.stringify(num))
    }
  })
}

// ---- 実際の依存抽出（implement-issue-tree の declared-deps.sh のフィルタ）との一致 ----
// 読み直しの「前提を確認できた」が、実装側が依存として解釈する結果と食い違うと、ラベルを外したのに
// 依存が効かない issue ができる。追記した本文を本物のフィルタに通し、追記した番号が deps に出ることを確かめる。
// implement-issue-tree が同梱されていない配置（スキルを単体で導入した環境）では skip する。
const DEPS = join(dirname(LIB), '..', '..', 'implement-issue-tree', 'scripts', 'declared-deps.sh')
const jqOk = spawnSync('jq', ['--version']).status === 0

test('追記した前提は declared-deps.sh のフィルタが依存として抽出する', { skip: (!existsSync(DEPS) || !jqOk) && 'declared-deps.sh または jq が無い配置' }, () => {
  const filter = spawnSync('bash', [DEPS, '--print-filter'], { encoding: 'utf8' })
  assert.equal(filter.status, 0)
  const filterFile = join(dir, 'deps.jq')
  writeFileSync(filterFile, filter.stdout)
  const depsOf = (body) => {
    const r = spawnSync('jq', ['-c', '-f', filterFile], { input: JSON.stringify({ number: 5, body }), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout).deps
  }
  for (const body of [
    '',
    '## 概要\n\n手順書\n',
    '## 前提\n\n- #7\n\n## 次\nx\n',
    '## 前提\n\n先に人の作業が要る。\n',
    '## 概要\n\n```md\n## 前提\n- #99\n```\n',
    // 継続行・コードスパン・畳み込みの字を持つ項目の後ろへ足した前提も、独立した項目として依存に出る
    '## 前提\n\n- #20\n  参考資料は別紙\n',
    '## 前提\n\n- #20\n続き\n- #21 ſee also\n',
    '## 前提\n\n- #20 no`x`t\n- #21 `a\n  b`\n',
  ]) {
    const out = call('add', body, '20 21').out
    const deps = depsOf(out)
    assert.ok(deps.includes(20) && deps.includes(21), `追記した番号が依存に出ない: ${JSON.stringify(body)} → ${deps}`)
    assert.equal(call('declared', out, '20 21').rc, 0, '追記後の本文は宣言済みと判定される')
  }
  // コードフェンス内の番号は依存にならない（宣言済みとも数えない）
  assert.ok(!depsOf('## 概要\n\n```md\n## 前提\n- #99\n```\n').includes(99))
})
