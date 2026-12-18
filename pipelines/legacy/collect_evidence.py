"""Collect a reviewable claim-specific paper set. Makes no LLM requests.

Run from the repository root:
    python -m pipelines.legacy.collect_evidence
"""
import argparse
import csv
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))

DEFAULT_CLAIM = "TREM2 deficiency reduces amyloid pathology."
DEFAULT_QUERIES = [
    "TREM2 deficiency amyloid pathology",
    "TREM2 loss early late disease progression",
    "TREM2 microglial barrier plaque compaction",
]
SEEDS = {
    "10.1084/jem.20142322": "Jay et al. (2015)",
    "10.1016/j.cell.2015.01.049": "Wang et al. (2015)",
    "10.1016/j.neuron.2016.05.003": "Yuan et al. (2016)",
    "10.1523/jneurosci.2110-16.2016": "Jay et al. (2017)",
}


def normalize_doi(value):
    return re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", (value or "").strip().lower())


def collect(claim, queries, documents, retriever, top_k=20, include_seeds=True):
    """Union retrieval hits; preserve duplicate IDs without counting them as studies."""
    papers, keys = [], {}

    def add(document, hit=None, seed=False):
        doi = normalize_doi(document.get("doi"))
        title = " ".join(re.findall(r"\w+", document.get("title", "").lower()))
        title_key = (title, str(document.get("year") or "")) if title else None
        key = ("doi", doi) if doi else ("title", title_key) if title_key else ("id", document["paper_id"])
        entry = keys.get(key)
        # Join a missing-DOI copy to a known-DOI paper, but never merge conflicting DOIs.
        alternate = keys.get(("title", title_key)) if title_key else None
        if entry is None and alternate and (not doi or not alternate.get("doi") or normalize_doi(alternate["doi"]) == doi):
            entry = alternate
        if entry is None:
            entry = {**document, "alias_paper_ids": [], "retrieval_hits": [], "reference_seed": False}
            papers.append(entry)
        keys[key] = entry
        if doi and not entry.get("doi"):
            entry["doi"] = document["doi"]
        if title_key:
            keys.setdefault(("title", title_key), entry)
        if document["paper_id"] not in entry["alias_paper_ids"]:
            entry["alias_paper_ids"].append(document["paper_id"])
        if hit:
            entry["retrieval_hits"].append(hit)
        entry["reference_seed"] |= seed

    for query in queries:
        for rank, document in enumerate(retriever(query, top_k=top_k), 1):
            add(document, {"query": query, "rank": rank, "score": document.get("combined_score")})
    if include_seeds:
        for document in documents:
            if normalize_doi(document.get("doi")) in SEEDS:
                add(document, seed=True)
    # Include all indexed aliases for selected papers, even if a duplicate ranked below top_k.
    for document in documents:
        doi = normalize_doi(document.get("doi"))
        if doi and ("doi", doi) in keys:
            add(document)
    papers.sort(key=lambda paper: (
        min((hit["rank"] for hit in paper["retrieval_hits"]), default=top_k + 1),
        paper.get("title", ""),
    ))
    coverage = [{"doi": doi, "reference": name,
                 "indexed_paper_ids": [doc["paper_id"] for doc in documents if normalize_doi(doc.get("doi")) == doi]}
                for doi, name in SEEDS.items()] if include_seeds else []
    return {"schema_version": "claim-collection-v1", "target_claim": claim,
            "queries": queries, "top_k_per_query": top_k, "papers": papers,
            "reference_coverage": coverage}


def save_collection(collection, output):
    output.mkdir(parents=True, exist_ok=False)  # Never overwrite a manually reviewed run.
    (output / "candidates.json").write_text(json.dumps(collection, ensure_ascii=False, indent=2), encoding="utf-8")
    fields = ["decision", "paper_id", "title", "year", "doi", "abstract", "reason"]
    with (output / "review.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        for paper in collection["papers"]:
            writer.writerow({**{key: paper.get(key, "") for key in fields}, "decision": "pending", "reason": ""})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--claim", default=DEFAULT_CLAIM)
    parser.add_argument("--query", action="append", help="Repeat to replace the default TREM2 queries.")
    parser.add_argument("--top-k", type=int, default=20)
    parser.add_argument("--output", type=Path, default=ROOT / "AD_Data/claim_studies/trem2-v1")
    parser.add_argument("--no-reference-seeds", action="store_true", help="Use for claims other than the TREM2 pilot.")
    args = parser.parse_args()
    if args.top_k < 1 or not args.claim.strip() or args.output.exists():
        parser.error("Use a nonempty claim, a positive top-k, and a new output directory.")
    from pipelines.retrieval.search import INDEX_DIR, retrieve
    index = INDEX_DIR / "documents.json"
    documents = json.loads(index.read_text(encoding="utf-8"))
    queries = args.query or DEFAULT_QUERIES
    if any(not query.strip() for query in queries):
        parser.error("Queries cannot be blank.")
    collection = collect(args.claim.strip(), queries, documents, retrieve, args.top_k, not args.no_reference_seeds)
    collection.update(created_at=datetime.now(timezone.utc).isoformat(),
                      source_index=str(index), source_index_sha256=hashlib.sha256(index.read_bytes()).hexdigest())
    save_collection(collection, args.output)
    print(f"Saved {len(collection['papers'])} unique candidates to {args.output}")
    for seed in collection["reference_coverage"]:
        if not seed["indexed_paper_ids"]:
            print(f"Missing reference: {seed['reference']} — {seed['doi']}")
    print("Review review.csv: set decision to include/exclude/uncertain; edit reason as needed.")
    print("Candidate abstracts are frozen snapshots. Correct source text upstream, then collect into a new run.")


if __name__ == "__main__":
    main()
