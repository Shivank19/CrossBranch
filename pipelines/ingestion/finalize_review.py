"""Merge researcher review files and freeze a retrieval-ready corpus snapshot."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import shutil
import sys
from collections import Counter
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path


PROTECTED = ("paper_id", "relative_path", "file_sha256", "year_bucket")
EDITABLE = ("title", "authors", "year", "doi", "abstract", "abstract_pdf_page")


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        return list(reader.fieldnames or []), list(reader)


def write_csv(path: Path, fields: list[str], rows: list[dict[str, str]]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows({field: row.get(field, "") for field in fields} for row in rows)


def normalize_doi(value: str) -> str:
    value = (value or "").strip()
    value = re.sub(r"(?i)^https?://(?:dx\.)?doi\.org/", "", value)
    value = re.sub(r"(?i)^doi\s*:\s*", "", value)
    return value.rstrip(".,;: ").lower()


def append_note(existing: str, addition: str) -> str:
    existing = (existing or "").strip()
    addition = addition.strip()
    if not addition or addition.lower() in existing.lower():
        return existing
    return f"{existing} {addition}".strip()


def normalized_text(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "")).strip()


def similarity(left: str, right: str) -> float:
    return SequenceMatcher(None, normalized_text(left), normalized_text(right)).ratio()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corpus-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--update-master", action="store_true")
    args = parser.parse_args()

    corpus_dir = args.corpus_dir.resolve()
    output_dir = args.output_dir.resolve()
    manifest_path = corpus_dir / "manifest.review.csv"
    queue_path = corpus_dir / "review_queue.csv"
    spot_path = corpus_dir / "spot_check.csv"
    sources = {"manifest": manifest_path, "review_queue": queue_path, "spot_check": spot_path}

    if output_dir.exists():
        raise FileExistsError(f"Output directory already exists: {output_dir}")

    tables = {name: read_csv(path) for name, path in sources.items()}
    fields, original_rows = tables["manifest"]
    if not fields:
        raise ValueError("Master manifest has no header")
    for name in ("review_queue", "spot_check"):
        if tables[name][0] != fields:
            raise ValueError(f"{name} header does not match manifest")

    master = {row["paper_id"]: dict(row) for row in original_rows}
    if len(master) != len(original_rows):
        raise ValueError("Duplicate paper_id in master manifest")

    reviewed_ids: set[str] = set()
    merge_changes: Counter[str] = Counter()
    review_sources: Counter[str] = Counter()
    for source_name in ("review_queue", "spot_check"):
        for reviewed in tables[source_name][1]:
            paper_id = reviewed.get("paper_id", "")
            if paper_id in reviewed_ids:
                raise ValueError(f"paper_id appears in both review files: {paper_id}")
            if paper_id not in master:
                raise ValueError(f"Unknown paper_id in {source_name}: {paper_id}")
            current = master[paper_id]
            for field in PROTECTED:
                if reviewed.get(field, "") != current.get(field, ""):
                    raise ValueError(f"Protected field changed for {paper_id}: {field}")
            for field in EDITABLE:
                if reviewed.get(field, "") != current.get(field, ""):
                    merge_changes[field] += 1
                current[field] = reviewed.get(field, "")

            raw_status = (reviewed.get("review_status") or "").strip()
            status_key = raw_status.lower()
            if status_key == "needs_fix":
                current["review_status"] = "needs_fix"
            elif status_key == "verified" or status_key.startswith("fixed") or status_key.startswith("verified"):
                current["review_status"] = "verified"
                if status_key != "verified":
                    current["notes"] = append_note(
                        reviewed.get("notes", ""), f"Human review: {raw_status}."
                    )
            else:
                raise ValueError(f"Unrecognized review_status for {paper_id}: {raw_status!r}")
            if status_key == "needs_fix":
                current["notes"] = reviewed.get("notes", "")
            reviewed_ids.add(paper_id)
            review_sources[source_name] += 1

    for paper_id, row in master.items():
        if paper_id not in reviewed_ids:
            if (row.get("review_status") or "").strip().lower() != "pending":
                raise ValueError(f"Unexpected unreviewed status for {paper_id}: {row.get('review_status')!r}")
            row["review_status"] = "auto_accepted"
            row["notes"] = append_note(
                row.get("notes", ""),
                "Passed automatic checks and accepted for prototype retrieval after the spot-check gate; not individually researcher-verified.",
            )

    doi_normalizations = 0
    for row in master.values():
        before = row.get("doi", "")
        after = normalize_doi(before)
        if before != after:
            doi_normalizations += 1
        row["doi"] = after

    merged_rows = [master[row["paper_id"]] for row in original_rows]
    status_counts = Counter(row["review_status"] for row in merged_rows)
    invalid_dois = [
        row["paper_id"] for row in merged_rows
        if row.get("doi") and not re.fullmatch(r"10\.\d{4,9}/\S+", row["doi"])
    ]
    missing_required = {
        field: [row["paper_id"] for row in merged_rows if not (row.get(field) or "").strip()]
        for field in ("paper_id", "relative_path", "file_sha256", "title")
    }
    missing_required = {field: ids for field, ids in missing_required.items() if ids}
    retrieval_rows = [
        row for row in merged_rows
        if row["review_status"] in {"verified", "auto_accepted"}
        and (row.get("title") or "").strip()
        and (row.get("abstract") or "").strip()
    ]
    unresolved_ids = [row["paper_id"] for row in merged_rows if row["review_status"] == "needs_fix"]
    excluded_ids = [row["paper_id"] for row in merged_rows if row not in retrieval_rows]

    spot_similarities = []
    original_by_id = {row["paper_id"]: row for row in original_rows}
    for reviewed in tables["spot_check"][1]:
        original = original_by_id[reviewed["paper_id"]]
        spot_similarities.append({
            "paper_id": reviewed["paper_id"],
            "title_similarity": round(similarity(original.get("title", ""), reviewed.get("title", "")), 4),
            "abstract_similarity": round(similarity(original.get("abstract", ""), reviewed.get("abstract", "")), 4),
            "year_match": original.get("year", "").strip() == reviewed.get("year", "").strip(),
        })

    errors = []
    if missing_required:
        errors.append(f"Missing required fields: {missing_required}")
    if invalid_dois:
        errors.append(f"Invalid DOI values: {invalid_dois}")
    expected_needs_fix = sum(
        (row.get("review_status") or "").strip().lower() == "needs_fix"
        for name in ("review_queue", "spot_check") for row in tables[name][1]
    )
    expected_verified = len(reviewed_ids) - expected_needs_fix
    expected_auto_accepted = len(merged_rows) - len(reviewed_ids)
    if len(merged_rows) != len(original_rows):
        errors.append(f"Record count changed from {len(original_rows)} to {len(merged_rows)}")
    if status_counts.get("verified") != expected_verified:
        errors.append(
            f"Expected {expected_verified} verified records, found {status_counts.get('verified', 0)}"
        )
    if status_counts.get("auto_accepted") != expected_auto_accepted:
        errors.append(
            f"Expected {expected_auto_accepted} auto-accepted records, "
            f"found {status_counts.get('auto_accepted', 0)}"
        )
    if status_counts.get("needs_fix") != expected_needs_fix:
        errors.append(
            f"Expected {expected_needs_fix} unresolved records, found {status_counts.get('needs_fix', 0)}"
        )
    if any(not item["year_match"] for item in spot_similarities):
        errors.append("A spot-check year changed")
    if min(item["title_similarity"] for item in spot_similarities) < 0.99:
        errors.append("A spot-check title changed materially")
    if min(item["abstract_similarity"] for item in spot_similarities) < 0.94:
        errors.append("A spot-check abstract similarity is below 0.94")
    if errors:
        print(json.dumps({"passed": False, "errors": errors}, indent=2))
        return 1

    output_dir.mkdir(parents=True)
    shutil.copy2(manifest_path, output_dir / "manifest.before_merge.csv")
    shutil.copy2(queue_path, output_dir / "review_queue.reviewed.csv")
    shutil.copy2(spot_path, output_dir / "spot_check.reviewed.csv")
    merged_path = output_dir / "manifest.review.csv"
    retrieval_path = output_dir / "manifest.retrieval.csv"
    write_csv(merged_path, fields, merged_rows)
    write_csv(retrieval_path, fields, retrieval_rows)

    report = {
        "schema_version": "crossbranch-corpus-freeze-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "source_directory": str(corpus_dir),
        "record_counts": {
            "all": len(merged_rows),
            "retrieval_eligible": len(retrieval_rows),
            "excluded": len(excluded_ids),
        },
        "status_counts": dict(status_counts),
        "status_definitions": {
            "verified": "Researcher checked the bibliographic fields and abstract.",
            "auto_accepted": "Passed automatic checks and the corpus-level spot-check gate; not individually researcher-verified.",
            "needs_fix": "Unresolved extraction or metadata issue; excluded from retrieval.",
        },
        "review_sources": dict(review_sources),
        "merged_field_changes": dict(merge_changes),
        "doi_normalizations": doi_normalizations,
        "unresolved_paper_ids": unresolved_ids,
        "excluded_paper_ids": excluded_ids,
        "spot_check": {
            "records": len(spot_similarities),
            "minimum_title_similarity": min(item["title_similarity"] for item in spot_similarities),
            "minimum_abstract_similarity": min(item["abstract_similarity"] for item in spot_similarities),
            "year_matches": sum(item["year_match"] for item in spot_similarities),
        },
        "source_sha256": {name: digest(path) for name, path in sources.items()},
        "output_sha256": {
            "manifest.review.csv": digest(merged_path),
            "manifest.retrieval.csv": digest(retrieval_path),
        },
        "validation": {"passed": True, "errors": []},
    }
    (output_dir / "freeze.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (output_dir / "README.md").write_text(
        "# Crossbranch corpus freeze v1\n\n"
        "This directory preserves the reviewed full manifest and the retrieval-eligible subset.\n\n"
        "- `manifest.review.csv`: all 197 canonical records with normalized review statuses.\n"
        "- `manifest.retrieval.csv`: 196 records eligible for the first retrieval prototype.\n"
        "- `manifest.before_merge.csv`: the pre-merge master manifest.\n"
        "- `review_queue.reviewed.csv` and `spot_check.reviewed.csv`: researcher review inputs.\n"
        "- `freeze.json`: validation, provenance, counts, and SHA-256 hashes.\n\n"
        "The one `needs_fix` record is retained in the full manifest and excluded from retrieval. "
        "`auto_accepted` records passed automatic checks but were not individually researcher-verified.\n",
        encoding="utf-8",
    )

    if args.update_master:
        temporary = manifest_path.with_suffix(".csv.tmp")
        write_csv(temporary, fields, merged_rows)
        temporary.replace(manifest_path)

    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
