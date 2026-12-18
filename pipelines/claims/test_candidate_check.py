"""Offline regression cases for the local candidate screen."""
import json
import unittest
from unittest.mock import Mock

from pipelines.claims.candidate_check import check_candidates
from pipelines.claims.compare_findings import source_key


def paper(pid, text):
    return dict(paper_id=pid, title=pid, year="2020", abstract=text)


class CandidateCheckTests(unittest.TestCase):
    def setUp(self):
        self.source = paper("original", "ZX91 changed clearance.")
        self.gap = dict(id="gap", question="Does ZX91 improve clearance?", finding_ids=["f1"],
                        context_fields=["model"])
        self.result = dict(
            evidence=[dict(self.source, source_abstract=self.source["abstract"], finding_id="f1")],
            groups=[dict(claim="ZX91 improves clearance", uncertainties=[self.gap],
                         research_directions=[dict(uncertainty_id="gap", proposed_comparison="Compare clearance with placebo")],
                         members=[dict(finding_id="f1", relation="qualifies", reason="Limited to one model.")])],
            discovery={"state": "identified"},
            investigation=dict(scope={}, stages={}, outputs=dict(discovery={"state": "identified"})))
        self.index = Mock()

    def run_check(self, docs):
        self.index.read_text.return_value = json.dumps(docs)
        check_candidates(self.result, source_key, self.index)
        check = self.result["discovery"]["checks"]["gap"]
        self.assertEqual(self.result["investigation"]["outputs"]["discovery"]["checks"]["gap"], check)
        return check

    def test_scope_provenance_and_stance(self):
        other = paper("elsewhere", "Background. ZX91 did not improve clearance.")
        prior = paper("prior", "A randomized trial compared ZX91 clearance with placebo.")
        docs = [self.source, paper("copy", self.source["abstract"]), other,
                paper("duplicate", other["abstract"]), prior, paper("unrelated", "AB12 improved clearance with placebo.")]
        c = self.run_check(docs)
        self.assertEqual((c["indexed"], c["searched"], c["matched"]), (6, 3, 2))
        self.assertEqual({h["role"] for h in c["hits"]}, {"comparison", "limit"})
        for hit in c["hits"]:
            doc = next(d for d in docs if d["paper_id"] == hit["paper_id"])
            self.assertEqual(doc["abstract"][hit["start"]:hit["end"]], hit["quote"])
        self.assertEqual(c["assessments"][0]["relation"], "qualifies")
        self.assertEqual(c["novelty"], "unresolved")
        self.assertEqual(c["feasibility"], "unassessed")

    def test_no_match_and_refreshed_index(self):
        self.assertEqual(self.run_check([self.source])["state"], "no_matches")
        self.assertEqual(self.run_check([paper("new", "ZX91 improved clearance.")])["state"], "matches")
        self.assertEqual(self.index.read_text.call_count, 2)

    def test_population_is_searchable_but_not_enough_on_its_own(self):
        self.gap["question"] = "Has ZX91 been tested in humans in trials?"
        c = self.run_check([paper("hit", "ZX91 was tested in humans."),
                            paper("miss", "Trials in humans included placebo.")])
        self.assertEqual([h["paper_id"] for h in c["hits"]], ["hit"])

    def test_malformed_index_is_not_a_negative_result(self):
        self.assertEqual(self.run_check([{}])["state"], "failed")

    def test_failed_index_preserves_candidate(self):
        self.index.read_text.side_effect = OSError()
        self.assertEqual(self.run_check([])["state"], "failed")
        self.assertEqual(self.result["discovery"]["state"], "identified")
        self.assertEqual(self.result["investigation"]["stages"]["candidate_corpus_check"], "failed")

    def test_no_gap_no_search(self):
        self.result["groups"] = []
        check_candidates(self.result, source_key, self.index)
        self.index.read_text.assert_not_called()

    def test_semantic_screening_catches_synonymous_passages_without_keyword_overlap(self):
        import numpy as np

        class FakeEmbedder:
            def encode_query(self, text, normalize_embeddings=True):
                return np.array([1.0, 0.0], dtype=float)

            def encode(self, texts, normalize_embeddings=True):
                return np.array(
                    [[0.95, 0.05] if "cyclooxygenase" in t.lower() else [0.1, 0.9] for t in texts],
                    dtype=float,
                )

        docs = [
            self.source,
            paper("synonym", "Background sentence. Cyclooxygenase inhibition failed to slow cognitive decline."),
            paper("noise", "Unrelated genetics study."),
        ]
        embeddings = np.array([[0.1, 0.9], [0.92, 0.08], [0.0, 1.0]], dtype=float)
        self.index.read_text.return_value = json.dumps(docs)
        check_candidates(
            self.result,
            source_key,
            self.index,
            semantic_model=FakeEmbedder(),
            document_embeddings=embeddings,
        )
        check = self.result["discovery"]["checks"]["gap"]
        self.assertEqual(check["method"], "hybrid_semantic_v1")
        self.assertEqual(check["state"], "matches")
        self.assertEqual([h["paper_id"] for h in check["hits"]], ["synonym"])
        self.assertEqual(check["hits"][0]["role"], "limit")
        self.assertTrue(check["hits"][0]["matched_terms"][0].startswith("semantic ("))
