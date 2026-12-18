"""Offline tests: all study text is synthetic; no provider requests are made."""
from copy import deepcopy
import hashlib
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx
from groq import BadRequestError
from pipelines.claims import compare_findings as engine


def fixtures():
    findings = [
        {"finding_id": "finding_aaaaaaaaaaaaaaaaaaaa", "paper_id": "paper_a",
         "title": "Synthetic early-context study", "authors": "Fixture Author A", "year": "2010", "doi": "10.9999/fixture-a",
         "statement": "The intervention improved the measured outcome in early context.",
         "quote": "The intervention improved the measured outcome in early context.",
         "context": {field: "unknown" for field in engine.CONTEXT_FIELDS}, "evidence_type": "primary_research", "review_status": "pending"},
        {"finding_id": "finding_bbbbbbbbbbbbbbbbbbbb", "paper_id": "paper_b",
         "title": "Synthetic later-context study", "authors": "Fixture Author B", "year": "2020", "doi": "10.9999/fixture-b",
         "statement": "The intervention had no additional effect in the later context.",
         "quote": "The intervention had no additional effect in the later context.",
         "context": {field: "unknown" for field in engine.CONTEXT_FIELDS}, "evidence_type": "primary_research", "review_status": "pending"},
    ]
    wire = {"claim": "The intervention improves the measured outcome.",
        "answer": "The selected findings suggest a context-dependent effect. The early-context source reports improvement; the later-context source reports no additional effect. These different conditions do not establish a direct contradiction. A matched comparison would clarify whether context explains the difference. [f1] [f2]",
        "members": [
            {"finding_id": "f1", "relation": "supports", "reason": "The source reports the asserted outcome in an early context.", "summary": findings[0]["statement"], "highlight_text": "improved the measured outcome", "outcome_alignment": "direct", "context_comparability": "different"},
            {"finding_id": "f2", "relation": "qualifies", "reason": "The later context limits the broad proposition.", "summary": findings[1]["statement"], "highlight_text": "no additional effect", "outcome_alignment": "direct", "context_comparability": "different"}],
        "uncertainties": [{"question": "Does the difference persist under matched experimental conditions?", "reason": "The selected sources use different contexts, preventing a matched comparison.", "finding_ids": ["f1", "f2"], "context_fields": ["disease_stage"], "direction_title": "Compare outcomes under matched conditions", "proposed_comparison": "Compare the two reported contexts using the same intervention and outcome measure.", "limitation": "This is a candidate comparison within the selected evidence; broader searching is needed to assess novelty."}],
        "temporal": [{"text": "The 2010 source reports improvement in its early context; the 2020 source reports no additional effect in a different context.", "finding_ids": ["f1", "f2"]}],
        "limitations": ["Synthetic fixture; not scientific evidence."]}
    for item in wire["uncertainties"]:
        item.update(hypothesis="", prediction="")
    wire["answer"] = "The intervention improved the measured outcome in early context. In the later context it had no additional effect. This contextual difference motivates a matched comparison."
    wire["answer_links"] = [{"text": "improved the measured outcome", "finding_ids": ["f1"]},
                            {"text": "no additional effect", "finding_ids": ["f2"]}]
    return findings, wire


def response(value, finish="stop"):
    return SimpleNamespace(choices=[SimpleNamespace(finish_reason=finish, message=SimpleNamespace(content=json.dumps(value)))])


def narrative_fixture():
    return {"paragraphs": [{
        "text": "The intervention's reported effects vary with experimental context.",
        "paper_ids": ["paper_a", "paper_b"], "supporting_passages": [],
    }], "limitations": ["Synthetic evidence."]}


def review_response(wire, rejected=()):
    return response({"assessments": [
        {"sentence_id": f"sentence_{i}_{j}",
         "verdict": "unsupported" if f"sentence_{i}_{j}" in rejected else "supported",
         "reason": "Synthetic sentence support assessment.",
         "replacement_passage_id": "", "replacement_text": ""}
        for i, paragraph in enumerate(wire["paragraphs"])
        for j, _ in enumerate(re.split(r"(?<=[.!?])\s+", paragraph["text"].strip()))
    ]})


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.findings, self.wire = fixtures()
        self.aliases = {f"f{i + 1}": item for i, item in enumerate(self.findings)}
        self.schema = engine.wire_schema(list(self.aliases))

    def validate(self, wire=None, claim=None):
        return engine.validate_and_filter(wire or self.wire, engine.wire_schema(list(self.aliases), claim), self.aliases, claim)

    def test_complete_reasoning_path(self):
        valid = self.validate()
        public = engine.public_comparison(valid, self.aliases, 1, "json_schema")
        group = public["groups"][0]
        self.assertEqual(group["comparison_classification"], "context-dependent")
        self.assertEqual(group["research_directions"][0]["uncertainty_id"], group["uncertainties"][0]["id"])
        self.assertEqual(group["unresolved"], [group["uncertainties"][0]["question"]])
        self.assertEqual(set(group["uncertainties"][0]["finding_ids"]), {f["finding_id"] for f in self.findings})

    def test_hypothesis_requires_prediction_and_investigation(self):
        value = deepcopy(self.wire)
        item = value["uncertainties"][0]
        item.update(hypothesis="Context may modify the intervention response.",
                    prediction="Under matched measurement, the effect would differ across contexts.")
        result = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")
        self.assertEqual(result["groups"][0]["research_directions"][0]["hypothesis"], item["hypothesis"])
        item["prediction"] = ""
        result = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")
        self.assertEqual(result["groups"][0]["research_directions"][0]["hypothesis"], "")

    def test_gap_survives_without_reported_graph(self):
        value = deepcopy(self.wire)
        value.update(concepts=[], relationships=[])
        result = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")
        self.assertTrue(result["groups"][0]["uncertainties"])
        self.assertEqual(result["discovery"]["state"], "identified")

    def test_corrected_challenge_rebuilds_narrative_and_links(self):
        value = deepcopy(self.wire)
        value["answer"] = "The studies demonstrate opposing effects."
        value["members"][1]["relation"] = "challenges"
        clean = self.validate(value)
        self.assertNotIn("demonstrate opposing effects", clean["answer"])
        self.assertIn("narrower interpretation", clean["answer"])
        self.assertNotIn("Source excerpt:", clean["answer"])
        self.assertEqual(clean["temporal"], [])
        self.assertEqual(clean["answer_links"], [])
        for link in clean["answer_links"]:
            self.assertIn(link["text"], clean["answer"])
            self.assertIn(link["text"], self.aliases[link["finding_ids"][0]]["quote"])

    def test_correction_uses_safe_fallback_without_extra_provider_call(self):
        value = deepcopy(self.wire)
        value["members"][1]["relation"] = "challenges"
        result, calls = self.generate([response(value)])
        self.assertEqual(len(calls), 1)
        self.assertIn("narrower interpretation", result["groups"][0]["conclusion"])

    def test_cosmetic_adjustment_does_not_replace_answer(self):
        value = deepcopy(self.wire)
        value["members"][0]["highlight_text"] = "not in summary"
        self.assertEqual(self.validate(value)["answer"], value["answer"])

    def test_one_support_and_indirect_source_is_not_cross_paper_support(self):
        value = deepcopy(self.wire)
        value["members"][1]["outcome_alignment"] = "indirect"
        group = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")["groups"][0]
        self.assertEqual(group["comparison_classification"], "insufficient")
        assessment = group["evidence_assessment"]
        self.assertEqual(assessment["sources_by_relation"]["supports"], 1)
        self.assertEqual(assessment["sources_by_relation"]["insufficient"], 1)
        self.assertEqual(assessment["direct_sources"], 1)

    def test_two_distinct_supporting_sources_are_scoped_support(self):
        value = deepcopy(self.wire)
        value["members"][1]["relation"] = "supports"
        group = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")["groups"][0]
        self.assertEqual(group["comparison_classification"], "supported")
        self.assertIn("not a consensus", group["evidence_assessment"]["explanation"])

    def test_duplicate_sources_do_not_inflate_support(self):
        self.aliases["f2"]["doi"] = self.aliases["f1"]["doi"]
        value = deepcopy(self.wire)
        value["members"][1]["relation"] = "supports"
        group = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")["groups"][0]
        self.assertEqual(group["comparison_classification"], "insufficient")
        self.assertEqual(group["evidence_assessment"]["findings_by_relation"]["supports"], 2)
        self.assertEqual(group["evidence_assessment"]["sources_by_relation"]["supports"], 1)

    def test_comparable_support_and_challenge_are_conflicting(self):
        value = deepcopy(self.wire)
        value["members"][1].update(relation="challenges", context_comparability="comparable")
        group = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")["groups"][0]
        self.assertEqual(group["comparison_classification"], "conflicting")

    def test_all_insufficient_withholds_temporal_and_proposals(self):
        value = deepcopy(self.wire)
        for member in value["members"]:
            member["outcome_alignment"] = "indirect"
        clean = self.validate(value)
        self.assertEqual(clean["temporal"], [])
        self.assertEqual(clean["uncertainties"], [])
        self.assertEqual(clean["answer_links"], [])

    def test_answer_unknown_alias_rejected(self):
        value = deepcopy(self.wire); value["answer"] += " [f999]"
        with self.assertRaisesRegex(ValueError, "citations"): self.validate(value)

    def test_answer_must_cite_actual_members(self):
        value = deepcopy(self.wire); value["answer"] = "An uncited assertion."
        value["answer_links"] = []
        result = self.validate(value)
        self.assertEqual(result["answer"], value["answer"])
        self.assertTrue(any("individually linked" in note for note in result["limitations"]))

    def test_numeric_citations_are_not_invented(self):
        value = deepcopy(self.wire); value["answer"] += " [9]"
        with self.assertRaisesRegex(ValueError, "numbered"): self.validate(value)

    def test_risk_is_not_direct_decline_support(self):
        self.aliases["f1"]["quote"] = "Vascular risk factors increase the risk of developing Alzheimer's disease."
        value = deepcopy(self.wire); value["claim"] = "Vascular disease accelerates cognitive decline."
        clean = self.validate(value)
        self.assertEqual(clean["members"][0]["relation"], "insufficient")
        self.assertEqual(clean["members"][0]["outcome_alignment"], "indirect")

    def test_risk_guard_preserves_actual_decline_excerpt(self):
        self.assertFalse(engine.is_risk_only_for_decline("Vascular disease accelerates cognitive decline.",
            "Risk of developing AD increases and stroke worsens cognitive decline in AD patients."))

    def test_inline_aliases_map_without_double_brackets(self):
        value = deepcopy(self.wire); value["answer"] += " [f1] [f2]"
        result = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")
        answer = result["groups"][0]["conclusion"]
        self.assertIn(self.findings[0]["finding_id"], answer)
        self.assertNotIn("[finding_", answer)
        self.assertEqual(result["presentation_version"], "linked-v1")

    def test_active_claim_cannot_become_proposal(self):
        with self.assertRaisesRegex(ValueError, "exact active claim"):
            self.validate(claim="An existing scientific proposition.")

    def test_unknown_member_rejected(self):
        value = deepcopy(self.wire); value["members"][0]["finding_id"] = "invented"
        with self.assertRaises(ValueError): self.validate(value)

    def test_duplicate_member_rejected(self):
        value = deepcopy(self.wire); value["members"][1]["finding_id"] = "f1"
        with self.assertRaises(ValueError): self.validate(value)

    def test_indirect_support_rejected(self):
        value = deepcopy(self.wire); value["members"][0]["outcome_alignment"] = "indirect"
        clean = self.validate(value)
        self.assertEqual(clean["members"][0]["relation"], "insufficient")

    def test_different_context_is_not_a_challenge(self):
        value = deepcopy(self.wire); value["members"][1]["relation"] = "challenges"
        self.assertEqual(self.validate(value)["members"][1]["relation"], "insufficient")

    def test_hypothesis_is_not_empirical_support(self):
        self.aliases["f1"]["evidence_type"] = "proposed_hypothesis"
        self.assertEqual(self.validate()["members"][0]["relation"], "insufficient")

    def test_missing_uncertainty_withholds_proposal_only(self):
        value = deepcopy(self.wire); value["uncertainties"][0]["question"] = ""
        result = self.validate(value)
        self.assertEqual(result["uncertainties"], [])
        self.assertEqual(result["answer"], value["answer"])
        self.assertTrue(any("withheld" in note for note in result["limitations"]))

    def test_same_paper_is_not_two_sources(self):
        self.aliases["f2"].update(doi=self.aliases["f1"]["doi"])
        result = self.validate()
        self.assertEqual(result["uncertainties"], [])
        self.assertTrue(any("one distinct source" in note for note in result["limitations"]))

    def test_unknown_uncertainty_reference_withheld(self):
        value = deepcopy(self.wire); value["uncertainties"][0]["finding_ids"] = ["f1", "missing"]
        self.assertEqual(self.validate(value)["uncertainties"], [])

    def test_direction_without_limit_keeps_uncertainty(self):
        value = deepcopy(self.wire); value["uncertainties"][0]["limitation"] = ""
        result = self.validate(value)
        self.assertEqual(result["uncertainties"][0]["proposed_comparison"], "")
        self.assertTrue(result["uncertainties"][0]["question"])

    def test_no_proposal_is_a_valid_result(self):
        value = deepcopy(self.wire)
        value["uncertainties"][0].update(direction_title="", proposed_comparison="")
        public = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")
        self.assertEqual(public["groups"][0]["research_directions"], [])
        self.assertEqual(len(public["groups"][0]["uncertainties"]), 1)

    def test_uncited_temporal_year_is_withheld(self):
        value = deepcopy(self.wire); value["temporal"][0]["text"] = "The 1999 and 2020 sources differ."
        result = self.validate(value)
        self.assertEqual(result["temporal"], [])
        self.assertEqual(result["answer"], value["answer"])

    def test_unknown_date_is_not_invented(self):
        self.aliases["f2"]["year"] = None
        self.assertEqual(self.validate()["temporal"], [])

    def test_highlight_is_short_and_exact(self):
        value = deepcopy(self.wire); value["members"][0]["highlight_text"] = "invented highlight"
        self.assertEqual(self.validate(value)["members"][0]["highlight_text"], "")

    def test_highlight_keeps_negation(self):
        value = deepcopy(self.wire); value["members"][1]["highlight_text"] = "additional effect"
        self.assertEqual(self.validate(value)["members"][1]["highlight_text"], "")

    def test_entire_long_summary_is_not_a_highlight(self):
        value = deepcopy(self.wire)
        value["members"][0]["summary"] = "word " * 20
        value["members"][0]["highlight_text"] = value["members"][0]["summary"].strip()
        self.assertEqual(self.validate(value)["members"][0]["highlight_text"], "")

    def test_no_evidence_does_not_return_an_unsourced_assertion(self):
        value = deepcopy(self.wire); value["members"] = []; value["uncertainties"] = []; value["temporal"] = []
        result = self.validate(value)
        public = engine.public_comparison(result, self.aliases, 1, "json_schema")
        self.assertEqual(public["groups"], [])
        self.assertTrue(public["limitations"])

    def test_flat_schema_rejects_old_malformed_wrapper(self):
        with self.assertRaises(ValueError):
            self.validate({"groups": [{}, "limitations", ":", []]})

    def generate(self, events, context=None):
        calls = []
        def completion(client, **request):
            calls.append(request)
            event = events[len(calls) - 1]
            if isinstance(event, Exception): raise event
            return event
        with TemporaryDirectory() as directory:
            with patch.object(engine, "completion_with_rate_limits", side_effect=completion):
                result = engine.compare_findings("Question?", self.findings, client=object(), model="openai/gpt-oss-20b", analysis_context=context, diagnostics_dir=directory)
        return result, calls

    def test_healthy_question_uses_one_request(self):
        result, calls = self.generate([response(self.wire)])
        self.assertEqual(len(calls), 1)
        self.assertEqual(result["generation_attempts"], 1)
        self.assertNotIn("groups", calls[0]["response_format"]["json_schema"]["schema"]["properties"])
        self.assertNotIn(self.findings[0]["finding_id"], calls[0]["messages"][1]["content"])

    def test_local_failure_retries_in_json_mode(self):
        bad = deepcopy(self.wire); bad["members"][0]["finding_id"] = "unknown"
        _, calls = self.generate([response(bad), response(self.wire)])
        self.assertEqual([c["response_format"]["type"] for c in calls], ["json_schema", "json_object"])

    def test_provider_rejection_is_not_salvaged(self):
        error = BadRequestError("Test rejection", response=httpx.Response(400, request=httpx.Request("POST", "https://example.invalid")), body={"error": {"code": "json_validate_failed", "message": "Invalid shape", "failed_generation": json.dumps(self.wire)}})
        _, calls = self.generate([error, response(self.wire)])
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1]["response_format"]["type"], "json_object")

    def test_truncated_generation_is_not_accepted(self):
        _, calls = self.generate([response(self.wire, "length"), response(self.wire)])
        self.assertEqual(len(calls), 2)

    def test_two_bad_responses_fail_safely(self):
        with self.assertRaisesRegex(ValueError, "two attempts"):
            self.generate([response({}), response({})])

    def test_followup_keeps_scientific_claim(self):
        context = {"claim": self.wire["claim"], "finding_ids": [f["finding_id"] for f in self.findings], "uncertainty_question": "Previous uncertainty", "proposed_comparison": "Previous proposed comparison"}
        bad = deepcopy(self.wire); bad["claim"] = "A proposed experiment would resolve uncertainty."
        result, calls = self.generate([response(bad), response(self.wire)], context)
        self.assertEqual(result["groups"][0]["claim"], context["claim"])
        payload = json.loads(calls[0]["messages"][1]["content"])
        self.assertEqual(payload["previous_uncertainty"], context["uncertainty_question"])

    def test_analyzer_retains_uncertainty_and_proposal(self):
        context = {"original_question": "Initial question", "claim": self.wire["claim"], "finding_ids": [f["finding_id"] for f in self.findings], "uncertainty_question": "Previous uncertainty", "proposed_comparison": "Previous comparison"}
        public = engine.public_comparison(self.validate(), self.aliases, 1, "json_schema")
        with patch.object(engine, "load_findings", return_value=self.findings), patch.object(engine, "restore_analysis_context", return_value=(context, self.findings)), patch.object(engine, "select_findings", return_value=(self.findings, {})), patch.object(engine, "compare_findings", return_value=public), patch.object(engine, "synthesize_answer", return_value=narrative_fixture()):
            result = engine.analyze_question("What comparison would help?", client=object(), analysis_context=context)
        memory = result["analysis_contexts"][0]
        self.assertEqual(memory["claim"], context["claim"])
        self.assertEqual(memory["uncertainty_question"], self.wire["uncertainties"][0]["question"])
        self.assertEqual(memory["proposed_comparison"], self.wire["uncertainties"][0]["proposed_comparison"])

    def test_memory_unknown_id_rejected(self):
        context = {"original_question": "Initial", "claim": "Claim", "finding_ids": ["missing"], "proposed_comparison": ""}
        with self.assertRaises(engine.InvalidAnalysisContext):
            engine.restore_analysis_context(context, [])

    def test_no_citation_format_requirement_or_extra_generation(self):
        value = deepcopy(self.wire); value["answer_links"] = []
        result, calls = self.generate([response(value)])
        self.assertEqual(len(calls), 1)
        self.assertEqual(result["groups"][0]["conclusion"], value["answer"])

    def test_missing_links_fallback_is_explicit_and_safe(self):
        value = deepcopy(self.wire); del value["answer_links"]
        clean = self.validate(value)
        self.assertEqual(clean["answer_links"], [])
        self.assertTrue(any("individually linked" in note for note in clean["limitations"]))

    def test_indirect_status_does_not_discard_valid_direction(self):
        value = deepcopy(self.wire); value["members"][1]["outcome_alignment"] = "indirect"
        result, calls = self.generate([response(value)])
        self.assertEqual(len(calls), 1)
        self.assertEqual(result["groups"][0]["members"][1]["relation"], "insufficient")
        self.assertTrue(result["groups"][0]["research_directions"])

    def test_direction_absence_explains_same_source_withholding(self):
        self.aliases["f2"]["doi"] = self.aliases["f1"]["doi"]
        result = engine.public_comparison(self.validate(), self.aliases, 1, "json_schema")
        self.assertEqual(result["discovery"]["state"], "withheld")
        self.assertIn("two distinct", result["discovery"]["explanation"])

    def test_no_identified_direction_does_not_mean_withheld(self):
        value = deepcopy(self.wire); value["uncertainties"] = []
        result = engine.public_comparison(self.validate(value), self.aliases, 1, "json_schema")
        self.assertEqual(result["discovery"]["state"], "not_identified")

    def test_exact_answer_spans_carry_storage_ids(self):
        result = engine.public_comparison(self.validate(), self.aliases, 1, "json_schema")
        link = result["groups"][0]["answer_links"][0]
        self.assertIn(link["text"], result["groups"][0]["conclusion"])
        self.assertEqual(link["finding_ids"], [self.findings[0]["finding_id"]])

    def test_inexact_or_unknown_links_are_withheld_not_invented(self):
        value = deepcopy(self.wire)
        value["answer_links"] = [{"text": "Invented claim", "finding_ids": ["f1"]},
                                 {"text": "no additional effect", "finding_ids": ["missing"]}]
        clean = self.validate(value)
        self.assertEqual(clean["answer_links"], [])

    def test_new_analysis_has_no_memory(self):
        self.assertEqual(engine.restore_analysis_context(None, []), (None, []))

    @patch.dict(engine.os.environ, {"GROQ_SYNTHESIS_MODEL": "openai/gpt-oss-120b"})
    def test_three_turn_chain_restores_source_checked_memory(self):
        documents = [{**f, "abstract": f["quote"]} for f in self.findings]
        raw = [{**f, "evidence": {"text": f["quote"], "abstract_sha256": hashlib.sha256(f["quote"].encode()).hexdigest()},
                "context": {field: {"value": "unknown", "passage": ""} for field in engine.CONTEXT_FIELDS},
                "evidence_type": {"value": f["evidence_type"], "passage": ""}} for f in self.findings]
        calls = []
        def completion(client, **request):
            calls.append(request)
            return response(self.wire)
        memory = None
        with TemporaryDirectory() as directory:
            with patch.object(engine, "load_findings", return_value=raw), patch.object(engine, "get_documents_by_ids", return_value=documents), patch.object(engine, "select_findings", return_value=(self.findings, {})), patch.object(engine, "completion_with_rate_limits", side_effect=completion), patch.object(engine, "save_diagnostic"), patch.object(engine, "synthesize_answer", return_value=narrative_fixture()):
                for question in ["What does the evidence show?", "How does it differ across years?", "What comparison would clarify this?"]:
                    result = engine.analyze_question(question, client=object(), analysis_context=memory, model="openai/gpt-oss-20b")
                    memory = result["analysis_contexts"][0]
                    self.assertEqual(memory["claim"], self.wire["claim"])
                    self.assertEqual(len(memory["finding_ids"]), 2)
                    self.assertTrue(result["groups"][0]["research_directions"])
                    self.assertEqual(result["synthesis_model"], "openai/gpt-oss-20b")
                    engine.synthesize_answer.assert_called_with(
                        question, unittest.mock.ANY, client=unittest.mock.ANY,
                        model="openai/gpt-oss-20b", analysis_context=unittest.mock.ANY,
                        investigation=unittest.mock.ANY,
                    )
        self.assertEqual(len(calls), 3)
        self.assertEqual(json.loads(calls[2]["messages"][1]["content"])["previous_uncertainty"], self.wire["uncertainties"][0]["question"])

    def test_api_forwards_uncertainty_without_losing_context(self):
        from services.api import main as api
        context = {"original_question": "Initial", "claim": self.wire["claim"],
                   "finding_ids": [f["finding_id"] for f in self.findings],
                   "uncertainty_question": "Does context explain the difference?", "proposed_comparison": "Match conditions."}
        request = api.QuestionRequest(question="What would clarify this?", analysis_mode="compare", analysis_context=context)
        with patch.object(api, "analyze_question", return_value={"groups": []}) as analyze:
            api.ask_question(request)
        self.assertEqual(analyze.call_args.kwargs["analysis_context"], context)


class SynthesisTests(unittest.TestCase):
    def setUp(self):
        diagnostic = patch.object(engine, "save_diagnostic")
        self.diagnostic = diagnostic.start()
        self.addCleanup(diagnostic.stop)
        env = patch.dict("os.environ", {"CROSSBRANCH_REVIEW_SYNTHESIS": "strict"})
        env.start()
        self.addCleanup(env.stop)
        self.findings, _ = fixtures()
        self.findings[0]["source_abstract"] = (
            "The disorder involves progressive loss of neural function. "
            + self.findings[0]["quote"]
        )
        self.wire = {"paragraphs": [
            {"text": "The disorder involves progressive loss of neural function.",
             "passage_ids": ["p1_s1"]},
            {"text": "Research reports improvement in an early context, with no additional effect in a later context.",
             "passage_ids": ["p1_s2", "p2_s1"]},
        ], "limitations": ["The selected studies use different contexts."],
            "concepts": ["intervention", "measured outcome"]}

    def test_full_abstract_background_and_findings_are_both_supplied(self):
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(self.wire), review_response(self.wire),
        ]) as completion:
            result = engine.synthesize_answer(
                "Explain the disorder and the current state of research", self.findings,
                client=object(), model="test",
            )
        payload = json.loads(completion.call_args_list[0].kwargs["messages"][1]["content"])
        self.assertEqual(payload["sources"][0]["abstract_passages"][0]["text"],
                         "The disorder involves progressive loss of neural function.")
        self.assertIn(self.findings[0]["quote"],
                      [p["text"] for p in payload["sources"][0]["abstract_passages"]])
        self.assertEqual(payload["sources"][0]["findings"][0]["evidence_type"], "primary_research")
        self.assertEqual(result["paragraphs"][0]["paper_ids"], ["paper_a"])
        self.assertEqual(result["paragraphs"][1]["paper_ids"], ["paper_a", "paper_b"])
        self.assertEqual(result["paragraphs"][0]["supporting_passages"][0]["text"],
                         "The disorder involves progressive loss of neural function.")
        self.assertTrue(any("2010–2020" in note for note in result["limitations"]))
        self.assertEqual(result["paragraphs"][0]["text"], self.wire["paragraphs"][0]["text"])
        self.assertNotIn("literature provides the following overview", result["paragraphs"][0]["text"])

    def test_rejected_draft_is_rewritten_with_actual_sentence_review_reasons(self):
        rejected = json.loads(review_response(self.wire, {"sentence_0_0", "sentence_1_0"})
                              .choices[0].message.content)
        rejected["assessments"][0]["reason"] = "The cited passage does not establish the claimed patient outcome."
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(self.wire), response(rejected), response(self.wire), review_response(self.wire),
        ]) as completion:
            result = engine.synthesize_answer("Explain the disorder", self.findings,
                                             client=object(), model="test")
        self.assertEqual([call.kwargs["request_stage"] for call in completion.call_args_list],
                         ["synthesis", "support_review", "synthesis", "support_review"])
        correction = json.loads(completion.call_args_list[2].kwargs["messages"][-1]["content"])
        self.assertEqual(correction["source_review_feedback"][0]["reason"],
                         rejected["assessments"][0]["reason"])
        self.assertEqual(correction["source_review_feedback"][0]["text"],
                         self.wire["paragraphs"][0]["text"])
        self.assertEqual(correction["source_review_feedback"][0]["passage_ids"], ["p1_s1"])
        reviews = [call.kwargs for call in self.diagnostic.call_args_list
                   if call.kwargs.get("stage") == "answer_support_review"]
        self.assertEqual(reviews[0]["accepted_sentence_ids"], [])
        self.assertIn("p1_s1", reviews[0]["cited_passages"])
        self.assertTrue(reviews[1]["accepted_sentence_ids"])
        self.assertTrue(result["paragraphs"])

    def test_repeated_valid_rejection_never_publishes_the_unreviewed_draft(self):
        rejected = review_response(self.wire, {"sentence_0_0", "sentence_1_0"})
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(self.wire), rejected, response(self.wire), rejected,
        ]) as completion:
            with self.assertRaisesRegex(ValueError, "No draft sentences passed"):
                engine.synthesize_answer("Explain the disorder", self.findings,
                                         client=object(), model="test")
        self.assertEqual(completion.call_count, 4)

    def test_missing_concepts_in_corrected_answer_does_not_block_source_review(self):
        corrected = deepcopy(self.wire)
        del corrected["concepts"]
        rejected = review_response(self.wire, {"sentence_0_0", "sentence_1_0"})
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(self.wire), rejected, response(corrected), review_response(corrected),
        ]) as completion:
            result = engine.synthesize_answer("Explain the disorder", self.findings,
                                             client=object(), model="test")
        self.assertEqual(result["concepts"], [])
        self.assertEqual(result["paragraphs"][0]["text"], corrected["paragraphs"][0]["text"])
        self.assertEqual([call.kwargs["request_stage"] for call in completion.call_args_list],
                         ["synthesis", "support_review", "synthesis", "support_review"])

    def test_missing_citations_and_extra_fields_still_fail_with_specific_schema_errors(self):
        bad = deepcopy(self.wire)
        del bad["paragraphs"][0]["passage_ids"]
        with patch.object(engine, "completion_with_rate_limits", return_value=response(bad)) as completion:
            with self.assertRaisesRegex(ValueError, "missing: passage_ids"):
                engine.synthesize_answer("Explain the disorder", self.findings,
                                         client=object(), model="test")
        self.assertTrue(all(call.kwargs["request_stage"] == "synthesis"
                            for call in completion.call_args_list))
        with self.assertRaisesRegex(ValueError, "unexpected: invented"):
            engine.check_schema({"expected": "x", "invented": "y"},
                                engine.object_schema({"expected": engine.STRING}))

    def test_old_current_treatment_statement_is_not_published_as_current_fact(self):
        wire = deepcopy(self.wire)
        wire["paragraphs"][0]["text"] = "Currently there are five approved drugs. The disorder involves progressive loss of neural function."
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(wire), review_response(wire),
        ]):
            result = engine.synthesize_answer(
                "Explain the current research", self.findings, client=object(), model="test",
            )
        self.assertNotIn("five approved drugs", result["paragraphs"][0]["text"])
        self.assertIn("loss of neural function", result["paragraphs"][0]["text"])

    def test_unknown_passage_is_corrected_not_assigned_a_citation(self):
        bad = deepcopy(self.wire)
        bad["paragraphs"][0]["passage_ids"] = ["invented"]
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(bad), response(self.wire), review_response(self.wire),
        ]) as completion, patch.object(engine, "save_diagnostic"):
            result = engine.synthesize_answer(
                "Explain the disorder", self.findings, client=object(), model="test",
            )
        self.assertEqual(completion.call_count, 3)
        self.assertEqual(result["paragraphs"][0]["paper_ids"], ["paper_a"])

    def test_factual_review_replaces_unsupported_draft_details(self):
        draft = deepcopy(self.wire)
        draft["paragraphs"][0]["text"] += " A newly approved treatment cures the disorder."
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(draft), review_response(draft, {"sentence_0_1"}),
        ]) as completion:
            result = engine.synthesize_answer(
                "Explain the disorder", self.findings, client=object(), model="test",
            )
        self.assertNotIn("approved treatment", result["paragraphs"][0]["text"])
        review = completion.call_args.kwargs["messages"]
        self.assertIn("EVERY factual subclaim", review[0]["content"])
        self.assertIn("approved treatment", json.loads(review[1]["content"])["sentences"]["sentence_0_1"]["text"])

    def test_validation_instructions_are_not_accepted_as_an_answer(self):
        bad = deepcopy(self.wire)
        bad["paragraphs"][0]["text"] = "The selected evidence needs a narrower interpretation than the initial assessment suggested."
        with patch.object(engine, "completion_with_rate_limits", return_value=response(bad)), patch.object(engine, "save_diagnostic"):
            with self.assertRaisesRegex(ValueError, "Could not synthesize"):
                engine.synthesize_answer("Explain the disorder", self.findings,
                                         client=object(), model="test")

    def test_missing_definition_is_repaired_only_with_exact_source_text(self):
        draft = deepcopy(self.wire)
        draft["paragraphs"][0]["text"] = "An unsupported textbook definition."
        review = json.loads(review_response(draft, {"sentence_0_0"}).choices[0].message.content)
        review["assessments"][0].update(
            replacement_passage_id="p1_s1",
            replacement_text="The disorder involves progressive loss of neural function.",
        )
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(draft), response(review),
        ]):
            result = engine.synthesize_answer(
                "Explain the disorder", self.findings, client=object(), model="test",
            )
        self.assertEqual(result["paragraphs"][0]["text"],
                         "The disorder involves progressive loss of neural function.")

    def test_review_cannot_introduce_an_invented_replacement(self):
        review = json.loads(review_response(self.wire, {"sentence_0_0"}).choices[0].message.content)
        review["assessments"][0].update(
            replacement_passage_id="p1_s1", replacement_text="An invented clinical result.",
        )
        passages = {
            "p1_s1": {"paper_id": "paper_a", "text": "The disorder involves progressive loss of neural function."},
            "p1_s2": {"paper_id": "paper_a", "text": self.findings[0]["quote"]},
            "p2_s1": {"paper_id": "paper_b", "text": self.findings[1]["quote"]},
        }
        with patch.object(engine, "completion_with_rate_limits", return_value=response(review)):
            with self.assertRaisesRegex(ValueError, "source-support review failed"):
                engine.review_synthesis(self.wire, passages, client=object(), model="test", options={})

    def test_optional_analysis_failure_cannot_replace_primary_answer(self):
        narrative = narrative_fixture()
        narrative["paragraphs"][0]["text"] = "The intervention has context-dependent effects."
        narrative["concepts"] = ["intervention"]
        with patch.object(engine, "load_findings", return_value=self.findings), \
             patch.object(engine, "select_findings", return_value=(self.findings, {})), \
             patch.object(engine, "synthesize_answer", return_value=narrative), \
             patch.object(engine, "compare_findings", side_effect=ValueError("Bad graph")), \
             patch.object(engine, "save_diagnostic"):
            result = engine.analyze_question("Explain the disorder", client=object(), model="test")
        self.assertEqual(result["narrative"], narrative)
        self.assertEqual([node["label"] for node in result["relationship_graph"]["nodes"]],
                         ["intervention"])
        self.assertEqual(result["relationship_graph"]["edges"], [])
        self.assertEqual(result["limitations"], ["Synthetic evidence."])
        self.assertEqual(result["relationship_graph"]["extraction_status"], "failed")
        self.assertEqual(result["discovery"]["state"], "failed")


if __name__ == "__main__":
    unittest.main()
