"""Offline provider integration tests; all HTTP uses httpx.MockTransport."""
from copy import deepcopy
import json
import os
import unittest
from unittest.mock import patch

import httpx

from pipelines.qa import providers as p
from pipelines.qa.inference_metrics import ACTIVE_TRACE, InferenceTrace, measured_completion


ACCOUNT = "a" * 32


def envelope(content="{}", finish="stop"):
    return {"choices": [{"finish_reason": finish, "message": {"content": content}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}


class ProviderTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {
            "LLM_PROVIDER": "groq", "LLM_MODEL": "", "GROQ_MODEL": "",
            "LLM_TIMEOUT_SECONDS": "30", "CLOUDFLARE_MODEL": p.CF_DEFAULT_MODEL,
            "CLOUDFLARE_JSON_MODE": "json_schema", "CLOUDFLARE_REASONING_EFFORT": "low",
            "CLOUDFLARE_ACCOUNT_ID": ACCOUNT, "CLOUDFLARE_API_TOKEN": "synthetic-token",
        })
        self.env.start()
        self.addCleanup(self.env.stop)

    def cf(self, handler, *, mode="json_schema"):
        return p.CloudflareClient(p.ProviderConfig("cloudflare", p.CF_DEFAULT_MODEL, 30,
                                  json_mode=mode), ACCOUNT, "synthetic-token",
                                  transport=httpx.MockTransport(handler))

    def test_selection_defaults_overrides_and_no_cross_provider_fallback(self):
        self.assertEqual(p.provider_config().model, p.GROQ_DEFAULT_MODEL)
        with patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare", "GROQ_MODEL": "some-groq-model"}):
            self.assertEqual(p.provider_config().model, p.CF_DEFAULT_MODEL)
            self.assertEqual(p.provider_config("@cf/custom/model").model, "@cf/custom/model")
            with patch.dict(os.environ, {"CLOUDFLARE_API_TOKEN": ""}), patch("groq.Groq") as groq:
                with self.assertRaisesRegex(ValueError, "CLOUDFLARE_API_TOKEN"):
                    p.create_client()
                groq.assert_not_called()

    def test_invalid_config_fails_before_transport(self):
        for values in [{"LLM_PROVIDER": "typo"}, {"LLM_TIMEOUT_SECONDS": "nan"},
                       {"LLM_TIMEOUT_SECONDS": "0"}, {"LLM_TIMEOUT_SECONDS": "bad"},
                       {"LLM_PROVIDER": "cloudflare", "CLOUDFLARE_MODEL": "groq-name"},
                       {"LLM_PROVIDER": "cloudflare", "CLOUDFLARE_JSON_MODE": "typo"}]:
            with self.subTest(values=values), patch.dict(os.environ, values), self.assertRaises(ValueError):
                p.provider_config()
        with patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare", "CLOUDFLARE_ACCOUNT_ID": "placeholder"}):
            with self.assertRaisesRegex(ValueError, "32-character"):
                p.create_client()

    def test_groq_factory_retains_existing_sdk_without_hidden_retries(self):
        with patch.dict(os.environ, {"GROQ_API_KEY": "synthetic"}), patch("groq.Groq") as groq:
            client = p.create_client()
            groq.assert_called_once_with(timeout=30, max_retries=0)
            self.assertEqual(client.provider_name, "groq")

    def test_120b_models_are_selectable_from_provider_environment(self):
        with patch.dict(os.environ, {"GROQ_MODEL": "openai/gpt-oss-120b"}):
            self.assertEqual(p.provider_config().model, "openai/gpt-oss-120b")
            self.assertEqual(p.model_options(None, p.provider_config().model), {"reasoning_effort": "low"})
        with patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare",
                                   "CLOUDFLARE_MODEL": "@cf/openai/gpt-oss-120b"}):
            config = p.provider_config()
            self.assertEqual(config.model, "@cf/openai/gpt-oss-120b")
            request = p.cloudflare_request({"model": config.model, "messages": []}, config)
            self.assertEqual(request["model"], config.model)
            self.assertEqual(request["reasoning_effort"], "low")

    def test_cloudflare_auth_translation_and_response_usage(self):
        schema = {"type": "object", "properties": {"answer": {"type": "string"}}}
        request = {"model": p.CF_DEFAULT_MODEL,
                   "messages": [{"role": "user", "content": "Exact β source + negation."}],
                   "max_completion_tokens": 500,
                   "response_format": {"type": "json_schema", "json_schema": {
                       "name": "fixture", "strict": True, "schema": schema}}}
        original = deepcopy(request)
        def handler(http_request):
            self.assertEqual(str(http_request.url),
                f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/ai/v1/chat/completions")
            self.assertEqual(http_request.headers["Authorization"], "Bearer synthetic-token")
            body = json.loads(http_request.content)
            self.assertEqual(body["max_tokens"], 500)
            self.assertNotIn("max_completion_tokens", body)
            self.assertEqual(body["response_format"]["json_schema"], schema)
            self.assertEqual(body["messages"], request["messages"])
            self.assertEqual(body["reasoning_effort"], "low")
            self.assertTrue(body["options"]["rejectIfBusy"])
            return httpx.Response(200, json=envelope('{"answer":"yes"}'))
        trace = InferenceTrace()
        token = ACTIVE_TRACE.set(trace)
        try:
            result = measured_completion(self.cf(handler), request, "synthesis")
        finally:
            ACTIVE_TRACE.reset(token)
        self.assertEqual(result.choices[0].message.content, '{"answer":"yes"}')
        self.assertEqual(trace.calls[0]["provider"], "cloudflare")
        self.assertEqual(trace.summary()["observed_prompt_tokens"], 10)
        self.assertNotIn("synthetic-token", json.dumps(trace.summary()))
        self.assertNotIn("Exact β", json.dumps(trace.summary(), ensure_ascii=False))
        self.assertEqual(request, original)

    def test_json_object_mode_restores_schema_and_drops_other_model_reasoning(self):
        schema = {"type": "object"}
        request = {"model": "@cf/other/model", "reasoning_effort": "none", "messages": [],
                   "response_format": {"type": "json_schema", "json_schema": {"schema": schema}}}
        config = p.ProviderConfig("cloudflare", request["model"], 30, json_mode="json_object")
        body = p.cloudflare_request(request, config)
        self.assertEqual(body["response_format"], {"type": "json_object"})
        self.assertEqual(json.loads(body["messages"][0]["content"])["output_schema"], schema)
        self.assertNotIn("reasoning_effort", body)
        self.assertEqual(request["messages"], [])

    def test_errors_normalize_without_exposing_provider_bodies_or_retrying_quota(self):
        from pipelines.claims.extract_findings import completion_with_rate_limits
        for status, kind in [(400, p.BadRequestError), (401, p.AuthenticationError),
                             (403, p.PermissionDeniedError), (429, p.RateLimitError),
                             (503, p.APIStatusError)]:
            count = []
            def handler(request):
                count.append(request)
                return httpx.Response(status, json={"error": "PRIVATE-SOURCE-TEXT"})
            with self.subTest(status=status), patch("pipelines.claims.extract_findings.time.sleep") as sleep:
                with self.assertRaises(kind) as raised:
                    completion_with_rate_limits(self.cf(handler), model=p.CF_DEFAULT_MODEL, messages=[])
                self.assertNotIn("PRIVATE-SOURCE-TEXT", str(raised.exception))
                self.assertEqual(len(count), 1)
                sleep.assert_not_called()

    def test_timeout_connection_malformed_and_truncated_responses(self):
        for error_type, expected in [(httpx.ReadTimeout, p.APITimeoutError),
                                     (httpx.ConnectError, p.APIConnectionError)]:
            def handler(request):
                raise error_type("synthetic", request=request)
            with self.subTest(error=error_type), self.assertRaises(expected):
                self.cf(handler).create(model=p.CF_DEFAULT_MODEL, messages=[])
        with self.assertRaises(p.APIError):
            self.cf(lambda request: httpx.Response(200, json={"bad": "envelope"})).create(
                model=p.CF_DEFAULT_MODEL, messages=[])
        result = self.cf(lambda request: httpx.Response(200, json=envelope("{}", "length"))).create(
            model=p.CF_DEFAULT_MODEL, messages=[])
        self.assertEqual(result.choices[0].finish_reason, "length")

    def test_all_comparison_stages_use_cloudflare_with_no_groq_client(self):
        from pipelines.claims import compare_findings as engine
        from pipelines.claims.test_compare_findings import review_response
        from pipelines.claims.test_relationship_graph import RelationshipGraphTests
        fixture = RelationshipGraphTests()
        fixture.setUp()
        findings, comparison = fixture.findings, fixture.wire
        comparison = deepcopy(comparison)
        for relationship in comparison["relationships"]:
            relationship["finding_id"] = relationship["finding_id"].replace("f", "s", 1)
        draft = {"paragraphs": [{"text": findings[0]["quote"], "passage_ids": ["p1_s1"]}],
                 "limitations": [], "concepts": ["intervention"]}
        review = json.loads(review_response(draft).choices[0].message.content)
        outputs = iter([draft, review, comparison])
        calls = []
        def handler(request):
            calls.append(json.loads(request.content))
            return httpx.Response(200, json=envelope(json.dumps(next(outputs))))
        with patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare"}), \
             patch.object(engine, "load_findings", return_value=findings), \
             patch.object(engine, "select_findings", return_value=(findings, {})), \
             patch.object(engine, "create_client", return_value=self.cf(handler)), \
             patch.object(engine, "save_diagnostic"), \
             patch("groq.Groq") as groq:
            result = engine.analyze_question("What does the intervention change?")
        groq.assert_not_called()
        self.assertEqual(len(calls), 3)
        self.assertTrue(all(call["model"] == p.CF_DEFAULT_MODEL for call in calls))
        self.assertEqual(result["provider"], "cloudflare")
        self.assertTrue(result["relationship_graph"]["edges"])
        self.assertTrue(result["narrative"]["paragraphs"])
        self.assertEqual({call["provider"] for call in result["inference_metrics"]["stages"]}, {"cloudflare"})

    def test_cache_namespace_distinguishes_provider_and_request_policy(self):
        groq = p.provider_config()
        with patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare"}):
            cloudflare = p.provider_config()
            with patch.dict(os.environ, {"CLOUDFLARE_JSON_MODE": "json_object"}):
                fallback = p.provider_config()
        self.assertNotEqual(groq.cache_namespace, cloudflare.cache_namespace)
        self.assertNotEqual(cloudflare.cache_namespace, fallback.cache_namespace)

    def test_provider_check_validates_output_without_using_a_real_transport(self):
        from pipelines.qa import provider_check
        client = self.cf(lambda request: httpx.Response(200, json=envelope('{"status":"ok"}')))
        with patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare"}), \
             patch.object(provider_check, "create_client", return_value=client):
            self.assertEqual(provider_check.check_provider()["structured_output"], "ok")
        client = self.cf(lambda request: httpx.Response(200, json=envelope('{"status":"wrong"}')))
        with patch.object(provider_check, "create_client", return_value=client), self.assertRaises(ValueError):
            provider_check.check_provider()

    def test_only_json_generation_failure_is_repairable_not_auth_or_model_config(self):
        client = self.cf(lambda request: httpx.Response(400,
            json={"errors": [{"message": "JSON Mode couldn't be met"}]}))
        with self.assertRaises(p.BadRequestError) as raised:
            client.create(model=p.CF_DEFAULT_MODEL, messages=[])
        self.assertEqual(raised.exception.body["error"]["code"], "json_validate_failed")

    def test_api_errors_name_cloudflare_without_exposing_raw_bodies(self):
        from fastapi.testclient import TestClient
        from services.api import main as api
        client = TestClient(api.app)
        for status, error_type, expected in [(401, p.AuthenticationError, 502),
                                           (429, p.RateLimitError, 503),
                                           (503, p.InternalServerError, 503)]:
            response = httpx.Response(status, request=httpx.Request("POST", "https://example.invalid"))
            error = error_type("PRIVATE-SOURCE-TEXT", response=response, body={"error": "SECRET"})
            with self.subTest(status=status), patch.dict(os.environ, {"LLM_PROVIDER": "cloudflare"}), \
                 patch.object(api, "answer_question", side_effect=error):
                result = client.post("/app/qa", json={"question": "A test question"})
            self.assertEqual(result.status_code, expected)
            self.assertIn("Cloudflare", result.json()["detail"])
            self.assertNotIn("PRIVATE-SOURCE-TEXT", result.text)
            self.assertNotIn("SECRET", result.text)


if __name__ == "__main__":
    unittest.main()
