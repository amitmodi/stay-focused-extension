"""Publish a prepared bundle using a separately approved project credential.

Secrets travel only over verified SSH to the existing backend process, then HTTPS
to the fixed Langfuse project. They are never printed, put in argv, copied to the
extension, or written to the VM. No OCI generation is performed by this command.
"""
import argparse
import base64
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

from .pilot import ROOT


def credentials(path):
    path = Path(path)
    if path.stat().st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise ValueError("Credential file must be readable only by its owner (mode 600)")
    values = {}
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if separator and key.strip() in {"LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"}:
            values[key.strip()] = value.strip().strip('"').strip("'")
    if set(values) != {"LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"}:
        raise ValueError("Missing Langfuse project key")
    return values


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--plan", required=True)
    p.add_argument("--project-id", required=True, help="Expected destination, verified independently of the plan")
    p.add_argument("--credentials", required=True)
    p.add_argument("--receipts", required=True)
    p.add_argument("--ssh-port", type=int, default=22022)
    p.add_argument("--ssh-key", required=True)
    p.add_argument("--known-hosts", required=True)
    p.add_argument("--host-key-alias", required=True)
    args = p.parse_args()
    plan = json.loads(Path(args.plan).read_text())
    if not args.project_id.strip() or args.project_id != plan.get("project_id"):
        raise ValueError("The requested project must match the plan")
    job = {"plan": plan, "expected_project_id": args.project_id, "credentials": credentials(args.credentials)}
    encoded = base64.b64encode(json.dumps(job).encode()).decode()
    script = (ROOT / "langfuse_worker.py").read_text() + "\nimport base64\npublish(json.loads(base64.b64decode(" + repr(encoded) + ")))\n"
    command = ["ssh", "-p", str(args.ssh_port), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
        "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlias=" + args.host_key_alias,
        "-o", "UserKnownHostsFile=" + args.known_hosts, "-i", args.ssh_key, "opc@127.0.0.1",
        "python3 -"]
    process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    process.stdin.write(script); process.stdin.close()
    receipt_path = Path(args.receipts); receipt_path.parent.mkdir(parents=True, exist_ok=True)
    with receipt_path.open("a") as f:
        os.chmod(receipt_path, 0o600)
        for line in process.stdout:
            row = json.loads(line)
            f.write(json.dumps(row) + "\n"); f.flush(); os.fsync(f.fileno())
            print(json.dumps(row), flush=True)
    process.wait()
    if process.returncode:
        # Do not print remote exception text, which might include authenticated I/O.
        raise ValueError("Publication incomplete. Inspect safe receipts before resuming; no automatic retry.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        print("Langfuse publication stopped: " + str(exc), file=sys.stderr)
        sys.exit(1)
