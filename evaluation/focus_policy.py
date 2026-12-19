"""Work-fit policy for review drafts and the next offline classifier version."""
import math
import re

VERSION = "youtube-focus-v3"
PROFILE = "AI, agents, software development and cloud; adjacent topics that help you build, use or evaluate these technologies."
ELIGIBLE = {"technical_tutorial", "technical_talk", "conference_session", "launch_announcement"}
BLOCKED = {"news", "entertainment", "other", "shorts", "technical_interest", "podcast"}
SOURCE_TYPES = {"technical", "general", "uncertain"}
TOPIC_FITS = {"in_field", "adjacent", "outside", "uncertain"}


def podcast_signal(metadata):
    """Explicit episode/interview evidence; not channel-wide or link boilerplate."""
    if not isinstance(metadata, dict):
        return False
    title = metadata.get("title", "")
    description = metadata.get("description", "")
    title = title.lower() if isinstance(title, str) else ""
    intro = description.split("\n\n")[0][:1600].lower() if isinstance(description, str) else ""
    # A tutorial about podcast tooling or job interviews is not an episode.
    tooling = re.search(r"\bpodcast\s+(?:transcription|transcriber|summarizer|summarization|app|application|api|pipeline)\b", title)
    lesson = re.search(r"\b(tutorial|how to|build|building|implement|implementing|deploy|deploying|introducing)\b", title)
    episode = re.search(r"\bpodcast\s*(?:#\s*\d+|episode\b)|\bepisode\s*#?\s*\d+\b|[|–—]\s*[^|\n]{0,60}\bpodcast\b", title)
    if tooling and lesson and not episode:
        return False
    if re.search(r"\bpodcasts?\b", title):
        return True
    if re.search(r"\b(coding|technical|job|software|system design)\s+interview\s+(prep|preparation|questions|practice|tutorial)\b", title):
        return False
    if re.search(r"\b(interview with|in conversation with|fireside chat)\b", title):
        return True
    return re.search(r"\bthis podcast\b|\bpodcast (episode|interview|conversation)\b|\b(?:episode|clip|excerpt) (?:of|from) (?:the |our )?[^.\n]{0,60}\bpodcast\b", intro) is not None


def under_one_minute(case):
    """Duration is a hint, never evidence that a video is definitely a Short."""
    seconds = case.get("metadata", {}).get("duration_seconds")
    return type(seconds) in (int, float) and math.isfinite(seconds) and 0 < seconds < 60


def duration_guard(action, case):
    if action == "allow" and under_one_minute(case) and case.get("format_status") != "standard":
        return "review"
    return action


def work_action(category, source_type="uncertain", topic_fit="uncertain"):
    if category in BLOCKED or topic_fit == "outside":
        return "block"
    if category not in ELIGIBLE or source_type != "technical" or topic_fit not in {"in_field", "adjacent"}:
        return "review"
    return "allow"
