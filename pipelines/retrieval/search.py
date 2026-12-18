import argparse
import json
from functools import lru_cache
from pathlib import Path

import joblib
import numpy as np
from scipy.sparse import load_npz
from sklearn.metrics.pairwise import cosine_similarity


ROOT = Path(__file__).resolve().parents[2]
INDEX_DIR = ROOT / "AD_Data" / "indexes" / "retrieval-v1"

MODEL_NAME = "NeuML/pubmedbert-base-embeddings"
MODEL_REVISION = "27cf1ec4e51deabc22b419742453d5bf4923e38c"


def calculate_ranks(scores):
    ordered_indexes = np.argsort(scores)[::-1]

    return {
        int(document_index): rank
        for rank, document_index in enumerate(ordered_indexes, start=1)
    }


@lru_cache(maxsize=1)
def load_index():
    """Load local resources once per Python process."""
    from sentence_transformers import SentenceTransformer
    documents = json.loads(
        (INDEX_DIR / "documents.json").read_text(encoding="utf-8")
    )

    vectorizer = joblib.load(
        INDEX_DIR / "tfidf_vectorizer.joblib"
    )

    tfidf_matrix = load_npz(
        INDEX_DIR / "tfidf_matrix.npz"
    )

    model = SentenceTransformer(
        MODEL_NAME,
        revision=MODEL_REVISION,
    )

    document_embeddings = np.load(
        INDEX_DIR / "document_embeddings.npy"
    )

    if len(documents) != tfidf_matrix.shape[0] or len(documents) != len(document_embeddings):
        raise ValueError("Index files have different document counts; rebuild the index.")
    return documents, vectorizer, tfidf_matrix, model, document_embeddings


def get_documents_by_ids(paper_ids):
    """Resolve client-supplied IDs against the local index, never client-supplied text."""
    documents = load_index()[0]
    by_id = {document["paper_id"]: document for document in documents}
    missing = [paper_id for paper_id in paper_ids if paper_id not in by_id]
    if missing:
        raise ValueError("Previous paper IDs were not found in the local index: " + ", ".join(missing))
    return [dict(by_id[paper_id]) for paper_id in paper_ids]


def retrieve(question, top_k=10):
    """Return ranked source dictionaries, including full abstracts and retrieval scores."""
    if not isinstance(question, str) or not question.strip():
        raise ValueError("Enter a nonempty question.")
    if isinstance(top_k, bool) or not isinstance(top_k, int) or top_k < 1:
        raise ValueError("top_k must be a positive integer.")
    documents, vectorizer, tfidf_matrix, model, document_embeddings = load_index()
    query_tfidf = vectorizer.transform([question])
    keyword_scores = cosine_similarity(query_tfidf, tfidf_matrix).flatten()

    query_embedding = model.encode_query(
        question,
        normalize_embeddings=True,
    )

    semantic_scores = document_embeddings @ query_embedding

    # Convert scores into rankings
    keyword_ranks = calculate_ranks(keyword_scores)
    semantic_ranks = calculate_ranks(semantic_scores)

    # Reciprocal Rank Fusion
    combined_scores = {}

    for document_index in range(len(documents)):
        combined_scores[document_index] = (
            1 / (60 + keyword_ranks[document_index])
            + 1 / (60 + semantic_ranks[document_index])
        )

    final_order = sorted(
        combined_scores,
        key=combined_scores.get,
        reverse=True,
    )[:top_k]

    return [
        {
            **documents[index],
            "keyword_rank": keyword_ranks[index],
            "semantic_rank": semantic_ranks[index],
            "combined_score": combined_scores[index],
        }
        for index in final_order
    ]


def retrieve_diverse(question, top_k=10, candidate_k=24, lambda_mult=0.72):
    """Re-rank a wider local candidate pool with MMR using precomputed PubMedBERT embeddings."""
    pool_k = max(top_k, candidate_k)
    candidates = retrieve(question, top_k=pool_k)
    if len(candidates) <= 1 or top_k <= 1:
        return candidates[:top_k]

    all_docs, _, _, _, document_embeddings = load_index()
    if len(all_docs) != len(document_embeddings):
        return candidates[:top_k]

    index_by_id = {doc["paper_id"]: idx for idx, doc in enumerate(all_docs)}
    vectors = []
    for doc in candidates:
        idx = index_by_id.get(doc["paper_id"])
        if idx is None:
            return candidates[:top_k]
        vectors.append(document_embeddings[idx])
    matrix = np.vstack(vectors)

    scores = [float(doc.get("combined_score", 0.0)) for doc in candidates]
    min_s, max_s = min(scores), max(scores)
    span = (max_s - min_s) or 1.0
    norm_rel = [(s - min_s) / span for s in scores]

    selected_indices = [0]
    remaining = list(range(1, len(candidates)))
    while remaining and len(selected_indices) < top_k:
        selected_matrix = matrix[selected_indices]
        best_pos = None
        best_mmr = -float("inf")
        for pos, cand_idx in enumerate(remaining):
            max_sim = float(np.max(selected_matrix @ matrix[cand_idx]))
            mmr = lambda_mult * norm_rel[cand_idx] - (1.0 - lambda_mult) * max_sim
            if mmr > best_mmr:
                best_mmr = mmr
                best_pos = pos
        selected_indices.append(remaining.pop(best_pos))

    return [
        {**candidates[idx], "selection_method": "mmr_diverse_v1"}
        for idx in selected_indices
    ]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("question")
    parser.add_argument("--top-k", type=int, default=10)
    parser.add_argument("--json", action="store_true", help="Print full machine-readable results")
    args = parser.parse_args()
    results = retrieve(args.question, args.top_k)
    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
        return

    for final_rank, document in enumerate(results, start=1):

        print()
        print(f"{final_rank}. {document['title']}")
        print(f"Paper ID: {document['paper_id']}")
        print(f"Year: {document['year']}")
        print(f"DOI: {document['doi'] or 'Not available'}")
        print(
            f"Keyword rank: {document['keyword_rank']} | "
            f"Semantic rank: {document['semantic_rank']}"
        )
        print(f"Combined score: {document['combined_score']:.6f}")
        print(f"Abstract: {document['abstract'][:500]}...")


if __name__ == "__main__":
    main()
