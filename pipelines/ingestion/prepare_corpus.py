"""Build a local, provenance-preserving PDF corpus. No network calls."""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import re
import sys
import unicodedata
from collections import Counter
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import quote

import pymupdf
import pypdf
from pypdf import PdfReader

VERSION = "0.2.0"
ROOT = Path(__file__).resolve().parents[2]
FIELDS = [
    "paper_id", "relative_path", "file_sha256", "year_bucket", "title", "authors",
    "year", "doi", "abstract", "abstract_pdf_page", "title_source", "authors_source",
    "abstract_method", "quality_flags", "review_status", "notes",
]


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def write_csv(path: Path, rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows({key: row.get(key, "") for key in FIELDS} for row in rows)


def normalized_key(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKC", text).lower()).strip()


def clean_text(text: str) -> tuple[str, list[str]]:
    """Return searchable text while preserving untouched page text separately."""
    flags: list[str] = []
    original = text
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"(?<=\w)\u00ad\s*(?=\w)", "", text)
    text = text.replace("\u00ad", "")
    text = re.sub(r"(?<=[a-z])-\s+(?=[a-z])", "", text)
    repairs = [
        (r"(?i)amyloid\s*-\s*b\b", "amyloid-β"),
        (r"(?i)\bb\s*-\s*amyloid\b", "β-amyloid"),
        (r"(?i)\bb\s*-\s*secretase\b", "β-secretase"),
        (r"(?i)\bc\s*-\s*secretase\b", "γ-secretase"),
        (r"(?i)\bA\s*(?:/H9252|\x01)", "Aβ"),
        (r"(?i)(?<=amyloid-)\s*(?:/H9252|\x01)", "β"),
        (r"(?i)(?<![A-Za-z])(?:/H9252|\x01)", "β"),
    ]
    for pattern, replacement in repairs:
        changed = re.sub(pattern, replacement, text)
        if changed != text:
            flags.append("biomedical_symbol_repair")
            text = changed
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
    text = re.sub(r"\s+([,.;:!?%)\]])", r"\1", text)
    text = re.sub(r"([\[(])\s+", r"\1", text)
    text = re.sub(r"\s*([’'])\s*", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    if any(char in original for char in "ﬁﬂﬀﬃﬄ"):
        flags.append("ligature_normalized")
    if text != re.sub(r"\s+", " ", original).strip() and "biomedical_symbol_repair" not in flags:
        flags.append("typography_normalized")
    return text, sorted(set(flags))


def page_blocks(page) -> list[dict]:
    output = []
    for block in page.get_text("dict").get("blocks", []):
        if "lines" not in block:
            continue
        spans = [span for line in block["lines"] for span in line.get("spans", []) if span.get("text", "").strip()]
        text = " ".join(span["text"] for span in spans).strip()
        if text:
            output.append({
                "bbox": tuple(block["bbox"]), "text": text,
                "max_font": max(span["size"] for span in spans),
                "avg_font": sum(span["size"] for span in spans) / len(spans),
            })
    return output


def filename_hint(path: Path) -> str:
    return re.sub(r"^\d+\.?\s*", "", path.stem).strip(" ._-")


def extract_title(path: Path, page, blocks: list[dict], metadata: dict) -> tuple[str, str, dict | None]:
    meta_title, _ = clean_text(metadata.get("/Title", ""))
    generic = re.compile(r"(?i)^(untitled|microsoft word|article|full text|elsevier|springer)")
    hint = normalized_key(filename_hint(path))
    height = page.rect.height
    max_font = max((block["max_font"] for block in blocks), default=1)
    candidates = []
    for index, block in enumerate(blocks):
        x0, y0, x1, y1 = block["bbox"]
        cleaned, _ = clean_text(block["text"])
        if y0 > height * 0.48 or not (15 <= len(cleaned) <= 350):
            continue
        if re.search(r"(?i)contents lists|journal homepage|doi:|available online|copyright", cleaned):
            continue
        combined = cleaned
        combined_box = block
        if index + 1 < len(blocks):
            nxt = blocks[index + 1]
            if abs(nxt["max_font"] - block["max_font"]) < 0.7 and -5 <= nxt["bbox"][1] - y1 < 12:
                next_text, _ = clean_text(nxt["text"])
                combined = f"{cleaned} {next_text}"
                combined_box = {**block, "bbox": (x0, y0, max(x1, nxt["bbox"][2]), nxt["bbox"][3]), "text": combined}
        similarity = SequenceMatcher(None, normalized_key(combined), hint).ratio()
        if re.fullmatch(r"[A-Z\s]+", cleaned) and len(cleaned.split()) <= 4 and similarity < 0.75:
            continue
        score = similarity * 3 + block["max_font"] / max_font + min(len(combined.split()), 18) / 25
        candidates.append((score, combined, combined_box))
    if len(meta_title) >= 20 and not generic.search(meta_title):
        match = max(blocks, key=lambda b: SequenceMatcher(None, normalized_key(meta_title), normalized_key(b["text"])).ratio())
        meta_score = SequenceMatcher(None, normalized_key(meta_title), hint).ratio() * 3 + 1
        candidates.append((meta_score, meta_title, match, "pdf_metadata"))
    candidates = [item if len(item) == 4 else (*item, "page_layout") for item in candidates]
    if not candidates:
        fallback, _ = clean_text(filename_hint(path))
        return fallback, "filename", None
    _, title, title_block, source = max(candidates, key=lambda item: item[0])
    if source == "pdf_metadata":
        meta_key = normalized_key(title)
        extensions = [item for item in candidates if item[3] == "page_layout"
                      and normalized_key(item[1]).startswith(meta_key) and len(item[1]) > len(title)]
        if extensions:
            _, title, title_block, source = max(extensions, key=lambda item: len(item[1]))
    selected_similarity = SequenceMatcher(None, normalized_key(title), hint).ratio()
    clean_hint, _ = clean_text(filename_hint(path))
    if selected_similarity < 0.40 and len(clean_hint.split()) >= 6:
        title, source = clean_hint, "filename"
    return title, source, title_block


def extract_authors(page, blocks: list[dict], title_block: dict | None, abstract_y: float | None) -> tuple[str, str]:
    if not title_block:
        return "", "missing"
    width = page.rect.width
    title_bottom = title_block["bbox"][3]
    limit = abstract_y if abstract_y is not None else page.rect.height * 0.55
    chosen = []
    affiliation = re.compile(r"(?i)department|university|institute|hospital|laboratory|school|centre|center|correspond")
    for block in sorted(blocks, key=lambda b: (b["bbox"][1], b["bbox"][0])):
        x0, y0, _, _ = block["bbox"]
        if y0 < title_bottom - 3 or y0 >= limit or x0 > width * 0.58:
            continue
        value, _ = clean_text(block["text"])
        if affiliation.search(value):
            if chosen:
                break
            continue
        if chosen and y0 - chosen[-1]["bbox"][3] > 18:
            break
        if re.search(r"[A-Za-z]", value) and not re.search(r"(?i)^abstract|^summary|received|accepted", value):
            chosen.append({**block, "clean": value})
    if not chosen:
        return "", "missing"
    text = " ".join(block["clean"] for block in chosen)
    text = re.sub(r"(?<=[A-Za-zÀ-ž])\d+(?:,\d+)*\*?", "", text)
    text = re.sub(r"[∗*†‡]", "", text)
    text = re.sub(r"\s+", " ", text).strip(" ,;")
    return text, "page_layout"


def labeled_abstract(page, blocks: list[dict], raw_page_text: str) -> tuple[str, float, str] | None:
    width = page.rect.width
    headings = re.compile(r"(?i)\b(?:a\s*b\s*s\s*t\s*r\s*a\s*c\s*t|summary)\b\s*[|:.-]?")
    stops = re.compile(r"(?i)^(?:key\s*words?|(?:1[. ]+)?introduction|background|contents)\b")
    ordered = sorted(blocks, key=lambda b: (b["bbox"][1], b["bbox"][0]))
    for index, block in enumerate(ordered):
        plain = re.sub(r"\s+", " ", block["text"]).strip()
        match = headings.search(plain)
        if not match or block["bbox"][1] > page.rect.height * 0.7:
            continue
        heading = re.sub(r"\s+", "", match.group(0)).lower()
        if "summary" in heading:
            raw_match = re.search(r"(?ims)^\s*Summary\s*$\s*(.+?)(?=^\s*Introduction\s*$)", raw_page_text)
            if raw_match:
                cleaned, _ = clean_text(raw_match.group(1))
                if len(cleaned) >= 100:
                    return cleaned, block["bbox"][1], "labeled_summary_raw_order"
            hits = page.search_for("Summary")
            if hits:
                rect = hits[0]
                stop_y = page.rect.height * 0.92
                for stop in page.search_for("Introduction"):
                    if stop.y0 > rect.y1 and stop.x0 < width * 0.55:
                        stop_y = stop.y0
                        break
                raw = page.get_text("text", clip=pymupdf.Rect(max(0, rect.x0 - 5), rect.y1, width / 2, stop_y), sort=True)
                cleaned, _ = clean_text(raw)
                if len(cleaned) >= 100:
                    return cleaned, rect.y0, "labeled_summary_column"
        remainder = plain[match.end():].strip()
        if len(remainder) >= 100:
            cleaned, _ = clean_text(remainder)
            return cleaned, block["bbox"][1], "inline_labeled_abstract"
        pieces = []
        last_bottom = block["bbox"][3]
        heading_x = block["bbox"][0]
        for nxt in ordered[index + 1:]:
            x0, y0, _, _ = nxt["bbox"]
            next_text = re.sub(r"\s+", " ", nxt["text"]).strip()
            if y0 < block["bbox"][1] - 2:
                continue
            if stops.search(next_text) and y0 >= last_bottom - 2:
                break
            if heading_x > width * 0.25 and x0 < heading_x - 20:
                continue
            if stops.search(next_text):
                break
            copyright_match = re.search(r"(?i)©|copyright|all rights reserved", next_text)
            if copyright_match:
                next_text = next_text[:copyright_match.start()].strip()
                if len(next_text) >= 40:
                    pieces.append(next_text)
                break
            if len(next_text) >= 40:
                pieces.append(next_text)
                last_bottom = max(last_bottom, nxt["bbox"][3])
        cleaned, _ = clean_text(" ".join(pieces))
        if len(cleaned) >= 100:
            return cleaned, block["bbox"][1], "labeled_abstract"
    return None


def unheaded_abstract(page, blocks: list[dict], title_block: dict | None) -> tuple[str, float, str] | None:
    if not title_block:
        return None
    width = page.rect.width
    title_bottom = title_block["bbox"][3]
    exclusions = re.compile(r"(?i)department|university|institute|hospital|correspond|figure\s+\d|introduction")
    candidates = []
    for block in blocks:
        x0, y0, _, _ = block["bbox"]
        value, _ = clean_text(block["text"])
        if y0 <= title_bottom or y0 > page.rect.height * 0.7 or len(value) < 500:
            continue
        if x0 > width * 0.48 or exclusions.search(value):
            continue
        candidates.append((y0, value))
    if not candidates:
        return None
    y0, value = min(candidates, key=lambda item: item[0])
    return value, y0, "unheaded_first_page_summary"


def recover_unheaded_from_raw(raw: str, candidate: str, blocks: list[dict], abstract_y: float) -> str | None:
    """Prefer reading-order text when layout blocks have collapsed word spacing."""
    raw_clean, _ = clean_text(raw)
    candidate_clean, _ = clean_text(candidate)
    def compact_map(value: str) -> tuple[str, list[int]]:
        chars, positions = [], []
        for index, char in enumerate(value.casefold()):
            if char.isalnum():
                chars.append(char)
                positions.append(index)
        return "".join(chars), positions

    compact_raw, raw_positions = compact_map(raw_clean)
    compact_candidate, _ = compact_map(candidate_clean)
    start_compact = compact_raw.find(compact_candidate[:60])
    if start_compact < 0:
        return None
    start = raw_positions[start_compact]
    abstract_block = min(blocks, key=lambda block: abs(block["bbox"][1] - abstract_y))
    x0, _, _, bottom = abstract_block["bbox"]
    following = []
    for block in blocks:
        bx0, by0, _, _ = block["bbox"]
        value, _ = clean_text(block["text"])
        if by0 > bottom and abs(bx0 - x0) < 35 and len(value) >= 150:
            following.append((by0, value))
    stop = len(raw_clean)
    for _, value in sorted(following):
        compact_anchor, _ = compact_map(value)
        position = compact_raw.find(compact_anchor[:45], start_compact + 60)
        if position >= 0:
            stop = raw_positions[position]
            break
    recovered = raw_clean[start:stop].strip()
    if len(recovered) < 100 or len(recovered) > len(candidate_clean) * 1.45:
        return None
    return recovered


def extract_pdf(path: Path, entry: dict) -> tuple[dict, dict]:
    row = {**entry, "title": "", "authors": "", "year": "", "doi": "", "abstract": "",
           "abstract_pdf_page": "", "title_source": "", "authors_source": "",
           "abstract_method": "", "quality_flags": "", "review_status": "pending", "notes": ""}
    flags = []
    try:
        reader = PdfReader(path)
        metadata = {str(k): str(v) for k, v in (reader.metadata or {}).items()}
        pages = []
        for number, pdf_page in enumerate(reader.pages, 1):
            raw = pdf_page.extract_text() or ""
            cleaned, page_flags = clean_text(raw)
            pages.append({"pdf_page": number, "text_raw": raw, "text_clean": cleaned, "normalization_flags": page_flags})
        layout = pymupdf.open(path)
        first = layout[0]
        blocks = page_blocks(first)
        title, title_source, title_block = extract_title(path, first, blocks, metadata)
        abstract_data = labeled_abstract(first, blocks, pages[0]["text_raw"]) or unheaded_abstract(first, blocks, title_block)
        abstract_y = abstract_data[1] if abstract_data else None
        authors, authors_source = extract_authors(first, blocks, title_block, abstract_y)
        front = "\n".join(page["text_clean"] for page in pages[:2])
        doi_values = list(dict.fromkeys(value.rstrip(".,;)") for value in re.findall(r"10\.\d{4,9}/[^\s<>\"]+", front)))
        edge_text = " ".join(block["text"] for block in blocks
                             if block["bbox"][1] < first.rect.height * 0.20
                             or block["bbox"][1] > first.rect.height * 0.82)
        edge_years = re.findall(r"\b(?:19|20)\d{2}\b", edge_text)
        years = re.findall(r"\b(?:19|20)\d{2}\b", first.get_text("text"))
        year = Counter(edge_years).most_common(1)[0][0] if edge_years else (Counter(years).most_common(1)[0][0] if years else "")
        row.update(title=title, authors=authors, year=years[0] if years else "",
                   doi=doi_values[0] if len(doi_values) == 1 else "", title_source=title_source,
                   authors_source=authors_source)
        row["year"] = year
        if abstract_data:
            abstract, abstract_y_value, method = abstract_data
            if method.startswith("unheaded"):
                recovered = recover_unheaded_from_raw(pages[0]["text_raw"], abstract, blocks, abstract_y_value)
                if recovered:
                    abstract = recovered
                    method = "unheaded_summary_recovered_from_raw_order"
            clean_abstract, abstract_flags = clean_text(abstract)
            row.update(abstract=clean_abstract, abstract_pdf_page=1, abstract_method=method)
            flags.extend(abstract_flags)
            if method.startswith("unheaded"):
                flags.append("unheaded_abstract")
        else:
            flags.append("missing_abstract")
        if title_source == "filename":
            flags.append("title_from_filename")
        title_similarity = SequenceMatcher(None, normalized_key(row["title"]), normalized_key(filename_hint(path))).ratio()
        if title_similarity < 0.55:
            flags.append("low_title_filename_similarity")
        if not authors:
            flags.append("missing_authors")
        if not row["year"]:
            flags.append("missing_year")
        else:
            bounds = {
                "2000-2005": (1999, 2006), "2005-2010": (2004, 2011),
                "2010-2015": (2009, 2016), "2015-2020": (2014, 2021),
                "2020-now": (2019, datetime.now().year),
            }
            low, high = bounds.get(row["year_bucket"], (0, 9999))
            if not low <= int(row["year"]) <= high:
                flags.append("year_outside_bucket")
        if not row["doi"]:
            flags.append("missing_or_ambiguous_doi")
        if len(doi_values) > 1:
            flags.append("multiple_doi_candidates")
        if any("�" in page["text_raw"] or re.search(r"/H\d{3,}", page["text_raw"]) for page in pages[:2]):
            flags.append("text_encoding_corruption")
        if sum(len(page["text_raw"].strip()) for page in pages) < 100:
            flags.append("needs_ocr")
        row["quality_flags"] = ";".join(sorted(set(flags)))
        if any(flag in flags for flag in ("missing_abstract", "missing_year", "needs_ocr",
                                          "text_encoding_corruption", "year_outside_bucket",
                                          "low_title_filename_similarity")):
            row["review_status"] = "needs_fix"
        row["notes"] = "Automated extraction; researcher review required. Raw and cleaned page text preserved."
        document = {"paper_id": row["paper_id"], "metadata": metadata, "doi_candidates": doi_values,
                    "pages": pages, "first_page_blocks": blocks}
        layout.close()
        return row, document
    except Exception as exc:
        row.update(review_status="needs_fix", quality_flags="extraction_failure",
                   notes=f"extraction_failure: {type(exc).__name__}: {exc}")
        return row, {"paper_id": row["paper_id"], "error": row["notes"], "pages": []}


def review_html(output: Path, rows: list[dict]) -> None:
    cards = []
    for row in rows:
        source = "../../../" + quote(row["relative_path"], safe="/") + "#page=1"
        fields = "".join(f"<dt>{html.escape(key)}</dt><dd>{html.escape(str(row.get(key, '')))}</dd>"
                         for key in FIELDS if key != "abstract")
        cards.append(f'<article><h2>{html.escape(row["title"] or row["relative_path"])}</h2>'
                     f'<a href="{source}">Open original PDF</a><dl>{fields}</dl>'
                     f'<h3>Abstract candidate</h3><pre>{html.escape(row["abstract"])}</pre></article>')
    (output / "review.html").write_text('<!doctype html><meta charset="utf-8"><title>Crossbranch corpus review</title>'
        '<style>body{max-width:1000px;margin:40px auto;font:16px system-ui;padding:0 24px}article{border-top:2px solid #567;margin-top:40px;padding-top:20px}pre{white-space:pre-wrap;background:#f4f6f8;padding:16px}dt{font-weight:bold}dd{overflow-wrap:anywhere;margin-bottom:10px}</style>'
        '<h1>Crossbranch corpus review</h1><p>Automated candidates. Compare with the original PDF before marking verified. '
        'Raw page text remains in each paper JSON; this page shows cleaned searchable text.</p>' + "".join(cards), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--selection", type=Path, help="Text file with repository-relative PDF paths")
    group.add_argument("--all", action="store_true", help="Process one canonical file per unique PDF hash")
    parser.add_argument("--output", type=Path, required=True, help="New directory inside AD_Data/processed")
    args = parser.parse_args()
    output = args.output.resolve()
    local_root = (ROOT / "AD_Data/processed").resolve()
    if not output.is_relative_to(local_root) or output == local_root:
        parser.error("Output must be a new subdirectory of AD_Data/processed.")
    output.mkdir(parents=True, exist_ok=False)

    inventory = []
    for path in sorted((ROOT / "AD_Data/papers").rglob("*.pdf")):
        sha = digest(path)
        inventory.append({"paper_id": "paper_" + sha, "relative_path": path.relative_to(ROOT).as_posix(),
                          "file_sha256": sha, "year_bucket": path.parent.name, "bytes": path.stat().st_size})
    by_hash: dict[str, list[dict]] = {}
    for item in inventory:
        by_hash.setdefault(item["file_sha256"], []).append(item)
    duplicates = [items for items in by_hash.values() if len(items) > 1]
    lookup = {item["relative_path"]: item for item in inventory}
    if args.all:
        selected_entries = [items[0] for items in by_hash.values()]
        selected_entries.sort(key=lambda item: item["relative_path"])
        selection_source = "all_unique_pdf_hashes"
    else:
        selection = [line.strip() for line in args.selection.read_text(encoding="utf-8-sig").splitlines()
                     if line.strip() and not line.startswith("#")]
        if len(set(selection)) != len(selection):
            parser.error("Selection contains duplicate paths.")
        try:
            selected_entries = [lookup[name] for name in selection]
        except KeyError as exc:
            parser.error(f"Selected path is not an inventoried PDF: {exc.args[0]}")
        selection_source = args.selection.as_posix()

    rows = []
    for entry in selected_entries:
        path = ROOT / entry["relative_path"]
        row, document = extract_pdf(path, entry)
        rows.append(row)
        write_json(output / f'{row["paper_id"]}.pages.json', document)
    write_json(output / "inventory.json", inventory)
    write_json(output / "duplicates.json", duplicates)
    write_json(output / "manifest.auto.json", rows)
    write_csv(output / "manifest.review.csv", rows)
    review_queue = [row for row in rows if row["review_status"] == "needs_fix"]
    write_csv(output / "review_queue.csv", review_queue)
    spot_check = []
    for bucket in sorted({row["year_bucket"] for row in rows}):
        eligible = sorted((row for row in rows if row["year_bucket"] == bucket and row["review_status"] == "pending"),
                          key=lambda row: row["paper_id"])
        spot_check.extend(eligible[:2])
    write_csv(output / "spot_check.csv", spot_check)
    flag_counts = Counter(flag for row in rows for flag in row["quality_flags"].split(";") if flag)
    validation = {
        "inventory_files": len(inventory), "unique_pdf_hashes": len(by_hash), "processed_records": len(rows),
        "exact_duplicate_groups": len(duplicates), "abstract_candidates": sum(bool(row["abstract"]) for row in rows),
        "needs_fix": sum(row["review_status"] == "needs_fix" for row in rows), "verified_records": 0,
        "quality_flag_counts": dict(sorted(flag_counts.items())),
    }
    write_json(output / "validation.json", validation)
    write_json(output / "run.json", {
        "pipeline_version": VERSION, "python_version": sys.version,
        "pypdf_version": pypdf.__version__, "pymupdf_version": pymupdf.__version__,
        "created_at_utc": datetime.now(timezone.utc).isoformat(), "script_sha256": digest(Path(__file__)),
        "selection_source": selection_source, "network_used": False,
    })
    review_html(output, rows)
    print(json.dumps({"output": str(output), **validation}))


if __name__ == "__main__":
    main()
