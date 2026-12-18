"""Export a source-only reference replay; no inference, retrieval or embeddings.

This is an engineering fixture, NOT a generated synthesis or discovery result.
python -m pipelines.claims.replay_investigation --output path.json
"""
import argparse
import json
from pathlib import Path

from pipelines.claims.investigation import create_investigation, complete_investigation, graph_passages
from pipelines.claims.relationship_graph import build_relationship_graph, add_source_marker_nodes


def replay():
    fixture = json.loads((Path(__file__).parent / "fixtures/trem2_reference.json").read_text(encoding="utf-8"))
    findings = fixture["evidence"]
    coverage = {"retrieved_papers": 3, "selected_papers": 3, "selected_findings": len(findings),
                "note": "Fixed developer-inspected reference; retrieval was not executed."}
    record = create_investigation(fixture["question"], findings, coverage)
    passages = graph_passages(record)
    narrative = {"paragraphs": [{"text": f["quote"], "paper_ids": [f["paper_id"]],
                  "supporting_passages": [{"paper_id": f["paper_id"], "text": f["quote"]}]} for f in findings],
                 "limitations": ["Source excerpt replay, not an LLM synthesis or expert-validated conclusion."]}
    report = next(p for p in passages if p["quote"].startswith("Here, we report that TREM2 is up-regulated"))
    definition = next(p for p in passages if p["quote"].startswith("Variants in triggering receptor"))
    for passage in (definition, report):
        narrative["paragraphs"].append({"text": passage["quote"], "paper_ids": [passage["paper_id"]],
            "supporting_passages": [{"paper_id": passage["paper_id"], "text": passage["quote"]}]})
    # Developer-inspected reference relationship, not model output or a new
    # scientific assertion. This sentence was absent from selected finding quotes.
    graph = build_relationship_graph(
        [{"id": "t", "name": "TREM2", "kind": "protein"},
         {"id": "m", "name": "myeloid cells", "kind": "cell"}],
        [{"source": "t", "target": "m", "predicate": "expressed_in", "effect": "increased",
          "finding_id": "s1", "source_mention": "TREM2", "target_mention": "myeloid cells",
          "condition_phrase": "", "evidence_phrase": report["quote"]}],
        {"s1": report}, lambda f: f["paper_id"])
    graph = add_source_marker_nodes(graph, "\n".join(p["text"] for p in narrative["paragraphs"]), passages,
                                    concepts=["TREM2", "CD33", "apolipoprotein E"])
    linked = {fid for p in graph["evidence"] for fid in p.get("linked_finding_ids", [])}
    graph["evidence"].extend(f for f in findings if f["finding_id"] in linked)
    graph["extraction_message"] = "Reference replay with one developer-inspected relationship; no model extraction was run."
    result = {"analysis_mode": "compare", "engine_version": "reference-replay-v1",
              "question": fixture["question"], "coverage": coverage, "evidence": findings,
              "groups": [], "relationship_graph": graph, "narrative": narrative,
              "limitations": narrative["limitations"],
              "discovery": {"state": "unavailable", "explanation": "Not assessed in source-only replay."}}
    result = complete_investigation(record, result)
    result["investigation"]["stages"].update(synthesis="source_replay", comparison="not_performed")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(replay(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Saved source-only reference replay to {args.output}; no inference calls.")


if __name__ == "__main__":
    main()
