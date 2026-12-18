import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from groq import BadRequestError

from pipelines.qa.answer_question import AnswerGenerationError, InvalidPreviousPapersError
from services.api.main import app


class ApiTests(unittest.TestCase):
    def test_startup_preloads_index_once_before_serving(self):
        with patch("services.api.main.load_index", return_value=([{"paper_id": "paper-1"}], None, None, None, None)) as preload:
            with TestClient(app) as client:
                preload.assert_called_once_with()
                self.assertEqual(client.get("/health").status_code, 200)
                self.assertEqual(client.get("/health").status_code, 200)
                preload.assert_called_once_with()

    def test_preload_failure_aborts_startup(self):
        with patch("services.api.main.load_index", side_effect=FileNotFoundError("Missing index")):
            with self.assertRaises(FileNotFoundError):
                with TestClient(app):
                    self.fail("API must not start when the index cannot load")

    def setUp(self):
        self.client = TestClient(app)

    def test_success_calls_real_qa_function_interface(self):
        with patch("services.api.main.answer_question", return_value={"answer": "Supported finding [1]"}) as qa:
            response = self.client.post("/app/qa", json={"question": " Question? ", "top_k": 5})
        self.assertEqual(response.status_code, 200)
        qa.assert_called_once_with("Question?", top_k=5, previous_paper_ids=[])

    def test_previous_sources_are_forwarded(self):
        with patch("services.api.main.answer_question", return_value={"answer": "Supported [1]"}) as qa:
            response = self.client.post("/app/qa", json={"question": "Question?", "previous_paper_ids": ["paper-1"]})
        self.assertEqual(response.status_code, 200)
        qa.assert_called_once_with("Question?", top_k=5, previous_paper_ids=["paper-1"])

    def test_unknown_previous_source_returns_422(self):
        with patch("services.api.main.answer_question", side_effect=InvalidPreviousPapersError("Unknown previous paper ID")):
            response = self.client.post("/app/qa", json={"question": "Question?", "previous_paper_ids": ["missing"]})
        self.assertEqual(response.status_code, 422)

    def test_previous_source_list_is_bounded(self):
        with patch("services.api.main.answer_question") as qa:
            response = self.client.post("/app/qa", json={"question": "Question?", "previous_paper_ids": [str(i) for i in range(11)]})
        self.assertEqual(response.status_code, 422)
        qa.assert_not_called()

    def test_generation_failure_returns_json_502(self):
        with patch("services.api.main.answer_question", side_effect=AnswerGenerationError("No valid answer after retry.")):
            response = self.client.post("/app/qa", json={"question": "Question?"})
        self.assertEqual(response.status_code, 502)
        self.assertIn("No valid answer", response.json()["detail"])

    def test_provider_body_is_not_exposed(self):
        error = BadRequestError("Sensitive generated content", response=httpx.Response(400, request=httpx.Request("POST", "https://example.invalid")),
                                body={"error": {"failed_generation": "private text"}})
        with patch("services.api.main.answer_question", side_effect=error):
            response = self.client.post("/app/qa", json={"question": "Question?"})
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("private text", response.text)

    def test_blank_question_rejected_before_qa(self):
        with patch("services.api.main.answer_question") as qa:
            response = self.client.post("/app/qa", json={"question": "  "})
        self.assertEqual(response.status_code, 422)
        qa.assert_not_called()

    def test_candidate_context_and_longer_question_reach_comparison(self):
        context = {"original_question": "Original question", "claim": "Original claim", "finding_ids": ["finding-1"],
                   "proposed_comparison": "Compare matched conditions", "uncertainty_question": "Does context explain it?",
                   "candidate_hypothesis": "Context may modify the response.", "candidate_prediction": "Matched outcomes would differ by context."}
        with patch("services.api.main.analyze_question", return_value={"analysis_mode": "compare"}) as analysis:
            response = self.client.post("/app/qa", json={"question": "x" * 800, "analysis_mode": "compare", "analysis_context": context})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(analysis.call_args.kwargs["analysis_context"], context)
        self.assertEqual(len(analysis.call_args.args[0]), 800)

    def test_question_above_shared_limit_is_rejected_before_generation(self):
        with patch("services.api.main.analyze_question") as analysis:
            response = self.client.post("/app/qa", json={"question": "x" * 2001, "analysis_mode": "compare"})
        self.assertEqual(response.status_code, 422)
        analysis.assert_not_called()


if __name__ == "__main__":
    unittest.main()
