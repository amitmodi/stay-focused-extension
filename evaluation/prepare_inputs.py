"""Local preparation of frozen evaluation inputs; never calls a model.

Public format checks send only public video IDs to YouTube, without cookies.
Privacy clearance is recorded as an assistant review of a specific masked copy,
never as a human checkbox or a change to the original review evidence.
"""
import argparse
from collections import Counter
import concurrent.futures
import copy
import hashlib
import json
import math
from pathlib import Path
import re
import urllib.request
from urllib.parse import urlparse

from .core import PATTERNS, digest, mask_text, model_input, utc_now, validate_dataset
from .pilot import save

VERSION = "evaluation-input-preparation-v2"

# A public organization name, not a personal contact URL. Normalize its spelling
# before generic URL masking so the classifier retains the educational source.
CHANNEL_ALIASES = {"freeCodeCamp.org": "freeCodeCamp"}


def player_data(page):
    for match in re.finditer(r"(?:var\s+)?ytInitialPlayerResponse\s*=\s*", page):
        try:
            value = json.JSONDecoder().raw_decode(page[match.end():])[0]
            if isinstance(value, dict):
                return value
        except ValueError:
            continue
    raise ValueError("Public player metadata unavailable")


def format_record(video_id, data):
    details = data.get("videoDetails", {})
    micro = data.get("microformat", {}).get("playerMicroformatRenderer", {})
    if details.get("videoId") != video_id:
        raise ValueError("Video identity mismatch")
    raw_seconds = details.get("lengthSeconds")
    seconds = int(raw_seconds) if isinstance(raw_seconds, str) and re.fullmatch(r"\d+", raw_seconds) else None
    seconds = seconds if seconds and seconds > 0 else None
    formats = data.get("streamingData", {}).get("adaptiveFormats", []) + data.get("streamingData", {}).get("formats", [])
    dimensions = sorted({(v["width"], v["height"]) for v in formats if type(v.get("width")) is int and type(v.get("height")) is int and v["width"] > 0 and v["height"] > 0})
    playable = data.get("playabilityStatus", {}).get("status") == "OK"
    eligible = micro.get("isShortsEligible")
    # A watch URL or >60 seconds alone never proves regular format. Require the
    # platform flag plus independent runtime/dimension support for this snapshot.
    landscape = bool(dimensions) and all(w > h for w, h in dimensions)
    standard = playable and eligible is False and bool(seconds and (seconds > 180 or landscape))
    return {"video_id": video_id, "title": details.get("title", ""),
            "duration_seconds": seconds, "shorts_eligible": eligible if type(eligible) is bool else None,
            "playability_status": data.get("playabilityStatus", {}).get("status"),
            "dimensions": [list(d) for d in dimensions], "is_live_content": details.get("isLiveContent"),
            "format_status": "standard" if standard else "unknown",
            "format_evidence": "youtube_player_not_shorts_eligible_with_duration_or_landscape" if standard else None,
            "source_url": "https://www.youtube.com/watch?v=" + video_id, "checked_at": utc_now()}


def fetch_format(case):
    video_id = case["video_id"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("Invalid video ID")
    request = urllib.request.Request("https://www.youtube.com/watch?v=" + video_id, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            target = urlparse(response.url)
            if target.scheme != "https" or target.hostname not in {"www.youtube.com", "youtube.com"}:
                raise ValueError("Unexpected public metadata destination")
            body = response.read(8_000_001)
            if len(body) > 8_000_000:
                raise ValueError("Public metadata response exceeds size limit")
        record = format_record(video_id, player_data(body.decode("utf-8", "replace")))
        record.update(case_id=case["id"], response_sha256=hashlib.sha256(body).hexdigest())
        return record
    except Exception as exc:
        return {"case_id": case["id"], "video_id": video_id, "format_status": "unknown", "error": type(exc).__name__, "checked_at": utc_now()}


def compact_description(text):
    # Retain the synopsis, before sponsor lists, social links and chapter lists.
    first = re.split(r"\n\s*\n", text.strip(), maxsplit=1)[0]
    first = re.split(r"(?im)^\s*(?:thank you for listening|check out our sponsors|see below for timestamps|learn more about the .* internship|https?://|#)", first, maxsplit=1)[0]
    return first[:1600].strip()


def masked_copy(case, names):
    metadata = case.get("metadata", {})
    source = {"title": metadata.get("title", ""), "channel": metadata.get("channel", ""),
              "description": compact_description(metadata.get("description", ""))}
    source["channel"] = CHANNEL_ALIASES.get(source["channel"], source["channel"])
    output, counts = {}, {}
    for field, limit in (("title", 500), ("channel", 200), ("description", 1600)):
        text, direct_counts = source[field], Counter()
        # Preserve complete email/URL boundaries before names or bare domains
        # can turn an address into an unrecognizable partial identifier.
        for kind, pattern in PATTERNS:
            if kind in {"credential", "email", "url"}:
                text, direct_counts[kind] = pattern.subn("[" + kind.upper() + "]", text)
        # Remove bare contact domains before names: a person's domain should
        # become [URL], not a partial token such as [PERSON].org.
        text, domains = re.subn(r"(?<![\w/])(?:[a-z0-9-]+\.)+(?:com|org|net|edu|io|ai|co)(?:/[^\s<>]*)?", "[URL]", text, flags=re.I)
        text, handles = re.subn(r"(?<!\w)@[A-Za-z0-9_.-]+", "[HANDLE]", text)
        text, stats, _ = mask_text(text, names, limit)
        for kind, count in direct_counts.items():
            stats[kind] = stats.get(kind, 0) + count
        stats["handle"] = handles; stats["bare_domain"] = domains
        output[field] = text
        counts[field] = {k: v for k, v in stats.items() if v}
    return output, {"source_metadata_sha256": digest(metadata), "prepared_input_sha256": digest(output),
                    "description_compacted": source["description"] != metadata.get("description", ""),
                    "channel_normalized": source["channel"] != metadata.get("channel", ""), "redaction_counts": counts}


def prepare(cases, names, evidence):
    """Produce an unapproved local draft, preserving all human annotations."""
    validate_dataset(cases)
    if evidence.get("source_dataset_sha256") != digest(cases):
        raise ValueError("Format evidence belongs to a different dataset snapshot")
    observations = {r["case_id"]: r for r in evidence.get("observations", [])}
    if len(observations) != len(evidence.get("observations", [])):
        raise ValueError("Duplicate format evidence")
    output, packets, changes = [], [], []
    for original in cases:
        c = copy.deepcopy(original)
        payload, audit = masked_copy(original, names)
        c["metadata"].update(payload)
        c["privacy"] = {"reviewed": False, "redact_names": [], "preparation_version": VERSION,
                        "source_dataset_sha256": digest(cases), **audit}
        record = observations.get(c["id"])
        if record and record.get("video_id") != c.get("video_id"):
            raise ValueError("Format evidence belongs to a different video")
        if record and record.get("format_status") == "standard" and c.get("format_status") == "unknown":
            c.update(format_status="standard", format_evidence=record["format_evidence"],
                     format_observation=record,
                     duration_evidence="youtube_player_videoDetails_lengthSeconds")
            c["metadata"]["duration_seconds"] = record["duration_seconds"]
            changes.append(c["id"])
        if c["annotation"] != original["annotation"]:
            raise ValueError("Preparation must preserve human labels")
        output.append(c)
        packets.append({"case_id": c["id"], "input": model_input(c)[0], **audit})
    validate_dataset(output)
    return {"cases": output, "packets": packets, "formats_resolved": changes,
            "source_dataset_sha256": digest(cases), "version": VERSION}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["formats", "draft"])
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--names")
    parser.add_argument("--evidence")
    args = parser.parse_args()
    cases = json.loads(Path(args.dataset).read_text())
    validate_dataset(cases)
    if args.command == "formats":
        selected = [c for c in cases if c["annotation"].get("action") == "allow" and c["format_status"] == "unknown"]
        # Include one already identified Short as a metadata sanity check.
        control = next((c for c in cases if c["format_status"] == "short"), None)
        targets = selected + ([control] if control else [])
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
            observations = list(executor.map(fetch_format, targets))
        result = {"source_dataset_sha256": digest(cases), "requested_cases": [c["id"] for c in selected],
                  "control_case_id": control["id"] if control else None, "observations": observations}
    else:
        if not args.names or not args.evidence:
            parser.error("draft requires --names and --evidence")
        result = prepare(cases, json.loads(Path(args.names).read_text()), json.loads(Path(args.evidence).read_text()))
    save(Path(args.out), result)
    print(json.dumps({"saved": args.out, "observations": len(result.get("observations", [])), "prepared_cases": len(result.get("cases", [])), "formats_resolved": len(result.get("formats_resolved", []))}))


if __name__ == "__main__":
    main()
