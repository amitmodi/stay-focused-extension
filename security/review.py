"""Review the extension's high-risk surfaces without importing candidate code."""
import json
from pathlib import Path
import re
import sys


def require(condition, message):
    if not condition:
        sys.exit(message)


def inspect(root):
    manifest = json.loads((root / "manifest.json").read_text())
    require(manifest["manifest_version"] == 3, "Review manifest type")
    require(sorted(manifest["permissions"]) == ["alarms", "declarativeNetRequestWithHostAccess", "storage"],
            "Review changed browser privileges")
    require(not set(manifest).intersection({"optional_permissions", "externally_connectable", "devtools_page",
                                             "sandbox", "oauth2", "update_url", "chrome_url_overrides"}),
            "Review new privileged manifest entry")
    require(all(re.fullmatch(r"\*://\*\.[a-z0-9.-]+\.[a-z]+/\*", p) for p in manifest["host_permissions"]),
            "Review broad or unexpected required origins")
    require(manifest["optional_host_permissions"] == ["*://*/*"], "Review optional site access")
    require(manifest["content_scripts"] == [{
        "matches": ["*://*.youtube.com/*", "*://*.youtu.be/*"], "css": ["youtube-focus.css"],
        "js": ["feedback-ui.js", "youtube-focus.js"], "run_at": "document_start", "all_frames": False,
    }], "Review content script scope and injection settings")
    require(manifest["web_accessible_resources"] == [{"resources": ["blocked.html"], "matches": ["<all_urls>"]}],
            "Review externally visible resources")
    require(manifest["content_security_policy"] == {
        "extension_pages": "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"},
        "Review extension security policy")
    risky = re.compile(r"\b(?:eval|Function|XMLHttpRequest|WebSocket|EventSource|sendBeacon|insertAdjacentHTML|importScripts)\s*\("
                       r"|\b(?:innerHTML|outerHTML|srcdoc)\s*=|document\.write\s*\(|\bstorage\.sync\b")
    for path in root.rglob("*.js"):
        code = path.read_text()
        require(not risky.search(code), f"Review dynamic code, HTML injection or data transfer in {path}")
        calls = re.findall(r"\bfetch\s*\(", code)
        if path == root / "lib/youtube.js":
            require(len(calls) == 1 and 'new URL("https://www.youtube.com/oembed")' in code
                    and 'credentials: "omit"' in code and 'redirect: "error"' in code,
                    "Review the YouTube metadata request")
        else:
            require(not calls, f"Review a new network call in {path}")
    print("Checked manifest privileges, script scope, content security policy and network call patterns.")


if __name__ == "__main__":
    inspect(Path("extension"))
