"""Offline relationship-generation tests; no provider requests."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from pipelines.claims import compare_findings as engine
from pipelines.claims.relationship_graph import build_relationship_graph, add_source_marker_nodes
from pipelines.claims.test_compare_findings import fixtures, response


class RelationshipGraphTests(unittest.TestCase):
    def setUp(self):
        findings, self.wire = fixtures()
        self.findings = findings
        self.aliases = {"f1": findings[0], "f2": findings[1]}

        self.concepts = [
            {
                "id": "c1",
                "name": "Intervention",
                "kind": "intervention",
            },
            {
                "id": "c2",
                "name": "Measured outcome",
                "kind": "outcome",
            },
        ]

        self.relationships = []

        for alias, condition, effect, target in [
            ("f1", "early context", "improved", "measured outcome"),
            ("f2", "later context", "no_change", "effect"),
        ]:
            self.relationships.append({
                "source": "c1",
                "target": "c2",
                "predicate": "reported_effect_on",
                "effect": effect,
                "finding_id": alias,
                "source_mention": "intervention",
                "target_mention": target,
                "evidence_phrase": self.aliases[alias]["quote"],
                "condition_phrase": condition,
            })

        self.wire.update(
            concepts=self.concepts,
            relationships=self.relationships,
        )

    def build(self, records=None):
        return build_relationship_graph(
            self.concepts,
            self.relationships if records is None else records,
            self.aliases,
            engine.source_key,
        )

    def test_groups_reports_and_resolves_real_finding_ids(self):
        graph = self.build()

        self.assertEqual(len(graph["nodes"]), 2)
        self.assertEqual(len(graph["edges"]), 1)
        edge = graph["edges"][0]
        self.assertEqual(edge["source_count"], 2)
        self.assertFalse(edge["causal_arrow"])
        self.assertEqual(
            edge["finding_ids"],
            [finding["finding_id"] for finding in self.findings],
        )
        self.assertEqual(
            graph["evidence"][0]["context"]["disease_stage"],
            "unknown",
        )

    def test_rejects_invalid_relationships(self):
        first = self.relationships[0]

        for change in [
            {"finding_id": "missing"},
            {"source": "missing"},
            {"predicate": "causes"},
            {"effect": "proved"},
            {"evidence_phrase": "Invented evidence"},
            {"source_mention": "absent"},
            {"condition_phrase": "activation"},
            {"condition_phrase": ""},
        ]:
            with self.subTest(change=change):
                with self.assertRaises(ValueError):
                    self.build([{**first, **change}])

    def test_duplicate_findings_and_sources_do_not_inflate_counts(self):
        self.aliases["f2"]["doi"] = self.aliases["f1"]["doi"]

        graph = self.build(
            self.relationships + [self.relationships[0]]
        )

        self.assertEqual(
            len(graph["edges"][0]["assessments"]), 2
        )
        self.assertEqual(graph["edges"][0]["source_count"], 1)

    def test_hypothesis_cannot_be_an_observed_effect(self):
        self.aliases["f1"]["evidence_type"] = "proposed_hypothesis"

        with self.assertRaises(ValueError):
            self.build()

    def test_same_response_produces_graph_for_each_question(self):
        for question in (
            "What does the intervention affect?",
            "How do outcomes vary?",
        ):
            with self.subTest(question=question):
                with patch.object(
                    engine,
                    "completion_with_rate_limits",
                    return_value=response(self.wire),
                ) as completion, patch.object(
                    engine, "save_diagnostic"
                ):
                    result = engine.compare_findings(
                        question,
                        self.findings,
                        client=object(),
                        model="test",
                    )

                completion.assert_called_once()

                self.assertEqual(
                    len(result["relationship_graph"]["edges"]), 1
                )

                schema = completion.call_args.kwargs[
                    "response_format"
                ]["json_schema"]["schema"]

                self.assertIn("relationships", schema["required"])

    def test_bad_graph_is_recovered_without_regenerating_answer(self):
        bad = deepcopy(self.wire)
        for rel in bad["relationships"]:
            rel["finding_id"] = "missing"

        with patch.object(
            engine,
            "completion_with_rate_limits",
            side_effect=[response(bad), response({
                "concepts": self.concepts, "relationships": self.relationships,
            })],
        ) as completion, patch.object(
            engine, "save_diagnostic"
        ):
            result = engine.compare_findings(
                "Question?",
                self.findings,
                client=object(),
                model="test",
            )

        self.assertEqual(completion.call_count, 2)
        self.assertEqual(result["generation_attempts"], 1)
        self.assertEqual(result["relationship_graph"]["extraction_status"], "available")

    def test_partial_bad_graph_keeps_valid_edges_without_recovery(self):
        bad = deepcopy(self.wire)
        bad["relationships"][0]["finding_id"] = "missing"
        with patch.object(
            engine,
            "completion_with_rate_limits",
            side_effect=[response(bad)],
        ) as completion, patch.object(
            engine, "save_diagnostic"
        ):
            result = engine.compare_findings(
                "Question?",
                self.findings,
                client=object(),
                model="test",
            )
        self.assertEqual(completion.call_count, 1)
        self.assertEqual(result["relationship_graph"]["extraction_status"], "available")
        self.assertEqual(len(result["relationship_graph"]["edges"]), 1)

    def test_disease_and_pathology_are_explicit_supported_categories(self):
        for kind in ("disease", "pathology"):
            with self.subTest(kind=kind):
                concepts = deepcopy(self.concepts)
                concepts[1]["kind"] = kind
                graph = build_relationship_graph(
                    concepts, self.relationships, self.aliases, engine.source_key,
                )
                self.assertTrue(any(node["kind"] == kind for node in graph["nodes"]))

    def test_unknown_kind_does_not_discard_answer_even_if_recovery_fails(self):
        bad = deepcopy(self.wire)
        bad["concepts"][0]["kind"] = "invented-category"
        invalid_graph = {"concepts": bad["concepts"], "relationships": self.relationships}
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(bad), response(invalid_graph), response(invalid_graph),
        ]) as completion, patch.object(engine, "save_diagnostic"):
            result = engine.compare_findings(
                "Question?", self.findings, client=object(), model="test",
            )
        self.assertEqual(completion.call_count, 3)
        self.assertEqual(result["generation_attempts"], 1)
        self.assertEqual(result["groups"][0]["conclusion"], self.wire["answer"])
        self.assertEqual(result["relationship_graph"]["extraction_status"], "failed")
        self.assertEqual(result["relationship_graph"]["edges"], [])

    def test_malformed_graph_object_is_isolated_from_answer(self):
        bad = deepcopy(self.wire)
        bad["relationships"] = [{"": self.relationships[0]}]
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(bad), response({"concepts": self.concepts, "relationships": self.relationships}),
        ]), patch.object(engine, "save_diagnostic"):
            result = engine.compare_findings(
                "Question?", self.findings, client=object(), model="test",
            )
        self.assertEqual(result["groups"][0]["conclusion"], self.wire["answer"])
        self.assertEqual(result["relationship_graph"]["extraction_status"], "available")

    def test_empty_combined_graph_gets_focused_extraction(self):
        empty = {**self.wire, "concepts": [], "relationships": []}
        extracted = {"concepts": self.concepts, "relationships": self.relationships}
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(empty), response(extracted),
        ]) as completion, patch.object(engine, "save_diagnostic"):
            result = engine.compare_findings(
                "How do the outcomes vary?", self.findings, client=object(), model="test",
            )
        self.assertEqual(completion.call_count, 2)
        self.assertEqual(len(result["relationship_graph"]["edges"]), 1)
        self.assertEqual(result["relationship_graph"]["extraction_status"], "available")
        self.assertEqual(
            set(completion.call_args.kwargs["response_format"]["json_schema"]["schema"]["properties"]),
            {"concepts", "relationships"},
        )

    def test_failed_extraction_does_not_claim_evidence_absence(self):
        empty = {**self.wire, "concepts": [], "relationships": []}
        bad = {"concepts": self.concepts, "relationships": [
            {**self.relationships[0], "evidence_phrase": "Invented source"},
        ]}
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(empty), response(bad), response(bad),
        ]) as completion, patch.object(engine, "save_diagnostic"):
            result = engine.compare_findings(
                "What is reported?", self.findings, client=object(), model="test",
            )
        self.assertEqual(completion.call_count, 3)
        self.assertEqual(result["relationship_graph"]["edges"], [])
        self.assertEqual(result["relationship_graph"]["extraction_status"], "failed")
        self.assertIn("failed", result["relationship_graph"]["extraction_message"])
        self.assertTrue(result["groups"])

    def test_genuinely_empty_extraction_does_not_invent_edges(self):
        empty = {**self.wire, "concepts": [], "relationships": []}
        with patch.object(engine, "completion_with_rate_limits", side_effect=[
            response(empty), response({"concepts": [], "relationships": []}),
        ]), patch.object(engine, "save_diagnostic"):
            result = engine.compare_findings(
                "Is anything known?", self.findings, client=object(), model="test",
            )
        graph = result["relationship_graph"]
        self.assertEqual(graph["extraction_status"], "empty")
        self.assertEqual(graph["nodes"], [])
        self.assertIn("does not establish", graph["extraction_message"])

    def test_corrected_answer_preserves_context_without_quote_dump(self):
        value = deepcopy(self.wire)
        value["answer"] = "The studies prove opposing effects."
        value["members"][1]["relation"] = "challenges"
        clean = engine.validate_and_filter(
            value, engine.wire_schema(list(self.aliases)), self.aliases,
        )
        self.assertNotIn("prove opposing effects", clean["answer"])
        self.assertNotIn("Source excerpt:", clean["answer"])
        self.assertIn("early context", clean["answer"])
        self.assertIn("later context", clean["answer"])
        self.assertIn("no change", clean["answer"])
        self.assertTrue(clean["answer_links"])
        self.assertTrue(all(len(link["text"]) < 40 for link in clean["answer_links"]))

    def test_indirect_question_keeps_related_graph_not_a_direct_outcome_link(self):
        value = deepcopy(self.wire)
        for member in value["members"]:
            member["outcome_alignment"] = "indirect"
        clean = engine.validate_and_filter(
            value, engine.wire_schema(list(self.aliases)), self.aliases,
        )
        self.assertIn("do not establish the requested proposition", clean["answer"])
        public = engine.public_comparison(clean, self.aliases, 1, "json_schema")
        self.assertEqual(len(public["relationship_graph"]["edges"]), 1)
        self.assertEqual(public["groups"][0]["comparison_classification"], "insufficient")


class SourceMarkerTests(unittest.TestCase):
    def test_answer_concepts_survive_failed_relationships_without_inventing_edges(self):
        findings, _ = fixtures()
        findings[0]["quote"] = "Ibuprofen affected microglia and amyloid plaques in these mice."
        graph = build_relationship_graph([], [], {}, engine.source_key)
        graph["extraction_status"] = "failed"
        result = add_source_marker_nodes(
            graph, "Ibuprofen affected microglia and amyloid plaques.", findings,
            concepts=["ibuprofen", "microglia", "amyloid plaques", "invented treatment", "mice"],
        )
        self.assertEqual({node["label"] for node in result["nodes"]},
                         {"Ibuprofen", "microglia", "amyloid plaques"})
        self.assertEqual(result["edges"], [])
        self.assertEqual(result["extraction_status"], "failed")
        self.assertEqual(result["evidence"], [findings[0]])

    def setUp(self):
        self.findings, _ = fixtures()
        self.findings[0]["quote"] = "CD45 hi Ly6C + cells lack P2RY12 + in this experiment. ZX91 is a marker."
        self.empty = build_relationship_graph([], [], {}, engine.source_key)

    def test_dynamic_markers_are_anchored_without_edges(self):
        graph = add_source_marker_nodes(self.empty, "CD45^{hi} Ly6C^+ cells lack P2RY12^{+}; ZX91.", self.findings)
        self.assertEqual({node["label"] for node in graph["nodes"]}, {"CD45", "Ly6C", "P2RY12", "ZX91"})
        self.assertEqual(graph["edges"], [])
        self.assertEqual(self.empty["nodes"], [])
        for node in graph["nodes"]:
            self.assertEqual(node["kind"], "other")
            self.assertIn(node["mentions"][0]["text"], graph["evidence"][0]["quote"])
        self.assertEqual(graph["evidence"][0]["quote"], self.findings[0]["quote"])

    def test_requires_both_source_and_answer_and_respects_boundaries(self):
        graph = add_source_marker_nodes(self.empty, "Fake99 and P2RY120 differ from preCD45. CD45hi cells.", self.findings)
        self.assertEqual([node["label"] for node in graph["nodes"]], ["CD45"])

    def test_reuses_nodes_and_deduplicates_anchors(self):
        graph = deepcopy(self.empty)
        graph["nodes"] = [{"id": "existing", "label": "CD45", "kind": "protein"}]
        once = add_source_marker_nodes(graph, "CD45 CD45", self.findings)
        twice = add_source_marker_nodes(once, "CD45", self.findings)
        self.assertEqual(once, twice)
        self.assertEqual(twice["nodes"][0]["id"], "existing")
        self.assertEqual(len(twice["nodes"][0]["mentions"]), 1)

    def test_enrichment_keeps_failed_relationship_status_and_has_node_limit(self):
        graph = deepcopy(self.empty)
        graph["extraction_status"] = "failed"
        self.findings[0]["quote"] = " ".join(f"ZX{i}" for i in range(30))
        enriched = add_source_marker_nodes(graph, self.findings[0]["quote"], self.findings)
        self.assertEqual(len(enriched["nodes"]), 24)
        self.assertEqual(enriched["extraction_status"], "failed")
        self.assertTrue(any("omitted" in note for note in enriched["limitations"]))

    def test_abbreviations_link_across_abstracts_and_greek_symbols(self):
        from pipelines.claims.concept_aliases import abbreviation_definitions
        self.assertIn(("amyloid-beta", "Aβ"), abbreviation_definitions("soluble amyloid-beta (Aβ) oligomers"))

        findings, _ = fixtures()
        findings[0]["quote"] = "AD progression correlated with amyloid plaques in this cohort."
        graph = deepcopy(self.empty)
        graph["nodes"] = [{"id": "n_ad", "label": "Alzheimer's disease", "kind": "disease"}]
        enriched = add_source_marker_nodes(
            graph,
            "AD and amyloid plaque burden were elevated.",
            findings,
            concepts=["amyloid plaque"],
            extra_texts=["Background on Alzheimer's disease (AD) in older adults."],
        )
        ad_node = next(node for node in enriched["nodes"] if node["id"] == "n_ad")
        self.assertIn("AD", ad_node.get("aliases", []))
        self.assertIn({"finding_id": findings[0]["finding_id"], "text": "AD"}, ad_node["mentions"])
        self.assertTrue(any("amyloid plaque" in node["label"].lower() for node in enriched["nodes"]))

    def test_snaps_minor_case_whitespace_and_quote_differences(self):
        findings, _ = fixtures()
        findings[0]["quote"] = "Microglia\u2019s activation reduced amyloid plaques in cortex."
        graph = build_relationship_graph(
            [
                {"id": "c1", "name": "Microglia", "kind": "cell"},
                {"id": "c2", "name": "Amyloid plaques", "kind": "pathology"},
            ],
            [
                {
                    "source": "c1",
                    "target": "c2",
                    "predicate": "associated_with",
                    "effect": "decreased",
                    "finding_id": findings[0]["finding_id"],
                    "source_mention": "microglia",
                    "target_mention": "amyloid  plaques",
                    "evidence_phrase": "microglia's activation reduced amyloid  plaques",
                    "condition_phrase": "",
                }
            ],
            {findings[0]["finding_id"]: findings[0]},
            engine.source_key,
        )
        self.assertEqual(len(graph["edges"]), 1)
        assessment = graph["edges"][0]["assessments"][0]
        self.assertEqual(assessment["source_mention"], "Microglia")
        self.assertEqual(assessment["target_mention"], "amyloid plaques")

    def test_sqlite_stage_cache_persists_across_instances(self):
        from pathlib import Path
        import tempfile
        from pipelines.qa.analysis_cache import AnalysisCache
        with tempfile.TemporaryDirectory() as tmpdir:
            db = Path(tmpdir) / "cache.sqlite3"
            cache1 = AnalysisCache(db_path=db)
            cache1.put_raw("k1", {"paragraphs": [{"text": "Cached answer"}]})
            cache2 = AnalysisCache(db_path=db)
            self.assertEqual(cache2.get_raw("k1", 60), {"paragraphs": [{"text": "Cached answer"}]})

    def test_offline_alias_sidecar_builds_and_seeds_abbreviations(self):
        import json
        from pathlib import Path
        import tempfile
        from pipelines.claims.concept_aliases import build_alias_sidecar, load_alias_sidecar

        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            docs_path = root / "documents.json"
            findings_path = root / "findings.jsonl"
            out_path = root / "concept_aliases.json"
            docs_path.write_text(json.dumps([
                {
                    "paper_id": "p1",
                    "title": "Nonsteroidal anti-inflammatory drugs (NSAIDs) in AD",
                    "abstract": "Alzheimer's disease (AD) involves neuroinflammation.",
                }
            ]), encoding="utf-8")
            findings_path.write_text(json.dumps({
                "finding_id": "f1",
                "paper_id": "p1",
                "context": {"intervention": {"value": "ibuprofen"}, "model": {"value": "unknown"}},
            }) + "\n", encoding="utf-8")
            sidecar = build_alias_sidecar(
                documents_path=docs_path, findings_path=findings_path, output_path=out_path
            )
            self.assertIn("ad", sidecar["corpus_abbreviations"])
            self.assertEqual(sidecar["paper_concepts"]["p1"], ["ibuprofen"])
            loaded = load_alias_sidecar(out_path)
            self.assertEqual(loaded["schema_version"], "concept-aliases-v1")

    def test_resolves_concept_names_and_nonbreaking_hyphens(self):
        findings, _ = fixtures()
        findings[0]["quote"] = "Patients taking non-steroidal anti-inflammatory drugs had lower Alzheimer's disease risk."
        graph = build_relationship_graph(
            [
                {"id": "c1", "name": "Alzheimer's disease", "kind": "disease"},
                {"id": "c2", "name": "NSAIDs", "kind": "intervention"},
            ],
            [
                {
                    "source": "NSAIDs",
                    "target": "Alzheimer's disease",
                    "predicate": "associated_with",
                    "effect": "decreased",
                    "finding_id": findings[0]["finding_id"],
                    "source_mention": "non\u2011steroidal anti\u2011inflammatory drugs",
                    "target_mention": "Alzheimer\u2019s disease",
                    "evidence_phrase": "non\u2011steroidal anti\u2011inflammatory drugs had lower Alzheimer\u2019s disease risk",
                    "condition_phrase": "",
                }
            ],
            {findings[0]["finding_id"]: findings[0]},
            engine.source_key,
        )
        self.assertEqual(len(graph["edges"]), 1)

    def test_collapses_duplicate_abbreviation_and_plural_nodes(self):
        findings, _ = fixtures()
        findings[0]["quote"] = "NSAIDs and non-steroidal anti-inflammatory drugs reduced AD risk."
        graph = build_relationship_graph(
            [
                {"id": "c1", "name": "AD", "kind": "disease"},
                {"id": "c2", "name": "NSAID", "kind": "intervention"},
                {"id": "c3", "name": "non-steroidal anti-inflammatory drugs", "kind": "intervention"},
            ],
            [
                {
                    "source": "c2",
                    "target": "c1",
                    "predicate": "associated_with",
                    "effect": "decreased",
                    "finding_id": findings[0]["finding_id"],
                    "source_mention": "NSAIDs",
                    "target_mention": "AD",
                    "evidence_phrase": "NSAIDs and non-steroidal anti-inflammatory drugs reduced AD risk",
                    "condition_phrase": "",
                },
                {
                    "source": "c3",
                    "target": "c1",
                    "predicate": "associated_with",
                    "effect": "decreased",
                    "finding_id": findings[0]["finding_id"],
                    "source_mention": "non-steroidal anti-inflammatory drugs",
                    "target_mention": "AD",
                    "evidence_phrase": "NSAIDs and non-steroidal anti-inflammatory drugs reduced AD risk",
                    "condition_phrase": "",
                },
            ],
            {findings[0]["finding_id"]: findings[0]},
            engine.source_key,
        )
        enriched = add_source_marker_nodes(
            graph,
            "NSAIDs and non-steroidal anti-inflammatory drugs reduced AD risk.",
            findings,
            concepts=["NSAID", "NSAIDs"],
            extra_texts=["non-steroidal anti-inflammatory drugs (NSAIDs) in AD."],
        )
        nsaid_nodes = [n for n in enriched["nodes"] if "nsaid" in n["label"].lower() or "anti-inflammatory" in n["label"].lower()]
        self.assertEqual(len(nsaid_nodes), 1)
        self.assertEqual(len(enriched["edges"]), 1)


if __name__ == "__main__":
    unittest.main()
