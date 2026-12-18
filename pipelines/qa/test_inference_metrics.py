"""Offline regression coverage for token framing, quota waits and analysis reuse."""
from copy import deepcopy
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from groq import RateLimitError

from pipelines.qa.analysis_cache import AnalysisCache, analysis_key
from pipelines.qa.inference_metrics import ACTIVE_TRACE, InferenceTrace, compact_messages, measure_analysis, measured_completion
from pipelines.claims import extract_findings as extraction
from pipelines.claims import compare_findings as engine
from pipelines.claims.test_extract_findings import limited, queued_provider


class InferenceTests(unittest.TestCase):
    def test_strict_schema_sent_once_without_mutating_evidence(self):
        excerpt = "CD45 hi cells: preserved + negation, and Unicode β."
        schema = {"type": "object", "properties": {"text": {"type": "string"}}}
        payload = {"source_excerpt": excerpt, "output_schema": schema}
        messages = [{"role": "system", "content": "Instructions"}, {"role": "user", "content": json.dumps(payload)}]
        original = deepcopy(messages)
        result = compact_messages(messages, {"type": "json_schema", "json_schema": {"schema": schema}})
        self.assertNotIn("output_schema", json.loads(result[1]["content"]))
        self.assertEqual(json.loads(result[1]["content"])["source_excerpt"], excerpt)
        self.assertEqual(messages, original)
        fallback = compact_messages(messages + [messages[1]], {"type": "json_object"})
        self.assertEqual(sum("output_schema" in json.loads(message["content"]) for message in fallback[1:]), 1)
        self.assertEqual(json.loads(fallback[1]["content"])["output_schema"], schema)

    def test_metrics_use_provider_usage_without_retaining_source_text(self):
        trace = InferenceTrace()
        token = ACTIVE_TRACE.set(trace)
        result = SimpleNamespace(usage=SimpleNamespace(prompt_tokens=123, completion_tokens=45, total_tokens=168))
        client = queued_provider([result], [])
        try:
            measured_completion(client, {"messages": [{"role": "system", "content": "PRIVATE-SOURCE-TEXT"}]}, "synthesis")
        finally:
            ACTIVE_TRACE.reset(token)
        summary = trace.summary()
        self.assertEqual(summary["observed_prompt_tokens"], 123)
        self.assertEqual(summary["observed_completion_tokens"], 45)
        self.assertEqual(summary["usage_observed_calls"], 1)
        self.assertNotIn("PRIVATE-SOURCE-TEXT", json.dumps(summary))

    def test_wait_budget_is_shared_across_stages_and_never_retries_early(self):
        trace = InferenceTrace(max_wait_seconds=10)
        token = ACTIVE_TRACE.set(trace)
        calls = []
        client = queued_provider([limited(headers={"retry-after": "6"}), object(), limited(headers={"retry-after": "6"})], calls)
        try:
            with patch.object(extraction.time, "sleep") as sleep:
                extraction.completion_with_rate_limits(client, request_stage="synthesis")
                with self.assertRaises(RateLimitError):
                    extraction.completion_with_rate_limits(client, request_stage="comparison")
                sleep.assert_called_once_with(6.5)
            self.assertEqual(trace.wait_seconds, 6.5)
            self.assertEqual(len(calls), 3)
            self.assertEqual(trace.calls[-1]["rate_limit_headers"]["retry-after"], "6")
        finally:
            ACTIVE_TRACE.reset(token)

    def test_trace_is_reset_after_failure(self):
        @measure_analysis
        def fails():
            raise ValueError("Synthetic failure")
        with patch("pipelines.qa.inference_metrics.load_dotenv"), self.assertRaises(ValueError):
            fails()
        self.assertIsNone(ACTIVE_TRACE.get())


class CacheTests(unittest.TestCase):
    @staticmethod
    def completed():
        return {"relationship_graph": {"schema_version": "relationship-graph-v1", "nodes": [], "edges": [], "evidence": [], "limitations": [], "extraction_status": "empty"}, "discovery": {"state": "not_identified"}, "narrative": {"paragraphs": []}}

    def test_context_evidence_model_and_prompt_version_invalidate_cache_key(self):
        data = {"question": "Question", "model": "model", "context": {"claim": "Claim"}, "evidence": [{"quote": "Exact passage"}], "version": "v1"}
        original = analysis_key(**data)
        for key, value in [("question", "New question"), ("model", "other-model"), ("context", {"claim": "Other"}), ("evidence", [{"quote": "Changed source"}]), ("version", "v2")]:
            self.assertNotEqual(original, analysis_key(**{**data, key: value}))

    def test_copies_expiration_and_bounded_eviction(self):
        cache = AnalysisCache(max_entries=2)
        result = self.completed()
        with patch("pipelines.qa.analysis_cache.monotonic", return_value=100):
            cache.put("a", result)
            cached = cache.get("a", 10)
            cached["narrative"]["paragraphs"].append("Mutation")
            self.assertEqual(cache.get("a", 10)["narrative"]["paragraphs"], [])
            cache.put("b", result); cache.put("c", result)
            self.assertIsNone(cache.get("a", 10))
            self.assertIsNone(cache.get("c", 0))
        with patch("pipelines.qa.analysis_cache.monotonic", return_value=111):
            self.assertIsNone(cache.get("c", 10))

    def test_failed_or_partial_analysis_is_not_cached(self):
        cache = AnalysisCache()
        for status in ("failed", "unavailable"):
            value = self.completed(); value["discovery"]["state"] = status
            cache.put(status, value)
            self.assertIsNone(cache.get(status, 10))
        value = self.completed(); value["relationship_graph"]["extraction_status"] = "failed"
        cache.put("graph-failed", value)
        self.assertIsNone(cache.get("graph-failed", 10))

    def test_repeated_analysis_avoids_generation_but_rechecks_selected_evidence(self):
        from pipelines.claims.test_compare_findings import fixtures, narrative_fixture
        findings, _ = fixtures()
        cache = AnalysisCache()
        with patch.dict(engine.os.environ, {"GROQ_API_KEY": "synthetic-not-a-key", "CROSSBRANCH_QA_CACHE_TTL": "900"}), \
             patch.object(engine, "ANALYSIS_CACHE", cache), \
             patch.object(engine, "load_findings", return_value=findings), \
             patch.object(engine, "select_findings", return_value=(findings, {})) as select, \
             patch.object(engine, "create_client") as provider, \
             patch.object(engine, "synthesize_answer", return_value=narrative_fixture()) as synthesis, \
             patch.object(engine, "compare_findings", return_value=self.completed()):
            first = engine.analyze_question("A fresh research question", model="test-model")
            second = engine.analyze_question("A fresh research question", model="test-model")
            self.assertFalse(first["inference_metrics"]["cache_hit"])
            self.assertTrue(second["inference_metrics"]["cache_hit"])
            self.assertEqual(synthesis.call_count, 1)
            self.assertEqual(provider.call_count, 1)
            self.assertEqual(select.call_count, 2)
            findings[0]["quote"] += " Source was revised."
            third = engine.analyze_question("A fresh research question", model="test-model")
            self.assertFalse(third["inference_metrics"]["cache_hit"])
            self.assertEqual(synthesis.call_count, 2)


if __name__ == "__main__":
    unittest.main()
