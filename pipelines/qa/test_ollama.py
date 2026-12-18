"""Offline checks: no actual model or hosted requests."""
import json
import os
import unittest
from unittest.mock import patch

import httpx
from pipelines.qa import providers as p


class OllamaTests(unittest.TestCase):
    def client(self, handler):
        return p.OllamaClient(p.ProviderConfig('ollama', 'qwen3:4b', 300),
                              transport=httpx.MockTransport(handler))

    def test_env_switch_and_isolated_cache(self):
        with patch.dict(os.environ, {'LLM_PROVIDER': 'ollama', 'LLM_MODEL': '',
                                     'OLLAMA_MODEL': 'qwen3:4b'}):
            config = p.provider_config()
            self.assertEqual(config.model, 'qwen3:4b')
            self.assertEqual(config.timeout, 300)
            self.assertIsInstance(p.create_client(config), p.OllamaClient)
            self.assertEqual(p.model_options(None, config.model), {})
            self.assertNotEqual(config.cache_namespace, p.ProviderConfig('groq', config.model, 30).cache_namespace)

    def test_native_schema_usage_and_no_credentials(self):
        schema = {'type': 'object', 'properties': {'status': {'type': 'string'}}}
        def handler(request):
            body = json.loads(request.content)
            self.assertEqual(request.url.path, '/api/chat')
            self.assertNotIn('authorization', request.headers)
            self.assertEqual(body['format'], schema)
            self.assertFalse(body['think'])
            self.assertFalse(body['stream'])
            self.assertEqual(body['options']['num_predict'], 50)
            self.assertEqual(body['options']['num_ctx'], 16384)
            return httpx.Response(200, json={'done': True, 'done_reason': 'length',
                'message': {'content': '{}'}, 'prompt_eval_count': 10, 'eval_count': 2})
        result = self.client(handler).create(model='qwen3:4b', messages=[], max_completion_tokens=50,
            response_format={'type': 'json_schema', 'json_schema': {'schema': schema}})
        self.assertEqual(result.choices[0].finish_reason, 'length')
        self.assertEqual(result.usage['total_tokens'], 12)

    def test_bad_response_and_missing_model(self):
        for body in ({}, {'done': False, 'message': {'content': '{}'}},
                     {'done': True, 'message': {'content': ''}}):
            with self.subTest(body=body), self.assertRaises(p.APIError):
                self.client(lambda r: httpx.Response(200, json=body)).create(model='qwen3:4b', messages=[])
        with self.assertRaisesRegex(p.APIStatusError, 'model not found'):
            self.client(lambda r: httpx.Response(404)).create(model='missing', messages=[])

    def test_connection_failure(self):
        def handler(request):
            raise httpx.ConnectError('offline', request=request)
        with self.assertRaises(p.APIConnectionError):
            self.client(handler).create(model='qwen3:4b', messages=[])
