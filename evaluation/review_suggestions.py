"""Local, editable review drafts. These are never human labels or model results."""
import re
from .focus_policy import VERSION as POLICY_VERSION, work_action, under_one_minute, duration_guard, podcast_signal

VERSION = "local-review-rules-v3"
VENDORS = {"openai", "aws events", "amazon web services", "google for developers", "google deepmind", "anthropic", "microsoft developer", "nvidia", "hugging face"}
TECHNICAL = VENDORS | {"computerphile", "fireship", "freecodecamp.org", "the primetime"}
NEWS = {"cnn", "bbc news", "ndtv", "reuters"}
ENTERTAINMENT = {"gabriel iglesias", "zakir khan", "joshua weissman", "mark wiens", "chef ranveer brar"}


def suggest(case):
    """Use public metadata/format only; never sampling strata or existing labels."""
    metadata = case.get("metadata", {})
    title = metadata.get("title", "").lower()
    channel = metadata.get("channel", "").lower()
    # Avoid channel boilerplate, subscription links, and unrelated video lists.
    description = metadata.get("description", "").split("\n\n")[0][:1600].lower()
    text = title + " " + description
    def has(pattern, value=text):
        return re.search(pattern, value, re.I) is not None
    in_field = has(r"\b(ai|agents?|agentic|software|python|javascript|typescript|programming|coding|developers?|api|aws|cloud|neural|machine learning|deep learning|gemma|gemini|codex|mcp|llms?|gpt[-‑ ]?\d|devday)\b|re:invent")
    adjacent = has(r"\b(database|sql|linux|cpu|security|infrastructure|distributed systems|compilers?|debugging|algorithms?|system design|computer|computers|computing)\b")
    source_type = "technical" if channel in TECHNICAL or has(r"\b(developers?|engineering|code|software)\b", channel) else "general" if channel in NEWS | ENTERTAINMENT else "uncertain"
    topic_fit = "in_field" if in_field else "adjacent" if adjacent else "uncertain"
    if has(r"\b(cad|automotive|mechanical|astronomy|woodworking|quantum simulation)\b", title) and not has(r"\b(ai|agents?|software|programming|cloud)\b", title):
        topic_fit = "outside"
    technical = in_field or adjacent
    if case.get("format_status") == "short" or case.get("surface") == "shorts" or "/shorts/" in case.get("source_url", ""):
        category, reason = "shorts", "The source identifies this as a Short. Your policy blocks every Short, including technical ones."
    elif podcast_signal(metadata):
        category, reason = "podcast", "Podcasts and conversational interviews are blocked during work, even when the guest or topic is technical."
    elif not title.strip():
        category, reason = "uncertain", "There is not enough information to suggest a content category."
    elif has(r"\b(news|newscast|breaking|headlines|weekly recap|top stories)\b", title) or channel in NEWS:
        category, reason = "news", "This looks like news or news commentary. Your policy blocks news, including technology news."
    elif has(r"stand.?up|comedy|recipe|\b(food|cooking|meal|steak|sabji|mma|ufc)\b", title) or channel in ENTERTAINMENT:
        category, reason = "entertainment", "This looks like entertainment, food, or comedy, which you asked to block."
        topic_fit = "outside"
    elif has(r"\b(recap|reaction|reacts|roundup)\b", title) and technical:
        category, reason = "news", "This appears to be technology commentary or a recap rather than the original technical session."
    elif has(r"retrocomput|nostalgia|digital archeology|decades ago|\b(pdp[- ]?\d*|historic systems|computer history)\b") or has(r"\b(history|documentary|trivia)\b", title):
        category, reason = "technical_interest", "Technical curiosity or history can be interesting without helping your chosen work or learning goals."
    elif has(r"\b(introducing|launch|launching|announcing|unveiling)\b", title) and in_field and channel in VENDORS:
        category, reason = "launch_announcement", "This looks like an original launch from a technical product source, about capabilities in your work topics."
    elif has(r"devday|re:invent|\b(keynote|symposium|conference|dtw)\b", title) and technical:
        category, reason = "conference_session", "This looks like an original technical session in your work topics."
    elif has(r"\b(introducing|meet the builders|future of)\b", title):
        category, reason = "uncertain", "The metadata does not yet establish a practitioner benefit or a relevant original launch."
    elif (technical or source_type == "technical") and has(r"\b(tutorial|course|how to|hands.on|build|building|implementing|implementation|deploy|tips)\b"):
        category, reason = "technical_tutorial", "The title or description suggests practical AI or software instruction."
    elif technical and has(r"\b(explained|explains|understand|understanding|technical|architecture|engineering|how|why|using|lessons|practitioner)\b"):
        category, reason = "technical_talk", "This suggests practitioner information or a substantive session related to your work topics."
    else:
        category, reason = "uncertain", "The metadata does not clearly establish whether this fits your work topics. Choose a category if you can tell."
    action = work_action(category, source_type, topic_fit)
    if topic_fit == "outside" and category not in {"news", "entertainment", "shorts", "podcast"}:
        reason = "This can be technical while falling outside your chosen work and learning topics."
    if action == "review" and category != "uncertain":
        reason += " The source or fit with your work still needs a quick check."
    if category != "shorts" and under_one_minute(case) and case.get("format_status") != "standard":
        reason += " Under one minute: likely a Short / reel. Check the format before allowing it; duration alone is not proof."
        action = duration_guard(action, case)
    return {"source": VERSION, "policy_version": POLICY_VERSION, "category": category, "source_type": source_type,
            "topic_fit": topic_fit, "action": action, "reason": reason}
