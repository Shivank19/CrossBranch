"""Read-only check that curated passages exist in manually verified records."""
import csv
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parents[3]
manifest = root / "AD_Data/processed/corpus-v2/frozen-v1/manifest.retrieval.csv"
source = (root / "apps/web/src/lib/qa-mock-data.ts").read_text(encoding="utf-8")
with manifest.open(encoding="utf-8-sig", newline="") as file:
    records = {row["paper_id"]: row for row in csv.DictReader(file)}

ids = re.findall(r'paperId:\s*"([^"]+)"', source)
passages = re.findall(r'passage:\s*("(?:[^"\\]|\\.)*")', source)
assert len(ids) == len(passages) == 3
for paper_id, encoded_passage in zip(ids, passages):
    row = records[paper_id]
    assert row["review_status"] == "verified", paper_id
    assert json.loads(encoded_passage) in row["abstract"], paper_id
print("Passed: all 3 source passages exactly match manually verified abstracts.")
