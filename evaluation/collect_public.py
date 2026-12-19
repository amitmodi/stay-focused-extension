"""Collect public candidate metadata, never personal history or cookies.

Run explicitly in an environment with public YouTube access. Collection produces
UNREVIEWED candidates, not gold labels. Channel sampling strata are hypotheses.
The independently selected channel groups keep development and holdout separate.
"""
import concurrent.futures
import json
import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

# Stratum, split, handle, count. Counts total 100, split 60 / 40.
PLAN = [
    ("eligible", "development", "OpenAI", 6),
    ("eligible", "development", "AWSEventsChannel", 7),
    ("eligible", "development", "Computerphile", 8),
    ("eligible", "holdout", "freecodecamp", 7),
    ("eligible", "holdout", "GoogleDevelopers", 7),
    ("news", "development", "CNN", 8),
    ("news", "development", "NDTV", 7),
    ("news", "holdout", "BBCNews", 5),
    ("news", "holdout", "Reuters", 5),
    ("entertainment", "development", "ZakirKhan", 3),
    ("entertainment", "development", "RanveerBrar", 3),
    ("entertainment", "development", "MarkWiens", 3),
    ("entertainment", "holdout", "fluffyguy", 3),
    ("entertainment", "holdout", "JoshuaWeissman", 3),
    ("shorts", "development", "Fireship", 9),
    ("shorts", "holdout", "ThePrimeTimeagen", 6),
    ("uncertain", "development", "TED", 6),
    ("uncertain", "holdout", "lexfridman", 4),
]
NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015", "m": "http://search.yahoo.com/mrss/"}


def walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk(child)


def initial_data(text):
    # JSON decode only. Never execute scripts from a fetched page.
    for match in re.finditer(r'(?:var\s+)?ytInitialData\s*=\s*', text):
        try:
            return json.JSONDecoder().raw_decode(text[match.end():])[0]
        except ValueError:
            continue
    raise ValueError("Public channel metadata unavailable")


def public_durations(data):
    """Use displayed runtimes when available; live/unknown runtimes stay absent."""
    durations = {}
    for node in walk(data):
        renderer = node.get("videoRenderer", {})
        if not isinstance(renderer, dict):
            continue
        video_id = renderer.get("videoId", "")
        length = renderer.get("lengthText", {})
        if not isinstance(length, dict):
            continue
        label = length.get("simpleText") or "".join(r.get("text", "") for r in length.get("runs", []))
        if isinstance(video_id, str) and isinstance(label, str) and re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id) and re.fullmatch(r"\d{1,3}(?::[0-5]\d){1,2}", label):
            parts = [int(p) for p in label.split(":")]
            seconds = sum(part * 60 ** i for i, part in enumerate(reversed(parts)))
            if seconds > 0:
                durations[video_id] = seconds
    return durations


def fetch_group(item):
    import httpx  # Only collection needs this optional network dependency.

    stratum, split, handle, count = item
    source = "https://www.youtube.com/@" + handle
    with httpx.Client(timeout=20, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0"}) as client:
        page = client.get(source + ("/shorts" if stratum == "shorts" else "/videos"))
        page.raise_for_status()
        if not page.url.host.endswith("youtube.com"):
            raise ValueError("Unexpected metadata host")
        data = initial_data(page.text)
        channel = next((n["channelMetadataRenderer"] for n in walk(data) if "channelMetadataRenderer" in n), None)
        if not channel or not re.fullmatch(r"UC[A-Za-z0-9_-]{22}", channel.get("externalId", "")):
            raise ValueError("Channel identity unavailable")
        channel_id = channel["externalId"]
        rows = []
        if stratum == "shorts":
            ids = []
            for node in walk(data):
                if isinstance(node.get("reelWatchEndpoint"), dict):
                    video_id = node["reelWatchEndpoint"].get("videoId", "")
                    if re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id) and video_id not in ids:
                        ids.append(video_id)
            for vid in ids[:count]:
                url = "https://www.youtube.com/shorts/" + vid
                r = client.get("https://www.youtube.com/oembed", params={"url": "https://www.youtube.com/watch?v=" + vid, "format": "json"})
                r.raise_for_status()
                m = r.json()
                rows.append({"video_id": vid, "source_url": url, "metadata": {"title": m.get("title", ""), "channel": m.get("author_name", ""), "author_url": m.get("author_url", source), "description": ""}, "metadata_source": "youtube_oembed", "description_available": False, "format_status": "short", "format_evidence": "public_channel_reelWatchEndpoint"})
        else:
            feed_url = "https://www.youtube.com/feeds/videos.xml?channel_id=" + channel_id
            r = client.get(feed_url)
            r.raise_for_status()
            for entry in ET.fromstring(r.text).findall("a:entry", NS)[:count]:
                vid = entry.findtext("yt:videoId", "", NS)
                rows.append({"video_id": vid, "source_url": "https://www.youtube.com/watch?v=" + vid, "metadata": {"title": entry.findtext("a:title", "", NS), "channel": entry.findtext("a:author/a:name", "", NS), "author_url": source, "description": entry.findtext("m:group/m:description", "", NS)}, "metadata_source": "youtube_public_feed", "description_available": True, "format_status": "unknown", "format_evidence": None})
        durations = public_durations(data)
        for i, row in enumerate(rows):
            if row["video_id"] in durations:
                row["metadata"]["duration_seconds"] = durations[row["video_id"]]
                row["duration_evidence"] = "youtube_channel_lengthText"
            row.update({"id": handle.lower() + "-" + str(i + 1).zfill(2), "group": channel_id, "stratum": stratum, "split": split, "surface": "shorts" if stratum == "shorts" else "watch", "collected_at": datetime.now(timezone.utc).isoformat(), "annotation": {"status": "pending"}, "privacy": {"reviewed": False, "redact_names": []}})
        return {"handle": handle, "requested": count, "cases": rows}


def main():
    results, failures = [], []
    plan = PLAN
    if len(sys.argv) > 1:
        selected = set(sys.argv[1:])
        plan = [item for item in PLAN if item[2] in selected]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(fetch_group, item): item for item in plan}
        for future in concurrent.futures.as_completed(futures):
            item = futures[future]
            try:
                result = future.result()
                results.extend(result["cases"])
                if len(result["cases"]) != result["requested"]:
                    failures.append({"handle": item[2], "reason": "insufficient_public_candidates", "received": len(result["cases"])})
            except Exception as exc:
                failures.append({"handle": item[2], "reason": type(exc).__name__})
    print(json.dumps({"cases": sorted(results, key=lambda c: c["id"]), "failures": failures}, ensure_ascii=False))
    return 0 if not failures else 2


if __name__ == "__main__":
    sys.exit(main())
