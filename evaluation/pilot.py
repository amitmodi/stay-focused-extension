"""Explicit offline runner: validate, baseline, cloud, and report.

Cloud execution never changes the installed extension or the OCI application's
configuration. This CLI refuses unlabeled privacy clearance, mixed splits, and
replay of a dispatched request without a completed receipt.
"""
from __future__ import annotations
import argparse
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from .core import digest, enforce, model_input, preflight, score, utc_now, validate_dataset
from .cost import estimate

ROOT = Path(__file__).resolve().parent
POLICY = json.loads((ROOT / "policy.json").read_text())


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + "\n")
    os.chmod(temp, 0o600)
    temp.replace(path)


def load_cases(path, split=None, limit=None):
    cases = json.loads(Path(path).read_text())
    validate_dataset(cases)
    if split:
        cases = [c for c in cases if c["split"] == split]
    if limit:
        cases = cases[:limit]
    if not cases:
        raise ValueError("No cases in selected split")
    return cases


def run_baseline(cases):
    records = [{"id": c["id"], "video_id": c.get("video_id", "aaaaaaaaaaa"),
        "source_url": c.get("source_url", ""), "input": model_input(c)[0],
        "author_url": c.get("metadata", {}).get("author_url", "")} for c in cases]
    node = os.environ.get("NODE_BINARY") or shutil.which("node")
    if not node:
        raise ValueError("Set NODE_BINARY to Node.js 20 or later")
    p = subprocess.run([node, str(ROOT / "baseline.mjs")], input=json.dumps(records), capture_output=True, text=True, check=True)
    return json.loads(p.stdout)


def run_cloud(cases, args, out):
    prompt = (ROOT / POLICY["prompt_file"]).read_text()
    schema = json.loads((ROOT / POLICY["schema_file"]).read_text())
    execution = {"transport": args.transport}
    inputs = {"cases": cases, "prompt": prompt, "schema": schema, "policy": POLICY, "model": args.model}
    if args.transport == "local-oci":
        execution.update(region=args.oci_region, compartment=args.oci_compartment, auth="security_token")
        inputs["execution"] = execution
    signature = digest(inputs)
    ledger = out / "receipts.jsonl"
    identity = out / "run.json"
    if identity.exists():
        if json.loads(identity.read_text())["signature"] != signature:
            raise ValueError("Run inputs changed; choose a new output directory")
    else:
        if ledger.exists() and ledger.stat().st_size:
            raise ValueError("Unidentified receipts; choose a new directory")
        save(identity, {"signature": signature, "created_at": utc_now(), "model": args.model,
            "prompt_sha256": digest(prompt), "dataset_sha256": digest(cases), "policy_version": POLICY["version"],
            "cases": len(cases), "split": args.split, "purpose": "offline_evaluation", "execution": execution})
    completed, dispatched = {}, set()
    if ledger.exists():
        for line in ledger.read_text().splitlines():
            r = json.loads(line)
            if r["state"] == "dispatched":
                dispatched.add(r["case_id"])
            elif r["state"] == "complete":
                completed[r["case_id"]] = r
    if dispatched - completed.keys():
        raise ValueError("Ambiguous dispatched request: inspect receipts before any new model calls")
    fixed = {}
    requests = []
    for case in cases:
        case_id = case["id"]
        decision = preflight(case)
        if decision:
            fixed[case_id] = {"case_id": case_id, **decision, "model": args.model,
                "duration_ms": 0, "cost_usd": 0, "error": None, "provider_call": False}
        elif case_id not in completed:
            if case.get("privacy", {}).get("reviewed") is not True:
                raise ValueError("Cloud input needs explicit privacy review: " + case_id)
            requests.append({"case_id": case_id, "input": model_input(case)[0]})
    if len(requests) + len(completed) > POLICY["max_calls_per_run"]:
        raise ValueError("Request cap exceeded")
    if requests:
        job = {"model": args.model, "requests": requests, "prompt": prompt, "schema": schema,
            "max_completion_tokens": POLICY["max_completion_tokens"]}
        encoded = base64.b64encode(json.dumps(job, ensure_ascii=False).encode()).decode()
        auth = None
        if args.transport == "local-oci":
            auth = {"mode": "security_token", "config_file": args.oci_config_file,
                "profile": args.oci_profile, "region": args.oci_region, "compartment": args.oci_compartment}
            command = [args.oci_python, "-u", "-"]
        else:
            command = ["ssh", "-p", str(args.ssh_port), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
                "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlias=" + args.host_key_alias,
                "-o", "UserKnownHostsFile=" + args.known_hosts, "-i", args.ssh_key, "opc@127.0.0.1",
                "python3 -"]
        script = (ROOT / "oci_worker.py").read_text() + "\nimport base64\nrun_job(json.loads(base64.b64decode(" + repr(encoded) + ")), auth=" + repr(auth) + ")\n"
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        # Python consumes the complete script before executing model requests.
        process.stdin.write(script)
        process.stdin.close()
        with ledger.open("a") as f:
            os.chmod(ledger, 0o600)
            for line in process.stdout:
                r = json.loads(line)
                if r.get("case_id") not in {c["id"] for c in cases} or r.get("model") != args.model or r.get("state") not in {"dispatched", "complete"}:
                    raise ValueError("Invalid provider receipt")
                f.write(json.dumps(r) + "\n")
                f.flush()
                os.fsync(f.fileno())
                if r["state"] == "complete":
                    completed[r["case_id"]] = r
                    print(json.dumps({"case": r["case_id"], "model": args.model, "completed": len(completed), "error": r.get("error")}), flush=True)
        process.wait()
        if process.returncode:
            # Do not copy remote environment/errors into reports.
            raise ValueError("OCI worker did not finish; inspect safe receipts; no automatic retry")
    rows = []
    for case in cases:
        case_id = case["id"]
        if case_id in fixed:
            rows.append(fixed[case_id])
            continue
        if case_id not in completed:
            raise ValueError("Missing provider receipt")
        receipt = completed[case_id]
        decision = enforce(case, receipt.get("response"), receipt.get("error"))
        failure = receipt.get("error") or ("invalid_response" if decision["reason"] == "invalid_response" else None)
        rows.append({**receipt, **decision, "error": failure, "provider_call": True})
    return rows


def report(cases, rows, model, label_mode=None):
    label_mode = label_mode or POLICY.get("review_mode", "independent")
    overall = score(cases, rows, label_mode=label_mode)
    breakdown = {}
    for stratum in sorted({c.get("stratum", "unknown") for c in cases}):
        group = [c for c in cases if c.get("stratum", "unknown") == stratum]
        ids = {c["id"] for c in group}
        breakdown[stratum] = score(group, [r for r in rows if r["case_id"] in ids], label_mode=label_mode)
    contracts = [c for c in cases if c["split"] == "contract" and c.get("expected_action")]
    by_id = {r["case_id"]: r for r in rows}
    contract_results = [{"id": c["id"], "expected": c["expected_action"], "actual": by_id.get(c["id"], {}).get("action"),
                         "passed": by_id.get(c["id"], {}).get("action") == c["expected_action"]} for c in contracts]
    return {"model": model, "policy_version": POLICY["version"], "created_at": utc_now(), "dataset": validate_dataset(cases), "overall": overall,
        "synthetic_contract_checks": {"passed": sum(c["passed"] for c in contract_results), "total": len(contract_results), "cases": contract_results},
        "by_stratum": breakdown, "limitations": ["Assisted scores measure agreement with confirmed reviews, including metadata-only judgments; they are not blind content accuracy." if label_mode == "assisted" else "Independent scoring uses content-verified labels without suggestions.", "No 99% population-accuracy claim from a 100-case pilot.",
        "Candidate strata are sampling hypotheses, not human labels.", "Cloud timings measure classification only; extension end-to-end latency is not measured.",
        "Unknown prices remain null, never zero. No production sessions are collected."]}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("command", choices=["validate", "baseline", "cloud", "report"])
    p.add_argument("--dataset", required=True)
    p.add_argument("--split", choices=["development", "holdout", "contract"])
    p.add_argument("--limit", type=int)
    p.add_argument("--out", default="evaluation/runs/local")
    p.add_argument("--model", choices=POLICY["models"], default=POLICY["models"][0])
    p.add_argument("--label-mode", choices=["assisted", "independent"], default=POLICY.get("review_mode", "independent"))
    p.add_argument("--ssh-port", type=int, default=22022)
    p.add_argument("--ssh-key")
    p.add_argument("--known-hosts")
    p.add_argument("--host-key-alias")
    p.add_argument("--transport", choices=["ssh", "local-oci"], default="ssh")
    p.add_argument("--oci-config-file")
    p.add_argument("--oci-profile")
    p.add_argument("--oci-region")
    p.add_argument("--oci-compartment")
    p.add_argument("--oci-python", default=sys.executable)
    args = p.parse_args()
    cases = load_cases(args.dataset, args.split, args.limit)
    if args.command == "validate":
        print(json.dumps(validate_dataset(cases)))
        return
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.command == "baseline":
        rows = run_baseline(cases)
        model = "current-rules-developer"
    elif args.command == "cloud":
        if not args.split:
            p.error("Cloud runs require an explicit split to protect the holdout")
        if args.transport == "ssh" and not all((args.ssh_key, args.known_hosts, args.host_key_alias)):
            p.error("Cloud runs require the existing SSH key and pinned host identity")
        if args.transport == "local-oci" and not all((args.oci_config_file, args.oci_profile, args.oci_region, args.oci_compartment)):
            p.error("Local OCI runs require an explicit session config, profile, region, and compartment")
        rows, model = run_cloud(cases, args, out), args.model
    else:
        rows = json.loads((out / "predictions.json").read_text())
        model = rows[0]["model"] if rows else "unknown"
    rows = [{**r, **estimate(r)} if r.get("model") in POLICY["models"] else r for r in rows]
    save(out / "predictions.json", rows)
    result = report(cases, rows, model, label_mode=args.label_mode)
    save(out / "scorecard.json", result)
    print(json.dumps({"model": model, **result["overall"]}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        print("Pilot stopped: " + str(exc), file=sys.stderr)
        sys.exit(1)
