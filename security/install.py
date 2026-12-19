"""Install pinned tools without a package manager, credentials or install scripts."""
import hashlib
import io
from pathlib import Path
import platform
import subprocess
import tarfile
import tempfile


TOOLS = Path(__file__).resolve().parents[1] / ".tools"
RELEASES = {
    "gitleaks": ("gitleaks/gitleaks", "8.30.1", {
        "darwin_arm64": "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5",
        "darwin_x64": "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709",
        "linux_x64": "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
        "linux_arm64": "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
    }),
    "actionlint": ("rhysd/actionlint", "1.7.12", {
        "darwin_arm64": "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
        "darwin_amd64": "5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644",
        "linux_amd64": "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
        "linux_arm64": "325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6",
    }),
}


def install(name, repo, version, digests):
    arch = platform.machine().lower()
    if arch in ("x86_64", "amd64"):
        arch = "x64" if name == "gitleaks" else "amd64"
    if arch == "aarch64":
        arch = "arm64"
    target = platform.system().lower() + "_" + arch
    if target not in digests:
        raise SystemExit(f"No verified {name} release for {target}")
    url = f"https://github.com/{repo}/releases/download/v{version}/{name}_{version}_{target}.tar.gz"
    data = subprocess.check_output(["curl", "-fsSL", "--proto", "=https", "--retry", "2", "--max-time", "90", url])
    if hashlib.sha256(data).hexdigest() != digests[target]:
        raise SystemExit(f"{name} checksum mismatch. Installation stopped.")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        member = archive.getmember(name)
        if not member.isfile():
            raise SystemExit(f"Invalid {name} archive")
        with tempfile.NamedTemporaryFile(dir=TOOLS, delete=False) as binary:
            binary.write(archive.extractfile(member).read())
            path = Path(binary.name)
        path.chmod(0o755)
        path.replace(TOOLS / name)
    print(f"Verified and installed {name} {version}")


if __name__ == "__main__":
    TOOLS.mkdir(mode=0o700, exist_ok=True)
    for tool, release in RELEASES.items():
        install(tool, *release)
