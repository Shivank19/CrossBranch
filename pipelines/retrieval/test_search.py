import unittest
from unittest.mock import patch
from types import SimpleNamespace

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer

from pipelines.retrieval.search import retrieve, retrieve_diverse


class RetrievalTests(unittest.TestCase):
    def test_fusion_and_full_source_records(self):
        docs = [{"paper_id": "a", "title": "Amyloid", "abstract": "amyloid inflammation", "year": "", "doi": ""},
                {"paper_id": "b", "title": "Tau", "abstract": "tau cognition", "year": "", "doi": ""}]
        vectorizer = TfidfVectorizer()
        matrix = vectorizer.fit_transform([doc["abstract"] for doc in docs])
        model = SimpleNamespace(encode_query=lambda question, normalize_embeddings: np.array([1., 0.]))
        with patch("pipelines.retrieval.search.load_index", return_value=(docs, vectorizer, matrix, model, np.eye(2))):
            results = retrieve("amyloid", top_k=1)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["paper_id"], "a")
        self.assertEqual(results[0]["abstract"], docs[0]["abstract"])
        self.assertEqual(results[0]["keyword_rank"], 1)
        self.assertEqual(results[0]["semantic_rank"], 1)
        self.assertAlmostEqual(results[0]["combined_score"], 2 / 61)
        self.assertNotIn("keyword_rank", docs[0])

    def test_invalid_inputs_do_not_load_model(self):
        with patch("pipelines.retrieval.search.load_index") as loader:
            for question, top_k in [(" ", 1), ("question", 0), ("question", True)]:
                with self.assertRaises(ValueError):
                    retrieve(question, top_k)
            loader.assert_not_called()

    def test_retrieve_diverse_prefers_orthogonal_second_paper(self):
        docs = [
            {"paper_id": "a", "title": "NSAIDs 1", "abstract": "ibuprofen inflammation amyloid", "year": "", "doi": ""},
            {"paper_id": "a_dup", "title": "NSAIDs 2", "abstract": "ibuprofen inflammation amyloid", "year": "", "doi": ""},
            {"paper_id": "b", "title": "TREM2", "abstract": "ibuprofen trem2 microglia", "year": "", "doi": ""},
            {"paper_id": "c", "title": "Unrelated", "abstract": "genetics sequencing", "year": "", "doi": ""},
        ]
        vectorizer = TfidfVectorizer()
        matrix = vectorizer.fit_transform([doc["abstract"] for doc in docs])
        embeddings = np.array([[1.0, 0.0], [0.99, 0.14], [0.2, 0.98], [0.0, 1.0]])
        model = SimpleNamespace(encode_query=lambda question, normalize_embeddings: np.array([0.95, 0.31]))
        with patch("pipelines.retrieval.search.load_index", return_value=(docs, vectorizer, matrix, model, embeddings)):
            plain = retrieve("ibuprofen inflammation", top_k=2)
            diverse = retrieve_diverse("ibuprofen inflammation", top_k=2, candidate_k=4, lambda_mult=0.55)
        self.assertEqual(set(d["paper_id"] for d in plain), {"a", "a_dup"})
        self.assertEqual(set(d["paper_id"] for d in diverse), {"a", "b"})
        self.assertEqual(diverse[0]["selection_method"], "mmr_diverse_v1")


if __name__ == "__main__":
    unittest.main()
