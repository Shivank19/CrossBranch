from copy import deepcopy
import hashlib
import json
from multiprocessing import Value
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

CONTEXT_FIELDS = (
    "population",
    "model",
    "disease_stage",
    "intervention",
    "method",
    "outcome",
)

EFFECTS = {
    "improved",
    "worsened",
    "increased",
    "decreased",
    "associated",
    "uncertain",
}

def unique_records(rows, key):
    result = {}
    for row in rows:
        identifier = row[key]
        if identifier in result:
            raise ValueError(f"Duplicate {key}: {identifier}")
        result[identifier] = row
    return result

def build_graph(question, concepts, relations, findings, documents, excluded_ids=()):
    """Validate provenance, not scientific entailment, for supplied mappings."""
    if not question.strip():
        raise ValueError("A question is required.")

    nodes = unique_records(concepts, "id")
    stored = unique_records(findings, "finding_id")
    papers = unique_records(documents, "paper_id")
    excluded = set(excluded_ids)

    edges = {}
    evidence = {}

    for item in relations:
        source = item["source"]
        target = item["target"]

        if source not in nodes or target not in nodes or source == target:
            raise ValueError(
                "Each relationship needs two distinct known concepts."
            )

        identifier = item["finding_id"]

        if identifier in excluded or identifier not in stored:
            raise ValueError(f"Unavailable finding: {identifier}")

        finding = stored[identifier]

        if finding.get("review_status") not in {"pending", "verified"}:
            raise ValueError(f"Finding is not usable: {identifier}")

        document = papers.get(finding["paper_id"])

        if document is None:
            raise ValueError(f"Missing source paper: {identifier}")

        passage = finding["evidence"]
        quote = passage["text"]
        abstract = document["abstract"]

        digest = hashlib.sha256(
            abstract.encode("utf-8")
        ).hexdigest()

        if (
            passage.get("source_field") != "abstract"
            or not quote.strip()
            or quote not in abstract
            or digest != passage["abstract_sha256"]
        ):
            raise ValueError(
                f"Source evidence changed or is invalid: {identifier}"
            )

        # Preserve the actual perturbation and measured outcome.
        for field in ("condition_phrase", "outcome_phrase"):
            phrase = item[field]

            if (
                not isinstance(phrase, str)
                or not phrase.strip()
                or phrase not in quote
            ):
                raise ValueError(
                    f"{field} must be copied from the source excerpt."
                )

        if item["effect"] not in EFFECTS:
            raise ValueError("Unknown reported effect.")

        context = {}

        for field in CONTEXT_FIELDS:
            value = finding["context"][field]
            supporting_text = value["passage"]

            if value["value"] == "unknown":
                if supporting_text:
                    raise ValueError(
                        f"Unknown {field} must have no supporting passage."
                    )
            elif (
                not supporting_text.strip()
                or supporting_text not in abstract
            ):
                raise ValueError(
                    f"Invalid context evidence: {identifier}, {field}"
                )

            context[field] = deepcopy(value)

        evidence[identifier] = {
            "finding_id": identifier,
            "paper_id": document["paper_id"],
            "title": document["title"],
            "authors": document.get("authors"),
            "year": document.get("year"),
            "doi": document.get("doi"),
            "quote": quote,
            "abstract_sha256": digest,
            "context": context,
            "evidence_type": deepcopy(finding["evidence_type"]),
            "review_status": finding["review_status"],
        }

        # Group reports around a concept relationship.
        # Keep their conditions and effects as separate assessments.
        key = (source, target)

        if key not in edges:
            edge_id = hashlib.sha256(
                json.dumps(key).encode()
            ).hexdigest()[:16]

            edges[key] = {
                "id": f"relation_{edge_id}",
                "source": source,
                "target": target,
                "label": "reported effects on",
                "causal_arrow": False,
                "mapping_status": "proposed_example",
                "assessments": [],
            }

        assessment = {
            "finding_id": identifier,
            "condition_phrase": item["condition_phrase"],
            "outcome_phrase": item["outcome_phrase"],
            "effect": item["effect"],
        }

        if assessment not in edges[key]["assessments"]:
            edges[key]["assessments"].append(assessment)

    used = set()

    for edge in edges.values():
        used.update((edge["source"], edge["target"]))

        ids = list(
            dict.fromkeys(
                assessment["finding_id"]
                for assessment in edge["assessments"]
            )
        )

        edge["finding_ids"] = ids

        # Identical source abstracts count once.
        # This does not establish independent-study counts.
        edge["source_count"] = len(
            {evidence[identifier]["abstract_sha256"] for identifier in ids}
        )

        edge["reported_effects"] = sorted(
            {
                assessment["effect"]
                for assessment in edge["assessments"]
            }
        )

        edge["interpretation"] = (
            "Reports differ in effect; compare perturbations and "
            "experimental context. A direct contradiction is not established."
            if len(edge["reported_effects"]) > 1
            else (
                "Effect reported in the attached evidence; "
                "do not generalize beyond its context."
            )
        )

    return {
        "schema_version": "concept-graph-v1",
        "question": question,
        "scientifically_verified": False,
        "nodes": [
            deepcopy(node)
            for identifier, node in nodes.items()
            if identifier in used
        ],
        "edges": list(edges.values()),
        "evidence": evidence,
        "candidate_investigations": [],
        "limitations": [
            (
                "Relationships are explicitly mapped examples, "
                "not automatic extraction or retrieval."
            ),
            (
                "Provenance checks do not prove that an interpretation "
                "follows from a passage."
            ),
            (
                "Context labels are stored extraction output; "
                "inspect their supporting passages."
            ),
            (
                "No matched comparison, causal conclusion, "
                "or novel research gap is established."
            ),
        ],
    }


def example_graph():
    directory = ROOT / "AD_Data/findings"

    findings = [
        json.loads(line)
        for line in (
            directory / "corpus-full-v1/findings.jsonl"
        ).read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    documents = json.loads(
        (
            ROOT / "AD_Data/indexes/retrieval-v1/documents.json"
        ).read_text(encoding="utf-8")
    )

    exclusion_path = directory / "comparison_exclusions.json"

    exclusions = (
        json.loads(exclusion_path.read_text(encoding="utf-8"))
        if exclusion_path.exists()
        else {}
    )

    if not isinstance(exclusions, dict):
        raise ValueError(
            "Comparison exclusions must be an ID-to-reason mapping."
        )

    concepts = [
        {"id": "trem2", "label": "TREM2", "type": "gene"},
        {
            "id": "amyloid",
            "label": "Amyloid pathology",
            "type": "outcome",
        },
        {"id": "tau", "label": "Tau pathology", "type": "outcome"},
        {
            "id": "inflammation",
            "label": "Inflammation",
            "type": "outcome",
        },
        {
            "id": "neurodegeneration",
            "label": "Neurodegeneration",
            "type": "outcome",
        },
    ]

    relations = []

    # Source excerpt from the indexed 2015 paper.
    for target, phrase in [
        ("amyloid", "amyloid and tau pathologies"),
        ("tau", "amyloid and tau pathologies"),
        ("inflammation", "reduced inflammation"),
    ]:
        relations.append({
            "source": "trem2",
            "target": target,
            "finding_id": "finding_d54a58988f89f79ed21d",
            "condition_phrase": "AD mice deficient for TREM2",
            "outcome_phrase": phrase,
            "effect": (
                "improved"
                if target != "inflammation"
                else "decreased"
            ),
        })

    # Source excerpt from the indexed 2019 paper.
    for target, phrase in [
        ("amyloid", "Aβ pathology"),
        ("neurodegeneration", "neurodegeneration"),
    ]:
        relations.append({
            "source": "trem2",
            "target": target,
            "finding_id": "finding_56fdf3979b4de876efc3",
            "condition_phrase": "Knocking out TREM2 in 5xFAD mice",
            "outcome_phrase": phrase,
            "effect": "worsened",
        })

    return build_graph(
        question=(
            "What effects of TREM2 loss on pathology "
            "are reported in these mouse studies?"
        ),
        concepts=concepts,
        relations=relations,
        findings=findings,
        documents=documents,
        excluded_ids=exclusions,
    )


if __name__ == "__main__":
    print(
        json.dumps(
            example_graph(),
            ensure_ascii=False,
            indent=2,
        )
    )