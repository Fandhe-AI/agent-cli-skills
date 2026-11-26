#!/usr/bin/env python3
"""``check-tool-neutral.sh`` の回帰テスト。

静的検査は「検出できること」が仕事なので、緑になるだけでは何も証明しない。
一時ディレクトリへ fixture のリポジトリ（skills/ と .claude/agents/）を作り、
bash スクリプトを subprocess で実行して終了コードと結果行を確かめる。

実行:
    python3 .github/scripts/test_check_tool_neutral.py

使う bash は環境変数 ``TOOL_NEUTRAL_BASH``（既定 ``bash``）で切り替える。
macOS の /bin/bash（3.2）と PATH 上の bash 5 の両方で通すための口。
標準ライブラリの unittest のみを使う。
"""

from __future__ import annotations

import os
import pathlib
import re
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent / "check-tool-neutral.sh"
BASH = os.environ.get("TOOL_NEUTRAL_BASH", "bash")
MARKER = "<!-- tool-neutral: allow -->"
RESULT_RE = re.compile(
    r"^TOOL_NEUTRAL_RESULT violations=(\d+) missing_sandbox=(\d+) allowed=(\d+)"
    r" pending=(\d+)$",
    re.MULTILINE,
)

CLEAN_BODY = "# 手順\n\n## sandbox 環境での実行\n\n許可された範囲で実行する。\n"

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
RULE = REPO_ROOT / ".claude" / "rules" / "tool-neutral-skills.md"

LOOP_BASH = (
    "```bash\n"
    "for CANDIDATE in \\\n"
    "  skills/a/scripts/x.sh \\\n"
    "  .agents/skills/a/scripts/x.sh \\\n"
    "  .claude/skills/a/scripts/x.sh; do\n"
    '  [ -f "${CANDIDATE}" ] && { bash "${CANDIDATE}"; break; }\n'
    "done\n"
    "```\n"
)


def run(root: pathlib.Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [BASH, str(SCRIPT), *args, str(root)],
        capture_output=True,
        text=True,
        check=False,
    )


def counts(proc: subprocess.CompletedProcess) -> tuple[int, int, int, int]:
    m = RESULT_RE.search(proc.stdout)
    assert m, f"結果行が無い: stdout={proc.stdout!r} stderr={proc.stderr!r}"
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))


class CheckToolNeutralTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = pathlib.Path(self._tmp.name)
        # 固有名の一覧を .claude/agents の name: から作ることも検査するためのダミー。
        agent = self.root / ".claude" / "agents" / "x" / "dummy.md"
        agent.parent.mkdir(parents=True)
        agent.write_text("---\nname: dummy-agent\ndescription: d\n---\n本文\n")

    def skill(self, name: str, body: str, ref: str | None = None) -> None:
        d = self.root / "skills" / name
        d.mkdir(parents=True, exist_ok=True)
        (d / "SKILL.md").write_text(f"---\nname: {name}\n---\n{body}")
        if ref is not None:
            (d / "references").mkdir(exist_ok=True)
            (d / "references" / "r.md").write_text(ref)

    def test_1_violations(self) -> None:
        self.skill("a", CLEAN_BODY + "Agent ツール で委譲する\n")
        self.skill("b", CLEAN_BODY + "dummy-agent に渡す\n", ref="subagent_type: x\n")
        strict = run(self.root, "--strict")
        self.assertEqual(strict.returncode, 1, strict.stdout)
        v, m, a, _p = counts(strict)
        self.assertGreaterEqual(v, 3)
        self.assertIn("skills/b/SKILL.md:", strict.stdout)
        self.assertIn(": dummy-agent", strict.stdout)
        warn = run(self.root)
        self.assertEqual(warn.returncode, 0, warn.stdout)
        self.assertGreaterEqual(counts(warn)[0], 1)

    def test_2_allow_marker(self) -> None:
        self.skill("a", CLEAN_BODY + f"例: AskUserQuestion {MARKER}\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 1, 0))

    def test_3_excluded_skill(self) -> None:
        self.skill("a", CLEAN_BODY)
        self.skill("init-claude", "Agent ツール subagent_type\n")  # sandbox 節も無い
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0, 0))

    def test_3b_setup_skills_are_checked(self) -> None:
        # init/update-codex・opencode は自分の対象ツール名を書いてよいだけで、
        # Claude Code 専用の記述の禁止と sandbox 節の必須は適用される（除外しない）。
        for name in ("init-codex", "update-codex", "init-opencode", "update-opencode"):
            self.skill(name, CLEAN_BODY + "$ARGUMENTS\n")
        self.skill("update-opencode-x", "# 手順\n")  # 名前の前方一致で除外されないこと
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (4, 1, 0, 0))
        self.assertIn("skills/init-codex/SKILL.md:", proc.stdout)

    def test_4_missing_sandbox(self) -> None:
        self.skill("a", "# 手順\n\n本文のみ\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (0, 1, 0, 0))
        self.assertIn("skills/a/SKILL.md: missing sandbox section", proc.stdout)

    def test_5_usage_errors(self) -> None:
        self.skill("a", CLEAN_BODY)
        self.assertEqual(run(self.root, "--bogus").returncode, 2)
        self.assertEqual(run(self.root / "no-such-dir").returncode, 2)

    def test_6_claude_specific_phrases(self) -> None:
        # 4 語を 1 行ずつ書くと 4 件。「Claude Code が／は」は固定文字列に一致しない。
        lines = 'isolation: "worktree"\nBash ツール\nClaude が\nClaude は\n'
        self.skill("a", CLEAN_BODY + lines)
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (4, 0, 0, 0))
        for term in ('isolation: "worktree"', "Bash ツール", "Claude が", "Claude は"):
            self.assertIn(f": {term}\n", proc.stdout)

        self.skill("a", CLEAN_BODY + "Claude Code が実行する\nClaude Code は読む\n")
        ok = run(self.root, "--strict")
        self.assertEqual(ok.returncode, 0, ok.stdout)
        self.assertEqual(counts(ok), (0, 0, 0, 0))

    def test_clean_repo(self) -> None:
        self.skill("a", CLEAN_BODY)
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0, 0))

    # --- script-layout-search（同梱スクリプトの cwd 相対探索） ---

    def test_layout_loop_detected(self) -> None:
        self.skill("a", CLEAN_BODY + LOOP_BASH)
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (3, 0, 0, 0))
        self.assertRegex(proc.stdout, r"skills/a/SKILL\.md:\d+: script-layout-search \(block [0-9a-f]{64}\)\n")

    def test_layout_source_form(self) -> None:
        body = CLEAN_BODY + "```bash\nsource .claude/skills/a/scripts/reassign-lib.sh\n```\n"
        self.skill("a", body)
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (1, 0, 0, 0))

    def test_layout_one_liners_and_reference(self) -> None:
        self.skill("a", CLEAN_BODY + "```bash\nbash skills/a/scripts/x.sh\nbash ./.claude/skills/a/scripts/x.sh\n```\n")
        self.skill("b", CLEAN_BODY, ref="```bash\nX=\"skills/b/scripts/y.sh\"\n```\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (3, 0, 0, 0))
        self.assertIn("skills/b/references/r.md:", proc.stdout)

    def test_layout_indented_and_unclosed_fence(self) -> None:
        self.skill("a", CLEAN_BODY + "- 手順\n\n   ```bash\n   bash skills/a/scripts/x.sh\n   ```\n")
        self.skill("b", CLEAN_BODY + "~~~bash\nbash skills/b/scripts/x.sh\n")  # 閉じ忘れ
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (2, 0, 0, 0))

    def test_layout_negatives(self) -> None:
        canonical = (
            "```bash\n"
            'SKILL_DIR=\'/x/y\'\n'
            'bash "${SKILL_DIR}/scripts/x.sh"\n'
            'ls ~/.claude/skills/a/scripts/\n'
            'ls "${ORIG_DIR}/.agents/skills/a/scripts/"\n'
            "```\n"
        )
        prose = "本文では skills/a/scripts/x.sh と書いてよい（フェンスの外）。\n"
        self.skill("a", CLEAN_BODY + canonical + prose)
        self.skill("implement-issue-tree", "```bash\nbash skills/x/scripts/y.sh\n```\n")  # 除外
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0, 0))

    def test_layout_allow_marker_does_not_apply(self) -> None:
        body = CLEAN_BODY + f"```bash\nbash skills/a/scripts/x.sh {MARKER}\n```\n"
        self.skill("a", body)
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc)[0], 1, proc.stdout)

    def pending_file(self, *lines: str) -> dict:
        f = self.root / "pending.txt"
        f.write_text("".join(line + "\n" for line in lines))
        return {"TOOL_NEUTRAL_PENDING_FILE": str(f)}

    def run_with(self, env: dict, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [BASH, str(SCRIPT), *args, str(self.root)],
            capture_output=True,
            text=True,
            check=False,
            env={**os.environ, **env},
        )

    def block_hashes(self) -> list[str]:
        # 許可リストを空にして実行し、違反の出力に載るコードブロックの指紋を出現順に得る。
        proc = self.run_with(self.pending_file())
        return re.findall(r"script-layout-search \(block ([0-9a-f]{64})\)", proc.stdout)

    LOOP_LINES = (
        "skills/a/scripts/x.sh \\",
        ".agents/skills/a/scripts/x.sh \\",
        ".claude/skills/a/scripts/x.sh; do",
    )

    def test_layout_allowlist_pending(self) -> None:
        self.skill("a", CLEAN_BODY + LOOP_BASH)
        env = self.pending_file(*(f"949|skills/a/SKILL.md|{self.block_hashes()[0]}|{t}" for t in self.LOOP_LINES))
        proc = self.run_with(env, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0, 3))
        self.assertIn("script-layout-search (pending #949)", proc.stdout)

    def test_layout_allowlist_new_match_is_violation(self) -> None:
        # 許可済みの行があっても、同じスキルに混ざった新しい出現は違反に数える。
        self.skill("a", CLEAN_BODY + LOOP_BASH + "```bash\nbash skills/a/scripts/new.sh\n```\n")
        env = self.pending_file(*(f"949|skills/a/SKILL.md|{self.block_hashes()[0]}|{t}" for t in self.LOOP_LINES))
        proc = self.run_with(env, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (1, 0, 0, 3))

    def test_layout_allowlist_stale(self) -> None:
        self.skill("a", CLEAN_BODY)  # 直したのに許可行が残っている
        env = self.pending_file("949|skills/a/SKILL.md|0|bash skills/a/scripts/x.sh")
        proc = self.run_with(env, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (1, 0, 0, 0))
        self.assertIn("skills/a/SKILL.md: stale script-layout allowlist (#949)", proc.stdout)
        # スキルのディレクトリが無ければ報告しない
        env = self.pending_file("949|skills/zzz/SKILL.md|0|bash skills/zzz/scripts/x.sh")
        self.assertEqual(counts(self.run_with(env, "--strict")), (0, 0, 0, 0))

    def test_layout_allowlist_consumes_one_per_occurrence(self) -> None:
        # 許可行 1 行は 1 出現だけを消費する。同じ内容の行が増えれば超過分は違反、減れば余りは stale。
        line = "bash skills/a/scripts/x.sh"
        two = "```bash\n" + line + "\n" + line + "\n```\n"
        self.skill("a", CLEAN_BODY + two)
        env = self.pending_file(f"949|skills/a/SKILL.md|{self.block_hashes()[0]}|{line}")
        proc = self.run_with(env, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (1, 0, 0, 1))
        env = self.pending_file(*(f"949|skills/a/SKILL.md|{self.block_hashes()[0]}|{line}",) * 3)
        proc = self.run_with(env, "--strict")
        self.assertEqual(counts(proc), (1, 0, 0, 2), proc.stdout)
        self.assertIn("stale script-layout allowlist", proc.stdout)

    def test_layout_fence_in_quote_and_list(self) -> None:
        self.skill("a", CLEAN_BODY + "> ```bash\n> bash skills/a/scripts/x.sh\n> ```\n")
        self.skill("b", CLEAN_BODY + "- ```bash\n  bash skills/b/scripts/x.sh\n  ```\n外: bash skills/b/scripts/o.sh\n")
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (2, 0, 0, 0), proc.stdout)

    def test_layout_container_end_closes_fence(self) -> None:
        # 引用・リストの終了でフェンスを閉じ、直後のトップレベルのフェンスを開始として扱う。
        quote = (
            "> ```bash\n> echo q\n\n"
            "```bash\nbash skills/a/scripts/x.sh\n```\n"
            "外: bash skills/a/scripts/o.sh\n"
        )
        self.skill("a", CLEAN_BODY + quote)
        listed = (
            "- ```bash\n  echo l\n\n"
            "```bash\nbash skills/b/scripts/x.sh\n```\n"
        )
        self.skill("b", CLEAN_BODY + listed)
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (2, 0, 0, 0), proc.stdout)
        self.assertNotIn("o.sh", proc.stdout)

    def test_layout_allowlist_bound_to_block(self) -> None:
        # 同じ行の内容でも、別のコードブロックへ移した出現は許可行に一致しない。
        line = "bash skills/a/scripts/x.sh"
        self.skill("a", CLEAN_BODY + "```bash\n" + line + "\n```\n")
        h = self.block_hashes()[0]
        env = self.pending_file(f"949|skills/a/SKILL.md|{h}|{line}")
        self.assertEqual(counts(self.run_with(env, "--strict")), (0, 0, 0, 1))
        self.skill("a", CLEAN_BODY + "```sh\necho moved\n" + line + "\n```\n")
        env = self.pending_file(f"949|skills/a/SKILL.md|{h}|{line}")
        proc = self.run_with(env, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (2, 0, 0, 0), proc.stdout)

    def test_layout_inline_code_is_not_fence(self) -> None:
        self.skill("a", CLEAN_BODY + "```bash skills/a/scripts/x.sh``` と書く。\n外: bash skills/a/scripts/o.sh\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0, 0))

    def test_fence_close_needs_container_and_indent(self) -> None:
        # 4 桁以上の字下げの ``` は閉じにならない。引用の段数を超える > を含む行も閉じにならない。
        body = (
            CLEAN_BODY
            + "```bash\n    ```\nbash skills/a/scripts/x.sh\n```\n"
            + "> ```bash\n> > ```\n> bash skills/a/scripts/y.sh\n> ```\n"
            + "外: bash skills/a/scripts/out.sh\n"
        )
        self.skill("a", body)
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (2, 0, 0, 0), proc.stdout)
        self.assertNotIn("out.sh", proc.stdout)

    def test_layout_quote_list_quote_order(self) -> None:
        # 引用の中のリストがさらに引用を含む。開いた順に外して閉じ行を判定する。
        body = (
            CLEAN_BODY
            + "> - > ```bash\n>   > bash skills/a/scripts/x.sh\n>   > ```\n"
            + "外: bash skills/a/scripts/out.sh\n"
        )
        self.skill("a", body)
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (1, 0, 0, 0), proc.stdout)
        self.assertNotIn("out.sh", proc.stdout)

    def test_fence_open_indent_limit(self) -> None:
        # トップレベルの 4 桁字下げはコードであり、フェンスの開始ではない。
        top = "    ```bash\n本文: bash skills/a/scripts/x.sh\n    ```\n"
        self.skill("a", CLEAN_BODY + top)
        # リスト項目の内容の外側から 4 桁以上の字下げもコード。内側 0〜3 桁なら開始になり、同じ規則で閉じる。
        code = "- x\n\n      ```bash\n      keep\n      ```\n"
        real = "- y\n\n    ```bash\n    bash skills/b/scripts/x.sh\n    ```\n"
        self.skill("b", CLEAN_BODY + code + real + "外: bash skills/b/scripts/o.sh\n")
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (1, 0, 0, 0), proc.stdout)
        self.assertNotIn("o.sh", proc.stdout)

    def test_layout_quoted_list_continuation_fence(self) -> None:
        # 引用の中のリスト項目の続きの行にあるフェンスも、引用 → リストの順で外して開始として扱う。
        body = "> 100. step\n>\n>      ```bash\n>      bash skills/a/scripts/x.sh\n>      ```\n"
        self.skill("a", CLEAN_BODY + body)
        self.assertEqual(counts(run(self.root, "--strict")), (1, 0, 0, 0))

    def test_layout_html_comment_hides_fence_marks(self) -> None:
        # 複数行の HTML コメントの中のフェンス記号は開始にならず、後の本物のフェンスを閉じ行と誤認しない。
        body = "<!--\n```bash\n-->\n\n```\nbash skills/a/scripts/x.sh\n```\n"
        self.skill("a", CLEAN_BODY + body)
        self.assertEqual(counts(run(self.root, "--strict")), (1, 0, 0, 0))

    def test_layout_indented_container_marker_is_code(self) -> None:
        # 段落と空行の後の 4 桁字下げの「> ```」「- ```」は字下げコードであり、フェンスではない。
        for marker in ("> ```bash", "- ```bash"):
            self.skill("a", CLEAN_BODY + "段落\n\n    " + marker + "\n本文: bash skills/a/scripts/x.sh\n")
            self.assertEqual(counts(run(self.root, "--strict")), (0, 0, 0, 0), marker)

    def test_layout_allowlist_trailing_pipe_and_cr(self) -> None:
        # 許可行の内容末尾の「|」を落とさず、行末の CR だけを正規化する。
        line = "cat x.txt | bash skills/a/scripts/x.sh |"
        self.skill("a", CLEAN_BODY + "```bash\n" + line + "\n```\n")
        h = self.block_hashes()[0]
        env = self.pending_file(f"949|skills/a/SKILL.md|{h}|{line}")
        self.assertEqual(counts(self.run_with(env, "--strict")), (0, 0, 0, 1))
        f = self.root / "pending-cr.txt"
        f.write_bytes(f"949|skills/a/SKILL.md|{h}|{line}\r\n".encode())
        proc = self.run_with({"TOOL_NEUTRAL_PENDING_FILE": str(f)}, "--strict")
        self.assertEqual(counts(proc), (0, 0, 0, 1))

    def test_layout_multiple_paths_per_line(self) -> None:
        line = "cp skills/a/scripts/x.sh skills/a/scripts/y.sh"
        self.skill("a", CLEAN_BODY + "```bash\n" + line + "\n```\n")
        self.assertEqual(counts(run(self.root, "--strict")), (2, 0, 0, 0))
        h = self.block_hashes()[0]
        env = self.pending_file(f"949|skills/a/SKILL.md|{h}|{line}")
        self.assertEqual(counts(self.run_with(env, "--strict")), (1, 0, 0, 1))
        env = self.pending_file(f"949|skills/a/SKILL.md|{h}|{line}\n949|skills/a/SKILL.md|{h}|{line}")
        self.assertEqual(counts(self.run_with(env, "--strict")), (0, 0, 0, 2))

    def test_layout_allowlist_mid_line_cr_changes_block(self) -> None:
        # 行の途中の CR はブロックの指紋に残る。行末の CR だけが正規化される。
        d = self.root / "skills" / "a"
        d.mkdir(parents=True)
        mk = lambda mid: (CLEAN_BODY + "```bash\nbash skills/a/scripts/x.sh\necho a" + mid + "b\n```\n").encode()
        (d / "SKILL.md").write_bytes(mk(""))
        h1 = self.block_hashes()[0]
        (d / "SKILL.md").write_bytes(mk("\r"))
        h2 = self.block_hashes()[0]
        self.assertNotEqual(h1, h2)

    def test_layout_after_shell_separator(self) -> None:
        lines = "echo a;bash skills/a/scripts/x.sh\ntrue&&bash skills/a/scripts/y.sh\ncat f|bash skills/a/scripts/z.sh\n"
        lines += "echo `bash skills/a/scripts/w.sh`\necho $(bash skills/a/scripts/v.sh)\nbash \"${SKILL_DIR}/scripts/ok.sh\"\n"
        self.skill("a", CLEAN_BODY + "```bash\n" + lines + "```\n")
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (5, 0, 0, 0), proc.stdout)

    def test_fence_length_and_char(self) -> None:
        # 4 個のフェンスの中の 3 個の行や、異なる記号の行は閉じにならない。
        body = (
            CLEAN_BODY
            + "````md\n```bash\nbash skills/a/scripts/x.sh\n```\nbash skills/a/scripts/y.sh\n````\n"
            + "~~~bash\n```\nbash skills/a/scripts/z.sh\n~~~\n"
            + "外: bash skills/a/scripts/out.sh\n"
        )
        self.skill("a", body)
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (3, 0, 0, 0), proc.stdout)
        self.assertNotIn("out.sh", proc.stdout)

    def test_crlf_skill_md(self) -> None:
        d = self.root / "skills" / "a"
        d.mkdir(parents=True)
        (d / "SKILL.md").write_bytes(
            (CLEAN_BODY + "```bash\nbash skills/a/scripts/x.sh\n```\n").replace("\n", "\r\n").encode()
        )
        proc = run(self.root, "--strict")
        self.assertEqual(counts(proc), (1, 0, 0, 0), proc.stdout)

    def test_canonical_fence_behaviour(self) -> None:
        text = RULE.read_text()
        m = re.search(
            r"<!-- script-dir-canonical:begin -->\n```bash\n(.*?)```\n<!-- script-dir-canonical:end -->",
            text,
            re.DOTALL,
        )
        self.assertTrue(m, "規約に正規形のフェンスが無い")
        fence = m.group(1)
        placeholder = "'<このスキルの SKILL.md があるディレクトリの絶対パス>'"
        self.assertIn(placeholder, fence)

        base = self.root / "base dir"  # 空白を含むパス
        good = base / "update-docs"
        (good / "scripts").mkdir(parents=True)
        (good / "SKILL.md").write_text("---\nname: update-docs\n---\n")
        (good / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')
        badname = base / "update-docs-x" / "update-docs"
        (badname / "scripts").mkdir(parents=True)
        (badname / "SKILL.md").write_text("---\nname: other\n---\n")
        (badname / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')
        noskill = base / "ns" / "update-docs"
        (noskill / "scripts").mkdir(parents=True)
        (noskill / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')
        noscript = base / "nsc" / "update-docs"
        noscript.mkdir(parents=True)
        (noscript / "SKILL.md").write_text("---\nname: update-docs\n---\n")
        linkdir = self.root / "links"
        linkdir.mkdir()
        (linkdir / "ok").mkdir()
        link = linkdir / "ok" / "update-docs"
        os.symlink(good, link)
        wrongdir = linkdir / "wrong"
        os.symlink(good, wrongdir)

        sentinel = self.root / "sentinel"

        def exec_with(value: str) -> tuple[int, bool]:
            sentinel.unlink(missing_ok=True)
            script = fence.replace(placeholder, "'" + value + "'")
            proc = subprocess.run(
                [BASH, "-c", script],
                capture_output=True,
                text=True,
                check=False,
                cwd=self.root,
                env={**os.environ, "SENTINEL": str(sentinel)},
            )
            return proc.returncode, sentinel.exists()

        quoted = base / "q" / "update-docs"
        (quoted / "scripts").mkdir(parents=True)
        (quoted / "SKILL.md").write_text("---\nname: 'update-docs' # 注釈\n---\n")
        (quoted / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')
        unclosed = base / "uc" / "update-docs"
        (unclosed / "scripts").mkdir(parents=True)
        (unclosed / "SKILL.md").write_text("---\nname: update-docs\n")
        (unclosed / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')
        mid = base / "mq" / "update-docs"
        (mid / "scripts").mkdir(parents=True)
        (mid / "SKILL.md").write_text('---\nname: upd"ate-docs\n---\n')
        (mid / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')

        noclose = base / "nc2" / "update-docs"
        (noclose / "scripts").mkdir(parents=True)
        (noclose / "SKILL.md").write_text("---\nname: 'update-docs\n---\n")
        (noclose / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')
        noclose_d = base / "nc3" / "update-docs"
        (noclose_d / "scripts").mkdir(parents=True)
        (noclose_d / "SKILL.md").write_text('---\nname: "update-docs x\n---\n')
        (noclose_d / "scripts" / "select-target.sh").write_text('#!/bin/bash\necho ran > "$SENTINEL"\n')

        for ok in (str(good), str(good) + "/", str(link), str(quoted)):
            rc, ran = exec_with(ok)
            self.assertEqual((rc, ran), (0, True), ok)
        # 未置換・相対・.. や . の成分・ディレクトリ名の不一致・SKILL.md 無し・name 不一致・スクリプト無し・改行
        bad = [
            "<このスキルの SKILL.md があるディレクトリの絶対パス>",
            "update-docs",
            "./update-docs",
            str(good) + "/../update-docs",
            str(good) + "/.",
            str(wrongdir),
            str(noskill),
            str(badname),
            str(noscript),
            str(unclosed),
            str(mid),
            str(noclose),
            str(noclose_d),
            str(good) + "\nx",
        ]
        for value in bad:
            rc, ran = exec_with(value)
            self.assertEqual((rc, ran), (1, False), repr(value))

    def test_real_repo_matches_live_allowlist(self) -> None:
        # 実リポジトリは稼働中の許可リストと整合している（行の追加・削除に依存しない）。
        proc = subprocess.run(
            [BASH, str(SCRIPT), "--strict", str(REPO_ROOT)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout)
        v, m, _a, pending = counts(proc)
        self.assertEqual((v, m), (0, 0))
        # 検査本体と同じく、実在する対象スキル（除外・SKILL.md 無しを除く）の行だけを数える。
        excluded = {"implement-issue-tree", "init-claude", "update-claude"}
        listed = []
        for ln in (SCRIPT.parent / "tool-neutral-script-layout-pending.txt").read_text().splitlines():
            if not ln.strip():
                continue
            path = ln.split("|", 2)[1]
            parts = path.split("/")
            name = parts[1] if len(parts) > 1 and parts[0] == "skills" else ""
            if name and name not in excluded and (REPO_ROOT / "skills" / name / "SKILL.md").is_file():
                listed.append(ln)
        self.assertEqual(pending, len(listed))


if __name__ == "__main__":
    unittest.main()
