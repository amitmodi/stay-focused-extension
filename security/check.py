"""Scan exact Git objects. Never print file contents, commit messages or matches."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

TOOLS = Path(__file__).resolve().parents[1] / ".tools"
# Binary files cannot be reviewed with a text scanner. Approve each icon by digest.
ICONS = {
    "extension/icons/icon-16.png": "3b441d0bc08ce69fe43cb3b2d986ab30728f4f5539108e3f70d49044f1fe5b4f",
    "extension/icons/icon-32.png": "764f91104d9b656b68a4b6df4d6ddcca3e01bb205e0b519ed25cbe02e1a2c5ce",
    "extension/icons/icon-48.png": "9211a32bf514999fb21dca08b684c1b0a845e1729e4f4240c7c32b8a11de93f6",
    "extension/icons/icon-128.png": "27f79c02363447985aa4c0dff6e10a8ce0e3c7625a57b101f97e90c672cb95df",
    "safari/AppIcon.icns": "f60105e8343e06b1469a305ed99ccbbe3c8d61114a2119cde50966f27711f911",
}
FILES = re.compile(
    r"(?:README|SECURITY|CONTRIBUTING|AGENTS|BACKLOG|CHANGELOG)\.md|LICENSE|\.gitignore|package(?:-lock)?\.json"
    r"|\.githooks/(?:pre-commit|commit-msg|pre-push)"
    r"|\.github/(?:workflows/[a-z-]+\.yml|dependabot\.yml|pull_request_template\.md|CODEOWNERS)"
    r"|(?:security|docs)/[a-zA-Z0-9_-]+\.(?:py|md|json|sh)"
    r"|extension/(?:manifest\.json|icons/mark\.svg|(?:lib/)?[a-z0-9_-]+\.(?:js|css|html))"
    r"|safari/[A-Za-z0-9_-]+\.(?:m|entitlements)"
    r"|scripts/(?:lib/)?[a-z0-9_-]+\.mjs"
    r"|tests/(?:fixtures/|browser/)?[A-Za-z0-9_.-]+\.(?:js|mjs|m)"
    r"|evaluation/(?:[a-z_]+\.py|baseline\.mjs|review-ui\.test\.mjs|review-template\.html"
    r"|prompts/classify-v[0-9]+\.txt|(?:contracts|focus-contracts-v[0-9]+|schema(?:-v[0-9]+)?|policy|model-selection)\.json)"
)
SENSITIVE = {
    "personal path": re.compile(r"(?i)(?:/(?:Users|home)/[a-z0-9_.-]+/|[A-Z]:\\Users\\[^\\]+\\)"),
    "cloud identifier": re.compile(r"(?i:\bocid1\.[a-z0-9_-]+\.[a-z0-9.-]+|cloud\.langfuse\.com/project/[a-z0-9])|(?<!\w)c[a-z0-9]{24}\b"),
    "internal host": re.compile(r"(?i)\b[\w.-]+\.(?:oraclecorp\.com|corp|internal)\b"),
    "private address": re.compile(r"(?i)\b(?!noreply@github\.com\b)[\w.+-]+@(?!example\.(?:org|net|com)\b|(?:[\w.-]+\.)?invalid\b|(?:users\.)?noreply\.github\.com\b)[\w.-]+\.[a-z]{2,}\b"),
    "private key": re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
    "credential assignment": re.compile(r"""(?i)\b(?:password|access_token|api[_-]?key|secret[_-]?key|client_secret)["']?\s*[:=]\s*["']?[a-z0-9+/_.=-]{8,}"""),
    "private export": re.compile(r'"(?:reviewed_at|youtube-feedback:[^"]+|priorOverride|provider_region|dataset_sha256)"\s*:|"redact_names"\s*:\s*\[\s*"'),
}
MAX_BYTES = 1024 * 1024


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args], stderr=subprocess.DEVNULL)


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def entries(commit=None):
    rows = git("ls-tree", "-r", "-z", commit) if commit else git("ls-files", "--stage", "-z")
    for row in rows.split(b"\0"):
        if not row:
            continue
        info, name = row.split(b"\t", 1)
        mode, middle, last = info.split()
        require(mode in (b"100644", b"100755") and (middle == b"blob" if commit else last == b"0"),
                "Unexpected file mode, link, submodule or merge conflict.")
        yield name.decode("utf8"), (last if commit else middle).decode("ascii")


class Scan:
    def __init__(self, folder):
        self.folder = folder
        self.scanned = set()
        self.sources = {}

    def text(self, name, data):
        require(len(data) <= MAX_BYTES and b"\0" not in data, f"Binary or oversized file in {name}")
        text = data.decode("utf8")
        for rule, pattern in SENSITIVE.items():
            if rule == "private export" and not name.endswith((".json", ".jsonl")):
                continue
            match = pattern.search(text)
            if match:
                line = text.count("\n", 0, match.start()) + 1
                raise SystemExit(f"Blocked {rule} in {name} at line {line} (value withheld).")
        # Neutral filenames keep scanner defaults from skipping lock files or test fixtures.
        target = self.folder / f"item{len(self.sources)}.txt"
        self.sources[target.name] = name
        target.write_bytes(data)

    def tree(self, commit=None, bootstrap=False):
        for name, oid in entries(commit):
            require(name in ICONS or FILES.fullmatch(name),
                    "Unapproved file path. Check the staged file list or the outgoing commit history.")
            if bootstrap:
                require(not name.startswith(("extension/", "tests/", "scripts/", "safari/", "evaluation/", "package")),
                        "Only the infrastructure commit can initialize main.")
            if (name, oid) in self.scanned:
                continue
            self.scanned.add((name, oid))
            require(int(git("cat-file", "-s", oid)) <= MAX_BYTES, f"Oversized file in {name}")
            data = git("cat-file", "blob", oid)
            if name in ICONS:
                require(hashlib.sha256(data).hexdigest() == ICONS[name], f"Unreviewed icon in {name}")
            else:
                self.text(name, data)
                if name.startswith("evaluation/") and "contracts" in name:
                    cases = json.loads(data)
                    require(isinstance(cases, list) and all(
                        isinstance(c, dict) and c.get("group") == "synthetic" and c.get("split") == "contract"
                        and c.get("annotation") == {"status": "synthetic_not_human_gold"} for c in cases),
                        "Only synthetic cases are allowed in contract fixtures.")

    def history(self, tips):
        require(git("rev-parse", "--is-shallow-repository").strip() == b"false", "Full Git history required.")
        for commit in git("rev-list", *tips).decode().splitlines():
            self.tree(commit)
            raw = git("cat-file", "commit", commit)
            self.text("commit " + commit[:12], raw)

    def finish(self):
        tool = TOOLS / "gitleaks"
        require(tool.is_file(), "Missing Gitleaks. Run python3 -I security/install.py.")
        result = subprocess.run([tool, "dir", "--no-banner", "--no-color", "--redact=100",
                                 "--ignore-gitleaks-allow", "--report-format=json", "--report-path=-", "."],
                                cwd=self.folder, capture_output=True,
                                env={k: v for k, v in os.environ.items() if not k.startswith("GITLEAKS_")})
        if result.returncode:
            try:
                findings = json.loads(result.stdout)
                for finding in findings[:10]:
                    source = self.sources.get(Path(finding["File"]).name, "object")
                    print(f"Blocked secret in {source} at line {int(finding['StartLine'])} (value withheld).", file=sys.stderr)
            except (ValueError, TypeError, KeyError):
                pass
            raise SystemExit("Gitleaks failed or found a secret. Push or commit stopped.")
        print(f"Privacy checks passed for {len(self.scanned)} file versions and {len(self.sources)} text objects.")


def push_tips(scan):
    tips = []
    for line in sys.stdin:
        _, oid, remote, before = line.split()
        require(remote.startswith("refs/heads/"), "Only branch pushes are supported by this review workflow.")
        require(oid.strip("0"), "Branch deletion needs a separate repository operation.")
        if remote == "refs/heads/main":
            require(not before.strip("0") and len(git("rev-list", "--parents", "-1", oid).split()) == 1,
                    "Direct pushes to main are disabled. Open a pull request.")
            scan.tree(oid, bootstrap=True)
        scan.text("branch name", remote.encode())
        tips.append(oid)
    return tips


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--staged", action="store_true")
    group.add_argument("--history", nargs="+")
    group.add_argument("--pre-push", action="store_true")
    group.add_argument("--message", type=Path)
    group.add_argument("--pull-request", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="focus-scan-") as temp:
        scan = Scan(Path(temp))
        if args.staged:
            scan.tree()
        elif args.message:
            scan.text("commit message", args.message.read_bytes())
        elif args.pull_request:
            pr = json.loads(args.pull_request.read_bytes())["pull_request"]
            for name, value in (("title", pr["title"]), ("description", pr["body"]), ("branch", pr["head"]["ref"])):
                scan.text("PR " + name, (value or "").encode())
        else:
            tips = push_tips(scan) if args.pre_push else args.history
            if tips:
                resolved = [git("rev-parse", "--verify", "--end-of-options", t + "^{commit}").decode().strip() for t in tips]
                scan.history(resolved)
        scan.finish()


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, subprocess.SubprocessError, ValueError):
        sys.exit("Privacy scan could not complete. No content was printed.")
