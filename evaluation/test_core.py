import copy
import json
from pathlib import Path
import unittest

from evaluation.core import CATEGORIES, REASONS, enforce, mask_text, model_input, score, validate_dataset, validate_response
from evaluation.cost import estimate
from evaluation.oci_worker import normalize_usage
from evaluation.review import import_reviews
from evaluation.review_suggestions import suggest
from evaluation.langfuse_plan import prepare
from evaluation.core import digest
from evaluation.focus_policy import VERSION as FOCUS_VERSION, under_one_minute
from evaluation.collect_public import public_durations
from types import SimpleNamespace as Obj


def case(id="c1", action=None):
    c = {"id": id, "split": "development", "group": "channel-a", "video_id": "aaaaaaaaaaa",
         "source_url": "https://www.youtube.com/watch?v=aaaaaaaaaaa",
         "surface": "watch", "format_status": "standard", "format_evidence": "reviewed_source_format",
         "metadata": {"title": "Python async tutorial", "channel": "Code Class", "description": "A coding lesson."},
         "annotation": {"status": "pending"}}
    if action:
        c["annotation"] = {"status": "human_reviewed", "action": action, "category": {"allow": "technical_tutorial", "block": "news", "review": "uncertain"}[action],
                           "reviewer": "test-reviewer", "reviewed_at": "2026-09-30T00:00:00Z", "evidence": "video_viewed"}
    return c


GOOD = {"category": "technical_tutorial", "source_type": "technical", "topic_fit": "in_field", "shorts_signal": "absent", "reason": "work_instruction"}


class PolicyTests(unittest.TestCase):
    def test_duration_hint_has_a_strict_boundary_and_never_proves_format(self):
        c = case(); c.update(format_status="unknown", format_evidence=None)
        for seconds, likely in [(0.5, True), (59, True), (59.999, True), (60, False), (180, False), (None, False), (0, False), (-1, False), (True, False), ("30", False), (float("nan"), False), (float("inf"), False)]:
            with self.subTest(seconds=seconds):
                c["metadata"]["duration_seconds"] = seconds
                self.assertEqual(under_one_minute(c), likely)
                result = enforce(c, GOOD)
                self.assertEqual(result["action"], "review")
                self.assertEqual(result["category"], "technical_tutorial")
                self.assertEqual(result["reason"], "likely_short_under_one_minute" if likely else "unverified_video_format")
        c.update(format_status="standard", format_evidence="human_verified_source_format")
        c["metadata"]["duration_seconds"] = 30
        self.assertEqual(enforce(c, GOOD)["action"], "allow")

    def test_duration_does_not_weaken_short_or_news_blocks(self):
        c = case(); c["metadata"]["duration_seconds"] = 30
        self.assertEqual(enforce(c, {**GOOD, "category": "news", "reason": "news_or_commentary"})["action"], "block")
        c.update(format_status="short")
        for seconds in [30, 60, 180, None]:
            c["metadata"]["duration_seconds"] = seconds
            self.assertEqual(enforce(c, GOOD)["action"], "block")

    def test_technical_video_allowed_with_known_format(self):
        self.assertEqual(enforce(case(), GOOD)["action"], "allow")

    def test_unknown_format_is_review_even_when_technical(self):
        c = case(); c["format_status"] = "unknown"
        self.assertEqual(enforce(c, GOOD)["action"], "review")

    def test_known_short_blocked_through_every_video_surface(self):
        for surface in ("watch", "embed", "live", "short_link", "shorts"):
            c = case(); c.update(surface=surface, format_status="short", approved=True)
            self.assertEqual(enforce(c, GOOD)["action"], "block")

    def test_distraction_surfaces_cannot_be_model_approved(self):
        for surface in ("feed", "search", "playlist", "shorts"):
            c = case(); c["surface"] = surface
            self.assertEqual(enforce(c, GOOD)["action"], "block")

    def test_actual_shorts_url_cannot_hide_behind_surface_label(self):
        c = case(); c["source_url"] = "https://www.youtube.com/shorts/aaaaaaaaaaa"
        self.assertEqual(enforce(c, GOOD)["action"], "block")

    def test_official_channel_is_not_news_exception(self):
        c = case(); c["metadata"]["channel"] = "OpenAI"
        news = {**GOOD, "category": "news", "reason": "news_or_commentary"}
        self.assertEqual(enforce(c, news)["action"], "block")

    def test_model_short_signal_blocks(self):
        self.assertEqual(enforce(case(), {**GOOD, "shorts_signal": "present"})["action"], "block")

    def test_failures_never_allow(self):
        for error in ("timeout", "rate_limited", "provider_failure", "invalid_response"):
            self.assertEqual(enforce(case(), GOOD, error)["action"], "review")

    def test_missing_metadata_never_allows(self):
        c = case(); c["metadata"]["title"] = ""
        self.assertEqual(enforce(c, GOOD)["action"], "review")

    def test_contradictory_and_invalid_responses_fail_closed(self):
        for obj in ({**GOOD, "reason": "mixed_content"}, {**GOOD, "url": "secret"}, {}, None,
                    {**GOOD, "category": ["technical_tutorial"]}, {**GOOD, "shorts_signal": "probably"}):
            self.assertEqual(enforce(case(), obj)["action"], "review")

    def test_technical_source_and_topic_do_not_allow_general_tech_interest(self):
        result = enforce(case(), {**GOOD, "category": "technical_interest", "reason": "technical_curiosity"})
        self.assertEqual(result["action"], "block")

    def test_technical_session_outside_the_users_field_is_blocked(self):
        result = enforce(case(), {**GOOD, "topic_fit": "outside", "reason": "outside_work_topics"})
        self.assertEqual(result["action"], "block")
        self.assertEqual(result["category"], "technical_tutorial")

    def test_launch_qualifies_but_launch_news_and_shorts_do_not(self):
        launch = {**GOOD, "category": "launch_announcement", "reason": "product_launch"}
        self.assertEqual(enforce(case(), launch)["action"], "allow")
        self.assertEqual(enforce(case(), {**launch, "category": "news", "reason": "news_or_commentary"})["action"], "block")
        self.assertEqual(enforce(case(), {**launch, "shorts_signal": "present"})["action"], "block")

    def test_adjacent_practitioner_content_qualifies_but_unknown_fit_does_not(self):
        self.assertEqual(enforce(case(), {**GOOD, "topic_fit": "adjacent"})["action"], "allow")
        for fields in ({"source_type": "uncertain"}, {"source_type": "general"}, {"topic_fit": "uncertain"}, {"reason": "insufficient_metadata"}):
            self.assertEqual(enforce(case(), {**GOOD, **fields})["action"], "review")

    def test_old_model_response_cannot_silently_skip_work_fit(self):
        old = {k: GOOD[k] for k in ("category", "reason", "shorts_signal")}
        self.assertEqual(enforce(case(), old)["reason"], "invalid_response")

    def test_current_response_schema_accepts_the_same_categorical_fields(self):
        schema = json.loads((Path(__file__).parent / "schema-v3.json").read_text())
        self.assertEqual(set(schema["required"]), set(GOOD))
        self.assertEqual(set(schema["properties"]["category"]["enum"]), CATEGORIES)
        self.assertEqual(set(schema["properties"]["reason"]["enum"]), REASONS)
        for key, value in GOOD.items():
            self.assertIn(value, schema["properties"][key]["enum"])
        self.assertEqual(validate_response(GOOD), GOOD)

    def test_new_work_fit_contracts_keep_old_contracts_and_never_become_human_labels(self):
        root = Path(__file__).parent
        original = json.loads((root / "contracts.json").read_text())
        current = json.loads((root / "focus-contracts-v2.json").read_text())
        self.assertEqual(current[:len(original)], original)
        self.assertEqual(len(current), 28)
        validate_dataset(current)
        rows = [{"case_id": c["id"], "action": c["expected_action"]} for c in current]
        self.assertEqual(score(current, rows, label_mode="assisted")["scored_cases"], 0)

    def test_podcast_contracts_preserve_old_cases_and_separate_episodes_from_instruction(self):
        root = Path(__file__).parent
        previous = json.loads((root / "focus-contracts-v2.json").read_text())
        current = json.loads((root / "focus-contracts-v3.json").read_text())
        self.assertEqual(current[:len(previous)], previous)
        validate_dataset(current)
        for c in current[len(previous):]:
            with self.subTest(id=c["id"]):
                self.assertEqual(suggest(c)["category"], c["expected_category"])
                self.assertEqual(suggest(c)["action"], c["expected_action"])
                # An explicit episode cannot be allowed even if a model calls it technical.
                self.assertEqual(enforce(c, GOOD)["action"], c["expected_action"])
        self.assertEqual(score(current, [], label_mode="assisted")["scored_cases"], 0)

    def test_model_detected_podcasts_block_without_requiring_a_title_keyword(self):
        result = enforce(case(), {**GOOD, "category": "podcast", "reason": "podcast_or_interview"})
        self.assertEqual(result["action"], "block")
        self.assertEqual(result["category"], "podcast")
        with self.assertRaises(ValueError): validate_response({**GOOD, "reason": "podcast_or_interview"})


class PrivacyTests(unittest.TestCase):
    def test_prepared_inputs_preserve_reviews_and_verify_format_snapshot(self):
        from evaluation.prepare_inputs import prepare as prepare_inputs
        c = case(action="allow")
        c.update(format_status="unknown", format_evidence=None)
        evidence = {"source_dataset_sha256": digest([c]), "observations": [{"case_id": c["id"],
                    "video_id": c["video_id"], "format_status": "standard",
                    "format_evidence": "public_player_check", "duration_seconds": 600}]}
        result = prepare_inputs([c], [], evidence)
        self.assertEqual(result["cases"][0]["annotation"], c["annotation"])
        self.assertEqual(result["cases"][0]["format_status"], "standard")
        self.assertFalse(result["cases"][0]["privacy"]["reviewed"])
        self.assertEqual(set(result["packets"][0]["input"]), {"title", "channel", "description"})
        with self.assertRaisesRegex(ValueError, "snapshot"):
            prepare_inputs([c], [], {**evidence, "source_dataset_sha256": "wrong"})
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            prepare_inputs([c], [], {**evidence, "observations": evidence["observations"] * 2})

    def test_preparation_keeps_public_organization_and_masks_speaker(self):
        from evaluation.prepare_inputs import masked_copy
        c = case()
        c["metadata"] = {"title": "AWS re:Invent 2024 - Keynote with Dr. Alice Sample",
                         "channel": "freeCodeCamp.org", "description": "Dr. Alice Sample explains Python.\n\nContact alice@example.com"}
        payload, audit = masked_copy(c, ["Dr. Alice Sample", "Alice Sample"])
        self.assertEqual(payload["title"], "AWS re:Invent 2024 - Keynote with [PERSON]")
        self.assertEqual(payload["channel"], "freeCodeCamp")
        self.assertNotIn("alice", json.dumps(payload).lower())
        self.assertTrue(audit["channel_normalized"])

    def test_preparation_masks_personal_domains_as_complete_units(self):
        from evaluation.prepare_inputs import masked_copy
        c = case()
        c["metadata"]["description"] = "Lee explains scheduling; see lee.org and @lee. Contact lee@example.com or https://lee.org/profile."
        payload, _ = masked_copy(c, ["Lee"])
        self.assertNotIn(".org", payload["description"])
        self.assertNotIn("lee", payload["description"].lower())
        self.assertIn("[URL]", payload["description"])
        self.assertIn("[EMAIL]", payload["description"])
        self.assertIn("[HANDLE]", payload["description"])
        self.assertNotIn("example", payload["description"])

    def test_names_do_not_corrupt_unrelated_technical_words(self):
        masked, _, _ = mask_text("Lee explains sleep scheduling; Matt tests a matter model.", ["Lee", "Matt"])
        self.assertEqual(masked, "[PERSON] explains sleep scheduling; [PERSON] tests a matter model.")

    def test_identifiers_removed_before_serialization(self):
        text = "Contact Alice Sample at alice@example.com or +1 (415) 555-0199. Home: 123 Main Street. Visit https://example.com/?email=alice@example.com. ID 123-45-6789"
        masked, counts, truncated = mask_text(text, ["Alice Sample"])
        for secret in ("Alice Sample", "alice@example.com", "415", "123 Main", "example.com", "123-45-6789"):
            self.assertNotIn(secret, masked)
        self.assertFalse(truncated)
        self.assertGreater(counts["email"], 0)

    def test_boundaries_and_no_gold_leak(self):
        c = case(action="allow")
        c.update(user_email="private@example.com", session_id="private-session", history=["private URL"])
        payload, _ = model_input(c)
        self.assertEqual(set(payload), {"title", "channel", "description"})
        self.assertNotIn("annotation", json.dumps(payload))
        self.assertNotIn("private", json.dumps(payload))

    def test_limits_are_reported(self):
        c = case(); c["metadata"]["description"] = "x" * 10000
        payload, stats = model_input(c)
        self.assertEqual(len(payload["description"]), 6000)
        self.assertIn("description", stats["truncated_fields"])

    def test_regex_does_not_claim_to_find_all_people(self):
        masked, _, _ = mask_text("Speaker Random Person explains Python")
        self.assertIn("Random Person", masked)


class DatasetTests(unittest.TestCase):
    def test_duration_requires_a_valid_value_and_source(self):
        c = case()
        for value in [0, -5, True, "30", float("nan"), float("inf")]:
            c["metadata"]["duration_seconds"] = value
            with self.assertRaises(ValueError): validate_dataset([c])
        c["metadata"]["duration_seconds"] = 45
        with self.assertRaises(ValueError): validate_dataset([c])
        c["duration_evidence"] = "youtube_channel_lengthText"
        self.assertEqual(validate_dataset([c])["cases"], 1)

    def test_public_collection_uses_only_displayed_positive_runtimes(self):
        entries = [{"videoRenderer": {"videoId": vid, "lengthText": {"simpleText": label}}} for vid, label in [("aaaaaaaaaaa", "0:59"), ("bbbbbbbbbbb", "1:00"), ("ccccccccccc", "1:02:03"), ("ddddddddddd", "LIVE"), ("eeeeeeeeeee", "0:00"), ("fffffffffff", "2:99")]]
        entries.append({"videoRenderer": {"videoId": "ggggggggggg", "lengthText": {"runs": [{"text": "0:45"}]}}})
        self.assertEqual(public_durations(entries), {"aaaaaaaaaaa": 59, "bbbbbbbbbbb": 60, "ccccccccccc": 3723, "ggggggggggg": 45})

    def test_executable_and_lookalike_source_urls_rejected(self):
        for url in ("javascript:alert(1)", "https://youtube.com.attacker.test/watch?v=aaaaaaaaaaa", "https://www.youtube.com/watch?v=bbbbbbbbbbb"):
            c = case(); c["source_url"] = url
            with self.assertRaises(ValueError): validate_dataset([c])
    def test_duplicate_case_rejected(self):
        with self.assertRaises(ValueError): validate_dataset([case(), case()])

    def test_channel_cannot_leak_into_holdout(self):
        a, b = case(), case("c2"); b["split"] = "holdout"; b["video_id"] = "bbbbbbbbbbb"
        with self.assertRaises(ValueError): validate_dataset([a, b])

    def test_same_video_cannot_leak_between_channels(self):
        a, b = case(), case("c2"); b.update(split="holdout", group="channel-b")
        with self.assertRaises(ValueError): validate_dataset([a, b])

    def test_human_label_requires_content_evidence(self):
        c = case(action="allow"); c["annotation"]["evidence"] = "metadata_only"
        with self.assertRaises(ValueError): validate_dataset([c])

    def test_human_cannot_override_forbidden_policy(self):
        c = case(action="allow"); c["annotation"]["category"] = "news"
        with self.assertRaises(ValueError): validate_dataset([c])

    def test_known_format_needs_provenance(self):
        c = case(); c["format_evidence"] = None
        with self.assertRaises(ValueError): validate_dataset([c])


class ScoreTests(unittest.TestCase):
    def test_empty_denominators_are_unknown(self):
        s = score([case()], [{"case_id": "c1", "action": "review"}])
        self.assertIsNone(s["three_way_accuracy"]["value"])
        self.assertEqual(s["review_rate"]["value"], 1)
        self.assertIsNone(s["cost"]["usd_per_100_checks"])

    def test_distinct_error_denominators(self):
        cases = [case("c1", "allow"), case("c2", "allow"), case("c3", "block"), case("c4", "review")]
        rows = [{"case_id": "c1", "action": "block"}, {"case_id": "c2", "action": "allow"},
                {"case_id": "c3", "action": "allow"}, {"case_id": "c4", "action": "review"}]
        s = score(cases, rows)
        self.assertEqual(s["three_way_accuracy"]["value"], .5)
        self.assertEqual(s["forbidden_false_allow_rate"]["value"], 1)
        self.assertEqual(s["autoapproval_precision"]["value"], .5)
        self.assertEqual(s["eligible_approval_recall"]["value"], .5)
        self.assertEqual(s["eligible_false_block_rate"]["value"], .5)
        self.assertEqual(s["review_rate"]["value"], .25)

    def test_feedback_does_not_rewrite_original_prediction(self):
        c = case(action="block")
        row = {"case_id": "c1", "action": "allow", "user_override": "block"}
        self.assertEqual(score([c], [row])["forbidden_false_allow_rate"]["value"], 1)

    def test_unreviewed_predictions_not_scored(self):
        c = case(); c["annotation"] = {"status": "agent_proposed", "action": "allow"}
        self.assertEqual(score([c], [{"case_id": "c1", "action": "allow"}])["scored_cases"], 0)

    def test_incomplete_prediction_coverage_visible(self):
        s = score([case(), case("c2")], [{"case_id": "c1", "action": "block"}])
        self.assertEqual(s["prediction_coverage"]["value"], .5)
        self.assertEqual(s["release_gate"], "not_evaluated_insufficient_human_labels")

    def test_duplicate_predictions_rejected(self):
        r = {"case_id": "c1", "action": "allow"}
        with self.assertRaises(ValueError): score([case()], [r, r])

    def test_partial_cost_not_reported_as_full_cost(self):
        s = score([case(), case("c2")], [{"case_id": "c1", "action": "allow", "cost_usd": .01}, {"case_id": "c2", "action": "block", "cost_usd": None}])
        self.assertEqual(s["cost"]["known_usd"], .01)
        self.assertIsNone(s["cost"]["usd_per_100_checks"])

    def test_fixture_labels_never_become_human_gold(self):
        cases = json.loads((Path(__file__).parent / "contracts.json").read_text())
        validate_dataset(cases)
        rows = [{"case_id": c["id"], "action": c["expected_action"]} for c in cases]
        self.assertEqual(score(cases, rows)["scored_cases"], 0)
        self.assertEqual(score(cases, rows, label_mode="assisted")["scored_cases"], 0)

    def test_assisted_scores_include_confirmed_reviews_but_not_drafts(self):
        cases = [case("c1", "allow"), case("c2", "block"), case("c3", "review"), case("c4")]
        cases[1]["annotation"]["assistance"] = {"source": "local-review-rules-v1"}
        cases[2]["annotation"].update(status="human_metadata_reviewed", evidence="metadata_only")
        cases[3]["annotation"] = {"status": "agent_proposed", "action": "allow"}
        rows = [{"case_id": c["id"], "action": c["annotation"]["action"]} for c in cases]
        result = score(cases, rows, label_mode="assisted")
        self.assertEqual(result["scored_cases"], 3)
        self.assertEqual(result["confirmed_review_coverage"]["value"], .75)
        self.assertEqual(result["decision_agreement"]["value"], 1)
        self.assertIsNone(result["three_way_accuracy"]["value"])
        self.assertEqual(result["release_gate"], "assisted_pilot_pending_reviews")
        self.assertEqual(score(cases, rows)["scored_cases"], 1)

    def test_assisted_gate_uses_all_confirmations_and_detects_false_allows(self):
        cases = [case(str(i), "allow" if i < 50 else "block") for i in range(100)]
        for c in cases:
            c["annotation"].update(status="human_metadata_reviewed", evidence="metadata_only")
        rows = [{"case_id": c["id"], "action": c["annotation"]["action"]} for c in cases]
        self.assertEqual(score(cases, rows, label_mode="assisted")["release_gate"], "assisted_pilot_pass")
        rows[-1]["action"] = "allow"
        self.assertEqual(score(cases, rows, label_mode="assisted")["release_gate"], "assisted_pilot_fail")
        self.assertEqual(score(cases, rows[:-1], label_mode="assisted")["release_gate"], "assisted_pilot_pending_reviews")

    def test_work_fit_scores_do_not_relabel_legacy_reviews(self):
        old, current = case("old", "allow"), case("current", "block")
        current["annotation"].update(category="technical_interest", source_type="technical", topic_fit="adjacent", policy_version=FOCUS_VERSION)
        rows = [{"case_id": "old", "action": "allow"}, {"case_id": "current", "action": "allow", "source_type": "technical", "topic_fit": "adjacent"}]
        result = score([old, current], rows, label_mode="assisted")
        self.assertEqual(result["prior_policy_review_count"], 1)
        self.assertEqual(result["work_fit_label_coverage"]["value"], .5)
        self.assertEqual(result["technical_distraction_false_allow_rate"]["value"], 1)
        self.assertEqual(result["work_fit_decision_agreement"]["value"], 0)


class AccountingTests(unittest.TestCase):
    def test_reasoning_is_included_once(self):
        chat = Obj(usage=Obj(prompt_tokens=210, completion_tokens=2, total_tokens=239,
            completion_tokens_details=Obj(reasoning_tokens=27), prompt_tokens_details=Obj(cached_tokens=0)))
        self.assertEqual(normalize_usage(chat)["output_tokens"], 29)
        chat.usage.completion_tokens = 29
        self.assertEqual(normalize_usage(chat)["output_tokens"], 29)

    def test_inconsistent_usage_is_unknown(self):
        chat = Obj(usage=Obj(prompt_tokens=210, completion_tokens=2, total_tokens=240,
            completion_tokens_details=Obj(reasoning_tokens=27), prompt_tokens_details=Obj(cached_tokens=0)))
        self.assertIsNone(normalize_usage(chat))

    def test_cache_discount_and_reasoning_not_double_counted(self):
        row = {"model": "xai.grok-4.7", "service_tier": "standard", "provider_call": True,
            "usage": {"input_tokens": 1000, "cached_input_tokens": 200, "output_tokens": 100, "total_tokens": 1100, "reasoning_tokens": 80}}
        self.assertAlmostEqual(estimate(row)["cost_usd"], .0023)
        row["usage"]["cached_input_tokens"] = None
        self.assertIsNone(estimate(row)["cost_usd"])


class ReviewTests(unittest.TestCase):
    def test_podcast_review_import_is_blocked_even_for_a_technical_source_and_topic(self):
        cases = [case()]
        data = self.review_file(cases)
        data["reviews"][0]["annotation"].update(category="podcast", action="block", source_type="technical", topic_fit="in_field", policy_version=FOCUS_VERSION)
        self.assertEqual(import_reviews(cases, data)[0]["annotation"]["category"], "podcast")
        data["reviews"][0]["annotation"]["action"] = "allow"
        with self.assertRaises(ValueError): import_reviews(cases, data)

    def test_duration_guard_feedback_imports_and_verified_format_can_clear_it(self):
        c = case(); c.update(format_status="unknown", format_evidence=None, duration_evidence="youtube_channel_lengthText")
        c["metadata"]["duration_seconds"] = 45
        data = self.review_file([c])
        item = data["reviews"][0]
        item["annotation"].update(action="review", source_type="technical", topic_fit="in_field", policy_version=FOCUS_VERSION)
        output = import_reviews([c], data)[0]
        self.assertEqual(output["annotation"]["category"], "technical_tutorial")
        self.assertEqual(output["annotation"]["action"], "review")
        item["annotation"]["action"] = "allow"
        with self.assertRaises(ValueError): import_reviews([c], data)
        item.update(format_status="standard", format_evidence="human_verified_source_format")
        self.assertEqual(import_reviews([c], data)[0]["annotation"]["action"], "allow")

    def review_file(self, cases, evidence="metadata_only", assistance=True):
        annotation = {"action": "allow", "category": "technical_tutorial", "evidence": evidence, "reviewed_at": "2026-09-30T00:00:00Z"}
        if assistance:
            annotation["assistance"] = suggest(cases[0])
        return {"dataset_sha256": digest(cases), "reviewer": "reviewer", "reviews": [{"id": cases[0]["id"], "annotation": annotation}]}

    def test_quick_confirmation_is_feedback_not_content_accuracy(self):
        cases = [case()]
        output = import_reviews(cases, self.review_file(cases))
        self.assertEqual(output[0]["annotation"]["status"], "human_metadata_reviewed")
        report = score(output, [{"case_id": "c1", "action": "allow"}])
        self.assertEqual(report["scored_cases"], 0)
        self.assertEqual(report["metadata_review_agreement"]["value"], 1)
        self.assertIsNone(report["three_way_accuracy"]["value"])

    def test_assisted_content_labels_scored_separately(self):
        cases = [case()]
        output = import_reviews(cases, self.review_file(cases, evidence="video_viewed"))
        report = score(output, [{"case_id": "c1", "action": "allow"}])
        self.assertEqual(output[0]["annotation"]["status"], "human_reviewed")
        self.assertEqual(report["scored_cases"], 0)
        self.assertEqual(report["assisted_content_agreement"]["value"], 1)
        self.assertNotEqual(report["release_gate"], "pilot_pass")

    def test_known_source_format_is_preserved_without_inventing_human_check(self):
        c = case(); c.update(format_status="short", format_evidence="youtube_reelWatchEndpoint")
        review = self.review_file([c]); item = review["reviews"][0]
        item.update(format_status=c["format_status"], format_evidence=c["format_evidence"])
        item["annotation"].update(category="shorts", action="block")
        output = import_reviews([c], review)
        self.assertEqual(output[0]["format_evidence"], "youtube_reelWatchEndpoint")
        self.assertEqual(output[0]["annotation"]["evidence"], "metadata_only")

    def test_invented_source_format_provenance_rejected(self):
        c = case(); c.update(format_status="unknown", format_evidence=None)
        review = self.review_file([c]); review["reviews"][0].update(format_status="standard", format_evidence="guessed_from_title")
        with self.assertRaises(ValueError): import_reviews([c], review)

    def test_confirmed_feedback_is_not_silently_overwritten_on_import(self):
        cases = [case()]
        reviewed = import_reviews(cases, self.review_file(cases))
        with self.assertRaises(ValueError): import_reviews(reviewed, self.review_file(reviewed))

    def test_import_requires_dataset_identity(self):
        with self.assertRaises(ValueError): import_reviews([case()], {"dataset_sha256": "wrong", "reviewer": "reviewer"})

    def test_review_is_independent_of_original_case(self):
        cases = [case()]
        evidence = {"dataset_sha256": digest(cases), "reviewer": "reviewer", "reviews": [{"id": "c1", "annotation": {"action": "block", "category": "news", "evidence": "video_viewed", "reviewed_at": "2026-09-30T00:00:00Z"}}]}
        result = import_reviews(cases, evidence)
        self.assertEqual(cases[0]["annotation"]["status"], "pending")
        self.assertEqual(result[0]["annotation"]["status"], "human_reviewed")

    def test_agent_tests_cannot_be_submitted_as_human(self):
        cases = [case()]
        with self.assertRaises(ValueError): import_reviews(cases, {"dataset_sha256": digest(cases), "reviewer": "agent_test", "reviews": []})

    def test_import_preserves_work_fit_without_falsifying_topic(self):
        cases = [case()]
        data = self.review_file(cases)
        data["reviews"][0]["annotation"].update(action="block", category="technical_tutorial", source_type="technical", topic_fit="outside", policy_version=FOCUS_VERSION)
        annotation = import_reviews(cases, data)[0]["annotation"]
        self.assertEqual(annotation["category"], "technical_tutorial")
        self.assertEqual(annotation["topic_fit"], "outside")
        self.assertEqual(annotation["policy_version"], FOCUS_VERSION)
        data["reviews"][0]["annotation"]["action"] = "allow"
        with self.assertRaises(ValueError): import_reviews(cases, data)


class ReviewSuggestionTests(unittest.TestCase):
    def test_duration_changes_the_draft_action_without_inventing_a_short_label(self):
        c = case(); c.update(format_status="unknown", format_evidence=None)
        c["metadata"]["duration_seconds"] = 45
        s = suggest(c)
        self.assertEqual(s["category"], "technical_tutorial")
        self.assertEqual(s["action"], "review")
        self.assertIn("Under one minute", s["reason"])
        self.assertEqual(c["format_status"], "unknown")
        c.update(format_status="standard", format_evidence="human_verified_source_format")
        self.assertEqual(suggest(c)["action"], "allow")

    def test_suggestions_never_use_sampling_or_human_labels(self):
        a = case(); b = copy.deepcopy(a)
        b.update(stratum="news", annotation={"status": "human_reviewed", "category": "news", "action": "block"})
        self.assertEqual(suggest(a), suggest(b))
        self.assertEqual(a["annotation"]["status"], "pending")

    def test_original_conference_and_news_recap_get_different_drafts(self):
        c = case(); c["metadata"].update(title="AWS re:Invent 2024 Keynote", channel="AWS Events")
        self.assertEqual(suggest(c)["category"], "conference_session")
        c["metadata"]["title"] += " news recap"
        self.assertEqual(suggest(c)["action"], "block")

    def test_short_overrides_technical_metadata(self):
        c = case(); c["format_status"] = "short"
        self.assertEqual(suggest(c)["category"], "shorts")
        self.assertEqual(suggest(c)["action"], "block")

    def test_ambiguous_video_on_technical_channel_is_not_automatically_allowed(self):
        c = case(); c["metadata"] = {"title": "Introducing our newest product", "channel": "OpenAI", "description": ""}
        self.assertEqual(suggest(c)["action"], "review")

    def test_technical_history_is_blocked_without_blocking_the_channel(self):
        c = case(); c["metadata"] = {"title": "Recreating ITS - Computerphile", "channel": "Computerphile", "description": "The DEC PDP computers from decades ago. Digital archeology of historic systems."}
        suggestion = suggest(c)
        self.assertEqual(suggestion["category"], "technical_interest")
        self.assertEqual(suggestion["source_type"], "technical")
        self.assertEqual(suggestion["action"], "block")
        c["metadata"].update(title="How to implement secure AI agents", description="Practical implementation of tool permissions.")
        self.assertEqual(suggest(c)["action"], "allow")

    def test_original_launch_is_allowed_and_reaction_is_blocked(self):
        c = case(); c["metadata"] = {"title": "Introducing new AI agents", "channel": "OpenAI", "description": "A demo of tool use and new capabilities."}
        self.assertEqual(suggest(c)["category"], "launch_announcement")
        self.assertEqual(suggest(c)["action"], "allow")
        c["metadata"]["title"] = "Reaction to the new AI agents launch"
        self.assertEqual(suggest(c)["category"], "news")
        self.assertEqual(suggest(c)["action"], "block")

    def test_unrelated_practitioner_tutorial_keeps_its_content_type(self):
        c = case(); c["metadata"] = {"title": "Automotive CAD tutorial", "channel": "Engineering Academy", "description": "A practitioner explains car-body surface modelling."}
        result = suggest(c)
        self.assertEqual(result["category"], "technical_tutorial")
        self.assertEqual(result["topic_fit"], "outside")
        self.assertEqual(result["action"], "block")


class PublicationPrivacyTests(unittest.TestCase):
    def test_publication_requires_matching_independent_project_before_reading_keys(self):
        from evaluation.langfuse_worker import publish
        plan = prepare([case()], [], project_id="example-project")
        with self.assertRaisesRegex(ValueError, "Explicit Langfuse project"):
            publish({"plan": plan})
        with self.assertRaisesRegex(ValueError, "Unexpected Langfuse destination"):
            publish({"plan": plan, "expected_project_id": "another-project"})

    def test_reference_tasks_never_export_unreviewed_descriptions(self):
        c = case()
        c["metadata"]["description"] = "Private example: alice@example.com. Raw description must remain local."
        c["metadata"]["title"] = "Unreviewed title can contain personal information"
        plan = prepare([c], [], project_id="example-project")
        serialized = json.dumps(plan)
        self.assertNotIn("alice@example.com", serialized)
        self.assertNotIn("Raw description must remain local", serialized)
        self.assertNotIn(c["metadata"]["title"], serialized)
        self.assertEqual(plan["project_id"], "example-project")
        self.assertEqual(plan["base_url"], "https://cloud.langfuse.com")
        self.assertEqual(len(plan["review_trace_ids"]), 1)

    def test_candidate_reference_has_no_fabricated_expected_label(self):
        plan = prepare([case()], [])
        candidate = next(i for i in plan["items"] if i["id"].startswith("candidate-"))
        self.assertNotIn("expectedOutput", candidate)
        self.assertEqual(candidate["metadata"]["label_status"], "pending")

    def test_replay_uses_same_ids_despite_new_import_timestamps(self):
        a, b = prepare([case()], []), prepare([case()], [])
        self.assertEqual(a["review_trace_ids"], b["review_trace_ids"])
        self.assertEqual([i["id"] for i in a["items"]], [i["id"] for i in b["items"]])


if __name__ == "__main__":
    unittest.main()
