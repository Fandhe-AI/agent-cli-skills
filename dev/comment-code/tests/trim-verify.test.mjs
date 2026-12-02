// trim-verify.test.mjs — trim-verify.sh（整理の差分がコメントだけかの検証）の回帰テスト。実 git の一時リポジトリで流す。
// 契約: 終了コード 0 OK / 1 NG / 2 使い方の誤り・検査失敗 / 3 NG なし・要目視あり。優先は 2 > 1 > 3 > 0。
// 各シナリオを /bin/bash（3.2）と PATH の bash の両方で流す。
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASHES, SCRIPTS, cleanup, fakeGitFailing, git, makeRepo, pathWith, runScript, tmp, write } from './lib/harness.mjs'

after(cleanup)

// files を初期コミットにして edit を適用し、trim-verify.sh を流す。
function verify(bash, files, edit, args = ['src'], opts = {}) {
  const { root, env } = makeRepo(files)
  if (edit) edit(root)
  return runScript(bash, root, { ...env, ...(opts.env ?? {}) }, 'trim-verify.sh', args, opts.scripts)
}
const last = (r) => r.stdout.trim().split('\n').pop()

for (const bash of BASHES) {
  describe(`[${bash}] trim-verify.sh`, () => {
    it('正常系: 経緯行だけの削除は OK（終了コード 0）', () => {
      const r = verify(bash, { 'src/a.js': '// 以前は x だった（Bugbot 指摘）\nfunction a() {\n  return 1\n}\n' }, (root) =>
        write(root, 'src/a.js', 'function a() {\n  return 1\n}\n'))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.match(last(r), /^検証 OK/)
      assert.match(r.stdout, /OK: src\/a\.js/)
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

    for (const [lang, file, base] of [
      ['rb', 'src/a.rb', "x = 'a\n# old\nb'\nputs x\n"],
      ['php', 'src/a.php', "<?php\n$x = 'a\n# old\nb';\n"],
      ['js', 'src/a.js', "const x = 'a\\\n// old\\\nb'\n"],
    ]) {
      it(`${lang}: 引用符をまたぐ文字列の中の行の変更は OK 単独にならない（要目視 3）`, () => {
        const r = verify(bash, { [file]: base }, (root) => write(root, file, base.replace('old', 'new')))
        assert.equal(r.status, 3, r.stdout)
        assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い|構文検査を未実行/)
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
        assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い/)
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

    it('sh: 複数行の引用符の中の `# old` の変更は OK 単独にならない（要目視 3）', () => {
      const r = verify(bash, { 'src/a.sh': "x='\n# old\n'\necho \"$x\"\n" }, (root) => write(root, 'src/a.sh', "x='\n# new\n'\necho \"$x\"\n"))
      assert.equal(r.status, 3, r.stdout)
      assert.match(r.stdout, /複数行文字列・ヒアドキュメントの疑い/)
      assert.doesNotMatch(last(r), /^検証 OK/)
    })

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
  })
}
