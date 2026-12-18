"""Offline checks for applying human review without changing raw extraction."""
import copy
import csv
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from pipelines.claims import finalize_findings as finalizer
from pipelines.qa.answer_question import CONTEXT_FIELDS


def fixture():
    abstract = "Treatment reduced inflammation in mice. We report an experiment."
    source = {"paper_id": "paper-1", "title": "Synthetic experiment", "year": "2020", "doi": "", "abstract": abstract}
    context = {field: {"value": "unknown", "passage": ""} for field in CONTEXT_FIELDS}
    raw = {"finding_id": "finding-1", **{key: source[key] for key in ("paper_id", "title", "year", "doi")},
           "statement": "Original statement", "context": copy.deepcopy(context),
           "evidence_type": {"value": "unknown", "passage_id": "", "passage": ""},
           "evidence": {"text": "Treatment reduced inflammation in mice.", "passage_id": "p1_s1",
                        "abstract_sha256": hashlib.sha256(abstract.encode()).hexdigest()}, "review_status": "pending"}
    context["outcome"] = {"value": "Reduced inflammation", "passage": raw["evidence"]["text"]}
    row = {"finding_id": "finding-1", **{key: source[key] for key in ("paper_id", "title", "year", "doi")},
           "statement": "Treatment reduced inflammation in mice.", "supporting_quote": raw["evidence"]["text"],
           "context_evidence": json.dumps(context), **{key: value["value"] for key, value in context.items()},
           "evidence_type": "primary_research", "evidence_type_quote": "We report an experiment.",
           "review_status": "verified", "review_notes": "Checked against abstract."}
    return raw, row, source


class FinalizeTests(unittest.TestCase):
    def test_applies_corrections_and_preserves_original(self):
        raw, row, source = fixture()
        before = copy.deepcopy(raw)
        verified, counts = finalizer.apply_review([raw], [row], [source], {"source_csv_sha256": "test"})
        self.assertEqual(raw, before)
        self.assertEqual(verified[0]["statement"], row["statement"])
        self.assertEqual(verified[0]["context"]["outcome"]["value"], "Reduced inflammation")
        self.assertEqual(verified[0]["evidence_type"]["passage_id"], "p1_s2")
        self.assertEqual(verified[0]["review_status"], "verified")
        self.assertEqual(verified[0]["finding_id"], raw["finding_id"])
        self.assertEqual(counts["verified"], 1)

    def test_only_verified_rows_are_exported(self):
        raw, row, source = fixture()
        for status in ("rejected", "pending", "needs_fix"):
            with self.subTest(status=status):
                verified, counts = finalizer.apply_review([raw], [{**row, "review_status": status}], [source], {})
                self.assertEqual(verified, [])
                self.assertEqual(counts[status], 1)
        verified, counts = finalizer.apply_review([raw], [], [source], {})
        self.assertEqual(verified, [])
        self.assertEqual(counts["not_reviewed"], 1)

    def test_duplicate_unknown_ids_and_status_are_rejected(self):
        raw, row, source = fixture()
        for rows in ([row, row], [{**row, "finding_id": "unknown"}], [{**row, "review_status": "approved"}]):
            with self.assertRaises(ValueError):
                finalizer.apply_review([raw], rows, [source], {})
        with self.assertRaises(ValueError):
            finalizer.apply_review([raw, raw], [row], [source], {})

    def test_source_identity_change_and_missing_paper_are_rejected(self):
        raw, row, source = fixture()
        with self.assertRaisesRegex(ValueError, "source identity"):
            finalizer.apply_review([raw], [{**row, "paper_id": "other"}], [source], {})
        with self.assertRaisesRegex(ValueError, "absent from the index"):
            finalizer.apply_review([raw], [row], [], {})

    def test_changed_abstract_or_fabricated_quote_is_rejected(self):
        raw, row, source = fixture()
        with self.assertRaisesRegex(ValueError, "abstract changed"):
            finalizer.apply_review([raw], [row], [{**source, "abstract": "Changed source."}], {})
        with self.assertRaisesRegex(ValueError, "supporting quote changed"):
            finalizer.apply_review([raw], [{**row, "supporting_quote": "Invented."}], [source], {})
        context = json.loads(row["context_evidence"])
        context["outcome"]["passage"] = "Invented."
        with self.assertRaisesRegex(ValueError, "absent from the source"):
            finalizer.apply_review([raw], [{**row, "context_evidence": json.dumps(context)}], [source], {})

    def test_context_columns_and_unknown_evidence_must_agree(self):
        raw, row, source = fixture()
        with self.assertRaisesRegex(ValueError, "differs between"):
            finalizer.apply_review([raw], [{**row, "population": "mice"}], [source], {})
        context = json.loads(row["context_evidence"])
        context["population"]["passage"] = raw["evidence"]["text"]
        with self.assertRaisesRegex(ValueError, "unknown population"):
            finalizer.apply_review([raw], [{**row, "context_evidence": json.dumps(context)}], [source], {})

    def test_unknown_evidence_type_requires_no_quote(self):
        raw, row, source = fixture()
        with self.assertRaisesRegex(ValueError, "unknown evidence type"):
            finalizer.apply_review([raw], [{**row, "evidence_type": "unknown"}], [source], {})

    def test_cli_writes_separate_output_and_dry_run_writes_nothing(self):
        raw, row, source = fixture()
        with TemporaryDirectory() as directory:
            root = Path(directory)
            raw_path, review_path, index_path = root / "findings.jsonl", root / "findings.review.final.csv", root / "documents.json"
            raw_path.write_text(json.dumps(raw) + "\n", encoding="utf-8")
            index_path.write_text(json.dumps([source]), encoding="utf-8")
            with review_path.open("w", encoding="utf-8-sig", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=list(row))
                writer.writeheader()
                writer.writerow(row)
            original = raw_path.read_bytes(), review_path.read_bytes(), index_path.read_bytes()
            args = ["--extraction-dir", str(root), "--index", str(index_path)]
            finalizer.main([*args, "--dry-run"])
            output = root / "findings.verified.jsonl"
            self.assertFalse(output.exists())
            finalizer.main(args)
            saved = json.loads(output.read_text())
            self.assertEqual(saved["review_status"], "verified")
            self.assertEqual(original, (raw_path.read_bytes(), review_path.read_bytes(), index_path.read_bytes()))
            with self.assertRaises(SystemExit):
                finalizer.main([*args, "--output", str(raw_path)])


if __name__ == "__main__":
    unittest.main()
