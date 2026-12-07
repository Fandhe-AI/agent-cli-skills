// trim-verify.test.mjs — trim-verify.sh（整理の差分がコメントだけかの検証）の回帰テスト。実 git の一時リポジトリで流す。
// 契約: 終了コード 0 OK / 1 NG / 2 使い方の誤り・検査失敗 / 3 NG なし・要目視あり。優先は 2 > 1 > 3 > 0。
// 各シナリオを /bin/bash（3.2）と PATH の bash の両方で流す。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, SCRIPTS, cleanup, fakeGitFailing, findAwks, fakeGitRejectingPathspecMagic, git, makeRepo, pathWith, runScript, tmp, write } from './lib/harness.mjs'

after(cleanup)

// files を初期コミットにして edit を適用し、trim-verify.sh を流す。
function verify(bash, files, edit, args = ['src'], opts = {}) {
  const { root, env } = makeRepo(files)
  if (edit) edit(root)
  return runScript(bash, root, { ...env, ...(opts.env ?? {}) }, 'trim-verify.sh', args, opts.scripts)
}
const last = (r) => r.stdout.trim().split('\n').pop()
const HAS_RUBY = spawnSync('ruby', ['-e', ''], { stdio: 'ignore' }).status === 0
// comment-scan.awk の mode=hint の出力だけを out に差し替えた scripts の写し。strip は実物のままなので自己テストは通る。
function scriptsWithHint(out) {
  const dir = tmp('cc-scripts-')
  cpSync(SCRIPTS, dir, { recursive: true })
  const f = join(dir, 'comment-scan.awk')
  const src = readFileSync(f, 'utf8')
  const patched = src.replace(/^function fin\([^)]*\) \{$/m, (m) => `${m}\n  if (mode == "hint") { printf "%s\\n", ${JSON.stringify(out)}; return }`)
  assert.notEqual(patched, src, 'fin() の差し替えに失敗')
  writeFileSync(f, patched)
  return dir
}

for (const bash of BASHES) {
  describe(`[${bash}] trim-verify.sh`, () => {
    it('正常系: 経緯行だけの削除は OK（終了コード 0）', () => {
      const r = verify(bash, { 'src/a.js': '// 以前は x だった（レビュー指摘）\nfunction a() {\n  return 1\n}\n' }, (root) =>
        write(root, 'src/a.js', 'function a() {\n  return 1\n}\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.match(last(r), /^検証 OK/)
      assert.match(r.stdout, /OK: src\/a\.js/)
    })

    for (const ext of ['c', 'go', 'java']) {
      it(`行の途中で開いたブロックコメントの中の /* */ 行を消すと NG（${ext}）`, () => {
        const f = `src/x.${ext}`
        const r = verify(bash, { [f]: 'int i; /* open\n/* a */\nint b = 1;\n' }, (root) => write(root, f, 'int i; /* open\nint b = 1;\n'))
        assert.equal(r.status, 1, r.stdout + r.stderr)
        assert.match(r.stdout, /コード行に差分がある/)
      })
    }

    it('閉じたブロックコメントだけの削除は OK（c）', () => {
      const r = verify(bash, { 'src/x.c': 'int i; /* a */\n/* b */\nint b = 1;\n' }, (root) => write(root, 'src/x.c', 'int i; /* a */\nint b = 1;\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('正常系: コメントの書き直し（行数の増減）も OK', () => {
      const r = verify(bash, { 'src/a.py': '# a\n# b\ndef f():\n    # old\n    return 1\n' }, (root) =>
        write(root, 'src/a.py', '# new\ndef f():\n    return 1\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('空白・日本語を含むパスのファイルも照合できる', () => {
      const r = verify(bash, { 'src/my file 日本.js': '// c\nx()\n' }, (root) => write(root, 'src/my file 日本.js', 'x()\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.match(r.stdout, /OK: src\/my file 日本\.js/)
    })

    it('BASE が HEAD でなくても、BASE..HEAD でコミット済みのコード変更を見逃さない（NG）', () => {
      const { root, env } = makeRepo({ 'src/a.js': 'x()\n', 'src/b.js': '// c\ny()\n' })
      write(root, 'src/a.js', 'changed()\n')
      git(root, ['commit', '-qam', 'code'], env)
      write(root, 'src/b.js', 'y()\n')
      const r = runScript(bash, root, env, 'trim-verify.sh', ['src', 'HEAD~1'])
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.js/)
    })

    it('BASE が HEAD でなく、作業ツリーが clean でも、BASE..HEAD のコメントだけの変更を OK にできる', () => {
      const { root, env } = makeRepo({ 'src/a.js': '// c\nx()\n' })
      write(root, 'src/a.js', 'x()\n')
      git(root, ['commit', '-qam', 'comment'], env)
      const r = runScript(bash, root, env, 'trim-verify.sh', ['src', 'HEAD~1'])
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('ファイルモードだけの変更（実行ビットを落とした sh）は NG', () => {
      const { root, env } = makeRepo({ 'src/a.sh': '# c\necho a\n' })
      chmodSync(join(root, 'src/a.sh'), 0o755)
      git(root, ['add', '-A'], env)
      git(root, ['commit', '-qm', 'exec'], env)
      write(root, 'src/a.sh', 'echo a\n')
      chmodSync(join(root, 'src/a.sh'), 0o644)
      const r = runScript(bash, root, env, 'trim-verify.sh', ['src'])
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stdout, /NG: ファイルモードが変わっている.*src\/a\.sh/)
    })

    it('コードの変更は NG（終了コード 1）', () => {
      const r = verify(bash, { 'src/a.js': '// c\nfoo()\n' }, (root) => write(root, 'src/a.js', 'bar()\n'))
      assert.equal(r.status, 1)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.js/)
      assert.equal(last(r), '検証 NG')
    })

    it('H1: Python の docstring だけの本体を消すと構文検査で NG', () => {
      const r = verify(bash, { 'src/e.py': 'class E(Exception):\n    """x"""\n' }, (root) => write(root, 'src/e.py', 'class E(Exception):\n'))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /変更後に構文エラーになる.*src\/e\.py/)
    })

    it('sh: 行継続（行末 \\）の直後のコメント行の削除は NG（継続行はコード）', () => {
      const r = verify(bash, { 'src/a.sh': 'if true; then\n  echo a \\\n# c\nfi\n' }, (root) => write(root, 'src/a.sh', 'if true; then\n  echo a \\\nfi\n'))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.sh/)
    })

    it('sh: 継続行で始まるヒアドキュメント本文の `# old` の変更は OK にならない', () => {
      const r = verify(bash, { 'src/a.sh': 'echo a \\\n  cat <<EOF\n# old\nEOF\n' }, (root) => write(root, 'src/a.sh', 'echo a \\\n  cat <<EOF\n# new\nEOF\n'))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.sh/)
    })

    it('sh: 継続行で開いた引用符の内側の `# old` の変更は OK にならない（要目視 3 以上）', () => {
      const r = verify(bash, { 'src/a.sh': "echo a \\\n  'x\n# old\n'\n" }, (root) => write(root, 'src/a.sh', "echo a \\\n  'x\n# new\n'\n"))
      assert.notEqual(r.status, 0, r.stdout)
      assert.doesNotMatch(last(r), /^検証 OK/)
    })

    it('sh: 行継続の直後の空行の削除も NG', () => {
      const r = verify(bash, { 'src/a.sh': 'echo a \\\n\necho b\n' }, (root) => write(root, 'src/a.sh', 'echo a \\\necho b\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('Python: 辞書値の三重引用文字列（直前の行が : で終わる）の変更は NG', () => {
      const r = verify(bash, { 'src/a.py': 'd = {\n    "key":\n        """old""",\n}\n' }, (root) => write(root, 'src/a.py', 'd = {\n    "key":\n        """new""",\n}\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    // 4 つ目は BASE の行（引用符が開く行と閉じる行）。php は 1 行目が <?php なので 1 行ずれる。
    for (const [lang, file, base, lines] of [
      ['rb', 'src/a.rb', "x = 'a\n# old\nb'\nputs x\n", '1,3'],
      ['php', 'src/a.php', "<?php\n$x = 'a\n# old\nb';\n", '2,4'],
      ['js', 'src/a.js', "const x = 'a\\\n// old\\\nb'\n", '1,3'],
    ]) {
      it(`${lang}: 引用符をまたぐ文字列の中の行の変更は OK 単独にならない（要目視 3）`, () => {
        // 構文検査器が無いと文面の確認まで届かないので、行番号は awk の hint でも確かめる
        const h = spawnSync('awk', ['-v', 'mode=hint', '-v', `name=x.${lang}`, '-f', join(SCRIPTS, 'comment-scan.awk')], { input: base, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
        assert.equal(h.stdout, `1:${lines}\n`, h.stderr)
        const r = verify(bash, { [file]: base }, (root) => write(root, file, base.replace('old', 'new')))
        assert.equal(r.status, 3, r.stdout)
        assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い|構文検査を未実行/)
        if (/複数行文字列/.test(r.stdout)) assert.ok(r.stdout.includes(`複数行文字列・ヒアドキュメントの疑い（BASE の行: ${lines}）。`), r.stdout)
        assert.doesNotMatch(last(r), /^検証 OK/)
      })
    }

    for (const [name, base] of [
      ['終端語が数字始まり（<<1）', 'cat <<1\n# old\n1\n'],
      ['1 行に << が 2 つ', 'cat <<A <<B\na\nA\n# old\nB\n'],
    ]) {
      it(`sh: 追えないヒアドキュメント（${name}）は要目視 3`, () => {
        const r = verify(bash, { 'src/a.sh': base }, (root) => write(root, 'src/a.sh', base.replace('old', 'new')))
        assert.equal(r.status, 3, r.stdout)
        assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い（BASE の行: 1）。/)
      })
    }

    it('H1 の対照: js はコメントだけの本体を消しても構文が壊れず OK', () => {
      const r = verify(bash, { 'src/a.js': 'function a() {\n  // only\n}\n' }, (root) => write(root, 'src/a.js', 'function a() {\n}\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('H3: ヒアドキュメント本文の「コメント風の行」を消すと NG', () => {
      const r = verify(bash, { 'src/a.sh': 'cat <<EOF\n# 本文\nx\nEOF\n# c\n' }, (root) => write(root, 'src/a.sh', 'cat <<EOF\nx\nEOF\n# c\n'))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /NG: コード行に差分がある/)
    })

    it('sh: 行末コメントの `1 << k` と算術 $((1 << VAR)) の後ろのコメントだけの変更は OK', () => {
      const src = 'f() { # `1 << k` 形式も受理\n  echo $((1 << BASH_REMATCH[1]))\n}\n# old\nf\n'
      const r = verify(bash, { 'src/a.sh': src }, (root) => write(root, 'src/a.sh', src.replace('# old\n', '# new\n')))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.match(r.stdout, /OK: src\/a\.sh/)
    })

    it('H3 の対照: 行末コメントに << があるヒアドキュメントの本文の変更は NG', () => {
      const src = 'cat <<EOF # 1 << k\n# old\nEOF\n'
      const r = verify(bash, { 'src/a.sh': src }, (root) => write(root, 'src/a.sh', src.replace('# old', '# new')))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.sh/)
    })

    it('H3: テンプレートリテラル本文の「コメント風の行」を消すと NG', () => {
      const r = verify(bash, { 'src/a.js': 'const t = `\n// 本文\nx\n`\n' }, (root) => write(root, 'src/a.js', 'const t = `\nx\n`\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('H4: EXT 外の変更ファイルがあると OK 単独にならない（終了コード 3）', () => {
      const r = verify(bash, { 'src/a.js': '// c\nx()\n', 'src/notes.md': '# a\n' }, (root) => {
        write(root, 'src/a.js', 'x()\n')
        write(root, 'src/notes.md', '# b\n')
      })
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /要目視: src\/notes\.md/)
      assert.match(last(r), /要目視 1 件（OK とは言えない）/)
      assert.doesNotMatch(last(r), /^検証 OK/)
    })

    it('M1: BASE の形式が不正なら 2', () => {
      for (const base of ['-x', 'a b', '$(id)', 'x;y', "a'b", '']) {
        const r = verify(bash, { 'src/a.js': '// c\nx()\n' }, (root) => write(root, 'src/a.js', 'x()\n'), ['src', base])
        assert.equal(r.status, 2, `BASE=${JSON.stringify(base)}: ${r.stdout}${r.stderr}`)
      }
    })

    it('M1: 存在しない BASE は 2（検査失敗）', () => {
      const r = verify(bash, { 'src/a.js': '// c\nx()\n' }, (root) => write(root, 'src/a.js', 'x()\n'), ['src', 'no-such-ref'])
      assert.equal(r.status, 2)
      assert.match(r.stderr, /BASE がコミットとして解決できない/)
    })

    it('M1: git diff が失敗したら OK にせず 2', () => {
      const fake = fakeGitFailing('diff')
      const { root, env } = makeRepo({ 'src/a.js': '// c\nx()\n' })
      write(root, 'src/a.js', 'x()\n')
      const r = runScript(bash, root, { ...env, PATH: `${fake}:${env.PATH}` }, 'trim-verify.sh', ['src'])
      assert.equal(r.status, 2, r.stdout + r.stderr)
      assert.match(r.stderr, /git diff/)
      assert.doesNotMatch(r.stdout, /検証 OK/)
    })

    it('M1: git ls-files が失敗したら 2', () => {
      const fake = fakeGitFailing('ls-files')
      const { root, env } = makeRepo({ 'src/a.js': '// c\nx()\n' })
      write(root, 'src/a.js', 'x()\n')
      const r = runScript(bash, root, { ...env, PATH: `${fake}:${env.PATH}` }, 'trim-verify.sh', ['src'])
      assert.equal(r.status, 2, r.stdout + r.stderr)
    })

    it('M1: 補助 awk が壊れていれば自己テストで 2（両側が空で一致する fail-open を防ぐ）', () => {
      const dir = tmp('cc-scripts-')
      cpSync(SCRIPTS, dir, { recursive: true })
      writeFileSync(join(dir, 'comment-scan.awk'), 'BEGIN { exit 0 }\n')
      const r = verify(bash, { 'src/a.js': '// c\nx()\n' }, (root) => write(root, 'src/a.js', 'y()\n'), ['src'], { scripts: dir })
      assert.equal(r.status, 2)
      assert.match(r.stderr, /自己テストに失敗/)
    })

    it('M1: 全行コメントのファイル（コード 0 行）は要目視（3）で OK にしない', () => {
      const r = verify(bash, { 'src/c.js': '// a\n// b\n' }, (root) => write(root, 'src/c.js', '// a\n'))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /コード行が 0 行/)
    })

    it('M1: TARGET 外の変更・未追跡ファイルは NG', () => {
      const r = verify(bash, { 'src/a.js': '// c\nx()\n', 'other/b.txt': 'a\n' }, (root) => {
        write(root, 'src/a.js', 'x()\n')
        write(root, 'other/b.txt', 'b\n')
        write(root, 'new.txt', 'n\n')
      })
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /TARGET 外.*other\/b\.txt/)
      assert.match(r.stdout, /TARGET 外.*new\.txt/)
    })

    it('M1: TARGET 内の追加・削除・未追跡ファイルは NG', () => {
      const r = verify(bash, { 'src/a.js': '// c\nx()\n', 'src/del.js': 'y()\n' }, (root) => {
        write(root, 'src/a.js', 'x()\n')
        write(root, 'src/new.js', 'z()\n')
        unlinkSync(join(root, 'src/del.js'))
      })
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /追加・削除・型変更・未追跡がある.*src\/new\.js/)
      assert.match(r.stdout, /追加・削除・型変更・未追跡がある.*src\/del\.js/)
    })

    it('M1: 差分が無ければ 2（検証対象なし）', () => {
      const r = verify(bash, { 'src/a.js': 'x()\n' }, null)
      assert.equal(r.status, 2)
    })

    it('保護語: doc の地の文でバッククォートに囲んだ `clippy::` の言及を含む塊を書き直しても OK（コードは同一）', () => {
      const before = [
        '/// 引数が多い。',
        '/// 当初は構造体にまとめたが、`#[allow(clippy::too_many_arguments)]` を付けている理由は呼び出し側の変更を避けるため。',
        '/// 以前は 3 巡目のレビュー指摘で追加した。',
        '#[allow(clippy::too_many_arguments)]',
        'fn f(a: u8) {}',
        '',
      ].join('\n')
      const after = '/// 引数が多い。呼び出し側の変更を避けるため `#[allow(clippy::too_many_arguments)]` を付けている。\n#[allow(clippy::too_many_arguments)]\nfn f(a: u8) {}\n'
      const r = verify(bash, { 'src/a.rs': before }, (root) => write(root, 'src/a.rs', after))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.match(last(r), /^検証 OK/)
    })

    it('保護語: 本物のディレクティブ行（`// clippy::`・`#![allow(clippy`）の変更・削除は引き続き NG', () => {
      const r1 = verify(bash, { 'src/a.rs': '// clippy::needless_x\nfn f() {}\n' }, (root) => write(root, 'src/a.rs', 'fn f() {}\n'))
      assert.equal(r1.status, 1, r1.stdout + r1.stderr)
      const r2 = verify(bash, { 'src/a.rs': '#![allow(clippy::too_many_arguments)]\nfn f() {}\n' }, (root) => write(root, 'src/a.rs', 'fn f() {}\n'))
      assert.equal(r2.status, 1, r2.stdout + r2.stderr)
    })

    it('保護語: バッククォート入りでも有効な `# `coding: latin-1`` の宣言を消すと NG（doc でない行は保護する）', () => {
      const r = verify(bash, { 'src/a.py': '# `coding: latin-1`\nx = 1\n' }, (root) => write(root, 'src/a.py', 'x = 1\n'))
      assert.equal(r.status, 1, r.stdout + r.stderr)
    })

    it('保護語: 散文で rustfmt に触れるだけの行を消すのは OK（指示の形ではない）', () => {
      const src = 'const A: &[(&str, u32)] = &[\n    // 置換に\n    // 伴う rustfmt の折り返し。\n    ("a.rs", 1),\n];\n'
      const r = verify(bash, { 'src/a.rs': src }, (root) => write(root, 'src/a.rs', 'const A: &[(&str, u32)] = &[\n    ("a.rs", 1),\n];\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('保護語: doc（///）の言及だけを書き直した場合は OK のまま', () => {
      const r = verify(bash, { 'src/a.rs': '/// 以前は `#[allow(clippy::x)]` を付けていた\nfn f() {}\n' }, (root) => write(root, 'src/a.rs', '/// 呼び出し側の変更を避ける\nfn f() {}\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    describe('複数の TARGET', () => {
      const two = { 'pkg/a/x.js': '// c\nx()\n', 'pkg/b/y.js': '// c\ny()\n', 'other/z.js': '// c\nz()\n' }
      const editTwo = (root) => { write(root, 'pkg/a/x.js', 'x()\n'); write(root, 'pkg/b/y.js', 'y()\n') }
      it('--base 付きで複数の TARGET を渡すと、どれも TARGET 内として検証する（OK）', () => {
        const r = verify(bash, two, editTwo, ['pkg/a', 'pkg/b', '--base', 'HEAD'])
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.match(r.stdout, /OK: pkg\/a\/x\.js/)
        assert.match(r.stdout, /OK: pkg\/b\/y\.js/)
      })
      it('--base は TARGET の前でもよい', () => {
        const r = verify(bash, two, editTwo, ['--base', 'HEAD', 'pkg/a', 'pkg/b'])
        assert.equal(r.status, 0, r.stdout + r.stderr)
      })
      it('どの TARGET にも入らない変更は NG のまま', () => {
        const r = verify(bash, two, (root) => { editTwo(root); write(root, 'other/z.js', 'z()\n') }, ['pkg/a', 'pkg/b', '--base', 'HEAD'])
        assert.equal(r.status, 1, r.stdout)
        assert.match(r.stdout, /TARGET 外.*other\/z\.js/)
      })
      it('TARGET を 1 つだけ渡すと、もう一方のパッケージの変更は NG（従来どおり）', () => {
        const r = verify(bash, two, editTwo, ['pkg/a'])
        assert.equal(r.status, 1, r.stdout)
        assert.match(r.stdout, /TARGET 外.*pkg\/b\/y\.js/)
      })
      it('--base なしの 3 引数以上は 2（BASE か TARGET か曖昧）', () => {
        const r = verify(bash, two, editTwo, ['pkg/a', 'pkg/b', 'HEAD'])
        assert.equal(r.status, 2, r.stdout + r.stderr)
        assert.equal(r.stdout, '')
      })
      it('複数 TARGET のうち 1 つでも不正（.. の成分・絶対パス・- 始まり）なら 2', () => {
        for (const bad of ['../x', '/abs', '-x', '']) {
          const r = verify(bash, two, editTwo, ['pkg/a', bad, '--base', 'HEAD'])
          assert.equal(r.status, 2, `${JSON.stringify(bad)}: ${r.stdout}${r.stderr}`)
        }
      })
      it('--base の値が無い・重複・不正な形式・存在しないコミットは 2。TARGET が 0 個も 2', () => {
        for (const args of [['pkg/a', '--base'], ['pkg/a', '--base', 'HEAD', '--base', 'HEAD'], ['pkg/a', '--base', '-x'], ['pkg/a', '--base', 'no-such-ref'], ['--base', 'HEAD']]) {
          const r = verify(bash, two, editTwo, args)
          assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`)
        }
      })
      it('既存の `<TARGET> <BASE>` 形式は引き続き使える', () => {
        const { root, env } = makeRepo({ 'src/a.js': '// c\nx()\n' })
        write(root, 'src/a.js', 'x()\n')
        git(root, ['commit', '-qam', 'comment'], env)
        assert.equal(runScript(bash, root, env, 'trim-verify.sh', ['src', 'HEAD~1']).status, 0)
        assert.equal(runScript(bash, root, env, 'trim-verify.sh', ['src', '--base', 'HEAD~1']).status, 0)
      })
      it('`<TARGET> <別の TARGET>`（--base なし）は、2 番目を BASE として解決できず 2', () => {
        const r = verify(bash, two, editTwo, ['pkg/a', 'pkg/b'])
        assert.equal(r.status, 2, r.stdout + r.stderr)
        assert.match(r.stderr, /BASE がコミットとして解決できない/)
      })
    })

    it('M1: 除外対象（vendor）の変更は、TARGET が親でも NG', () => {
      const r = verify(bash, { 'vendor/x.js': '// c\nx()\n', 'src/a.js': '// c\ny()\n' }, (root) => {
        write(root, 'vendor/x.js', 'x()\n')
        write(root, 'src/a.js', 'y()\n')
      }, ['.'])
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /vendor\/x\.js/)
    })

    it('M2: `/* x */ foo();` のコード変更は NG', () => {
      const r = verify(bash, { 'src/a.js': '/* x */ foo();\n' }, (root) => write(root, 'src/a.js', '/* x */ bar();\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('M2: `*/ foo();` のコード変更も NG', () => {
      const r = verify(bash, { 'src/a.js': '/*\n a\n*/ foo();\n' }, (root) => write(root, 'src/a.js', '/*\n a\n*/ bar();\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('Python: docstring の終端の後のコード（`\"\"\"doc\"\"\"; print(1)`）の変更は NG', () => {
      const r = verify(bash, { 'src/a.py': 'def f():\n    \"\"\"doc\"\"\"; print(1)\n' }, (root) => write(root, 'src/a.py', 'def f():\n    \"\"\"doc\"\"\"; print(2)\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('Python: 1 行の本体の def（`def f(): return 1`）の後の if の `\"\"\"old\"\"\"` の変更は NG', () => {
      const r = verify(bash, { 'src/a.py': 'def f(): return 1\nif x:\n    \"\"\"old\"\"\"\n' }, (root) => write(root, 'src/a.py', 'def f(): return 1\nif x:\n    \"\"\"new\"\"\"\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('Python: 複数行 docstring の終端行（`end\"\"\"; print(1)`）の変更は NG', () => {
      const r = verify(bash, { 'src/a.py': 'def f():\n    \"\"\"a\n    end\"\"\"; print(1)\n' }, (root) => write(root, 'src/a.py', 'def f():\n    \"\"\"a\n    end\"\"\"; print(2)\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('sh: 複数行の引用符の中の `# old` の変更は NG（文字列の中身はコードとして照合する）', () => {
      const r = verify(bash, { 'src/a.sh': "x='\n# old\n'\necho \"$x\"\n" }, (root) => write(root, 'src/a.sh', "x='\n# new\n'\necho \"$x\"\n"))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /コード行に差分がある/)
    })

    // #1121: 中の行は照合に乗る（上のテスト）ので、引用符の外のコメントの整理は要目視にしない。
    for (const [where, base, edited] of [
      ['前', "# 経緯\nx='\n# old\n'\necho \"$x\"\n", "x='\n# old\n'\necho \"$x\"\n"],
      ['後', "x='\n# in\n'\necho \"$x\"\n# 経緯\n", "x='\n# in\n'\necho \"$x\"\n"],
    ]) {
      it(`sh: 複数行の引用符の${where}のコメント削除は OK`, () => {
        const r = verify(bash, { 'src/a.sh': base }, (root) => write(root, 'src/a.sh', edited))
        assert.equal(r.status, 0, r.stdout + r.stderr)
        assert.match(last(r), /^検証 OK/)
      })
    }

    it('sh: openq と状態機械が食い違う行のあるファイルのコメント削除は OK 単独にならない（要目視 3）', () => {
      const r = verify(bash, { 'src/a.sh': "# 経緯\necho $'it\\'s'\n" }, (root) => write(root, 'src/a.sh', "echo $'it\\'s'\n"))
      assert.equal(r.status, 3, r.stdout)
      // 行番号は BASE の行（作業ツリーでは 1 行目）
      assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い（BASE の行: 2）。/)
      assert.doesNotMatch(last(r), /^検証 OK/)
    })

    it('rb: 1:行 と pct が並ぶ hint でも、文面に BASE の行番号と % リテラルの疑いの両方を出す', { skip: !HAS_RUBY && 'ruby が無い' }, () => {
      const base = "# 経緯\nx = %q{\n# a\n}\ny = 'b\n# c\nd'\n"
      const r = verify(bash, { 'src/a.rb': base }, (root) => write(root, 'src/a.rb', base.replace('# 経緯\n', '')))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /Ruby の % リテラルの疑い/)
      assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い（BASE の行: 5,7）。/)
    })

    it('hint の行番号が 20 を超えた分は件数で出す', () => {
      const r = verify(bash, { 'src/a.js': '// c\nx()\n' }, (root) => write(root, 'src/a.js', 'x()\n'), ['src'], { scripts: scriptsWithHint('1:3,8;28') })
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い（BASE の行: 3,8 ほか 28 行）。/)
    })

    for (const out of ['1', '1:x', '1:3;', '1:', '1:3,,8']) {
      it(`旧形式・壊れた形の hint（${out}）も要目視 3 で、文面は行番号なし`, () => {
        const r = verify(bash, { 'src/a.js': '// c\nx()\n' }, (root) => write(root, 'src/a.js', 'x()\n'), ['src'], { scripts: scriptsWithHint(out) })
        assert.equal(r.status, 3, r.stdout)
        assert.match(r.stdout, /要目視: src\/a\.js（複数行文字列・ヒアドキュメントの疑い。コメント風の行の変更を差分で確かめる。）/)
        assert.doesNotMatch(r.stdout, /BASE の行/)
      })
    }

    it('sh の対照: 引用符が行内で閉じるファイルのコメント削除は OK', () => {
      const r = verify(bash, { 'src/a.sh': "# 経緯 don't\necho \"it's\" # c\n" }, (root) => write(root, 'src/a.sh', "echo \"it's\" # c\n"))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('M4: doc 内のコードフェンスの中身の変更は NG', () => {
      const base = '/// 説明\n/// ```\n/// let x = 1;\n/// ```\nfn f() {}\n'
      for (const after of ['/// 説明\n/// ```\n/// ```\nfn f() {}\n', '/// 説明\n/// ```\n/// let x = 1;\n/// let y = 2;\n/// ```\nfn f() {}\n']) {
        const r = verify(bash, { 'src/a.rs': base }, (root) => write(root, 'src/a.rs', after))
        assert.equal(r.status, 1, r.stdout)
      }
    })

    it('M4: フェンスの外の doc の本文だけの削除は OK（対照）', () => {
      const r = verify(bash, { 'src/a.rs': '/// 説明\n/// 以前は x だった\n/// ```\n/// let x = 1;\n/// ```\nfn f() {}\n' }, (root) =>
        write(root, 'src/a.rs', '/// 説明\n/// ```\n/// let x = 1;\n/// ```\nfn f() {}\n'))
      assert.equal(r.status, 0, r.stdout)
    })

    it('M4: Python の doctest の削除は NG', () => {
      const r = verify(bash, { 'src/a.py': 'def f():\n    """d\n\n    >>> f()\n    1\n    """\n    return 1\n' }, (root) =>
        write(root, 'src/a.py', 'def f():\n    """d\n    """\n    return 1\n'))
      assert.equal(r.status, 1, r.stdout)
    })

    it('M5: セキュリティ語を含む削除行は要目視に数え、OK 単独にしない', () => {
      const r = verify(bash, { 'src/a.js': '// 呼び出し元は認証済みであること\nx()\n' }, (root) => write(root, 'src/a.js', 'x()\n'))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /セキュリティ語を含む削除行が 1 行/)
    })

    it('M5: 対照。語を含まない削除行だけなら OK', () => {
      const r = verify(bash, { 'src/a.js': '// 説明だけ\nx()\n' }, (root) => write(root, 'src/a.js', 'x()\n'))
      assert.equal(r.status, 0, r.stdout)
    })

    it('複数行文字列の疑い（rb のヒアドキュメント）は要目視', () => {
      const r = verify(bash, { 'src/a.rb': 'x = <<~EOS\n# 本文\nEOS\n# c\ny\n' }, (root) => write(root, 'src/a.rb', 'x = <<~EOS\n# 本文\nEOS\ny\n'))
      assert.equal(r.status, 3, r.stdout)
    })

    it('構文検査器が無ければ「未実行」で要目視（OK にしない）', () => {
      const bin = pathWith(['git', 'awk', 'sort', 'comm', 'cmp', 'mktemp', 'rm', 'grep', 'cat', 'head', 'tr'])
      const { root, env } = makeRepo({ 'src/a.py': '# c\nx = 1\n' })
      write(root, 'src/a.py', 'x = 1\n')
      const r = runScript(bash, root, { ...env, PATH: bin }, 'trim-verify.sh', ['src'])
      assert.equal(r.status, 3, r.stdout + r.stderr)
      assert.match(r.stdout, /構文検査を未実行/)
    })

    it('M5: セキュリティ語を含む削除行は ファイル:行: 検出語 で列挙し、本文は出さない', () => {
      const r = verify(bash, { 'src/a.js': 'x()\n// 呼び出し元は認証済みであること\ny()\n' }, (root) => write(root, 'src/a.js', 'x()\ny()\n'))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /^  src\/a\.js:2: 認証$/m)
      assert.doesNotMatch(r.stdout, /呼び出し元/)
    })

    it('M5: Basic・token・secret の値を含む行でも、値は出力に現れない', () => {
      const base = '// auth: Basic ZHVtbXk6c2VjcmV0cGFzcw==\n// token: abc123SECRETvalue\n// secret = "s3cr3t-xyz"\nx()\n'
      const r = verify(bash, { 'src/a.js': base }, (root) => write(root, 'src/a.js', 'x()\n'))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /^  src\/a\.js:1: auth$/m)
      assert.match(r.stdout, /^  src\/a\.js:2: token$/m)
      assert.match(r.stdout, /^  src\/a\.js:3: secret$/m)
      assert.doesNotMatch(r.stdout + r.stderr, /ZHVtbXk6|Basic|abc123SECRETvalue|s3cr3t-xyz/)
    })

    it('M5: 複数ファイルの行番号は変更前のもの', () => {
      const r = verify(bash, { 'src/a.js': 'x()\n// 認証\n', 'src/b.py': 'y = 1\n# 検証する\nz = 2\n' }, (root) => {
        write(root, 'src/a.js', 'x()\n')
        write(root, 'src/b.py', 'y = 1\nz = 2\n')
      })
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /^  src\/a\.js:2: 認証$/m)
      assert.match(r.stdout, /^  src\/b\.py:2: 検証$/m)
    })

    // #1031 の 4 類型: 検出したら要目視（3）で、OK 単独にしない。
    it('#1031: Ruby の % リテラル（%q{ … }）の中の # 行の変更は要目視 3', () => {
      const base = 'x = %q{\n# old\n}\nputs x\n'
      const r = verify(bash, { 'src/a.rb': base }, (root) => write(root, 'src/a.rb', base.replace('# old\n', '')))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /Ruby の % リテラル|構文検査を未実行/)
      assert.doesNotMatch(last(r), /^検証 OK/)
    })

    it('#1031 の対照: 1 行で閉じる % リテラルだけの rb は、コメントの削除で OK', () => {
      const r = verify(bash, { 'src/a.rb': '# c\nx = %w[a b]\n' }, (root) => write(root, 'src/a.rb', 'x = %w[a b]\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('#1031: JSX らしい行があるファイルの // 行の削除は要目視 3', () => {
      const base = 'export const A = () => (\n  <pre>\n    // hello\n  </pre>\n)\n'
      for (const f of ['src/a.jsx', 'src/a.tsx']) {
        const r = verify(bash, { [f]: base }, (root) => write(root, f, base.replace('    // hello\n', '')))
        assert.equal(r.status, 3, f + r.stdout)
        assert.match(r.stdout, /JSX らしい行があるファイルで \/\/ 行を変更/)
        assert.doesNotMatch(last(r), /^検証 OK/)
      }
    })

    it('#1031 の対照: JSX の無い jsx の // 削除・JSX があっても /* */ だけの変更は OK', () => {
      const a = verify(bash, { 'src/a.jsx': '// c\nconst x = 1 < 2\n' }, (root) => write(root, 'src/a.jsx', 'const x = 1 < 2\n'))
      assert.equal(a.status, 0, a.stdout + a.stderr)
      const base = 'export const A = () => <b>x</b>\n/* c */\n'
      const b = verify(bash, { 'src/b.tsx': base }, (root) => write(root, 'src/b.tsx', 'export const A = () => <b>x</b>\n'))
      assert.equal(b.status, 0, b.stdout + b.stderr)
    })

    it('#1031: C 系の行末 \\ の // 行（次の行を巻き込む）の削除は要目視 3', () => {
      for (const f of ['src/a.c', 'src/a.cpp', 'src/a.h']) {
        const r = verify(bash, { [f]: '// note \\\nbar();\nint x;\n' }, (root) => write(root, f, 'bar();\nint x;\n'))
        assert.equal(r.status, 3, f + r.stdout)
        assert.match(r.stdout, /行末が \\ の \/\/ コメントの疑い/)
        assert.doesNotMatch(last(r), /^検証 OK/)
      }
    })

    it('#1031 の対照: 行末 \\ の無い // 行の削除は C でも OK', () => {
      const r = verify(bash, { 'src/a.c': '// note\nint x;\n' }, (root) => write(root, 'src/a.c', 'int x;\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('#1031: Go の `// +build` の後の空行の削除は NG（コードとして保持する）', () => {
      const r = verify(bash, { 'src/a.go': '// +build linux\n\npackage x\n' }, (root) => write(root, 'src/a.go', '// +build linux\npackage x\n'))
      assert.equal(r.status, 1, r.stdout)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.go/)
    })

    it('#1031 の対照: 通常のコメントの後の空行の削除は Go でも OK', () => {
      const r = verify(bash, { 'src/a.go': '// c\n\npackage x\n' }, (root) => write(root, 'src/a.go', 'package x\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('除外の pathspec（:(exclude…)）を git に渡さない。渡すと壊れる git でも動く', () => {
      const fake = fakeGitRejectingPathspecMagic()
      const { root, env } = makeRepo({ 'src/a.js': '// c\nx()\n', 'src/vendor/v.js': '// c\ny()\n' })
      write(root, 'src/a.js', 'x()\n')
      const r = runScript(bash, root, { ...env, PATH: `${fake}:${env.PATH}` }, 'trim-verify.sh', ['src'])
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('除外対象の種類（vendor・third_party・testdata・fixtures・dist・node_modules・.agents・min.js・pb.go・_pb2.py）は TARGET 内でも検証対象にしない', () => {
      const paths = ['src/vendor/a.js', 'src/third_party/a.js', 'src/testdata/a.js', 'src/fixtures/a.js', 'src/dist/a.js', 'src/node_modules/a.js', 'src/.agents/a.js', 'src/a.min.js', 'src/a.pb.go', 'src/a_pb2.py']
      const files = Object.fromEntries(paths.map((p) => [p, '// c\nx()\n']))
      const r = verify(bash, { 'src/ok.js': '// c\nx()\n', ...files }, (root) => {
        write(root, 'src/ok.js', 'x()\n')
        for (const p of paths) write(root, p, 'x()\n')
      })
      assert.equal(r.status, 1, r.stdout)
      for (const p of paths) assert.match(r.stdout, new RegExp(`NG: TARGET 外か除外対象の変更・未追跡: ${p.replace(/\./g, '\\.')}`), p)
      assert.match(r.stdout, /OK: src\/ok\.js/)
    })

    it('下流の同期: JSX のフラグメント <> と </> だけの tsx・jsx でも // 行の削除は要目視 3', () => {
      const base = 'export const A = () => (\n  <>\n    // hello\n  </>\n)\n'
      for (const f of ['src/a.jsx', 'src/a.tsx']) {
        const r = verify(bash, { [f]: base }, (root) => write(root, f, base.replace('    // hello\n', '')))
        assert.equal(r.status, 3, f + r.stdout)
        assert.match(r.stdout, /JSX らしい行があるファイルで \/\/ 行を変更/)
      }
    })

    it('下流の同期: 対照: ジェネリクスの Array<number> は JSX と見なさない', () => {
      const r = verify(bash, { 'src/a.tsx': '// c\nconst a: Array<number> = []\n' }, (root) => write(root, 'src/a.tsx', 'const a: Array<number> = []\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
    })

    it('下流の同期: Go の cgo preamble（import "C" の直前のコメント）を消すと NG', () => {
      const base = 'package a\n\n// #cgo LDFLAGS: -lm\n// #include <math.h>\nimport "C"\n'
      const r = verify(bash, { 'src/a.go': base }, (root) => write(root, 'src/a.go', 'package a\n\nimport "C"\n'))
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.go/)
    })

    it('下流の同期: /* */ と // が続く cgo preamble の前半（/* */ の塊）を消しても NG', () => {
      const base = 'package a\n\n/* int f(void); */\n// #include <x.h>\nimport "C"\n'
      const r = verify(bash, { 'src/a.go': base }, (root) => write(root, 'src/a.go', 'package a\n\n// #include <x.h>\nimport "C"\n'))
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stdout, /NG: コード行に差分がある: src\/a\.go/)
    })

    it('下流の同期: `-` 始まりのファイル名（py・sh・js）もオプションと取り違えず照合できる', () => {
      for (const [f, base, next] of [['-x.py', '# c\nx = 1\n', 'x = 1\n'], ['-x.sh', '# c\necho a\n', 'echo a\n'], ['-x.js', '// c\nx()\n', 'x()\n']]) {
        const r = verify(bash, { [f]: base }, (root) => write(root, f, next), ['.'])
        assert.equal(r.status, 0, f + r.stdout + r.stderr)
        assert.match(r.stdout, new RegExp(`OK: ${f.replace('.', '\\.')}`))
      }
    })

    it('下流の同期: `-` 始まりのファイル名でコードを変えれば NG（照合が素通りしない）', () => {
      const r = verify(bash, { '-x.js': '// c\nfoo()\n' }, (root) => write(root, '-x.js', 'bar()\n'), ['.'])
      assert.equal(r.status, 1, r.stdout + r.stderr)
      assert.match(r.stdout, /NG: コード行に差分がある: -x\.js/)
    })
  })
}

// 実行時に読まれる doc（__doc__・typer・click・clap の印があるファイルの doc の変更は要目視）。awk 実装ごとに終了コードが揃うこと。
const RT_CASES = [
  ['argparse の __doc__ を使うモジュール docstring の削除', 'src/a.py',
    '"""Usage: tool"""\nimport argparse\np = argparse.ArgumentParser(description=__doc__)\n',
    'import argparse\np = argparse.ArgumentParser(description=__doc__)\n', 3],
  ['typer のコマンド関数の docstring の削除', 'src/a.py',
    'import typer\napp = typer.Typer()\n@app.command()\ndef run():\n    """入力を処理する"""\n    return 1\n',
    'import typer\napp = typer.Typer()\n@app.command()\ndef run():\n    return 1\n', 3],
  ['typer の docstring の圧縮', 'src/a.py',
    'import typer\n@app.command()\ndef run():\n    """入力を処理する\n\n    詳細な説明。\n    """\n    return 1\n',
    'import typer\n@app.command()\ndef run():\n    """入力を処理する"""\n    return 1\n', 3],
  ['clap derive の /// の削除', 'src/a.rs',
    'use clap::Parser;\n#[derive(Parser)]\nstruct A {\n    /// 入力ファイル\n    input: String,\n}\n',
    'use clap::Parser;\n#[derive(Parser)]\nstruct A {\n    input: String,\n}\n', 3],
  ['対照: 印のない py の docstring の削除', 'src/a.py', 'def f():\n    """説明"""\n    return 1\n', 'def f():\n    return 1\n', 0],
  ['対照: 印のない rs の /// の削除', 'src/a.rs', '/// 説明\nfn f() {}\n', 'fn f() {}\n', 0],
  ['対照: 印のある py の # コメントだけの削除', 'src/a.py', 'import typer\n# 補足の説明\nx = 1\n', 'import typer\nx = 1\n', 0],
  ['対照: __doc__ がコメントの中にしか無い py', 'src/a.py', '# __doc__ を使わない\ndef f():\n    """説明"""\n    return 1\n', '# __doc__ を使わない\ndef f():\n    return 1\n', 0],
  ['構文 NG が優先される（typer のファイルで docstring だけの本体を消す）', 'src/a.py',
    'import typer\ndef f():\n    """説明"""\n', 'import typer\ndef f():\n', 1],
]

for (const bash of BASHES) {
  describe(`[${bash}] 実行時に読まれる doc`, () => {
    for (const [name, file, before, changed, status] of RT_CASES) {
      it(name, () => {
        const r = verify(bash, { [file]: before }, (root) => write(root, file, changed))
        assert.equal(r.status, status, r.stdout + r.stderr)
        if (status === 3) assert.match(r.stdout, /実行時に読まれる doc/)
      })
    }
  })
}

describe('実行時に読まれる doc: awk 実装ごとに結果が揃う', () => {
  for (const impl of findAwks().filter((i) => i.bin)) {
    it(`${impl.name}`, () => {
      const dir = tmp('cc-awkpath-')
      symlinkSync(impl.bin, join(dir, 'awk'))
      const bash = BASHES[BASHES.length - 1]
      for (const [name, file, before, changed, status] of RT_CASES) {
        const { root, env } = makeRepo({ [file]: before })
        write(root, file, changed)
        const r = runScript(bash, root, { ...env, PATH: `${dir}:${env.PATH}` }, 'trim-verify.sh', ['src'])
        assert.equal(r.status, status, `${impl.name}: ${name}\n${r.stdout}${r.stderr}`)
      }
    })
  }
})
