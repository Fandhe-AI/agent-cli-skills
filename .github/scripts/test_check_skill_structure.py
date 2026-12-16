#!/usr/bin/env python3
"""``check-skill-structure.sh`` の回帰テスト（frontmatter のキー検査）。

一時ディレクトリへ fixture のリポジトリ（skills/ と skills-lock.json）を作り、
bash スクリプトを subprocess で実行して終了コードとエラー行を確かめる。
パイプ容量（Linux は 64 KiB）を超える frontmatter では、キーの照合を早く終える読み手を
パイプの後段に置くと書き手が SIGPIPE を受け、pipefail で「キーが無い」と誤判定する。

実行:
    python3 .github/scripts/test_check_skill_structure.py

使う bash は環境変数 ``SKILL_STRUCTURE_BASH``（既定 ``bash``）で切り替える。
標準ライブラリの unittest のみを使う。
"""

from __future__ import annotations

import os
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent / "check-skill-structure.sh"
BASH = os.environ.get("SKILL_STRUCTURE_BASH", "bash")
# 1 行 61 バイト × 4000 行 ≒ 240 KB。パイプ容量を確実に超える。
PADDING = "".join(f"pad{i:05d}: {'x' * 50}\n" for i in range(4000))


def frontmatter(*lines: str, padding: str = "") -> str:
    return "---\n" + "".join(f"{line}\n" for line in lines) + padding + "---\n\n# body\n"


class CheckSkillStructureTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = pathlib.Path(self._tmp.name)
        (self.root / "skills-lock.json").write_text("{}\n", encoding="utf-8")

    def add_skill(self, name: str, text: str) -> None:
        d = self.root / "skills" / name
        d.mkdir(parents=True)
        (d / "SKILL.md").write_text(text, encoding="utf-8")

    def run_check(self) -> subprocess.CompletedProcess:
        return subprocess.run(
            [BASH, str(SCRIPT), str(self.root)],
            capture_output=True,
            text=True,
            check=False,
        )

    def missing_lines(self, proc: subprocess.CompletedProcess) -> list[str]:
        return [line for line in proc.stdout.splitlines() if "が無い" in line]

    def test_small_frontmatter_passes(self) -> None:
        self.add_skill("small", frontmatter("name: small", "description: d", "user-invocable: true"))
        proc = self.run_check()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("skill structure check passed", proc.stdout)

    def test_large_frontmatter_with_all_keys_passes(self) -> None:
        # キーを先頭に置き、照合が残りの行を読む前に終わる条件にする。
        self.add_skill(
            "big",
            frontmatter("name: big", "description: d", "user-invocable: true", padding=PADDING),
        )
        proc = self.run_check()
        self.assertEqual(self.missing_lines(proc), [], proc.stdout + proc.stderr)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

    def test_large_frontmatter_still_detects_missing_key(self) -> None:
        self.add_skill(
            "big",
            frontmatter("description: d", "user-invocable: true", padding=PADDING),
        )
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertEqual(
            self.missing_lines(proc),
            ["::error::skills/big/SKILL.md: frontmatter に 'name:' が無い"],
        )

    def test_large_frontmatter_still_checks_user_invocable_value(self) -> None:
        self.add_skill(
            "big",
            frontmatter("name: big", "description: d", "user-invocable: yes", padding=PADDING),
        )
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertEqual(self.missing_lines(proc), [], proc.stdout)
        self.assertIn("user-invocable の値 'yes' が不正", proc.stdout)

    def test_large_frontmatter_still_detects_duplicate_user_invocable(self) -> None:
        self.add_skill(
            "big",
            frontmatter(
                "name: big", "description: d", "user-invocable: true", "user-invocable: yes",
                padding=PADDING,
            ),
        )
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertEqual(self.missing_lines(proc), [], proc.stdout)
        self.assertIn("user-invocable キーが重複 (2 件。1 件のみ許容)", proc.stdout)

    def test_large_frontmatter_still_detects_name_mismatch(self) -> None:
        # name の値は `grep | head -n 1` で取る。head が先に終わっても値を取り違えないこと。
        self.add_skill(
            "big",
            frontmatter("name: other", "description: d", "user-invocable: true", padding=PADDING),
        )
        proc = self.run_check()
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertEqual(self.missing_lines(proc), [], proc.stdout)
        self.assertIn("name 'other' がディレクトリ名 'big' と不一致", proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
