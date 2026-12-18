"""Conservative abbreviation definitions and offline corpus concept/alias sidecar."""
from collections import Counter, defaultdict
from functools import lru_cache
import json
from pathlib import Path
import re
import unicodedata

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SIDECAR_PATH = ROOT / "AD_Data" / "findings" / "corpus-full-v1" / "concept_aliases.json"
DEFAULT_DOCUMENTS_PATH = ROOT / "AD_Data" / "indexes" / "retrieval-v1" / "documents.json"
DEFAULT_FINDINGS_PATH = ROOT / "AD_Data" / "findings" / "corpus-full-v1" / "findings.jsonl"

GREEK_TO_LATIN = {
    "α": "a",
    "β": "b",
    "γ": "g",
    "δ": "d",
    "ε": "e",
    "κ": "k",
    "μ": "m",
    "ν": "n",
    "τ": "t",
}


def _chars_match(source_char, abbr_char):
    s = source_char.casefold()
    a = abbr_char.casefold()
    return s == a or GREEK_TO_LATIN.get(a) == s


def abbreviation_definitions(text):
    pairs = []
    for match in re.finditer(r"\(([A-Za-z\u0370-\u03FF][A-Za-z0-9\u0370-\u03FF-]{1,11}s?)\)", text):
        short = match.group(1)
        has_special = any(c.isdigit() or "\u0370" <= c <= "\u03FF" for c in short)
        min_upper = 1 if has_special else 2
        if sum(c.isupper() for c in short) < min_upper:
            continue
        prefix = text[:match.start()].rstrip()
        # Resolve characters backwards; first abbreviation character must start
        # a word. Never infer aliases from co-occurrence or external knowledge.
        letters = re.sub(r"[^a-z0-9\u0370-\u03ff]", "", short.casefold())
        position = len(prefix) - 1
        valid = True
        for index in range(len(letters) - 1, -1, -1):
            while position >= 0 and (
                not _chars_match(prefix[position], letters[index])
                or (index == 0 and position > 0 and prefix[position - 1].isalnum())
            ):
                position -= 1
            if position < 0:
                valid = False
                break
            position -= 1
        if not valid:
            continue
        long = prefix[position + 1:]
        min_words = 1 if has_special else 2
        if not min_words <= len(long.split()) <= min(len(letters) + 5, len(letters) * 2) or len(long) > 90:
            continue
        if re.search(r"[.!?;\n]", long):
            continue
        pairs.append((long, short))
    return pairs


def _norm(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _extract_paper_concepts(findings_for_paper):
    concepts = []
    seen = set()
    for finding in findings_for_paper:
        ctx = finding.get("context") or {}
        for field in ("intervention", "model", "disease_stage", "method"):
            entry = ctx.get(field)
            value = entry.get("value") if isinstance(entry, dict) else entry
            if not isinstance(value, str):
                continue
            value = value.strip()
            if not value or value.lower() == "unknown" or len(value) < 2 or len(value) > 60 or len(value.split()) > 5:
                continue
            key = _norm(value)
            if key not in seen:
                seen.add(key)
                concepts.append(value)
    return concepts[:16]


def build_alias_sidecar(
    *,
    documents_path=DEFAULT_DOCUMENTS_PATH,
    findings_path=DEFAULT_FINDINGS_PATH,
    output_path=DEFAULT_SIDECAR_PATH,
):
    """Build a read-only concept & abbreviation sidecar without altering findings.jsonl."""
    documents = json.loads(Path(documents_path).read_text(encoding="utf-8"))
    by_paper_findings = defaultdict(list)
    if Path(findings_path).exists():
        for line in Path(findings_path).read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            item = json.loads(line)
            by_paper_findings[item["paper_id"]].append(item)

    short_counts = defaultdict(Counter)
    canonical_forms = {}
    paper_abbreviations = {}
    paper_concepts = {}

    for doc in documents:
        pid = doc["paper_id"]
        text = "\n".join(part for part in (doc.get("title"), doc.get("abstract")) if isinstance(part, str) and part.strip())
        pairs = abbreviation_definitions(text)
        unique_pairs = []
        seen_pair = set()
        for long, short in pairs:
            key = (_norm(long), _norm(short))
            if key in seen_pair:
                continue
            seen_pair.add(key)
            unique_pairs.append([long, short])
            short_counts[_norm(short)][_norm(long)] += 1
            canonical_forms.setdefault((_norm(short), _norm(long)), [long, short])
        if unique_pairs:
            paper_abbreviations[pid] = unique_pairs
        concepts = _extract_paper_concepts(by_paper_findings.get(pid, []))
        if concepts:
            paper_concepts[pid] = concepts

    corpus_abbreviations = {}
    for short_key, counts in short_counts.items():
        if len(counts) == 1:
            long_key = next(iter(counts))
            corpus_abbreviations[short_key] = canonical_forms[(short_key, long_key)]

    sidecar = {
        "schema_version": "concept-aliases-v1",
        "paper_count": len(documents),
        "corpus_abbreviations": corpus_abbreviations,
        "paper_abbreviations": paper_abbreviations,
        "paper_concepts": paper_concepts,
    }
    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(sidecar, ensure_ascii=False, indent=2), encoding="utf-8")
    load_alias_sidecar.cache_clear()
    return sidecar


@lru_cache(maxsize=1)
def load_alias_sidecar(path=None):
    target = Path(path) if path is not None else DEFAULT_SIDECAR_PATH
    if not target.exists():
        return {}
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


if __name__ == "__main__":
    result = build_alias_sidecar()
    print(
        f"Built {DEFAULT_SIDECAR_PATH}: {len(result['corpus_abbreviations'])} corpus abbreviations, "
        f"{len(result['paper_abbreviations'])} papers with abbreviations, "
        f"{len(result['paper_concepts'])} papers with seeded concepts."
    )
