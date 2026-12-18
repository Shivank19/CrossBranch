"""Offline extraction tests. No corpus, embedding downloads, or provider calls."""
import csv
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import httpx
from groq import BadRequestError, RateLimitError

from pipelines.claims import extract_findings as extraction
from pipelines.qa.answer_question import CONTEXT_FIELDS


PAPER = {"paper_id": "paper-1", "title": "Synthetic experiment", "year": "2020",
         "doi": "", "abstract": "We tested treatment in mice. Treatment reduced inflammation."}


def response_payload(kind="primary_research", passage="p1_s1"):
    return {"claims": [{"id": "c1", "paper_id": "paper-1", "statement": "Treatment reduced inflammation.",
                        "passage_id": "p1_s2", "evidence_type": kind,
                        "evidence_type_passage_id": passage,
                        "context": {field: {"value": "unknown", "passage_id": ""} for field in CONTEXT_FIELDS}}],
            "limitations": ["Only abstract evidence was supplied."]}


def provider(payload, calls):
    def create(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(payload)))])
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))


def limited(message="Tokens per minute exceeded", headers=None):
    request = httpx.Request("POST", "https://synthetic.invalid/chat/completions")
    return RateLimitError(message, response=httpx.Response(429, request=request, headers=headers or {}),
                          body={"error": {"message": message, "code": "rate_limit_exceeded"}})


def queued_provider(replies, calls):
    def create(**kwargs):
        calls.append(kwargs)
        result = replies.pop(0)
        if isinstance(result, Exception):
            raise result
        return result
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))


class RateLimitTests(unittest.TestCase):
    def test_model_size_is_not_blocked_before_provider_dispatch(self):
        for model in ("openai/gpt-oss-120b", "GPT-OSS-120B", "gpt-oss:120b"):
            with self.subTest(model=model):
                calls = []
                success = object()
                client = queued_provider([success], calls)
                self.assertIs(extraction.completion_with_rate_limits(client, model=model), success)
                self.assertEqual(calls[0]["model"], model)

    def test_retry_after_is_respected_and_request_is_unchanged(self):
        calls, success = [], object()
        client = queued_provider([limited(headers={"retry-after": "6.6375"}), success], calls)
        with patch.object(extraction.time, "sleep") as sleep:
            result = extraction.completion_with_rate_limits(client, model="model", messages=[{"content": "source"}])
        self.assertIs(result, success)
        self.assertEqual(calls[0], calls[1])
        sleep.assert_called_once_with(7.1375)

    def test_error_message_delay_works_without_headers(self):
        calls = []
        client = queued_provider([limited("Please try again in 6.6375s."), object()], calls)
        with patch.object(extraction.time, "sleep") as sleep:
            extraction.completion_with_rate_limits(client)
        sleep.assert_called_once_with(7.1375)

    def test_reset_header_and_long_wait_use_short_chunks(self):
        client = queued_provider([limited(headers={"x-ratelimit-reset-tokens": "1m2s"}), object()], [])
        with patch.object(extraction.time, "sleep") as sleep:
            extraction.completion_with_rate_limits(client)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [30, 30, 2.5])

    def test_fallback_backoff_is_bounded(self):
        client = queued_provider([limited(), limited(), object()], [])
        with patch.object(extraction.time, "sleep") as sleep:
            extraction.completion_with_rate_limits(client)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [2.5, 4.5])

    def test_retry_count_is_bounded(self):
        calls = []
        client = queued_provider([limited(), limited(), limited()], calls)
        with patch.object(extraction.time, "sleep") as sleep, self.assertRaises(RateLimitError):
            extraction.completion_with_rate_limits(client, retries=2)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleep.call_count, 2)

    def test_wait_budget_never_shortens_provider_delay(self):
        calls = []
        client = queued_provider([limited(headers={"retry-after": "300"})], calls)
        with patch.object(extraction.time, "sleep") as sleep, self.assertRaises(RateLimitError):
            extraction.completion_with_rate_limits(client, max_wait=120)
        sleep.assert_not_called()
        self.assertEqual(len(calls), 1)

    def test_daily_or_impossible_request_is_not_retried(self):
        for message in ("Rate limit on tokens per day (TPD)", "Daily quota reached",
                        "TPM: Limit 8000, Used 0, Requested 9000"):
            client = queued_provider([limited(message)], [])
            with self.subTest(message=message), patch.object(extraction.time, "sleep") as sleep:
                with self.assertRaises(RateLimitError):
                    extraction.completion_with_rate_limits(client)
                sleep.assert_not_called()

    def test_429_does_not_consume_schema_correction_attempt(self):
        success = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(response_payload())))])
        calls = []
        client = queued_provider([limited(), success], calls)
        with patch.object(extraction.time, "sleep"):
            result = extraction.extract_paper(None, PAPER, client, "test-model", attempts=1)
        self.assertEqual(len(result["findings"]), 1)
        self.assertEqual(len(calls), 2)

    def test_invalid_wait_configuration_is_rejected(self):
        for retries, wait in [(-1, 120), (8, -1), (8, float("nan")), (8, float("inf"))]:
            with self.subTest(retries=retries, wait=wait), self.assertRaises(ValueError):
                extraction.completion_with_rate_limits(None, retries=retries, max_wait=wait)


class ExtractionTests(unittest.TestCase):
    def test_missing_context_aliases_with_empty_evidence_are_canonicalized(self):
        for value in ("none", "unspecified", "not reported", "N/A", ""):
            payload = response_payload()
            payload["claims"][0]["context"]["intervention"]["value"] = value
            with self.subTest(value=value):
                result = extraction.extract_paper(None, PAPER, provider(payload, []), "test-model")
                self.assertEqual(result["findings"][0]["context"]["intervention"], {"value": "unknown", "passage": ""})

    def test_specific_context_without_evidence_is_still_rejected(self):
        payload = response_payload()
        payload["claims"][0]["context"]["intervention"]["value"] = "Drug X"
        with self.assertRaises(extraction.ExtractionGenerationError):
            extraction.extract_paper(None, PAPER, provider(payload, []), "test-model")

    def test_provider_schema_error_uses_one_correction(self):
        calls = []
        request = httpx.Request("POST", "https://synthetic.invalid/chat/completions")
        error = BadRequestError("Schema mismatch", response=httpx.Response(400, request=request), body={
            "error": {"code": "json_validate_failed", "message": "Missing paper_id",
                      "failed_generation": '{"claims":[{"id":"c1"}]}'}})
        def create(**kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                raise error
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(response_payload())))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = extraction.extract_paper(None, PAPER, client, "openai/gpt-oss-20b", attempts=2)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(result["findings"]), 1)
        self.assertEqual(calls[0]["reasoning_effort"], "low")
        self.assertIn('paper_id exactly "paper-1"', calls[1]["messages"][-1]["content"])
        self.assertIn("do not use 'unspecified' or 'none'", calls[1]["messages"][-1]["content"])
        properties = calls[0]["response_format"]["json_schema"]["schema"]["properties"]["claims"]["items"]["properties"]
        self.assertEqual(properties["paper_id"]["enum"], ["paper-1"])

    def test_unrelated_bad_request_is_not_retried(self):
        calls = []
        request = httpx.Request("POST", "https://synthetic.invalid/chat/completions")
        def create(**kwargs):
            calls.append(kwargs)
            raise BadRequestError("Invalid model", response=httpx.Response(400, request=request),
                                  body={"error": {"code": "model_not_found"}})
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        with self.assertRaises(BadRequestError):
            extraction.extract_paper(None, PAPER, client, "bad-model", attempts=2)
        self.assertEqual(len(calls), 1)

    def test_empty_invalid_response_can_be_corrected_once(self):
        calls = []
        replies = [{"claims": [], "limitations": []}, response_payload()]
        def create(**kwargs):
            calls.append(kwargs)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(replies.pop(0))))])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        result = extraction.extract_paper(None, PAPER, client, "test-model", attempts=2)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(result["findings"]), 1)
        self.assertIn("Never return both arrays empty", calls[1]["messages"][-1]["content"])

    def test_invalid_empty_response_stops_at_request_budget(self):
        calls = []
        with self.assertRaisesRegex(extraction.ExtractionGenerationError, "zero findings with no explanation"):
            extraction.extract_paper(None, PAPER, provider({"claims": [], "limitations": []}, calls),
                                     "test-model", attempts=2)
        self.assertEqual(len(calls), 2)

    def test_explained_zero_findings_do_not_trigger_retry(self):
        calls = []
        result = extraction.extract_paper(None, PAPER,
                  provider({"claims": [], "limitations": ["Abstract only states review scope."]}, calls),
                  "test-model", attempts=2)
        self.assertEqual(result["findings"], [])
        self.assertEqual(len(calls), 1)

    def test_provider_failure_is_not_retried(self):
        calls = []
        def create(**kwargs):
            calls.append(kwargs)
            raise RuntimeError("simulated provider failure")
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        with self.assertRaises(RuntimeError):
            extraction.extract_paper(None, PAPER, client, "test-model", attempts=2)
        self.assertEqual(len(calls), 1)

    def test_corpus_accepts_review_synthesis_with_unreported_context(self):
        paper = {**PAPER, "abstract": "This review summarizes prior studies. Synaptic density correlates with cognitive decline."}
        payload = response_payload("review_synthesis")
        payload["claims"][0]["statement"] = "The review reports a correlation between synaptic density and cognitive decline."
        result = extraction.extract_paper(None, paper, provider(payload, []), "test-model")
        self.assertEqual(result["findings"][0]["evidence_type"]["value"], "review_synthesis")
        self.assertEqual(result["findings"][0]["evidence"]["text"], "Synaptic density correlates with cognitive decline.")

    def test_corpus_preserves_attributed_hypothesis(self):
        paper = {**PAPER, "abstract": "We propose a two-process hypothesis. Both processes may be needed for disease progression."}
        payload = response_payload("proposed_hypothesis")
        payload["claims"][0]["statement"] = "The authors propose that both processes may be needed for disease progression."
        result = extraction.extract_paper(None, paper, provider(payload, []), "test-model")
        self.assertEqual(result["findings"][0]["evidence_type"]["value"], "proposed_hypothesis")
        self.assertIn("authors propose", result["findings"][0]["statement"])

    def test_corpus_request_has_no_target_and_preserves_source_quotes(self):
        calls = []
        result = extraction.extract_paper(None, PAPER, provider(response_payload(), calls), "test-model")
        request = json.loads(calls[0]["messages"][1]["content"])
        self.assertNotIn("target_claim", request)
        self.assertEqual(request["mode"], "corpus")
        finding = result["findings"][0]
        self.assertEqual(finding["evidence"]["text"], "Treatment reduced inflammation.")
        self.assertEqual(finding["evidence_type"]["passage"], "We tested treatment in mice.")
        self.assertEqual(finding["context"]["population"], {"value": "unknown", "passage": ""})
        self.assertNotIn("target_claim", finding)
        self.assertEqual(finding["review_status"], "pending")
        self.assertEqual(len(calls), 1)

    def test_collection_request_still_filters_by_claim(self):
        calls = []
        result = extraction.extract_paper("Treatment helps", PAPER, provider(response_payload(), calls), "test-model")
        self.assertEqual(json.loads(calls[0]["messages"][1]["content"])["target_claim"], "Treatment helps")
        self.assertEqual(result["findings"][0]["target_claim"], "Treatment helps")

    def test_each_evidence_type_and_unknown_are_preserved(self):
        for kind in extraction.EVIDENCE_TYPES:
            payload = response_payload(kind, "" if kind == "unknown" else "p1_s1")
            result = extraction.extract_paper(None, PAPER, provider(payload, []), "test-model")
            self.assertEqual(result["findings"][0]["evidence_type"]["value"], kind)

    def test_invalid_type_or_type_quote_is_rejected(self):
        for kind, passage in [("invented", "p1_s1"), ("primary_research", ""),
                              ("primary_research", "invented"), ("unknown", "p1_s1")]:
            with self.subTest(kind=kind, passage=passage), self.assertRaises(ValueError):
                extraction.extract_paper(None, PAPER, provider(response_payload(kind, passage), []), "test-model")

    def test_invalid_source_reference_is_rejected(self):
        for field, value in [("paper_id", "other-paper"), ("passage_id", "invented")]:
            payload = response_payload()
            payload["claims"][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                extraction.extract_paper(None, PAPER, provider(payload, []), "test-model")

    def test_empty_findings_need_explanation(self):
        for limitations in [[], ["No findings reported."]]:
            client = provider({"claims": [], "limitations": limitations}, [])
            if limitations:
                self.assertEqual(extraction.extract_paper(None, PAPER, client, "test-model")["findings"], [])
            else:
                with self.assertRaises(ValueError):
                    extraction.extract_paper(None, PAPER, client, "test-model")

    def test_cache_changes_with_content_model_and_prompt_but_not_scores(self):
        key = extraction.cache_key(None, PAPER, "model")
        self.assertEqual(key, extraction.cache_key(None, {**PAPER, "combined_score": 0.2}, "model"))
        self.assertNotEqual(key, extraction.cache_key(None, {**PAPER, "abstract": "New evidence."}, "model"))
        self.assertNotEqual(key, extraction.cache_key(None, PAPER, "another-model"))
        with patch.object(extraction, "PROMPT_VERSION", "new-prompt"):
            self.assertNotEqual(key, extraction.cache_key(None, PAPER, "model"))


class CorpusRunTests(unittest.TestCase):
    def setUp(self):
        self.real_extract = extraction.extract_paper
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.index = self.root / "documents.json"
        self.output = self.root / "results"
        self.papers = [PAPER, {**PAPER, "paper_id": "paper-2", "title": "Second experiment"}]
        self.index.write_text(json.dumps(self.papers), encoding="utf-8")
        self.args = ["--corpus", "--index", str(self.index), "--output", str(self.output), "--model", "test-model"]

    def result(self, claim, paper, client, model, **options):
        payload = response_payload()
        payload["claims"][0]["paper_id"] = paper["paper_id"]
        return self.real_extract(claim, paper, provider(payload, []), model)

    def test_continue_on_validation_failure_and_resume_failed_paper(self):
        def fail_first(claim, paper, client, model, **options):
            if paper["paper_id"] == "paper-1":
                raise extraction.ExtractionGenerationError("Synthetic invalid model output")
            return self.result(claim, paper, client, model)
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=fail_first) as extract:
            extraction.main([*self.args, "--limit", "2", "--continue-on-error"])
        self.assertEqual(extract.call_count, 2)
        summary = json.loads((self.output / "extraction_summary.json").read_text())
        self.assertEqual(summary["papers"][0]["status"], "failed")
        self.assertEqual(summary["papers"][1]["status"], "extracted_pending_review")
        self.assertEqual(len(list((self.output / "findings_cache").glob("*.json"))), 1)
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=self.result) as extract:
            extraction.main([*self.args, "--continue-on-error"])
        self.assertEqual(extract.call_count, 1)
        self.assertEqual(extract.call_args.args[1]["paper_id"], "paper-1")
        self.assertEqual(len(list((self.output / "findings_cache").glob("*.json"))), 2)
        summary = json.loads((self.output / "extraction_summary.json").read_text())
        self.assertTrue(all(paper["status"] == "extracted_pending_review" for paper in summary["papers"]))

    def test_continue_flag_does_not_skip_exhausted_rate_limit(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=limited("Daily token quota")) as extract:
            with self.assertRaises(RateLimitError):
                extraction.main([*self.args, "--limit", "2", "--continue-on-error"])
        self.assertEqual(extract.call_count, 1)

    def test_previous_failed_status_is_preserved_if_run_stops_early(self):
        summary = {"source_sha256": extraction.hashlib.sha256(self.index.read_bytes()).hexdigest(),
                   "model": "test-model", "prompt_version": extraction.PROMPT_VERSION,
                   "papers": [{"paper_id": "paper-2", "status": "failed", "error_type": "ExtractionGenerationError"}]}
        self.output.mkdir()
        (self.output / "extraction_summary.json").write_text(json.dumps(summary))
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=self.result):
            extraction.main(self.args)
        saved = json.loads((self.output / "extraction_summary.json").read_text())
        self.assertEqual(saved["papers"][1]["status"], "failed")

    def test_cli_recovers_from_429_and_caches_success(self):
        success = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(response_payload())))])
        calls = []
        client = queued_provider([limited(headers={"retry-after": "1"}), success], calls)
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq", return_value=client), \
                patch.object(extraction.time, "sleep") as sleep:
            extraction.main([*self.args, "--rate-limit-retries", "1", "--max-rate-limit-wait", "10"])
        self.assertEqual(len(calls), 2)
        sleep.assert_called_once_with(1.5)
        self.assertEqual(len(list((self.output / "findings_cache").glob("*.json"))), 1)
        self.assertEqual(len((self.output / "findings.jsonl").read_text().splitlines()), 1)

    def test_provider_schema_failure_saved_and_never_cached(self):
        request = httpx.Request("POST", "https://synthetic.invalid/chat/completions")
        failed = '{"claims":[{"id":"c1"}]}'
        def create(**kwargs):
            raise BadRequestError("Schema mismatch", response=httpx.Response(400, request=request), body={
                "error": {"code": "json_validate_failed", "message": "Missing paper_id", "failed_generation": failed}})
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq", return_value=client):
            with self.assertRaises(extraction.ExtractionGenerationError):
                extraction.main([*self.args, "--attempts", "2"])
        self.assertEqual(list((self.output / "findings_cache").glob("*.json")), [])
        diagnostic = json.loads(next((self.output / "failed_responses").glob("*.json")).read_text())
        self.assertEqual(len(diagnostic["attempts"]), 2)
        self.assertEqual(diagnostic["attempts"][0]["content"], failed)
        self.assertEqual(diagnostic["attempts"][0]["provider_code"], "json_validate_failed")

    def test_corpus_rejects_duplicate_ids_and_missing_abstract(self):
        for papers in [[PAPER, PAPER], [{**PAPER, "abstract": ""}], []]:
            self.index.write_text(json.dumps(papers), encoding="utf-8")
            with self.assertRaises(ValueError):
                extraction.load_corpus(self.index)

    def test_dry_run_never_creates_client_or_outputs(self):
        with patch("groq.Groq") as client, patch.object(extraction, "extract_paper") as extract:
            extraction.main([*self.args, "--dry-run"])
        client.assert_not_called()
        extract.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_limit_resume_and_manual_review_preservation(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=self.result) as extract:
            extraction.main(self.args)  # Default one new paper.
            self.assertEqual(extract.call_count, 1)
            review = self.output / "findings.review.csv"
            with review.open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.DictReader(stream))
            fields = list(rows[0])
            rows[0].update(review_status="verified", review_notes="Checked manually")
            with review.open("w", encoding="utf-8-sig", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=fields)
                writer.writeheader()
                writer.writerows(rows)
            extraction.main(self.args)
            self.assertEqual(extract.call_count, 2)
            extraction.main(self.args)
            self.assertEqual(extract.call_count, 2)  # Fully cached, no repeated requests.
            with review.open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(rows[0]["review_status"], "verified")
            self.assertEqual(rows[0]["review_notes"], "Checked manually")
            self.assertEqual(rows[1]["review_status"], "pending")
            self.assertEqual(len((self.output / "findings.jsonl").read_text().splitlines()), 2)

    def test_partial_success_is_saved_after_provider_failure(self):
        def fail_second(claim, paper, client, model, **options):
            if paper["paper_id"] == "paper-2":
                raise RuntimeError("simulated rate limit")
            return self.result(claim, paper, client, model)
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=fail_second):
            with self.assertRaises(RuntimeError):
                extraction.main([*self.args, "--limit", "2"])
        self.assertEqual(len(list((self.output / "findings_cache").glob("*.json"))), 1)
        self.assertEqual(len((self.output / "findings.jsonl").read_text().splitlines()), 1)
        summary = json.loads((self.output / "extraction_summary.json").read_text())
        self.assertEqual(summary["papers"][1]["status"], "failed")

    def test_invalid_provider_response_saved_for_diagnosis_not_cached(self):
        calls = []
        client = provider({"claims": [], "limitations": []}, calls)
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq", return_value=client):
            with self.assertRaises(extraction.ExtractionGenerationError):
                extraction.main([*self.args, "--attempts", "2"])
        self.assertEqual(list((self.output / "findings_cache").glob("*.json")), [])
        diagnostics = list((self.output / "failed_responses").glob("*.json"))
        self.assertEqual(len(diagnostics), 1)
        saved = json.loads(diagnostics[0].read_text())
        self.assertEqual(len(saved["attempts"]), 2)
        self.assertEqual(json.loads(saved["attempts"][0]["content"]), {"claims": [], "limitations": []})

    def test_changed_source_does_not_overwrite_reviewed_run(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq"), \
                patch.object(extraction, "extract_paper", side_effect=self.result):
            extraction.main(self.args)
        self.index.write_text(json.dumps([PAPER]), encoding="utf-8")
        with self.assertRaises(SystemExit):
            extraction.main([*self.args, "--dry-run"])


if __name__ == "__main__":
    unittest.main()
