"""Apply a human-finalized CSV to raw findings. No LLM or embedding calls.

Writes a separate verified JSONL; raw extraction and review files remain unchanged.
"""
import argparse
import copy
import csv
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))

from pipelines.qa.answer_question import CONTEXT_FIELDS, prepare_evidence

EVIDENCE_TYPES = {"primary_research", "review_synthesis", "proposed_hypothesis", "unknown"}
STATUSES = {"verified", "rejected", "needs_fix", "pending"}


def load_inputs(findings_path, review_path, index_path):
    """Read JSONL, the finalized review CSV, and the authoritative source index."""
    findings = [json.loads(line) for line in findings_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    with review_path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        required = {"finding_id", "paper_id", "title", "year", "doi", "statement", "supporting_quote",
                    "evidence_type", "evidence_type_quote", "context_evidence", "review_status", "review_notes",
                    *CONTEXT_FIELDS}
        if not required.issubset(reader.fieldnames or []):
            raise ValueError("Final review CSV is missing required extraction/review columns.")
        reviews = list(reader)
    documents = json.loads(index_path.read_text(encoding="utf-8"))
    return findings, reviews, documents


def checked_quote(quote, abstract, label):
    """Require actual source text, without claiming that text proves an interpretation."""
    if not isinstance(quote, str) or not quote.strip() or quote not in abstract:
        raise ValueError(f"{label}: quote is empty or absent from the source abstract.")
    return quote


def apply_review(findings, reviews, documents, provenance):
    """Match stable IDs, validate approved corrections, and omit unapproved findings."""
    by_id, sources = {}, {}
    for finding in findings:
        identifier = finding.get("finding_id")
        if not isinstance(identifier, str) or not identifier or identifier in by_id:
            raise ValueError("Raw findings need unique nonempty finding IDs.")
        by_id[identifier] = finding
    for document in documents:
        identifier = document["paper_id"]
        if identifier in sources:
            raise ValueError("Source index contains duplicate paper IDs.")
        sources[identifier] = document
    verified, seen = [], set()
    counts = {status: 0 for status in STATUSES}
    for row in reviews:
        identifier = row["finding_id"]
        if identifier not in by_id or identifier in seen:
            raise ValueError("Review contains an unknown or duplicate finding ID.")
        seen.add(identifier)
        raw = by_id[identifier]
        # Source identity is not an editable scientific correction.
        for field in ("paper_id", "title", "year", "doi"):
            if row[field] != str(raw.get(field) or ""):
                raise ValueError(f"{identifier}: source identity changed in {field}.")
        status = row["review_status"].strip().lower()
        if status not in STATUSES:
            raise ValueError(f"{identifier}: unrecognized review status {status!r}.")
        counts[status] += 1
        if status != "verified":
            continue
        source = sources.get(raw["paper_id"])
        if source is None:
            raise ValueError(f"{identifier}: source paper is absent from the index.")
        abstract = source["abstract"]
        if hashlib.sha256(abstract.encode("utf-8")).hexdigest() != raw["evidence"]["abstract_sha256"]:
            raise ValueError(f"{identifier}: source abstract changed since extraction.")
        if row["supporting_quote"] != raw["evidence"]["text"]:
            raise ValueError(f"{identifier}: supporting quote changed; preserve original extraction evidence.")
        checked_quote(row["supporting_quote"], abstract, identifier)
        _, passages = prepare_evidence([source])
        support = passages.get(raw["evidence"]["passage_id"])
        if support is None or support["text"] != row["supporting_quote"]:
            raise ValueError(f"{identifier}: supporting passage ID does not match its quote.")
        statement = row["statement"].strip()
        if not statement:
            raise ValueError(f"{identifier}: approved statement is empty.")
        context = json.loads(row["context_evidence"])
        if not isinstance(context, dict) or set(context) != set(CONTEXT_FIELDS):
            raise ValueError(f"{identifier}: context must contain all six fields.")
        for field, item in context.items():
            if not isinstance(item, dict) or set(item) != {"value", "passage"}:
                raise ValueError(f"{identifier}: invalid context object for {field}.")
            value, quote = item["value"], item["passage"]
            if not isinstance(value, str) or not value.strip() or value != row[field]:
                raise ValueError(f"{identifier}: {field} differs between the column and context_evidence.")
            if value == "unknown":
                if quote != "":
                    raise ValueError(f"{identifier}: unknown {field} needs an empty passage.")
            else:
                checked_quote(quote, abstract, f"{identifier}, {field}")
        kind, type_quote = row["evidence_type"], row["evidence_type_quote"]
        if kind not in EVIDENCE_TYPES:
            raise ValueError(f"{identifier}: unsupported evidence type.")
        type_id = ""
        if kind == "unknown":
            if type_quote != "":
                raise ValueError(f"{identifier}: unknown evidence type needs an empty quote.")
        else:
            checked_quote(type_quote, abstract, f"{identifier}, evidence type")
            type_id = next((key for key, value in passages.items() if value["text"] == type_quote), None)
            if type_id is None:
                raise ValueError(f"{identifier}: evidence-type quote must match a source passage.")
        corrected = copy.deepcopy(raw)
        corrected.update(statement=statement, context=context,
                         evidence_type={"value": kind, "passage_id": type_id, "passage": type_quote},
                         review_status="verified",
                         review={**provenance, "notes": row["review_notes"],
                                 "basis": "Human-approved fidelity to the source abstract; not independent biological validation."})
        verified.append(corrected)
    counts["not_reviewed"] = len(by_id) - len(seen)
    return verified, counts


def write_verified(path, findings):
    """Atomically write the approved records to a separate JSONL output."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text("".join(json.dumps(item, ensure_ascii=False) + "\n" for item in findings), encoding="utf-8")
    temporary.replace(path)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extraction-dir", type=Path, required=True)
    parser.add_argument("--review", type=Path, help="Defaults to findings.review.final.csv inside the extraction directory.")
    parser.add_argument("--index", type=Path, default=ROOT / "AD_Data/indexes/retrieval-v1/documents.json")
    parser.add_argument("--output", type=Path, help="Defaults to findings.verified.jsonl inside the extraction directory.")
    parser.add_argument("--dry-run", action="store_true", help="Validate and report without writing.")
    args = parser.parse_args(argv)
    raw_path = args.extraction_dir / "findings.jsonl"
    review_path = args.review or args.extraction_dir / "findings.review.final.csv"
    output = args.output or args.extraction_dir / "findings.verified.jsonl"
    if output.resolve() in {path.resolve() for path in (raw_path, review_path, args.index,
                            args.extraction_dir / "findings.review.csv")}:
        parser.error("Output must be separate from the source extraction, index, and review files.")
    findings, reviews, documents = load_inputs(raw_path, review_path, args.index)
    provenance = {"source_csv": str(review_path.resolve()),
                  "source_csv_sha256": hashlib.sha256(review_path.read_bytes()).hexdigest(),
                  "raw_findings_sha256": hashlib.sha256(raw_path.read_bytes()).hexdigest()}
    verified, counts = apply_review(findings, reviews, documents, provenance)
    print("Review counts: " + json.dumps(counts, sort_keys=True))
    if args.dry_run:
        print(f"Validated {len(verified)} verified findings; no output written.")
        return
    write_verified(output, verified)
    print(f"Saved {len(verified)} verified findings to {output}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, FileNotFoundError) as error:
        raise SystemExit(f"Finalization failed: {error}") from None
