"""Local, reproducible screening of candidate questions against indexed abstracts."""
import hashlib
import json
import re
from collections import Counter
from math import log

from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS

from pipelines.claims.investigation import identifier
from pipelines.retrieval.search import INDEX_DIR, load_index

STOP = ENGLISH_STOP_WORDS | set("study studies evidence reported results research findings compare comparison different differences effect effects conditions role disease investigation assess test selected observed patients model models".split())
STOP |= set("does did using used different compared comparison versus ad".split())
CONTEXT = set("trial trials placebo controls human humans mice mouse".split())
LIMIT = re.compile(r"\b(?:no significant|no effect|no difference|did not|not associated|failed to|inconsistent|contrary|unlike|lack of|no association)\b", re.I)
COMPARISON = re.compile(r"\b(?:versus|vs|compared|comparison|randomized|randomised|placebo|controls?|trial)\b", re.I)


def terms(text):
    return {word for word in re.findall(r"[^\W_]+", text.casefold())
            if len(word) >= 2 and not word.isnumeric() and word not in STOP}


def _semantic_hits(
    rows,
    documents,
    query,
    wanted,
    *,
    semantic_model,
    document_embeddings,
    doc_threshold=0.52,
    sentence_threshold=0.46,
    max_semantic_docs=12,
):
    """Find conceptually similar passages using precomputed PubMedBERT document embeddings."""
    if len(document_embeddings) != len(documents) or not rows:
        return []
    doc_index_by_id = {doc["paper_id"]: idx for idx, doc in enumerate(documents)}
    query_vec = semantic_model.encode_query(query, normalize_embeddings=True)
    doc_scores = document_embeddings @ query_vec

    candidates = []
    for doc in rows:
        idx = doc_index_by_id.get(doc["paper_id"])
        if idx is None:
            continue
        score = float(doc_scores[idx])
        if score >= doc_threshold:
            candidates.append((score, doc))
    candidates.sort(key=lambda item: -item[0])

    semantic_hits = []
    for doc_score, doc in candidates[:max_semantic_docs]:
        abstract = doc["abstract"]
        sentences = [
            (m.group(), m.start(), m.end())
            for m in re.finditer(r"\S.*?(?:(?<=[.!?])(?=\s)|(?=\Z))", abstract, re.S)
        ]
        if not sentences:
            continue
        sent_vecs = semantic_model.encode([s[0] for s in sentences], normalize_embeddings=True)
        sent_scores = sent_vecs @ query_vec
        best_idx = max(range(len(sentences)), key=lambda i: float(sent_scores[i]))
        best_score = float(sent_scores[best_idx])
        if best_score < sentence_threshold:
            continue
        quote, start, end = sentences[best_idx]
        role = ("limit" if LIMIT.search(quote) else
                "comparison" if COMPARISON.search(quote) else "related")
        overlap = sorted(terms(quote) & wanted)
        matched_terms = [f"semantic ({best_score:.2f})", *overlap[:3]]
        digest = hashlib.sha256(abstract.encode()).hexdigest()
        semantic_hits.append((
            best_score,
            dict(
                paper_id=doc["paper_id"],
                title=doc["title"],
                doi=doc.get("doi"),
                year=doc.get("year"),
                quote=quote,
                start=start,
                end=end,
                passage_id=identifier("passage", doc["paper_id"], digest, start, end),
                abstract_sha256=digest,
                matched_terms=matched_terms,
                role=role,
                semantic_score=round(best_score, 3),
            ),
        ))
    return semantic_hits


def screen(documents, selected, query, source_key, focus=None, *, semantic_model=None, document_embeddings=None):
    """Count distinct source records and rank original passages without inferring stance."""
    excluded = {source_key(f) for f in selected}
    excluded_ids = {f["paper_id"] for f in selected}
    excluded_text = {f.get("source_abstract", "").strip() for f in selected}
    seen, texts, rows, frequencies = set(), set(), [], Counter()
    if not isinstance(documents, list) or not documents:
        raise ValueError("Missing abstract index")
    for doc in documents:
        abstract = doc["abstract"]
        key = source_key(doc)
        if not abstract.strip() or key in seen or abstract.strip() in texts:
            continue
        seen.add(key)
        texts.add(abstract.strip())
        if key in excluded or doc["paper_id"] in excluded_ids or abstract.strip() in excluded_text:
            continue
        frequencies.update(terms(abstract))
        rows.append(doc)
    wanted = terms(query)
    # Prefer explicit symbols. Otherwise require a distinctive term from the
    # question that occurs in the motivating abstracts or the index.
    focus = focus or query
    symbols = {w.casefold() for w in re.findall(r"\b[\w]+\b", focus)
               if w.casefold() in wanted and (w.isupper() or any(c.isdigit() for c in w))}
    original = terms(" ".join(f.get("source_abstract") or f["quote"] for f in selected))
    distinctive = [t for t in terms(focus) - CONTEXT if t in original or frequencies[t]]
    anchors = symbols or set(sorted(distinctive, key=lambda t: (frequencies[t], t))[:1])
    weights = {t: 1 + log((len(rows) + 1) / (1 + frequencies[t])) for t in wanted}
    hits = []
    for doc in rows:
        abstract = doc["abstract"]
        best = {}
        for match in re.finditer(r"\S.*?(?:(?<=[.!?])(?=\s)|(?=\Z))", abstract, re.S):
            quote = match.group()
            overlap = terms(quote) & wanted
            if len(overlap) < 2 or not overlap - CONTEXT or (anchors and not overlap & anchors):
                continue
            role = ("limit" if LIMIT.search(quote) else
                    "comparison" if COMPARISON.search(quote) else "related")
            score = sum(weights[t] for t in sorted(overlap))
            if role not in best or score > best[role][0]:
                digest = hashlib.sha256(abstract.encode()).hexdigest()
                best[role] = (score, dict(
                    paper_id=doc["paper_id"], title=doc["title"], doi=doc.get("doi"),
                    year=doc.get("year"), quote=quote, start=match.start(), end=match.end(),
                    passage_id=identifier("passage", doc["paper_id"], digest, match.start(), match.end()),
                    abstract_sha256=digest, matched_terms=sorted(overlap), role=role))
        hits.extend(best.values())
    used_semantic = False
    if semantic_model is not None and document_embeddings is not None:
        used_semantic = True
        seen_hit_keys = {(h["paper_id"], h["role"]) for _, h in hits}
        for sem_score, sem_hit in _semantic_hits(
            rows,
            documents,
            query,
            wanted,
            semantic_model=semantic_model,
            document_embeddings=document_embeddings,
        ):
            if (sem_hit["paper_id"], sem_hit["role"]) not in seen_hit_keys:
                hits.append((sem_score, sem_hit))
                seen_hit_keys.add((sem_hit["paper_id"], sem_hit["role"]))
    hits.sort(key=lambda x: (-x[0], x[1]["paper_id"], x[1]["start"]))
    shown = []
    for role in ("comparison", "limit", "related"):
        shown.extend([hit for _, hit in hits if hit["role"] == role][:3])
    return {"state": "matches" if hits else "no_matches", "query": query,
            "indexed": len(documents), "searched": len(rows), "matched": len({h["paper_id"] for _, h in hits}),
            "hits": shown, "anchors": sorted(anchors),
            "method": "hybrid_semantic_v1" if used_semantic else "abstract_terms_v1"}


def check_candidates(result, source_key, index_path=None, *, semantic_model=None, document_embeddings=None):
    """Refresh after cache retrieval so a changed index never reuses an old check."""
    record = result.get("investigation")
    if not record:
        return result
    checks = {}
    documents = None
    for group in result.get("groups", []):
        for gap in group.get("uncertainties", []):
            direction = next((d for d in group.get("research_directions", [])
                              if d.get("uncertainty_id") == gap["id"]), {})
            query = " ".join(filter(None, [gap["question"], direction.get("proposed_comparison"),
                                           direction.get("hypothesis"), direction.get("prediction")]))
            check = {"claim": group["claim"], "novelty": "unresolved", "feasibility": "unassessed",
                     "context_fields": gap.get("context_fields", []),
                     "assessments": [{k: member[k] for k in ("finding_id", "relation", "reason")}
                                     for member in group["members"] if member["finding_id"] in gap["finding_ids"]]}
            try:
                if documents is None:
                    documents = json.loads((index_path or INDEX_DIR / "documents.json").read_text(encoding="utf-8"))
                    if index_path is None and semantic_model is None:
                        try:
                            _, _, _, semantic_model, document_embeddings = load_index()
                        except (ImportError, OSError, ValueError):
                            semantic_model = document_embeddings = None
                check.update(
                    screen(
                        documents,
                        result["evidence"],
                        query,
                        source_key,
                        gap["question"],
                        semantic_model=semantic_model,
                        document_embeddings=document_embeddings,
                    )
                )
            except (OSError, ValueError, KeyError, AttributeError, TypeError):
                check.update(state="failed", query=query, hits=[])
            checks[gap["id"]] = check
    if checks:
        state = "failed" if any(c["state"] == "failed" for c in checks.values()) else "complete"
        record["scope"]["corpus_gap_search"] = state
        record["stages"]["candidate_corpus_check"] = state
        for discovery in (result["discovery"], record["outputs"]["discovery"]):
            discovery["checks"] = checks
    return result
