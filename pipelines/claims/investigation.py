"""Versioned evidence ledger and projections for an investigation snapshot.

No inference, retrieval, or scientific entailment decisions happen here. Exact
provenance and reference integrity are checked independently of model output.
"""
from copy import deepcopy
import hashlib
import json
import re

VERSION = "investigation-v1"


def identifier(kind, *parts):
    raw = json.dumps(parts, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return kind + "_" + hashlib.sha256(raw).hexdigest()[:24]


def create_investigation(question, findings, coverage=None):
    papers, passages, records = {}, {}, {}
    for original in findings:
        finding = deepcopy(original)
        fid, pid = finding["finding_id"], finding["paper_id"]
        if fid in records:
            raise ValueError(f"Duplicate investigation finding: {fid}")
        abstract = finding.get("source_abstract") or finding["quote"]
        if not finding["quote"].strip() or finding["quote"] not in abstract:
            raise ValueError(f"Investigation quote is absent from source: {fid}")
        digest = hashlib.sha256(abstract.encode("utf-8")).hexdigest()
        paper = {key: finding.get(key) for key in ("paper_id", "title", "authors", "year", "doi")}
        paper.update(abstract=abstract, abstract_sha256=digest,
                     source_scope="abstract" if finding.get("source_abstract") else "finding_excerpt_only")
        if pid in papers and papers[pid] != paper:
            raise ValueError(f"Inconsistent investigation source: {pid}")
        papers[pid] = paper
        start = abstract.index(finding["quote"])
        passage_id = identifier("passage", pid, digest, start, start + len(finding["quote"]))
        passages[passage_id] = {"id": passage_id, "paper_id": pid, "text": finding["quote"],
                                "start": start, "end": start + len(finding["quote"])}
        finding.pop("source_abstract", None)
        finding["passage_ids"] = [passage_id]
        records[fid] = finding
    return {"schema_version": VERSION,
            "id": identifier("investigation", question, sorted((p, v["abstract_sha256"]) for p, v in papers.items()), sorted(records)),
            "question": question, "scope": {"kind": "selected_corpus_evidence", "coverage": deepcopy(coverage or {}),
                "corpus_gap_search": "not_performed"},
            "papers": papers, "passages": passages, "findings": records,
            "stages": {"evidence": "complete", "synthesis": "not_started", "comparison": "not_started",
                       "candidate_assessment": "not_started", "candidate_corpus_check": "not_performed"}}


def selected_findings(record):
    """Compatibility projection; the ledger owns the exact source text."""
    result = []
    for finding in record["findings"].values():
        item = deepcopy(finding)
        item.pop("passage_ids")
        item["source_abstract"] = record["papers"][item["paper_id"]]["abstract"]
        result.append(item)
    return result


def synthesis_sources(record):
    """Full abstracts and finding references from the SAME ledger.

    Short prompt aliases remain compatible with existing model schemas. Stable
    passage IDs and source offsets live in the ledger, not in model-written prose.
    """
    sources, aliases = [], {}
    for number, paper in enumerate(record["papers"].values(), 1):
        source = {key: paper[key] for key in ("paper_id", "title", "year", "doi")}
        source["abstract_passages"] = []
        source["findings"] = [{"statement": f["statement"], "evidence_type": f["evidence_type"]}
                              for f in record["findings"].values() if f["paper_id"] == paper["paper_id"]]
        offset = 0
        for chunk in re.split(r"(?<=[.!?])\s+", paper["abstract"]):
            if not chunk.strip():
                continue
            start = paper["abstract"].index(chunk, offset)
            offset = start + len(chunk)
            stable = identifier("passage", paper["paper_id"], paper["abstract_sha256"], start, offset)
            record["passages"][stable] = {"id": stable, "paper_id": paper["paper_id"],
                                         "text": chunk, "start": start, "end": offset}
            alias = f"p{number}_s{len(source['abstract_passages']) + 1}"
            aliases[alias] = {"paper_id": paper["paper_id"], "text": chunk, "year": paper["year"]}
            source["abstract_passages"].append({"id": alias, "text": chunk})
        sources.append(source)
    return sources, aliases


def complete_investigation(record, result):
    """Attach checked outputs; legacy fields become a projection for the UI."""
    record = deepcopy(record)
    ids = set(record["findings"])
    graph_records = {**record["findings"], **record.get("graph_evidence", {})}

    def require_findings(references):
        if not set(references) <= ids:
            raise ValueError("Investigation output references unavailable findings.")

    narrative = deepcopy(result.get("narrative"))
    if narrative:
        for paragraph in narrative["paragraphs"]:
            if not set(paragraph["paper_ids"]) <= set(record["papers"]):
                raise ValueError("Investigation answer references unavailable papers.")
            if paragraph.get("supporting_passages"):
                paragraph["passage_ids"] = []
            for support in paragraph.get("supporting_passages", []):
                paper = record["papers"].get(support["paper_id"])
                text = support["text"]
                if not paper or not text.strip() or text not in paper["abstract"]:
                    raise ValueError("Investigation answer passage is absent from source.")
                start = paper["abstract"].index(text)
                pid = identifier("passage", paper["paper_id"], paper["abstract_sha256"], start, start + len(text))
                record["passages"][pid] = {"id": pid, "paper_id": paper["paper_id"], "text": text,
                                           "start": start, "end": start + len(text)}
                paragraph["passage_ids"].append(pid)
            if paragraph.get("supporting_passages") and set(paragraph["paper_ids"]) != {
                    item["paper_id"] for item in paragraph["supporting_passages"]}:
                raise ValueError("Investigation answer papers disagree with passages.")
    groups = deepcopy(result.get("groups", []))
    for group in groups:
        require_findings(m["finding_id"] for m in group["members"])
        for field in ("uncertainties", "research_directions", "answer_links", "evidence_summary", "temporal_summary"):
            for item in group.get(field, []):
                require_findings(item["finding_ids"])
    graph = deepcopy(result["relationship_graph"])
    for item in graph["evidence"]:
        original = graph_records.get(item["finding_id"])
        if original is None:
            raise ValueError("Graph references an unavailable source passage or finding.")
        for key in ("paper_id", "quote", "statement", "context", "evidence_type"):
            if item[key] != original[key]:
                raise ValueError("Investigation graph evidence differs from ledger.")
    nodes = {node["id"] for node in graph["nodes"]}
    for edge in graph["edges"]:
        if not set(edge["finding_ids"]) <= set(graph_records):
            raise ValueError("Graph relationship references unavailable evidence.")
        if edge["source"] not in nodes or edge["target"] not in nodes:
            raise ValueError("Investigation graph has unavailable concept endpoints.")
    discovery = deepcopy(result.get("discovery", {"state": "unavailable", "explanation": "Not assessed."}))
    record["stages"].update(synthesis="complete" if narrative else "not_started",
                            comparison="failed" if graph.get("extraction_status") == "failed" else "complete",
                            candidate_assessment=discovery["state"])
    record["outputs"] = {"narrative": narrative, "groups": groups,
                          "relationship_graph": graph, "discovery": discovery}
    result["investigation"] = record
    result["evidence"] = selected_findings(record)
    result.update(deepcopy(record["outputs"]))
    return result


def graph_passages(record):
    """Passage-backed graph evidence; never relabel these as extracted findings.

    Compatibility transport uses finding_id as an evidence key; record_kind and
    passage_id distinguish passages. Context remains unknown unless represented
    in a linked extracted finding, which the inspector can show separately.
    """
    synthesis_sources(record)
    result = {}
    for passage in record["passages"].values():
        # Selected quote spans can overlap the sentence ledger. Keep sentence
        # passages plus their exact existing finding links, not duplicate spans.
        paper = record["papers"][passage["paper_id"]]
        if passage["text"] not in re.split(r"(?<=[.!?])\s+", paper["abstract"]):
            continue
        linked = [f["finding_id"] for f in record["findings"].values()
                  if f["paper_id"] == paper["paper_id"] and
                  (f["quote"] in passage["text"] or passage["text"] in f["quote"])]
        entry = {key: paper[key] for key in ("paper_id", "title", "authors", "year", "doi")}
        entry.update(finding_id=passage["id"], passage_id=passage["id"], record_kind="source_passage",
                     linked_finding_ids=linked, statement=passage["text"], quote=passage["text"],
                     context={key: "unknown" for key in ("population", "model", "disease_stage", "intervention", "method", "outcome")},
                     evidence_type="unclassified_source_passage", review_status="pending")
        # Explicit hypotheses cannot be used to establish observed effects.
        if re.search(r"\b(hypothes(?:is|ize|ise)|we propose|we speculate)\b", passage["text"], re.I):
            entry["evidence_type"] = "proposed_hypothesis"
        result[passage["id"]] = entry
    record["graph_evidence"] = result
    return list(result.values())
