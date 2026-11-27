#!/usr/bin/env python3
"""``check-tool-neutral.sh`` の回帰テスト。

静的検査は「検出できること」が仕事なので、緑になるだけでは何も証明しない。
一時ディレクトリへ fixture のリポジトリ（skills/ と .claude/agents/）を作り、
bash スクリプトを subprocess で実行して終了コードと結果行を確かめる。

実行:
    python3 .github/scripts/test_check_tool_neutral.py

使う bash は環境変数 ``TOOL_NEUTRAL_BASH``（既定 ``bash``）で切り替える。
macOS の /bin/bash（3.2）と PATH 上の bash 5 の両方で通すための口。
規約 tool-neutral-skills.md の「同梱スクリプト」正規形のフェンスも抜き出して実行する。
標準ライブラリの unittest のみを使う。
"""

from __future__ import annotations

import os
import pathlib
import re
import shutil
import shlex
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent / "check-tool-neutral.sh"
BASH = os.environ.get("TOOL_NEUTRAL_BASH", "bash")
MARKER = "<!-- tool-neutral: allow -->"
RESULT_RE = re.compile(
    r"^TOOL_NEUTRAL_RESULT violations=(\d+) missing_sandbox=(\d+) allowed=(\d+)$",
    re.MULTILINE,
)

CLEAN_BODY = "# 手順\n\n## sandbox 環境での実行\n\n許可された範囲で実行する。\n"


def run(root: pathlib.Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [BASH, str(SCRIPT), *args, str(root)],
        capture_output=True,
        text=True,
        check=False,
    )


def counts(proc: subprocess.CompletedProcess) -> tuple[int, int, int]:
    m = RESULT_RE.search(proc.stdout)
    assert m, f"結果行が無い: stdout={proc.stdout!r} stderr={proc.stderr!r}"
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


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
        v, m, a = counts(strict)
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
        self.assertEqual(counts(proc), (0, 0, 1))

    def test_3_excluded_skill(self) -> None:
        self.skill("a", CLEAN_BODY)
        self.skill("init-claude", "Agent ツール subagent_type\n")  # sandbox 節も無い
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0))

    def test_3b_setup_skills_are_checked(self) -> None:
        # init/update-codex・opencode は自分の対象ツール名を書いてよいだけで、
        # Claude Code 専用の記述の禁止と sandbox 節の必須は適用される（除外しない）。
        for name in ("init-codex", "update-codex", "init-opencode", "update-opencode"):
            self.skill(name, CLEAN_BODY + "$ARGUMENTS\n")
        self.skill("update-opencode-x", "# 手順\n")  # 名前の前方一致で除外されないこと
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (4, 1, 0))
        self.assertIn("skills/init-codex/SKILL.md:", proc.stdout)

    def test_4_missing_sandbox(self) -> None:
        self.skill("a", "# 手順\n\n本文のみ\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (0, 1, 0))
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
        self.assertEqual(counts(proc), (4, 0, 0))
        for term in ('isolation: "worktree"', "Bash ツール", "Claude が", "Claude は"):
            self.assertIn(f": {term}\n", proc.stdout)

        self.skill("a", CLEAN_BODY + "Claude Code が実行する\nClaude Code は読む\n")
        ok = run(self.root, "--strict")
        self.assertEqual(ok.returncode, 0, ok.stdout)
        self.assertEqual(counts(ok), (0, 0, 0))

    # --- cwd 相対の同梱スクリプトパス（#951）---
    def test_7_cwd_script_positive(self) -> None:
        body = (
            "skills/x/scripts/a.sh\n"
            ".agents/skills/x/scripts/a.sh\n"
            ".claude/skills/x/scripts/a.sh\n"
        )
        self.skill("a", CLEAN_BODY + body)
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (3, 0, 0))
        self.assertIn(": cwd-relative script path\n", proc.stdout)

    def test_7b_cwd_script_positions(self) -> None:
        cases = {
            "fence": '```bash\nbash "skills/x/scripts/a.sh"\n```\n',
            "jp": "実行はskills/x/scripts/a.sh\n",
            "dotslash": "bash ./.claude/skills/x/scripts/a.sh\n",
            "once": "`.agents/skills/x/scripts/a.sh`\n",
            "quoted_rel_space": 'bash "skills/x/scripts/a.sh" "/opt/a b/c"\n',
            "quoted_abs_then_rel": 'bash "/opt/a b/c" skills/x/scripts/a.sh\n',
            "prose_abs_then_rel": '"/opt/tools または skills/x/scripts/a.sh を使う"\n',
            "prose_abs_then_rel_single": "'/opt/tools or skills/x/scripts/a.sh to use'\n",
            "prose_abs_word_rel_end": '"/opt/tools の代わりに 次の skills/x/scripts/a.sh"\n',
            "fence_assign_then_rel": '```bash\nr=/opt/x; bash skills/x/scripts/a.sh\n```\n',
            "fence_backtick_subst_rel": '```bash\nr=`/bin/bash skills/x/scripts/a.sh`\n```\n',
            "fence_dollar_subst_rel": '```bash\nr=$(/bin/bash skills/x/scripts/a.sh)\n```\n',
            "prose_abs_word_rel_end_backtick": "`/opt/tools or skills/x/scripts/a.sh`\n",
            "fence_semicolon": '```bash\n/abs/cmd;skills/x/scripts/a.sh\n```\n',
            "fence_pipe": '```bash\ncat x|skills/x/scripts/a.sh\n```\n',
            "fence_amp": '```bash\n/abs/cmd&&skills/x/scripts/a.sh\n```\n',
            "fence_long_not_closed_by_short": '````bash\n```\nbash skills/x/scripts/a.sh\n````\n',
            "fence_tilde_not_closed_by_backtick": '~~~bash\n```\nbash skills/x/scripts/a.sh\n~~~\n',
            "fence_abs_then_rel": '```bash\nbash "/opt/a b/c" skills/x/scripts/a.sh\n```\n',
            "fence_dq_subst_rel": '```bash\nresult="$(bash skills/x/scripts/a.sh)"\n```\n',
            "fence_dq_subst_nested": '```bash\necho "a $(echo "$(bash skills/x/scripts/a.sh)") b"\n```\n',
            "fence_opt_rel": '```bash\ntool --file=skills/x/scripts/a.sh\n```\n',
            "fence_backtick_not_closed_by_tilde_tail": '```bash\n```~\nbash skills/x/scripts/a.sh\n```\n',
            "quote_fence_rel": '> ```bash\n> bash skills/x/scripts/a.sh\n> ```\n',
            "prose_abs_then_rel_backtick": "`/opt/tools or skills/x/scripts/a.sh to use`\n",
        }
        for name, text in cases.items():
            with self.subTest(name):
                self.skill("a", CLEAN_BODY + text)
                proc = run(self.root, "--strict")
                self.assertEqual(proc.returncode, 1, proc.stdout)
                self.assertEqual(counts(proc), (1, 0, 0))

    def test_7c_cwd_script_in_references(self) -> None:
        self.skill("a", CLEAN_BODY, ref="bash skills/x/scripts/a.sh\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (1, 0, 0))
        self.assertIn("skills/a/references/r.md:1:", proc.stdout)

    def test_7d_marker_does_not_exempt(self) -> None:
        self.skill("a", CLEAN_BODY + f"skills/x/scripts/a.sh {MARKER}\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 1, proc.stdout)
        self.assertEqual(counts(proc), (1, 0, 0))
        self.skill("a", CLEAN_BODY + f"AskUserQuestion skills/x/scripts/a.sh {MARKER}\n")
        self.assertEqual(counts(run(self.root, "--strict")), (1, 0, 1))

    def test_7e_warn_mode(self) -> None:
        self.skill("a", CLEAN_BODY + "skills/x/scripts/a.sh\n")
        proc = run(self.root)
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (1, 0, 0))

    def test_7f_cwd_script_negative(self) -> None:
        lines = [
            '"${SKILL_DIR}/scripts/a.sh"',
            "~/.agents/skills/x/scripts/a.sh",
            "~/.claude/skills/x/scripts/a.sh",
            "$HOME/.agents/skills/x/scripts/a.sh",
            "/abs/.claude/skills/x/scripts/a.sh",
            "agent-skills/x/scripts/a.sh",
            "skills/x/references/a.md",
            "scripts/a.sh",
            "../skills/x/scripts/a.sh",
            '`bash "/opt/shared skills/x/scripts/a.sh"`',
            "`bash '/opt/shared skills/x/scripts/a.sh'`",
            '`"/opt/shared skills/x/scripts/a.sh"`',
            '実行は `"/opt/shared skills/x/scripts/a.sh"` で行う',
            '`bash "$HOME/my skills/x/scripts/a.sh"`',
            '```bash\nSCRIPT="/opt/shared files skills/x/scripts/a.sh"\n```',
            '```bash\nSCRIPT=/opt/shared/\\ files/skills/x/scripts/a.sh\n```',
            '```bash\nr=`/bin/bash "/opt/a b/skills/x/scripts/a.sh"`\n```',
            '```bash\nbash "/opt/shared skills/x/scripts/a b.sh"\n```',
            "```bash\nbash '/opt/shared skills/x/scripts/a b.sh'\n```",
            "bash /opt/shared/\\ skills/x/scripts/a.sh",
            "```bash\nbash /opt/shared/\\ skills/x/scripts/a.sh\n```",
            '`bash "/opt/shared skills/x/scripts/a b.sh"`',
            "`bash '/opt/shared skills/x/scripts/a b.sh'`",
            '`bash "../shared skills/x/scripts/a.sh"`',
            '`"../shared skills/x/scripts/a.sh"`',
            '```bash\nbash "../shared skills/x/scripts/a.sh"\n```',
            '```bash\ntool --file="/opt/shared skills/x/scripts/a.sh"\n```',
            '`tool --file="/opt/shared skills/x/scripts/a.sh"`',
            '> ```bash\n> bash "/opt/shared skills/x/scripts/a.sh"\n> ```',
            '```bash\nr="$(bash "/opt/a b/skills/x/scripts/a.sh")"\n```',
            '```bash\nr="$(bash /opt/x/a.sh)"\n```',
        ]
        for line in lines:
            with self.subTest(line):
                self.skill("a", CLEAN_BODY + line + "\n")
                proc = run(self.root, "--strict")
                self.assertEqual(proc.returncode, 0, proc.stdout)
                self.assertEqual(counts(proc), (0, 0, 0))

    def test_7g_excluded_skill_cwd_script(self) -> None:
        self.skill("init-claude", ".claude/skills/x/scripts/a.sh\n")
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0))

    def test_clean_repo(self) -> None:
        self.skill("a", CLEAN_BODY)
        proc = run(self.root, "--strict")
        self.assertEqual(proc.returncode, 0, proc.stdout)
        self.assertEqual(counts(proc), (0, 0, 0))


RULE = SCRIPT.parent.parent.parent / ".claude/rules/tool-neutral-skills.md"
CANON_RE = re.compile(
    r"<!-- script-dir-canonical:begin -->\n```bash\n(.*?)```\n<!-- script-dir-canonical:end -->",
    re.DOTALL,
)
PLACEHOLDER = "'<このスキルの SKILL.md があるディレクトリの絶対パス>'"


class SkillDirCanonicalFenceTest(unittest.TestCase):
    """規約の正規形フェンスを実行し、受理と拒否を確かめる。"""

    shell = BASH

    @classmethod
    def fence(cls) -> str:
        found = CANON_RE.findall(RULE.read_text(encoding="utf-8"))
        assert len(found) == 1, f"正規形の区間が 1 つでない: {len(found)}"
        assert PLACEHOLDER in found[0]
        return found[0]

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = pathlib.Path(self._tmp.name).resolve()
        self.cwd = self.tmp / "cwd"
        self.cwd.mkdir()
        self.good = self.tmp / "base dir" / "update-docs"
        self.mk(self.good)
        # 作業ディレクトリ側の囮（3 レイアウト）。実行されてはならない。
        for lay in ("skills", ".agents/skills", ".claude/skills"):
            d = self.cwd / lay / "update-docs" / "scripts"
            d.mkdir(parents=True)
            decoy_sh = d / "select-target.sh"
            decoy_sh.write_text('#!/bin/bash\necho decoy >> "$DECOY"\n')
            os.chmod(decoy_sh, 0o755)
            # SKILL.md を持つ有効な同名スキルとして置く（存在条件で作業ディレクトリ側を選ぶ回帰を検出する）
            (d.parent / "SKILL.md").write_text("---\nname: update-docs\n---\n")
        self.sentinel = self.tmp / "sentinel"
        self.decoy = self.tmp / "decoy"

    def mk(self, d: pathlib.Path, skill_md: bool = True, script: bool = True) -> pathlib.Path:
        (d / "scripts").mkdir(parents=True)
        if skill_md:
            (d / "SKILL.md").write_text("---\nname: other\n---\n")
        if script:
            (d / "scripts" / "select-target.sh").write_text('echo ran >> "$SENTINEL"\n')
        return d

    def run_fence(self, value: str) -> subprocess.CompletedProcess:
        code = self.fence().replace(PLACEHOLDER, shlex.quote(value))
        env = dict(os.environ, SENTINEL=str(self.sentinel), DECOY=str(self.decoy))
        return subprocess.run([self.shell, "-c", code], cwd=self.cwd, env=env,
                              capture_output=True, text=True, check=False)

    def accept(self, value: str) -> None:
        proc = self.run_fence(value)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue(self.sentinel.exists())
        self.assertFalse(self.decoy.exists())

    def reject(self, value: str, msg: str) -> None:
        proc = self.run_fence(value)
        self.assertEqual(proc.returncode, 1, (value, proc.stdout, proc.stderr))
        self.assertIn(msg, proc.stderr, value)
        self.assertFalse(self.sentinel.exists(), value)
        self.assertFalse(self.decoy.exists(), value)

    def test_accept_space_path(self) -> None:
        self.accept(str(self.good))

    def test_accept_trailing_slash(self) -> None:
        self.accept(str(self.good) + "/")

    def test_accept_symlink_dir(self) -> None:
        link = self.tmp / "links" / "ok" / "update-docs"
        link.parent.mkdir(parents=True)
        link.symlink_to(self.good)
        self.accept(str(link))

    def test_accept_hidden_dir(self) -> None:
        self.accept(str(self.mk(self.tmp / "home" / ".agents" / "skills" / "update-docs")))

    def test_accept_ignores_frontmatter_name(self) -> None:
        # good の SKILL.md は name: other。frontmatter を解析しないことの固定。
        self.accept(str(self.good))

    def test_reject_placeholder_and_relative(self) -> None:
        self.reject("<このスキルの SKILL.md があるディレクトリの絶対パス>", "絶対パスでない")
        self.reject("update-docs", "絶対パスでない")
        self.reject("./update-docs", "絶対パスでない")

    def test_reject_angle_brackets(self) -> None:
        self.reject("/x/<y>/update-docs", "未置換")
        self.reject("/x/<y/update-docs", "未置換")
        self.reject("/x/y>/update-docs", "未置換")

    def test_reject_dot_components(self) -> None:
        g = str(self.good)
        parent = str(self.good.parent)
        self.reject(f"{parent}/../base dir/update-docs", "成分")
        self.reject(f"{g}/..", "成分")
        self.reject(f"{parent}/./update-docs", "成分")
        self.reject(f"{g}/.", "成分")

    def test_reject_newline(self) -> None:
        self.mk(self.tmp / "a\nb" / "update-docs")
        self.reject(str(self.tmp / "a\nb" / "update-docs"), "改行")

    def test_reject_double_trailing_slash(self) -> None:
        self.reject(str(self.good) + "//", "一致しない")

    def test_reject_name_mismatch(self) -> None:
        self.reject(str(self.mk(self.tmp / "x" / "other-skill")), "一致しない")
        wrong = self.tmp / "links" / "wrong"
        wrong.parent.mkdir(parents=True)
        wrong.symlink_to(self.good)
        self.reject(str(wrong), "一致しない")

    def test_reject_missing_skill_md(self) -> None:
        d = self.mk(self.tmp / "n1" / "update-docs", skill_md=False)
        self.reject(str(d), "SKILL.md が無い")

    def test_reject_missing_script(self) -> None:
        d = self.mk(self.tmp / "n2" / "update-docs", script=False)
        self.reject(str(d), "select-target.sh が無い")


@unittest.skipUnless(shutil.which("zsh"), "zsh が無い")
class SkillDirCanonicalFenceZshTest(SkillDirCanonicalFenceTest):
    shell = "zsh"


if __name__ == "__main__":
    unittest.main()
