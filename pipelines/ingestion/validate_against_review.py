"""Compare automated pilot output with the researcher-verified CSV."""
from __future__ import annotations

import argparse
import csv
import json
import re
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path


def key(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).lower()
    return re.sub(r"[^a-z0-9α-ω]+", " ", value).strip()


def similarity(left: str, right: str) -> float:
    return SequenceMatcher(None, key(left), key(right)).ratio()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with args.reference.open(encoding="utf-8-sig", newline="") as stream:
        reference = {row["paper_id"]: row for row in csv.DictReader(stream)}
    candidates = {row["paper_id"]: row for row in json.loads(args.candidate.read_text(encoding="utf-8"))}
    records = []
    for paper_id, expected in reference.items():
        actual = candidates.get(paper_id, {})
        records.append({
            "paper_id": paper_id,
            "title_similarity": round(similarity(expected["title"], actual.get("title", "")), 4),
            "abstract_similarity": round(similarity(expected["abstract"], actual.get("abstract", "")), 4),
            "year_match": expected["year"].strip() == str(actual.get("year", "")).strip(),
            "doi_match": expected["doi"].strip().lower() == str(actual.get("doi", "")).strip().lower(),
            "candidate_flags": actual.get("quality_flags", ""),
        })
    for record in records:
        record["accepted_flagged_exception"] = (
            "text_encoding_corruption" in record["candidate_flags"]
            and record["title_similarity"] >= 0.94 and record["year_match"]
        )
        record["automatic_pass"] = (
            record["title_similarity"] >= 0.94 and record["abstract_similarity"] >= 0.94
            and record["year_match"]
        )
    passed = all(record["automatic_pass"] or record["accepted_flagged_exception"] for record in records)
    report = {
        "passed": passed, "records": records,
        "minimum_title_similarity": min(record["title_similarity"] for record in records),
        "minimum_abstract_similarity": min(record["abstract_similarity"] for record in records),
        "year_matches": sum(record["year_match"] for record in records),
        "doi_matches": sum(record["doi_match"] for record in records),
        "automatic_passes": sum(record["automatic_pass"] for record in records),
        "flagged_exceptions": sum(record["accepted_flagged_exception"] for record in records),
    }
    args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))
    raise SystemExit(0 if passed else 1)


if __name__ == "__main__":
    main()
