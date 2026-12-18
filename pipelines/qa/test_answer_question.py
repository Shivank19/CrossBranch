import copy
import json
from types import SimpleNamespace
import unittest
import httpx
from groq import BadRequestError

from pipelines.qa.answer_question import AnswerGenerationError, InvalidPreviousPapersError, CONTEXT_FIELDS, answer_question, combine_follow_up_sources, evidence_schema, prepare_evidence, resolve_evidence, source_passage, validate_response


DOCUMENT = {"paper_id": "paper-1", "title": "Synthetic test study", "year": "2020", "doi": "",
            "abstract": "Treatment reduced inflammation in mice.", "combined_score": 0.03}


def fixture():
    return {"answer_sentences": [{"text": "Treatment reduced inflammation in mice.", "claim_ids": ["c1"]}],
            "claims": [{"id": "c1", "statement": "Treatment reduced inflammation.",
                        "paper_id": "paper-1", "passage": "Treatment reduced inflammation in mice.",
                        "context": {field: {"value": "unknown", "passage": ""} for field in CONTEXT_FIELDS}}],
            "limitations": ["Patient benefit was not reported."], "research_directions": []}


def wire_fixture(data=None):
    """Provider output selects IDs; the public API still returns source passages."""
    data = copy.deepcopy(data if data is not None else fixture())
    for claim in data["claims"]:
        passage = claim.pop("passage")
        claim["passage_id"] = "p1_s1" if passage == DOCUMENT["abstract"] else "invented_id"
        for context in claim["context"].values():
            passage = context.pop("passage")
            context["passage_id"] = "" if passage == "" else "p1_s1"
    return data


class AnswerTests(unittest.TestCase):
    def test_follow_up_keeps_previous_source_with_no_new_results(self):
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(wire_fixture())))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = answer_question("What model was used?", previous_paper_ids=["paper-1", "paper-1"],
                                 client=client, retriever=lambda question, top_k: [],
                                 document_lookup=lambda ids: [copy.deepcopy(DOCUMENT)])
        self.assertEqual(result["retrieved_documents"][0]["paper_id"], "paper-1")
        self.assertEqual(result["retrieved_documents"][0]["source_origin"], "previous_analysis")
        self.assertEqual(len(calls), 1)
        self.assertEqual(result["citations"][0]["paper_id"], "paper-1")

    def test_follow_up_source_budget_and_duplicate_removal(self):
        previous = [{**DOCUMENT, "paper_id": f"prior-{i}"} for i in range(4)]
        fresh = [previous[0], {**DOCUMENT, "paper_id": "new-a"},
                 {**DOCUMENT, "paper_id": "new-a"}, {**DOCUMENT, "paper_id": "new-b"},
                 {**DOCUMENT, "paper_id": "new-c"}]
        result = combine_follow_up_sources([doc["paper_id"] for doc in previous], fresh, lambda ids: previous)
        self.assertEqual([doc["paper_id"] for doc in result], ["prior-0", "prior-1", "prior-2", "new-a", "new-b"])

    def test_unknown_previous_source_is_rejected(self):
        def lookup(ids):
            raise ValueError("Paper not found in local index")
        with self.assertRaises(InvalidPreviousPapersError):
            combine_follow_up_sources(["missing"], [DOCUMENT], lookup)

    def test_selected_evidence_preserves_pdf_source_text(self):
        text = "The A\u03b2 pathway uses in\ufb02ammatory signals.\nMeasured uptake declined."
        document = {**DOCUMENT, "abstract": text}
        sources, passages = prepare_evidence([document])
        self.assertEqual(sources[0]["abstract_passages"][0]["text"], text.split("\n")[0])
        selected = wire_fixture()
        selected["claims"][0]["context"]["outcome"] = {"value": "uptake declined", "passage_id": "p1_s2"}
        result = validate_response(resolve_evidence(selected, passages), [document])
        self.assertIn(result["claims"][0]["passage"], text)
        self.assertEqual(result["claims"][0]["context"]["outcome"]["passage"], "Measured uptake declined.")
        self.assertNotIn("passage_id", result["claims"][0])
        schema = evidence_schema(passages)
        self.assertEqual(schema["properties"]["claims"]["items"]["properties"]["passage_id"]["enum"], ["p1_s1", "p1_s2"])

    def test_rejects_passage_from_another_paper(self):
        _, passages = prepare_evidence([DOCUMENT, {**DOCUMENT, "paper_id": "paper-2"}])
        selected = wire_fixture()
        selected["claims"][0]["passage_id"] = "p2_s1"
        with self.assertRaisesRegex(ValueError, "cited paper"):
            resolve_evidence(selected, passages)

    def test_rejects_context_from_another_paper(self):
        _, passages = prepare_evidence([DOCUMENT, {**DOCUMENT, "paper_id": "paper-2"}])
        selected = wire_fixture()
        selected["claims"][0]["context"]["model"] = {"value": "mice", "passage_id": "p2_s1"}
        with self.assertRaisesRegex(ValueError, "cited paper"):
            resolve_evidence(selected, passages)

    def test_provider_json_failure_with_empty_generation_is_retried(self):
        calls = []
        def create(**kwargs):
            calls.append(copy.deepcopy(kwargs))
            if len(calls) == 1:
                raise BadRequestError("Failed to validate JSON", response=httpx.Response(400, request=httpx.Request("POST", "https://example.invalid")),
                                      body={"error": {"code": "json_validate_failed", "failed_generation": ""}})
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(wire_fixture())))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = answer_question("What changed?", model="openai/gpt-oss-20b", client=client,
                                 retriever=lambda question, top_k: [copy.deepcopy(DOCUMENT)])
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["reasoning_effort"], "low")
        self.assertEqual(calls[0]["max_completion_tokens"], 4000)
        self.assertTrue(calls[1]["response_format"]["json_schema"]["strict"])
        self.assertIn("[1]", result["answer"])

    def test_provider_json_failure_is_bounded(self):
        calls = []
        def create(**kwargs):
            calls.append(1)
            raise BadRequestError("Rejected", response=httpx.Response(400, request=httpx.Request("POST", "https://example.invalid")),
                                  body={"code": "json_validate_failed", "failed_generation": ""})
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        with self.assertRaisesRegex(AnswerGenerationError, "after one retry"):
            answer_question("Question", client=client, retriever=lambda question, top_k: [DOCUMENT])
        self.assertEqual(len(calls), 2)

    def test_unrelated_provider_error_is_not_retried(self):
        calls = []
        def create(**kwargs):
            calls.append(1)
            raise BadRequestError("Unsupported model", response=httpx.Response(400, request=httpx.Request("POST", "https://example.invalid")),
                                  body={"code": "model_not_found"})
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        with self.assertRaises(BadRequestError):
            answer_question("Question", client=client, retriever=lambda question, top_k: [DOCUMENT])
        self.assertEqual(len(calls), 1)

    def test_pdf_formatting_returns_original_source_text(self):
        abstract = "Treatment\u00a0reduced\n in\ufb02ammation in mice."
        passage = "Treatment reduced inflammation in mice."
        self.assertEqual(source_passage(passage, abstract, "test"), abstract)
        data = fixture()
        data["claims"][0]["context"]["model"] = {"value": "mice", "passage": passage}
        document = {**DOCUMENT, "abstract": abstract}
        result = validate_response(data, [document])
        self.assertEqual(result["claims"][0]["passage"], abstract)
        self.assertEqual(result["claims"][0]["context"]["model"]["passage"], abstract)

    def test_format_normalization_does_not_accept_rewording(self):
        for quote in ["Treatment increased inflammation in mice.",
                      "Treatment reduced inflammation...mice.", "Patients improved."]:
            with self.assertRaises(ValueError):
                source_passage(quote, DOCUMENT["abstract"], "test")

    def test_format_normalization_keeps_symbols_and_case(self):
        for quote in ["beta decreased", "β increased", "β Decreased"]:
            with self.assertRaises(ValueError):
                source_passage(quote, "β decreased", "test")

    def test_typographic_hyphen_keeps_original_quote(self):
        self.assertEqual(source_passage("pro\u2011inflammatory", "pro-inflammatory", "test"), "pro-inflammatory")
        with self.assertRaises(ValueError):
            source_passage("pro inflammatory", "pro-inflammatory", "test")

    def test_does_not_match_part_of_a_ligature(self):
        with self.assertRaises(ValueError):
            source_passage("i", "\ufb01", "test")

    def test_retries_invalid_quote_once(self):
        bad = fixture()
        bad["claims"][0]["passage"] = "Patients improved."
        responses = [bad, fixture()]
        calls = []
        def create(**kwargs):
            calls.append(copy.deepcopy(kwargs))
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(wire_fixture(responses.pop(0)))))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = answer_question("What changed?", client=client,
                                 retriever=lambda question, top_k: [copy.deepcopy(DOCUMENT)])
        self.assertEqual(len(calls), 2)
        self.assertIn("Claim c1", calls[1]["messages"][-1]["content"])
        self.assertEqual(result["claims"][0]["passage"], DOCUMENT["abstract"])

    def test_retry_is_bounded_and_does_not_return_invalid_answer(self):
        bad = fixture()
        bad["claims"][0]["passage"] = "Patients improved."
        calls = []
        def create(**kwargs):
            calls.append(1)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(wire_fixture(bad))))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        with self.assertRaisesRegex(ValueError, "after one correction attempt"):
            answer_question("What changed?", client=client,
                            retriever=lambda question, top_k: [copy.deepcopy(DOCUMENT)])
        self.assertEqual(len(calls), 2)

    def test_valid_response_and_numbered_citations(self):
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(wire_fixture())))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = answer_question("What changed?", client=client,
                                 retriever=lambda question, top_k: [copy.deepcopy(DOCUMENT)])
        self.assertEqual(result["answer"], "Treatment reduced inflammation in mice. [1]")
        self.assertEqual(result["citations"][0]["paper_id"], "paper-1")
        self.assertTrue(calls[0]["response_format"]["json_schema"]["strict"])

    def test_rejects_unknown_paper(self):
        data = fixture()
        data["claims"][0]["paper_id"] = "invented"
        with self.assertRaises(ValueError):
            validate_response(data, [DOCUMENT])

    def test_rejects_fabricated_passage(self):
        data = fixture()
        data["claims"][0]["passage"] = "Patients improved."
        with self.assertRaises(ValueError):
            validate_response(data, [DOCUMENT])

    def test_rejects_context_without_evidence(self):
        data = fixture()
        data["claims"][0]["context"]["population"] = {"value": "patients", "passage": ""}
        with self.assertRaises(ValueError):
            validate_response(data, [DOCUMENT])

    def test_rejects_unknown_claim_in_answer(self):
        data = fixture()
        data["answer_sentences"][0]["claim_ids"] = ["missing"]
        with self.assertRaises(ValueError):
            validate_response(data, [DOCUMENT])

    def test_rejects_duplicate_claim_ids(self):
        data = fixture()
        data["claims"].append(copy.deepcopy(data["claims"][0]))
        with self.assertRaises(ValueError):
            validate_response(data, [DOCUMENT])

    def test_rejects_extra_response_fields(self):
        data = fixture()
        data["unsupported"] = True
        with self.assertRaises(ValueError):
            validate_response(data, [DOCUMENT])

    def test_insufficient_evidence(self):
        validate_response({"answer_sentences": [], "claims": [],
                           "limitations": ["No relevant evidence."], "research_directions": []}, [DOCUMENT])

    def direction_fixture(self):
        return {"id": "direction-1", "title": "Compare contexts",
                "rationale": "Different experimental contexts motivate comparison.",
                "proposed_comparison": "Compare the treatments under matched conditions.",
                "claim_ids": ["c1"],
                "limitation": "Candidate inference; wider literature must be checked."}

    def test_research_direction_requires_two_source_papers(self):
        data = fixture()
        data["research_directions"] = [self.direction_fixture()]
        with self.assertRaisesRegex(ValueError, "two source papers"):
            validate_response(data, [DOCUMENT])

    def test_direction_rejects_unknown_and_duplicate_claims(self):
        for ids in (["missing"], ["c1", "c1"]):
            data = fixture()
            direction = self.direction_fixture()
            direction["claim_ids"] = ids
            data["research_directions"] = [direction]
            with self.assertRaisesRegex(ValueError, "duplicate or unknown"):
                validate_response(data, [DOCUMENT])

    def test_direction_is_bounded_and_requires_a_limitation(self):
        data = fixture()
        data["research_directions"] = [self.direction_fixture(), self.direction_fixture()]
        with self.assertRaisesRegex(ValueError, "at most one"):
            validate_response(data, [DOCUMENT])
        data["research_directions"] = [self.direction_fixture()]
        data["research_directions"][0]["limitation"] = ""
        with self.assertRaisesRegex(ValueError, "nonempty"):
            validate_response(data, [DOCUMENT])

    def test_two_source_direction_is_separate_from_evidence_answer(self):
        data = fixture()
        second = copy.deepcopy(DOCUMENT)
        second["paper_id"] = "paper-2"
        claim = copy.deepcopy(data["claims"][0])
        claim.update(id="c2", paper_id="paper-2")
        data["claims"].append(claim)
        direction = self.direction_fixture()
        direction["claim_ids"] = ["c1", "c2"]
        data["research_directions"] = [direction]
        generated = wire_fixture(data)
        generated["claims"][1]["passage_id"] = "p2_s1"
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(generated)))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = answer_question("What follows?", client=client,
                                 retriever=lambda question, top_k: [copy.deepcopy(DOCUMENT), second])
        self.assertEqual(result["research_directions"], [direction])
        self.assertNotIn(direction["proposed_comparison"], result["answer"])
        self.assertEqual(result["answer"], "Treatment reduced inflammation in mice. [1]")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["max_completion_tokens"], 4000)

    def test_empty_retrieval_does_not_call_model(self):
        result = answer_question("Question", client=object(), retriever=lambda question, top_k: [])
        self.assertIsNone(result["model"])
        self.assertEqual(result["claims"], [])


if __name__ == "__main__":
    unittest.main()
