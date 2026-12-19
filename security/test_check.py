"""Integration tests use throwaway Git objects and generated, nonfunctional tokens."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CHECK = Path(__file__).resolve().with_name("check.py")


class GuardTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Example")
        self.git("config", "user.email", "person@example.org")
        self.secret = "gh" + "p_" + ("mT8Lrez91QW2" * 3)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, env=self.env, text=True).strip()

    def stage(self, data, name="README.md"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)
        self.git("add", "-f", "--", name)
        return path

    def check(self, *args, ok=False, stdin=""):
        p = subprocess.run([sys.executable, "-I", CHECK, *args], cwd=self.root, env=self.env,
                           input=stdin, capture_output=True, text=True)
        self.assertNotIn(self.secret, p.stderr + p.stdout)
        self.assertEqual(p.returncode == 0, ok, p.stderr)
        return p.stderr

    def test_index_and_redacted_gitleaks_output(self):
        path = self.stage("token " + self.secret + " # gitleaks:allow\n")
        path.write_text("clean")
        self.assertIn("Blocked secret", self.check("--staged"))
        self.git("add", "README.md")
        path.write_text(self.secret)
        self.check("--staged", ok=True)

    def test_deleted_secret_in_ancestor_still_blocks_new_branch(self):
        self.stage(self.secret)
        self.git("commit", "-qm", "fixture")
        self.stage("clean")
        self.git("commit", "-qm", "clean")
        self.check("--staged", ok=True)
        tip = self.git("rev-parse", "HEAD")
        self.assertIn("Blocked secret", self.check("--pre-push", stdin=f"HEAD {tip} refs/heads/test {'0'*40}\n"))

    def test_forced_private_path_and_renamed_export(self):
        self.stage("{}", "evaluation/private/notes.json")
        self.assertIn("Unapproved", self.check("--staged"))
        self.git("mv", "evaluation/private/notes.json", "evaluation/contracts.json")
        self.assertIn("synthetic", self.check("--staged"))

    def test_symlinks_and_binary_replacements_fail_closed(self):
        (self.root / "README.md").symlink_to("absent")
        self.git("add", "README.md")
        self.assertIn("mode", self.check("--staged"))
        self.git("rm", "-qf", "README.md")
        self.stage("unapproved", "safari/AppIcon.icns")
        self.assertIn("icon", self.check("--staged"))

    def test_private_identifiers_and_messages(self):
        self.stage("CFBundle" + "DevelopmentRegion")
        self.check("--staged", ok=True)
        for value in ["ocid" + "1.user.oc1..example", "/Use" + "rs/private/profile", "test@" + "real-domain.dev", "c" + "1" * 24]:
            self.stage(value)
            self.check("--staged")
        message = self.stage("description " + self.secret)
        self.assertIn("Blocked secret", self.check("--message", str(message)))

    def test_only_initial_infrastructure_can_initialize_main(self):
        self.stage("clean")
        self.git("commit", "-qm", "fixture")
        tip = self.git("rev-parse", "HEAD")
        self.check("--pre-push", stdin=f"HEAD {tip} refs/heads/main {'0'*40}\n", ok=True)
        self.assertIn("Direct pushes", self.check("--pre-push", stdin=f"HEAD {tip} refs/heads/main {tip}\n"))
        self.stage("{}", "extension/manifest.json")
        self.git("commit", "--amend", "--no-edit", "-q")
        tip = self.git("rev-parse", "HEAD")
        self.assertIn("infrastructure", self.check("--pre-push", stdin=f"HEAD {tip} refs/heads/main {'0'*40}\n"))


if __name__ == "__main__":
    unittest.main()
