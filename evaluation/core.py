"""Policy, privacy, and scoring shared by the offline pilot. No network calls.

Direct-identifier masking is deliberately bounded. Public candidate metadata must
also pass a privacy review before cloud use; regexes are not a general PII guarantee.
Human labels and model predictions are independent, immutable inputs to scoring.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import math
import re
from urllib.parse import parse_qs, urlparse
from .focus_policy import ELIGIBLE, BLOCKED, SOURCE_TYPES, TOPIC_FITS, VERSION as FOCUS_VERSION, work_action, under_one_minute, duration_guard, podcast_signal

CATEGORIES = ELIGIBLE | (BLOCKED - {"shorts"}) | {"uncertain"}
REASONS = {"work_instruction", "technical_session", "product_launch", "technical_curiosity", "podcast_or_interview", "outside_work_topics", "source_unclear", "news_or_commentary", "off_topic", "mixed_content", "insufficient_metadata"}
ACTIONS = {"allow", "block", "review"}
PATTERNS = [
    ("credential", re.compile(r"\b(?:sk-[A-Za-z0-9_-]{12,}|(?:bearer\s+)[A-Za-z0-9._~-]{8,})", re.I)),
    ("email", re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I)),
    ("url", re.compile(r"(?:https?://|www\.)[^\s<>\"']+", re.I)),
    ("identifier", re.compile(r"\b\d{3}-\d{2}-\d{4}\b")),
    ("phone", re.compile(r"(?<!\w)(?:\+?\d[\d ().-]{7,}\d)(?!\w)")),
    ("address", re.compile(r"\b\d{1,6}\s+(?:[\w.-]+\s+){1,5}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|blvd|boulevard)\b(?:[., ]+(?:apt|unit|suite)\s*\w+)?", re.I)),
]


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def mask_text(value, names=(), limit=6000):
    if not isinstance(value, str):
        value = ""
    counts = Counter()
    # Remove reviewed personal names before masking common direct identifiers.
    for name in sorted(set(names), key=len, reverse=True):
        if not isinstance(name, str) or len(name.strip()) < 3:
            raise ValueError("Invalid reviewed redaction name")
        value, n = re.subn(r"(?<!\w)" + re.escape(name) + r"(?!\w)", "[PERSON]", value, flags=re.I)
        counts["person"] += n
    for kind, pattern in PATTERNS:
        value, n = pattern.subn("[" + kind.upper() + "]", value)
        counts[kind] += n
    value = "".join(c for c in value if c in "\n\t" or ord(c) >= 32)
    truncated = len(value) > limit
    return value[:limit], dict(counts), truncated


def model_input(case):
    """Allowlisted fields only: never URL, video ID, gold, session, or browser data."""
    metadata = case.get("metadata", {})
    names = case.get("privacy", {}).get("redact_names", [])
    result, counts, truncated = {}, Counter(), []
    for field, limit in (("title", 500), ("channel", 200), ("description", 6000)):
        result[field], stats, cut = mask_text(metadata.get(field, ""), names, limit)
        counts.update(stats)
        if cut:
            truncated.append(field)
    return result, {"redaction_counts": dict(counts), "truncated_fields": truncated}


def validate_response(value):
    if not isinstance(value, dict) or set(value) != {"category", "source_type", "topic_fit", "shorts_signal", "reason"}:
        raise ValueError("Invalid model response fields")
    if not all(isinstance(v, str) for v in value.values()) or value["category"] not in CATEGORIES or value["source_type"] not in SOURCE_TYPES or value["topic_fit"] not in TOPIC_FITS or value["shorts_signal"] not in {"present", "absent", "unknown"} or value["reason"] not in REASONS:
        raise ValueError("Invalid model response category")
    # Disallow a contradictory allow-category/forbidden-reason response.
    if value["category"] in ELIGIBLE and value["reason"] not in {"work_instruction", "technical_session", "product_launch", "outside_work_topics", "source_unclear", "insufficient_metadata"}:
        raise ValueError("Conflicting model response")
    if value["category"] == "uncertain" and value["reason"] != "insufficient_metadata":
        raise ValueError("Conflicting uncertainty response")
    if value["reason"] == "outside_work_topics" and value["topic_fit"] != "outside":
        raise ValueError("Conflicting topic response")
    if value["reason"] == "source_unclear" and value["source_type"] == "technical":
        raise ValueError("Conflicting source response")
    return value


def preflight(case):
    direct_short = urlparse(case.get("source_url", "")).path.startswith("/shorts/")
    if direct_short or case.get("surface") in {"shorts", "feed", "search", "playlist"} or case.get("format_status") == "short":
        return {"action": "block", "reason": "strict_surface_rule", "category": "shorts" if case.get("format_status") == "short" or case.get("surface") == "shorts" else "other"}
    if podcast_signal(case.get("metadata", {})):
        return {"action": "block", "reason": "podcast_or_interview", "category": "podcast"}
    payload, _ = model_input(case)
    if not payload["title"].strip():
        return {"action": "review", "reason": "missing_metadata", "category": "uncertain"}
    return None


def enforce(case, response=None, failure=None):
    fixed = preflight(case)
    if fixed:
        return fixed
    if failure:
        return {"action": "review", "reason": failure, "category": "uncertain"}
    try:
        response = validate_response(response)
    except (ValueError, TypeError):
        return {"action": "review", "reason": "invalid_response", "category": "uncertain"}
    if response["shorts_signal"] == "present":
        return {"action": "block", "reason": "shorts_metadata_signal", "category": "shorts"}
    category = response["category"]
    fit = {"source_type": response["source_type"], "topic_fit": response["topic_fit"]}
    decision = work_action(category, **fit)
    if decision != "allow":
        reason = "outside_work_topics" if fit["topic_fit"] == "outside" and category in ELIGIBLE else "source_unclear" if category in ELIGIBLE and fit["source_type"] != "technical" else "insufficient_metadata" if category in ELIGIBLE and fit["topic_fit"] == "uncertain" else response["reason"]
        return {"action": decision, "reason": reason, "category": category, **fit}
    if response["reason"] == "insufficient_metadata":
        return {"action": "review", "reason": "insufficient_metadata", "category": category, **fit}
    if case.get("format_status") != "standard":
        reason = "likely_short_under_one_minute" if under_one_minute(case) else "unverified_video_format"
        return {"action": "review", "reason": reason, "category": category, **fit}
    return {"action": "allow", "reason": response["reason"], "category": category, **fit}


def validate_dataset(cases):
    if not isinstance(cases, list) or not cases:
        raise ValueError("Dataset is empty")
    ids, groups, videos = set(), {}, {}
    for case in cases:
        if not re.fullmatch(r"[a-z0-9_-]{1,80}", case.get("id", "")) or case["id"] in ids:
            raise ValueError("Invalid or duplicate case ID")
        ids.add(case["id"])
        if case.get("split") not in {"development", "holdout", "contract"}:
            raise ValueError("Missing dataset split")
        if case.get("format_status") not in {"standard", "short", "unknown"}:
            raise ValueError("Missing format evidence")
        if case.get("format_status") != "unknown" and not case.get("format_evidence"):
            raise ValueError("Known format requires evidence")
        seconds = case.get("metadata", {}).get("duration_seconds")
        if seconds is not None:
            if type(seconds) not in (int, float) or not math.isfinite(seconds) or seconds <= 0:
                raise ValueError("Duration must be a positive number of seconds")
            if not isinstance(case.get("duration_evidence"), str) or not case["duration_evidence"].strip():
                raise ValueError("Known duration requires evidence")
        if case.get("surface") not in {"watch", "embed", "live", "short_link", "shorts", "feed", "search", "playlist"}:
            raise ValueError("Invalid navigation surface")
        if case.get("split") != "contract":
            group = case.get("group")
            if not group:
                raise ValueError("Channel/event split group required")
            if group in groups and groups[group] != case["split"]:
                raise ValueError("Channel/event leaks across holdout")
            groups[group] = case["split"]
            vid = case.get("video_id")
            if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid or ""):
                raise ValueError("Real candidate requires a video ID")
            url = urlparse(case.get("source_url", ""))
            if url.scheme != "https" or url.username or url.password or url.port or url.hostname not in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtu.be"}:
                raise ValueError("Candidate source must be a public YouTube URL")
            path = url.path.strip("/").split("/")
            if url.hostname.endswith("youtu.be") and len(path) == 1:
                linked_id = path[0]
            elif path == ["watch"]:
                values = parse_qs(url.query).get("v", [])
                linked_id = values[0] if len(values) == 1 else None
            elif len(path) == 2 and path[0] in {"shorts", "live", "embed"}:
                linked_id = path[1]
            else:
                linked_id = None
            if linked_id != vid:
                raise ValueError("Source URL does not match the candidate video")
            if vid in videos and videos[vid] != case["split"]:
                raise ValueError("Video leaks across holdout")
            videos[vid] = case["split"]
        annotation = case.get("annotation", {})
        if annotation.get("status") in {"human_reviewed", "human_metadata_reviewed"}:
            if not all(annotation.get(k) for k in ("reviewer", "reviewed_at", "evidence", "category", "action")):
                raise ValueError("Human annotation is incomplete")
            if annotation["action"] not in ACTIONS or annotation["category"] not in CATEGORIES | {"shorts"}:
                raise ValueError("Invalid annotation label")
            expected_evidence = {"metadata_only"} if annotation["status"] == "human_metadata_reviewed" else {"video_viewed", "transcript_reviewed", "format_verified"}
            if annotation["evidence"] not in expected_evidence:
                raise ValueError("Metadata-only review is not content ground truth")
            assistance = annotation.get("assistance")
            if assistance is not None and (not isinstance(assistance, dict) or not assistance.get("source") or assistance.get("category") not in CATEGORIES | {"shorts"} or assistance.get("action") not in ACTIONS):
                raise ValueError("Invalid review suggestion provenance")
            if annotation["evidence"] == "format_verified" and annotation["category"] != "shorts":
                raise ValueError("Format evidence only establishes Shorts labels")
            if annotation["category"] in BLOCKED and annotation["action"] != "block":
                raise ValueError("Annotation conflicts with strict blocking policy")
            if annotation.get("policy_version") == FOCUS_VERSION or "source_type" in annotation or "topic_fit" in annotation:
                if annotation.get("source_type") not in SOURCE_TYPES or annotation.get("topic_fit") not in TOPIC_FITS:
                    raise ValueError("Work-fit annotation requires source and topic labels")
                expected = duration_guard(work_action(annotation["category"], annotation["source_type"], annotation["topic_fit"]), case)
                if annotation["action"] != expected:
                    raise ValueError("Annotation conflicts with its work-fit labels")
            if case.get("format_status") == "short" and annotation["action"] != "block":
                raise ValueError("A Shorts label cannot be overridden")
        model_input(case)
    return {"cases": len(cases), "unique_videos": len(videos), "splits": dict(Counter(c["split"] for c in cases)), "strata": dict(Counter(c.get("stratum", "unknown") for c in cases))}


def rate(n, d):
    return {"numerator": n, "denominator": d, "value": n / d if d else None}


def quantile(values, p):
    if not values:
        return None
    return sorted(values)[max(0, math.ceil(p * len(values)) - 1)]


def score(cases, predictions, label_mode="independent"):
    """Score original decisions, never user overrides. Missing outputs stay visible."""
    if label_mode not in {"independent", "assisted"}:
        raise ValueError("Unknown label mode")
    selected = {c["id"]: c for c in cases}
    seen, valid = set(), []
    for row in predictions:
        if row["case_id"] not in selected or row["case_id"] in seen:
            raise ValueError("Unknown or duplicate prediction")
        if row.get("action") not in ACTIONS:
            raise ValueError("Invalid prediction action")
        seen.add(row["case_id"])
        valid.append(row)
    independent = {k: v["annotation"] for k, v in selected.items() if v.get("annotation", {}).get("status") == "human_reviewed" and not v["annotation"].get("assistance")}
    assisted = {k: v["annotation"] for k, v in selected.items() if v.get("annotation", {}).get("status") == "human_reviewed" and v["annotation"].get("assistance")}
    metadata_only = {k: v["annotation"] for k, v in selected.items() if v.get("annotation", {}).get("status") == "human_metadata_reviewed"}
    confirmed = {**independent, **assisted, **metadata_only}
    gold = confirmed if label_mode == "assisted" else independent
    assisted_pairs = [(row, assisted[row["case_id"]]) for row in valid if row["case_id"] in assisted]
    metadata_pairs = [(row, metadata_only[row["case_id"]]) for row in valid if row["case_id"] in metadata_only]
    current_focus = {k: a for k, a in confirmed.items() if a.get("policy_version") == FOCUS_VERSION}
    focus_pairs = [(row, current_focus[row["case_id"]]) for row in valid if row["case_id"] in current_focus]
    distraction_pairs = [(r, a) for r, a in focus_pairs if a["action"] == "block" and a["category"] in ELIGIBLE | {"technical_interest"}]
    labeled = [(row, gold[row["case_id"]]) for row in valid if row["case_id"] in gold]
    allowed = [(r, g) for r, g in labeled if r["action"] == "allow"]
    forbidden = [(r, g) for r, g in labeled if g["action"] == "block"]
    eligible = [(r, g) for r, g in labeled if g["action"] == "allow"]
    accuracy = rate(sum(r["action"] == g["action"] for r, g in labeled), len(labeled))
    latencies = [r["duration_ms"] for r in valid if isinstance(r.get("duration_ms"), (int, float)) and math.isfinite(r["duration_ms"]) and r["duration_ms"] >= 0]
    costs = [r["cost_usd"] for r in valid if isinstance(r.get("cost_usd"), (int, float)) and math.isfinite(r["cost_usd"]) and r["cost_usd"] >= 0]
    model_latencies = [r["duration_ms"] for r in valid if r.get("provider_call") is True and isinstance(r.get("duration_ms"), (int, float)) and math.isfinite(r["duration_ms"]) and r["duration_ms"] >= 0]
    result = {
        "label_mode": label_mode,
        "score_interpretation": "agreement_with_user_confirmed_reviews" if label_mode == "assisted" else "independent_content_accuracy",
        "prediction_coverage": rate(len(valid), len(cases)),
        "human_label_coverage": rate(len(independent), len(cases)),
        "confirmed_review_coverage": rate(len(confirmed), len(cases)),
        "work_fit_label_coverage": rate(len(current_focus), len(cases)),
        "prior_policy_review_count": len(confirmed) - len(current_focus),
        "work_fit_decision_agreement": rate(sum(r["action"] == a["action"] for r, a in focus_pairs), len(focus_pairs)),
        "technical_distraction_false_allow_rate": rate(sum(r["action"] == "allow" for r, a in distraction_pairs), len(distraction_pairs)),
        "source_type_agreement": rate(sum(r["source_type"] == a["source_type"] for r, a in focus_pairs if r.get("source_type") in SOURCE_TYPES), sum(r.get("source_type") in SOURCE_TYPES for r, a in focus_pairs)),
        "topic_fit_agreement": rate(sum(r["topic_fit"] == a["topic_fit"] for r, a in focus_pairs if r.get("topic_fit") in TOPIC_FITS), sum(r.get("topic_fit") in TOPIC_FITS for r, a in focus_pairs)),
        "assisted_content_label_coverage": rate(len(assisted), len(cases)),
        "assisted_content_agreement": rate(sum(r["action"] == g["action"] for r, g in assisted_pairs), len(assisted_pairs)),
        "metadata_review_coverage": rate(len(metadata_only), len(cases)),
        "metadata_review_agreement": rate(sum(r["action"] == g["action"] for r, g in metadata_pairs), len(metadata_pairs)),
        "scored_cases": len(labeled),
        "decision_agreement": accuracy,
        "three_way_accuracy": accuracy if label_mode == "independent" else rate(0, 0),
        "forbidden_false_allow_rate": rate(sum(r["action"] == "allow" for r, _ in forbidden), len(forbidden)),
        "autoapproval_precision": rate(sum(g["action"] == "allow" for _, g in allowed), len(allowed)),
        "eligible_approval_recall": rate(sum(r["action"] == "allow" for r, _ in eligible), len(eligible)),
        "eligible_false_block_rate": rate(sum(r["action"] == "block" for r, _ in eligible), len(eligible)),
        "review_rate": rate(sum(r["action"] == "review" for r in valid), len(valid)),
        "technical_failure_rate": rate(sum(bool(r.get("error")) for r in valid), len(valid)),
        "latency_ms": {"p50": quantile(latencies, .50), "p95": quantile(latencies, .95), "observed": len(latencies)},
        "provider_latency_ms": {"p50": quantile(model_latencies, .50), "p95": quantile(model_latencies, .95), "observed": len(model_latencies)},
        "cost": {"known_usd": sum(costs), "known_rows": len(costs), "unknown_rows": len(valid) - len(costs), "usd_per_100_checks": sum(costs) / len(valid) * 100 if valid and len(costs) == len(valid) else None},
        "decision_counts": dict(Counter(r["action"] for r in valid)),
        "release_gate": "assisted_pilot_pending_reviews" if label_mode == "assisted" else "not_evaluated_insufficient_human_labels",
    }
    if len(cases) >= 100 and len(labeled) == len(cases):
        passed = accuracy["value"] >= .95 and result["forbidden_false_allow_rate"]["value"] == 0 and result["eligible_approval_recall"]["value"] is not None and result["eligible_approval_recall"]["value"] >= .9 and not any(r.get("error") for r in valid)
        result["release_gate"] = ("assisted_" if label_mode == "assisted" else "") + ("pilot_pass" if passed else "pilot_fail")
    return result


def utc_now():
    return datetime.now(timezone.utc).isoformat()
