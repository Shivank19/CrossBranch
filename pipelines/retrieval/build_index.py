import csv
import hashlib
import json
from pathlib import Path

import joblib
import numpy as np
from scipy.sparse import save_npz
from sentence_transformers import SentenceTransformer
from sklearn.feature_extraction.text import TfidfVectorizer

ROOT = Path(__file__).resolve().parents[2]

INPUT_FILE = (
    ROOT / "AD_Data" / "processed" / "corpus-v2" / "frozen-v1" / "manifest.retrieval.csv"
)

OUTPUT_DIR = ROOT / "AD_Data" / "indexes" / "retrieval-v1"

MODEL_NAME = "NeuML/pubmedbert-base-embeddings"

MODEL_REVISION = "27cf1ec4e51deabc22b419742453d5bf4923e38c"

def file_hash(path):
    sha256 = hashlib.sha256()

    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            sha256.update(block)

    return sha256.hexdigest()

def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    with INPUT_FILE.open("r", encoding="utf-8-sig", newline="") as file:
        rows = list(csv.DictReader(file))

    if len(rows) != 196:
        raise ValueError(f"Expected 196 papers, found {len(rows)}")

    documents = []
    searchable_texts = []

    for row in rows:
        title = row["title"].strip()
        abstract = row["abstract"].strip()

        if not title or not abstract:
            raise ValueError(f"Missing title or abstract for {row['paper_id']}")

        searchable_text = f"{title}\n\n{abstract}"

        documents.append(
            {
                "paper_id": row["paper_id"],
                "title": title,
                "authors": row["authors"],
                "year": row["year"],
                "doi": row["doi"],
                "relative_path": row["relative_path"],
                "review_status": row["review_status"],
                "abstract": abstract,
            }
        )
        searchable_texts.append(searchable_text)

    # Build the keyword index once, after collecting every paper.
    vectorizer = TfidfVectorizer(
        lowercase=True,
        ngram_range=(1, 2),
        token_pattern=r"(?u)\b\w+\b",
        sublinear_tf=True,
        norm="l2",
    )

    tfidf_matrix = vectorizer.fit_transform(searchable_texts)

    joblib.dump(
        vectorizer,
        OUTPUT_DIR / "tfidf_vectorizer.joblib",
    )

    save_npz(
        OUTPUT_DIR / "tfidf_matrix.npz",
        tfidf_matrix,
    )

    # Load the embedding model and encode the complete corpus once.
    model = SentenceTransformer(MODEL_NAME, revision=MODEL_REVISION)

    embeddings = model.encode_document(
        searchable_texts,
        normalize_embeddings=True,
        show_progress_bar=True,
    )

    np.save(
        OUTPUT_DIR / "document_embeddings.npy",
        embeddings,
    )

    # Paper metadata
    (OUTPUT_DIR / "documents.json").write_text(
        json.dumps(documents, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    # Reproducibility information
    index_metadata = {
        "input_file": str(INPUT_FILE),
        "input_sha256": file_hash(INPUT_FILE),
        "document_count": len(documents),
        "embedding_model": MODEL_NAME,
        "embedding_model_revision": MODEL_REVISION,
        "tfidf_parameters": {
            **vectorizer.get_params(),
            "dtype": np.dtype(vectorizer.dtype).name,
        },
    }

    (OUTPUT_DIR / "index_metadata.json").write_text(
        json.dumps(index_metadata, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(f"Indexed {len(documents)} papers")
    print(f"Index saved to: {OUTPUT_DIR}")


if __name__ == "__main__":
    main()
