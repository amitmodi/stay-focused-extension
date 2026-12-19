"""Prepare a reviewable Langfuse publication bundle without reading credentials.

Ordinary result traces carry categorical decisions and accounting, not descriptions.
Public source links are separate human-review reference records, not browsing history.
Synthetic test expectations never become human ground truth.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import time

from .core import digest, model_input, validate_dataset
from .focus_policy import SOURCE_TYPES, TOPIC_FITS
from .pilot import POLICY, ROOT, save


def attr(key, value):
    if isinstance(value, bool):
        return {"key": key, "value": {"boolValue": value}}
    if isinstance(value, (int, float)):
        return {"key": key, "value": {"doubleValue": value}}
    return {"key": key, "value": {"stringValue": str(value)}}


def imported_span(identity, name, input_data, output_data, metadata, session_id):
    # These are import observations. The historical canary only recorded elapsed
    # time, so do not invent model-call timestamps or native generation spans.
    now = time.time_ns()
    trace_id, span_id = digest(identity)[:32], digest([identity, "root"])[:16]
    values = {"langfuse.trace.name": name, "langfuse.observation.type": "span", "langfuse.environment": "evaluation",
        "langfuse.session.id": session_id, "langfuse.observation.input": json.dumps(input_data),
        "langfuse.observation.output": json.dumps(output_data),
        **{"langfuse.observation.metadata." + k: json.dumps(v) if isinstance(v, (dict, list)) else v for k, v in metadata.items()}}
    return {"traceId": trace_id, "spanId": span_id, "name": name, "kind": 1,
        "startTimeUnixNano": str(now), "endTimeUnixNano": str(now),
        "attributes": [attr(k, v) for k, v in values.items()], "status": {"code": 1}}


def prepare(candidates, reports, *, project_id=None):
    validate_dataset(candidates)
    candidate_hash = digest(candidates)
    reference_dataset = "youtube-candidates-v1-" + candidate_hash[:8]
    contracts = json.loads((ROOT / POLICY.get("contracts_file", "contracts.json")).read_text())
    contract_hash = digest(contracts)
    contract_dataset = "youtube-contracts-" + POLICY["version"] + "-" + contract_hash[:8]
    plan = {"project_id": project_id, "base_url": POLICY["langfuse"]["base_url"],
        "created_at": datetime.now(timezone.utc).isoformat(), "policy_version": POLICY["version"],
        "prompt": {"name": POLICY["version"] + "-classification", "type": "text", "prompt": (ROOT / POLICY["prompt_file"]).read_text(),
            "labels": ["evaluation"], "tags": ["stay-focused", "evaluation-only"], "config": {"policy_version": POLICY["version"], "max_completion_tokens": POLICY["max_completion_tokens"], "temperature": 0, "reasoning_effort": "LOW"}},
        "score_configs": [
            {"name": "human_expected_action", "dataType": "CATEGORICAL", "categories": [{"label": k, "value": i} for i, k in enumerate(["allow", "block", "review"])], "description": "User-confirmed decision; suggestions are permitted. Evidence type is tracked separately."},
            {"name": "human_content_category", "dataType": "CATEGORICAL", "categories": [{"label": k, "value": i} for i, k in enumerate(["technical_tutorial", "technical_talk", "conference_session", "news", "entertainment", "shorts", "other", "uncertain", "launch_announcement", "technical_interest", "podcast"])]},
            {"name": "human_evidence_source", "dataType": "CATEGORICAL", "categories": [{"label": k, "value": i} for i, k in enumerate(["video_viewed", "transcript_reviewed", "format_verified", "insufficient_evidence", "metadata_only"])], "description": "Separate quick metadata confirmations from content checks."},
            {"name": "human_source_type", "dataType": "CATEGORICAL", "categories": [{"label": k, "value": i} for i, k in enumerate(sorted(SOURCE_TYPES))]},
            {"name": "human_topic_fit", "dataType": "CATEGORICAL", "categories": [{"label": k, "value": i} for i, k in enumerate(sorted(TOPIC_FITS))]}
        ],
        "queue": {"name": "YouTube work-fit labels v2", "description": "Confirm or correct suggested content type, technical source and work-topic fit. Practitioner information, technical sessions and original launches can qualify. General technical curiosity, news, entertainment, off-topic content and every Short stay blocked. Quick metadata checks count as assisted reviews."},
        "datasets": [
            {"name": reference_dataset, "description": "100 independently collected public candidates, 60 development / 40 holdout. Reference-only inputs until privacy/content review; no human labels have been fabricated.", "metadata": {"dataset_sha256": candidate_hash, "label_status": "pending_human_review", "contains_personal_history": False}},
            {"name": contract_dataset, "description": str(len(contracts)) + " authored synthetic policy contracts. These expectations are not human annotations and cannot establish population accuracy.", "metadata": {"dataset_sha256": contract_hash, "label_status": "synthetic_expected"}}
        ], "items": [], "spans": [], "run_items": [], "scores": [], "review_trace_ids": []}
    for case in candidates:
        item_id = "candidate-" + digest([candidate_hash, case["id"]])[:32]
        # No unmasked descriptions, names, or personal activity sent to Langfuse.
        reference = {"case_id": case["id"], "public_video_reference": case["source_url"]}
        plan["items"].append({"id": item_id, "datasetName": reference_dataset, "input": reference,
            "metadata": {"split": case["split"], "label_status": "pending", "input_kind": "public_reference_only"}})
        span = imported_span(["human-review", candidate_hash, case["id"]], "public-video-label-review", reference,
            {"status": "pending_human_review"}, {"record_type": "human_annotation_reference", "dataset_item_id": item_id, "split": case["split"], "contains_personal_history": False}, "review-" + candidate_hash[:24])
        plan["spans"].append(span)
        plan["review_trace_ids"].append(span["traceId"])
    item_ids = {}
    for case in contracts:
        item_id = "contract-" + digest([contract_hash, case["id"]])[:32]
        item_ids[case["id"]] = item_id
        plan["items"].append({"id": item_id, "datasetName": contract_dataset,
            "input": {"metadata": model_input(case)[0], "surface": case["surface"], "format_status": case["format_status"]},
            "expectedOutput": {"action": case["expected_action"]}, "metadata": {"label_source": "synthetic_contract", "human_gold": False}})
    for directory in reports:
        directory = Path(directory)
        report = json.loads((directory / "scorecard.json").read_text())
        run_identity = json.loads((directory / "run.json").read_text()) if (directory / "run.json").exists() else {}
        rows = json.loads((directory / "predictions.json").read_text())
        result_hash = digest(rows)
        name = "contracts-v1-" + report["model"].replace(".", "-") + "-" + result_hash[:8]
        expected = {c["id"]: c["expected_action"] for c in contracts}
        for row in rows:
            if row["case_id"] not in item_ids:
                raise ValueError("Unknown contract case")
            categorical = {k: row[k] for k in ("action", "reason", "category") if k in row}
            # Whitelisted values only; don't copy arbitrary receipt metadata.
            metadata = {"record_type": "offline_result_import", "model": report["model"], "case_id": row["case_id"],
                "policy_version": run_identity.get("policy_version", report.get("policy_version", "legacy_not_recorded")), "prompt_sha256": run_identity.get("prompt_sha256"),
                "observed_provider_duration_ms": row.get("duration_ms"), "cost_estimate_usd": row.get("cost_usd"),
                "human_gold": False, "call_timestamps_available": False}
            if row.get("usage"):
                metadata["usage"] = row["usage"]
            span = imported_span([name, row["case_id"]], "offline-evaluation-result", {"case_id": row["case_id"]}, categorical, metadata, "evaluation-" + result_hash[:24])
            plan["spans"].append(span)
            plan["run_items"].append({"runName": name, "runDescription": "Synthetic policy check results; measured elapsed times and costs are scores. Trace timestamps reflect import, not the original call.", "datasetItemId": item_ids[row["case_id"]], "traceId": span["traceId"], "observationId": span["spanId"], "metadata": {"model": report["model"], "human_gold": False, "result_sha256": result_hash}})
            values = {"synthetic_contract_pass": int(row["action"] == expected[row["case_id"]]), "classification_duration_ms": row.get("duration_ms"), "estimated_model_cost_usd": row.get("cost_usd")}
            for metric, value in values.items():
                if value is not None:
                    plan["scores"].append({"id": digest([span["traceId"], metric]), "traceId": span["traceId"], "observationId": span["spanId"], "name": metric, "dataType": "NUMERIC", "value": value, "environment": "evaluation", "comment": "Offline import; synthetic checks are not human-reviewed video accuracy."})
    return plan


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--candidates", required=True)
    p.add_argument("--project-id", required=True)
    p.add_argument("--runs", nargs="+", required=True)
    p.add_argument("--out", required=True)
    args = p.parse_args()
    plan = prepare(json.loads(Path(args.candidates).read_text()), args.runs, project_id=args.project_id)
    save(Path(args.out), plan)
    print(json.dumps({"project": plan["project_id"], "datasets": len(plan["datasets"]), "items": len(plan["items"]), "observations": len(plan["spans"]), "run_items": len(plan["run_items"]), "human_review_items": len(plan["review_trace_ids"])}))


if __name__ == "__main__":
    main()
