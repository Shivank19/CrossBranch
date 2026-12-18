"""Profile real request construction offline; never creates a provider client.

Local lexical retrieval is used deliberately to avoid downloading an embedding
model. Review input is a source-text stand-in, not a generated or validated answer.
"""
import argparse
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from pipelines.claims import compare_findings as engine
from pipelines.qa.answer_question import prepare_evidence
from pipelines.qa.inference_metrics import request_profile


class RequestCaptured(Exception):
    pass


def profile_question(question, findings, documents, top_k=5):
    from sklearn.feature_extraction.text import TfidfVectorizer
    matrix = TfidfVectorizer().fit_transform([question] + [item["abstract"] for item in documents])
    scores = (matrix[1:] @ matrix[0].T).toarray().ravel()
    ranked = sorted(range(len(documents)), key=lambda index: scores[index], reverse=True)[:top_k]
    with patch.object(engine, "retrieve", return_value=[documents[index] for index in ranked]):
        selected, _ = engine.select_findings(question, findings, top_k=top_k)
    if not selected:
        raise ValueError("No usable findings selected for the benchmark question.")
    requests = {}

    def capture(stage, action):
        def stop(client, **request):
            requests[stage] = request
            raise RequestCaptured()
        with patch.object(engine, "completion_with_rate_limits", side_effect=stop):
            try:
                action()
            except RequestCaptured:
                pass
        if stage not in requests:
            raise ValueError(f"No request constructed for {stage}.")

    fake = SimpleNamespace()  # No SDK or network transport exists in this path.
    capture("synthesis", lambda: engine.synthesize_answer(question, selected, client=fake, model=engine.DEFAULT_MODEL))
    docs = {item["paper_id"]: {"paper_id": item["paper_id"], "title": item["title"], "year": item.get("year"), "doi": item.get("doi"), "abstract": item.get("source_abstract") or item["quote"]} for item in selected}
    _, passages = prepare_evidence(list(docs.values()))
    for passage in passages.values():
        passage["year"] = docs[passage["paper_id"]].get("year")
    # A deterministic citation-bearing stand-in makes before/after comparable.
    # Actual support-review usage depends on the generated narrative.
    first_by_paper = {}
    for identifier, passage in passages.items():
        first_by_paper.setdefault(passage["paper_id"], (identifier, passage["text"]))
    wire = {"paragraphs": [{"text": text, "passage_ids": [identifier]} for identifier, text in first_by_paper.values()], "limitations": []}
    capture("support_review", lambda: engine.review_synthesis(wire, passages, client=fake, model=engine.DEFAULT_MODEL, options={}))
    capture("comparison", lambda: engine.compare_findings(question, selected, client=fake, model=engine.DEFAULT_MODEL))
    stages = {stage: request_profile(request) for stage, request in requests.items()}
    total = sum(stage["estimated_input_tokens"] for stage in stages.values())
    return {
        "question": question, "selected_findings": len(selected), "selected_papers": len(docs),
        "evidence_sha256": hashlib.sha256(json.dumps(selected, sort_keys=True, ensure_ascii=False).encode()).hexdigest(),
        "stages": stages, "estimated_input_tokens": total,
        "max_output_tokens": sum(stage["max_output_tokens"] or 0 for stage in stages.values()),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--question", action="append")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--top-k", type=int, default=5, choices=range(1, 11))
    args = parser.parse_args()
    documents = json.loads((engine.ROOT / "AD_Data/indexes/retrieval-v1/documents.json").read_text(encoding="utf-8"))
    findings = engine.load_findings(engine.ROOT / "AD_Data/findings/corpus-full-v1/findings.jsonl")
    questions = args.question or [
        "Explain Alzheimer's disease and the current state of research on it.",
        "Why do studies disagree about TREM2's effect on amyloid plaques?",
        "How does microglial activation affect amyloid clearance?",
    ]
    report = {
        "mode": "offline_request_profile", "provider_requests": 0,
        "prompt_version": engine.PROMPT_VERSION,
        "token_estimator": "ceil(prompt characters / 4); excludes chat framing; not a model tokenizer or billed usage",
        "selection": "Local TF-IDF over abstracts, then existing within-paper finding selection; not hybrid retrieval",
        "review_input": "Deterministic source-text stand-in; no generated answer or scientific assessment",
        "cases": [profile_question(question, findings, documents, args.top_k) for question in questions],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Offline profile written to {args.output}; no provider requests.")
    for case in report["cases"]:
        print(f"{case['estimated_input_tokens']:>6} estimated input tokens | {case['question']}")


if __name__ == "__main__":
    main()
