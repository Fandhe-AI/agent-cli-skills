// gh-issue-stub.mjs — apply-owner-relabel.sh の回帰テスト用に、実 API を叩かず `gh` を差し替える。
//
// gh-stub.mjs は付け替え（親リンク）専用で、本文とラベルを返さない。こちらは issue の本文・ラベルの
// 取得（gh api .../issues/N）と、本文の書き込み（gh issue edit --body-file）・ラベルの除去
// （gh issue edit --remove-label）を状態ファイルで再現する。テストは呼び出しログ（calls.log。
// 1 呼び出し 1 行の `$*`）に対して、書き込みの有無と順序を直接アサートする。
//
// 状態（すべて一時ディレクトリ内のファイル。作る一時ディレクトリは tmp-track.mjs が終了時に消す）:
//   issue_<n>.json   issue の基底 JSON。対象は body と labels をテストが差し替える
//   labels           対象の現在のラベル（1 行 1 件）。--remove-label が実際に消す
//   edited.body      --body-file で書かれた本文。以降の取得はこれを返す
//   get_<k>.body     対象の k 回目の取得だけが返す本文（並行編集・読み直しの再現。k は 1 始まり）
//   readback.body    本文の書き込み後の取得が返す本文（書いたはずの前提が確認できない状況の再現）
//   edit.fail / label.fail / label.stuck / fetch_<n>.fail / get_<k>.fail  各失敗の再現（label.stuck は除去が成功扱いで実は消えない）
//   label.failafter  --remove-label がラベルを消したうえで非ゼロを返す（反映後に通信が切れた状況の再現。label.fail は消さずに非ゼロ）
//   subs_<n>.json / subs_<n>.fail  `gh api .../issues/<n>/sub_issues?per_page=100&page=<k>` の応答（1 ページ目。k ページ目は subs_<n>.p<k>.json、無ければ []）と失敗。
//                  sub_issues の取得は対象の取得回数（get.count）に数えない
//   sub_total      対象の sub_issues_summary.total（無ければ基底 JSON のまま。基底の既定は 0。欠落は targetExtra: { sub_issues_summary: undefined }）
//   get_<k>.labelsbad  対象の k 回目の取得だけ labels が配列でない応答（jq の異常終了の再現）
//   get_<k>.unlabel    対象の k 回目の取得の直前に、中身のラベル名を labels から消す（除去が非ゼロで終わり、少し遅れて反映される状況の再現）
//   edit_body.mutate   --body-file の書き込みで、書いた本文に "<!-- x -->\n" を足して保存する（読み直しの不一致の再現）
//   label.addfail / label.addstuck  --add-label の失敗と、成功扱いで実は付かない状況の再現（除去後の本文の不一致で付け直す経路）
//   repo.name / repo.fail  `gh repo view` の応答（既定は o/r）と失敗
//   sleep（偽の sleep。PATH の先頭に置き、引数を sleep.log へ 1 行 1 呼び出しで記録して即戻る。実時間で待たない）
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTmp } from './tmp-track.mjs'

const REPO_URL = 'https://api.github.com/repos/o/r'

const SCRIPT = `#!/usr/bin/env bash
D="\${STUB_DIR}"
echo "$*" >> "\${D}/calls.log"
case "$1" in
  repo)
    [[ -f "\${D}/repo.fail" ]] && exit 1
    cat "\${D}/repo.name" 2>/dev/null || echo "o/r"
    exit 0
    ;;
  auth)
    [[ -f "\${D}/auth.fail" ]] && exit 1
    exit 0
    ;;
  issue)
    # gh issue edit <n> [--repo R] (--body-file F | --remove-label L | --add-label L)
    n="$3"
    shift 3
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --repo) shift 2 ;;
        --body-file)
          [[ -f "\${D}/edit.fail" ]] && exit 1
          cp "$2" "\${D}/edited.body"
          [[ -f "\${D}/edit_body.mutate" ]] && printf '<!-- x -->\\n' >> "\${D}/edited.body"
          shift 2
          ;;
        --add-label)
          [[ -f "\${D}/label.addfail" ]] && exit 1
          if [[ ! -f "\${D}/label.addstuck" ]]; then
            grep -qxF "$2" "\${D}/labels" || echo "$2" >> "\${D}/labels"
          fi
          shift 2
          ;;
        --remove-label)
          [[ -f "\${D}/label.fail" ]] && exit 1
          if [[ ! -f "\${D}/label.stuck" ]]; then
            grep -vxF "$2" "\${D}/labels" > "\${D}/labels.new" || true
            mv "\${D}/labels.new" "\${D}/labels"
          fi
          [[ -f "\${D}/label.failafter" ]] && exit 1
          shift 2
          ;;
        *) exit 1 ;;
      esac
    done
    exit 0
    ;;
  api)
    path="$2"
    case "\${path}" in
      */sub_issues'?'*)
        sp="\${path%%/sub_issues*}"
        sn="\${sp##*/}"
        [[ -f "\${D}/subs_\${sn}.fail" ]] && exit 1
        case "\${path}" in
          *"&page=1") cat "\${D}/subs_\${sn}.json" 2>/dev/null || echo '[]' ;;
          *) cat "\${D}/subs_\${sn}.p\${path##*page=}.json" 2>/dev/null || echo '[]' ;;
        esac
        exit 0
        ;;
    esac
    n="\${path##*/}"
    [[ -f "\${D}/fetch_\${n}.fail" ]] && exit 1
    base="\${D}/issue_\${n}.json"
    [[ -f "\${base}" ]] || exit 1
    if [[ "\${n}" != "\$(cat "\${D}/target")" ]]; then
      cat "\${base}"
      exit 0
    fi
    k=$(cat "\${D}/get.count" 2>/dev/null || echo 0)
    k=$((k + 1))
    echo "\${k}" > "\${D}/get.count"
    echo "get \${k}" >> "\${D}/gets.log"
    [[ -f "\${D}/get_\${k}.fail" ]] && exit 1
    if [[ -f "\${D}/get_\${k}.unlabel" ]]; then
      grep -vxF "$(cat "\${D}/get_\${k}.unlabel")" "\${D}/labels" > "\${D}/labels.new" || true
      mv "\${D}/labels.new" "\${D}/labels"
    fi
    body="\${D}/body.cur"
    if [[ -f "\${D}/get_\${k}.body" ]]; then
      body="\${D}/get_\${k}.body"
    elif [[ -f "\${D}/edited.body" && -f "\${D}/readback.body" ]]; then
      body="\${D}/readback.body"
    elif [[ -f "\${D}/edited.body" ]]; then
      body="\${D}/edited.body"
    fi
    if [[ -f "\${D}/get_\${k}.labelsbad" ]]; then
      jq --rawfile b "\${body}" '.body = $b | .labels = "bad"' "\${base}"
      exit 0
    fi
    jq --rawfile b "\${body}" --rawfile l "\${D}/labels" --argjson t "$(cat "\${D}/sub_total" 2>/dev/null || echo null)" \\
      '.body = $b | .labels = ($l | split("\\n") | map(select(. != "")) | map({name: .})) | if $t == null then . else .sub_issues_summary.total = $t end' "\${base}"
    exit 0
    ;;
esac
exit 1
`

/**
 * @param {object} fixture
 * @param {number} fixture.target 対象 issue の番号
 * @param {string} [fixture.body] 対象の現在の本文
 * @param {string[]} [fixture.labels] 対象の現在のラベル
 * @param {string} [fixture.state] 'open' | 'closed'
 * @param {boolean} [fixture.isPr] 対象を PR として返す
 * @param {object} [fixture.targetExtra] 対象の基底 JSON へ足す（number・repository_url の食い違い・文字列でない題名の再現。題名の既定は 'タスク'）
 * @param {Object<number, object>} [fixture.others] 前提にする issue の番号 → 追加フィールド（既定は owner:human の付いた open の issue）
 * @param {Object<number, number[]>} [fixture.subs] 親の番号 → sub_issues の並び（省略した親は、親がその番号の issue を番号の昇順で並べる）
 *
 * 既定のツリー: ルート（番号 1）→ Phase（番号 2）→ 対象と others。対象と others は、追加フィールドに parent_issue_url の
 * キーが無ければ番号 2 の子になる（キーがあればその値。null なら親なし）。番号 1・2 は others に書けば上書きできる。
 * apply-owner-relabel.sh の --prereq は前提と対象の Phase（--root のルートの直下の祖先。テストの既定は --root 1）を求めて順を比べるので、
 * 既定は同じ Phase に置き、Phase を確定できる形にする。
 */
export function createIssueStub(fixture) {
  const f = { body: '', labels: ['owner:human'], state: 'open', isPr: false, others: {}, targetExtra: {}, ...fixture }
  const dir = trackTmp(mkdtempSync(join(tmpdir(), 'owner-relabel-stub-')))
  const ghPath = join(dir, 'gh')
  writeFileSync(ghPath, SCRIPT)
  chmodSync(ghPath, 0o755)
  const sleepPath = join(dir, 'sleep')
  writeFileSync(sleepPath, '#!/usr/bin/env bash\necho "$*" >> "${STUB_DIR}/sleep.log"\n')
  chmodSync(sleepPath, 0o755)

  const put = (name, text) => writeFileSync(join(dir, name), text)
  put('target', String(f.target))
  put('body.cur', f.body)
  put('labels', f.labels.map((l) => `${l}\n`).join(''))
  const parentUrl = (n) => `${REPO_URL}/issues/${n}`
  const withParent = (extra) => ('parent_issue_url' in extra ? {} : { parent_issue_url: parentUrl(2) })
  const others = { 1: { parent_issue_url: null }, 2: { parent_issue_url: parentUrl(1) }, ...f.others }
  const issues = {
    [f.target]: { number: f.target, title: 'タスク', state: f.state, repository_url: REPO_URL, sub_issues_summary: { total: 0, completed: 0 }, ...(f.isPr ? { pull_request: { url: 'x' } } : {}), ...withParent(f.targetExtra), ...f.targetExtra },
  }
  for (const [n, extra] of Object.entries(others)) {
    if (Number(n) === f.target) continue
    issues[n] = { number: Number(n), title: 'タスク', state: 'open', labels: [{ name: 'owner:human' }], repository_url: REPO_URL, ...withParent(extra), ...extra }
  }
  for (const [n, json] of Object.entries(issues)) put(`issue_${n}.json`, JSON.stringify(json))
  // sub_issues の並び（親ごと）。fixture.subs が無い親は、親がその番号の issue を番号の昇順で並べる
  const byParent = {}
  for (const json of Object.values(issues)) {
    const m = typeof json.parent_issue_url === 'string' ? /\/issues\/(\d+)$/.exec(json.parent_issue_url) : null
    if (m) (byParent[m[1]] ??= []).push(json.number)
  }
  for (const [p, list] of Object.entries({ ...byParent, ...(f.subs ?? {}) })) {
    const order = f.subs?.[p] ?? [...list].sort((a, b) => a - b)
    put(`subs_${p}.json`, JSON.stringify(order.map((n) => ({ number: n, repository_url: REPO_URL }))))
  }

  return {
    dir,
    logPath: join(dir, 'calls.log'),
    sleepLogPath: join(dir, 'sleep.log'),
    env: { PATH: `${dir}:${process.env.PATH ?? ''}`, STUB_DIR: dir },
    // 状態ファイルの差し込み（テスト側の fixture 操作）
    set: put,
    flag: (name) => put(name, ''),
  }
}
