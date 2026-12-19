"""Build a local review page and import explicit human annotations.

The page embeds only the selected public video in YouTube's privacy-enhanced
player, without autoplay or automatic labels. Reviews remain local and export
as JSON. It makes no AI calls; source links open only on an intentional click.
"""
import argparse
import copy
import json
from pathlib import Path

from .core import digest, validate_dataset
from .pilot import save
from .review_suggestions import suggest
from .focus_policy import VERSION as FOCUS_VERSION, PROFILE


def import_reviews(cases, reviews):
    validate_dataset(cases)
    if reviews.get("dataset_sha256") != digest(cases):
        raise ValueError("Review file does not match this dataset snapshot")
    reviewer = reviews.get("reviewer", "").strip()
    if len(reviewer) < 2 or len(reviewer) > 80 or reviewer.lower() in {"agent", "assistant", "codex", "model", "synthetic", "agent_test"}:
        raise ValueError("A real human reviewer identifier is required")
    by_id = {c["id"]: c for c in copy.deepcopy(cases)}
    seen = set()
    for item in reviews.get("reviews", []):
        case_id = item.get("id")
        if case_id not in by_id or case_id in seen:
            raise ValueError("Unknown or duplicate review item")
        seen.add(case_id)
        if item.get("annotation"):
            if by_id[case_id].get("annotation", {}).get("status") in {"human_reviewed", "human_metadata_reviewed"}:
                raise ValueError("Existing human labels require a new adjudicated dataset version")
            annotation = item["annotation"]
            status = "human_metadata_reviewed" if annotation.get("evidence") == "metadata_only" else "human_reviewed"
            by_id[case_id]["annotation"] = {"status": status, "reviewer": reviewer,
                **{k: annotation.get(k) for k in ("action", "category", "evidence", "reviewed_at")}}
            if annotation.get("assistance"):
                by_id[case_id]["annotation"]["assistance"] = copy.deepcopy(annotation["assistance"])
            for field in ("policy_version", "source_type", "topic_fit"):
                if field in annotation:
                    by_id[case_id]["annotation"][field] = annotation[field]
        privacy = item.get("privacy")
        if privacy and privacy.get("reviewed") is True:
            by_id[case_id]["privacy"] = {"reviewed": True, "reviewer": reviewer,
                "redact_names": privacy.get("redact_names", [])}
        # Format must be independently checked, not inferred from a model label.
        if item.get("format_status") in {"standard", "short"}:
            original = by_id[case_id]
            unchanged_source = (item["format_status"] == original["format_status"]
                                and item.get("format_evidence") == original.get("format_evidence"))
            if item.get("format_evidence") != "human_verified_source_format" and not unchanged_source:
                raise ValueError("Missing human format verification")
            by_id[case_id]["format_status"] = item["format_status"]
            by_id[case_id]["format_evidence"] = item["format_evidence"]
    output = list(by_id.values())
    validate_dataset(output)
    return output


def build_page(cases, output):
    validate_dataset(cases)
    # Suggestions are separate from the source snapshot, so existing browser
    # reviews retain their identity when the interface or rules change.
    data = {"dataset_sha256": digest(cases), "cases": cases,
            "focus_policy_version": FOCUS_VERSION, "focus_profile": PROFILE,
            "suggestions": {c["id"]: suggest(c) for c in cases}}
    # Prevent public metadata from terminating the inert JSON script element.
    payload = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    template = (Path(__file__).parent / "review-template.html").read_text()
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(template.replace("__CANDIDATES__", payload))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("command", choices=["build", "import"])
    p.add_argument("--dataset", required=True)
    p.add_argument("--reviews")
    p.add_argument("--out", required=True)
    args = p.parse_args()
    cases = json.loads(Path(args.dataset).read_text())
    if args.command == "build":
        build_page(cases, args.out)
    else:
        if not args.reviews:
            p.error("--reviews is required")
        save(Path(args.out), import_reviews(cases, json.loads(Path(args.reviews).read_text())))


if __name__ == "__main__":
    main()
