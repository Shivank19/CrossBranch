"""Source-reference regression tests. No inference or embedding model loads."""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from pipelines.claims.investigation import (create_investigation, selected_findings,
                                           synthesis_sources, complete_investigation, graph_passages)
from pipelines.claims.relationship_graph import add_source_marker_nodes, build_relationship_graph
from pipelines.claims.concept_aliases import abbreviation_definitions

FIXTURE = Path(__file__).parent / "fixtures" / "trem2_reference.json"


class InvestigationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        self.findings = self.fixture["evidence"]
        self.record = create_investigation(self.fixture["question"], self.findings)

    def graph(self):
        return build_relationship_graph([], [], {}, lambda f: f["paper_id"])

    def result(self):
        f = self.findings[0]
        return {"narrative": {"paragraphs": [{"text": f["statement"], "paper_ids": [f["paper_id"]],
                "supporting_passages": [{"paper_id": f["paper_id"], "text": f["quote"]}]}], "limitations": []},
                "groups": [], "relationship_graph": self.graph(), "discovery": {"state": "not_identified"}}

    def test_reference_provenance_and_distinct_sources(self):
        self.assertEqual(len(self.record["papers"]), 3)
        self.assertEqual(selected_findings(self.record), self.findings)
        for passage in self.record["passages"].values():
            abstract = self.record["papers"][passage["paper_id"]]["abstract"]
            self.assertEqual(abstract[passage["start"]:passage["end"]], passage["text"])
        expected = self.fixture["expected"]
        reports = [self.record["findings"][fid] for fid in expected["opposite_pathology_reports"]]
        self.assertIn("ameliorated", reports[0]["quote"])
        self.assertIn("exacerbated", reports[1]["quote"])
        self.assertNotEqual(reports[0]["context"]["model"], reports[1]["context"]["model"])
        hypothesis = self.record["findings"][expected["hypothesis_finding_id"]]
        self.assertEqual(hypothesis["evidence_type"], "review_synthesis")
        self.assertIn("hypothesis", hypothesis["quote"])

    def test_stable_ids_and_full_abstract_projection(self):
        reverse = create_investigation(self.fixture["question"], list(reversed(self.findings)))
        self.assertEqual(reverse["id"], self.record["id"])
        self.assertEqual(set(reverse["passages"]), set(self.record["passages"]))
        sources, passages = synthesis_sources(self.record)
        self.assertEqual(len(sources), 3)
        for item in passages.values():
            self.assertIn(item["text"], self.record["papers"][item["paper_id"]]["abstract"])

    def test_bad_quote_duplicate_and_changed_source_are_rejected(self):
        bad = deepcopy(self.findings)
        bad[0]["quote"] = "invented source text"
        with self.assertRaises(ValueError):
            create_investigation("q", bad)
        with self.assertRaises(ValueError):
            create_investigation("q", self.findings + [self.findings[0]])
        bad = deepcopy(self.findings)
        bad[0]["source_abstract"] += " changed"
        with self.assertRaises(ValueError):
            create_investigation("q", bad)

    def test_completed_outputs_resolve_to_one_ledger(self):
        result = complete_investigation(self.record, self.result())
        ledger = result["investigation"]
        paragraph = result["narrative"]["paragraphs"][0]
        self.assertEqual(ledger["passages"][paragraph["passage_ids"][0]]["text"], self.findings[0]["quote"])
        self.assertEqual(result["narrative"], ledger["outputs"]["narrative"])
        self.assertEqual(ledger["stages"]["candidate_corpus_check"], "not_performed")
        self.assertEqual(ledger["stages"]["candidate_assessment"], "not_identified")

    def test_bad_output_references_and_changed_graph_quote_rejected(self):
        result = self.result()
        result["narrative"]["paragraphs"][0]["supporting_passages"][0]["text"] = "invented"
        with self.assertRaises(ValueError):
            complete_investigation(self.record, result)
        result = self.result()
        result["groups"] = [{"members": [{"finding_id": "missing"}]}]
        with self.assertRaises(ValueError):
            complete_investigation(self.record, result)
        result = self.result()
        result["relationship_graph"]["evidence"] = [deepcopy(self.findings[0])]
        result["relationship_graph"]["evidence"][0]["quote"] = "changed"
        with self.assertRaises(ValueError):
            complete_investigation(self.record, result)

    def test_real_aliases_share_node_and_keep_exact_mentions(self):
        graph = add_source_marker_nodes(self.graph(), "APOE and apolipoprotein E are discussed.", self.findings)
        nodes = [n for n in graph["nodes"] if {"APOE", "apolipoprotein E"} <= {m["text"] for m in n.get("mentions", [])}]
        self.assertEqual(len(nodes), 1)
        self.assertEqual(graph["edges"], [])  # An alias does not establish a relationship.

    def test_generic_aliases_not_biomedical_dictionary(self):
        text = "nonsteroidal anti-inflammatory drugs (NSAIDs) were discussed."
        self.assertIn(("nonsteroidal anti-inflammatory drugs", "NSAIDs"), abbreviation_definitions(text))
        self.assertEqual(abbreviation_definitions("inflammation (NSAIDs) was discussed"), [])
        f = deepcopy(self.findings[0])
        f.update(quote=text, source_abstract=text)
        graph = add_source_marker_nodes(self.graph(), "NSAIDs were discussed.", [f])
        self.assertEqual(len(graph["nodes"]), 1)
        self.assertEqual({m["text"] for m in graph["nodes"][0]["mentions"]},
                         {"NSAIDs", "nonsteroidal anti-inflammatory drugs"})

    def test_failed_discovery_is_not_no_candidate(self):
        result = self.result()
        result["discovery"] = {"state": "failed"}
        result["relationship_graph"]["extraction_status"] = "failed"
        record = complete_investigation(self.record, result)["investigation"]
        self.assertEqual(record["stages"]["candidate_assessment"], "failed")
        self.assertEqual(record["stages"]["synthesis"], "complete")

    def test_full_abstract_passages_not_restricted_to_selected_quotes(self):
        passages = graph_passages(self.record)
        report = next(p for p in passages if p["quote"].startswith("Here, we report that TREM2 is up-regulated"))
        self.assertEqual(report["linked_finding_ids"], [])
        self.assertFalse(any(report["quote"] in f["quote"] for f in self.findings))
        self.assertEqual(report["record_kind"], "source_passage")
        self.assertTrue(all(value == "unknown" for value in report["context"].values()))
        self.assertIn(report["passage_id"], self.record["passages"])
        self.assertEqual(len(passages), len({p["passage_id"] for p in passages}))

    def test_reference_passage_edge_and_aliases_outside_findings(self):
        from pipelines.claims.replay_investigation import replay
        result = replay()
        graph = result["relationship_graph"]
        self.assertEqual(len(graph["edges"]), 1)
        edge = graph["edges"][0]
        report = next(p for p in graph["evidence"] if p["finding_id"] == edge["finding_ids"][0])
        self.assertEqual(report["linked_finding_ids"], [])
        self.assertIn(edge["assessments"][0]["evidence_phrase"], report["quote"])
        names = {m["text"] for n in graph["nodes"] for m in n.get("mentions", [])}
        self.assertIn("triggering receptor expressed on myeloid cells 2", names)

    def test_passage_relationship_rejects_unsupported_quote_and_hypothesis_effect(self):
        from pipelines.claims.replay_investigation import replay
        result = replay()
        graph = result["relationship_graph"]
        edge = graph["edges"][0]
        report = next(p for p in graph["evidence"] if p["finding_id"] == edge["finding_ids"][0])
        concepts = [{"id": "a", "name": "TREM2", "kind": "protein"},
                    {"id": "b", "name": "myeloid cells", "kind": "cell"}]
        relation = {**edge["assessments"][0], "source": "a", "target": "b", "predicate": "expressed_in"}
        relation["finding_id"] = "s1"
        relation["evidence_phrase"] = "Invented source evidence"
        with self.assertRaises(ValueError):
            build_relationship_graph(concepts, [relation], {"s1": report}, lambda f: f["paper_id"])
        relation.update(evidence_phrase=report["quote"], predicate="reported_effect_on", condition_phrase="TREM2")
        report = {**report, "evidence_type": "proposed_hypothesis"}
        with self.assertRaisesRegex(ValueError, "hypothesis"):
            build_relationship_graph(concepts, [relation], {"s1": report}, lambda f: f["paper_id"])

    def test_negation_is_preserved_in_passage_and_never_creates_edge_by_itself(self):
        passages = graph_passages(self.record)
        negative = next(p for p in passages if "but not on P2RY12" in p["quote"])
        graph = add_source_marker_nodes(self.graph(), negative["quote"], passages)
        self.assertEqual(graph["edges"], [])
        self.assertTrue(any("but not on P2RY12" in p["quote"] for p in graph["evidence"]))


if __name__ == "__main__":
    unittest.main()
