"""Small opt-in LIVE test. Uses at most three API requests; never certifies truth."""
import argparse
import json
from pathlib import Path
from time import perf_counter
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

QUESTIONS = [
    "How does cerebrovascular dysfunction relate to cognitive decline in Alzheimer's disease?",
    "How do the selected findings differ across contexts and publication years?",
    "What comparison could clarify the remaining uncertainty, and which findings motivate it?",
]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Explicitly authorize API requests that can consume Groq tokens.")
    parser.add_argument("--url", default="http://127.0.0.1:8000/app/qa")
    parser.add_argument("--output", type=Path, default=Path("AD_Data/evaluation/v1-smoke.json"))
    args = parser.parse_args()
    if not args.live:
        parser.error("No requests made. Add --live to run the three-question test.")
    context = None
    report = {"status": "running", "scientifically_verified": False, "turns": []}
    for index, question in enumerate(QUESTIONS):
        print(f"Question {index + 1}/3: {question}", flush=True)
        started = perf_counter()
        request = Request(args.url, data=json.dumps({"question": question, "top_k": 8,
            "analysis_mode": "compare", "previous_paper_ids": [], "analysis_context": context}).encode(),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urlopen(request, timeout=180) as response:
                result = json.load(response)
            if result.get("engine_version") != "crossbranch-v1":
                raise ValueError("The running backend is not the completion version. Restart it after applying the package.")
            if not result.get("groups"):
                raise ValueError("No supported analysis was formed for this test question; inspect evidence coverage.")
            group = result["groups"][0]
            if context and group["claim"] != context["claim"]:
                raise ValueError("The scientific proposition changed during the follow-up.")
            members = {item["finding_id"] for item in group["members"]}
            evidence = {item["finding_id"]: item for item in result["evidence"]}
            assert members.issubset(evidence)
            uncertainties = {item["id"]: item for item in group["uncertainties"]}
            for item in uncertainties.values():
                assert set(item["finding_ids"]).issubset(members)
                assert len({evidence[i]["paper_id"] for i in item["finding_ids"]}) >= 2
            for direction in group["research_directions"]:
                assert direction["uncertainty_id"] in uncertainties
                assert set(direction["finding_ids"]).issubset(uncertainties[direction["uncertainty_id"]]["finding_ids"])
            context = result["analysis_contexts"][0]
            report["turns"].append({"question": question, "seconds": round(perf_counter() - started, 2), "response": result})
            print(f"  Passed structural checks; {len(uncertainties)} uncertainties, {len(group['research_directions'])} candidate directions.", flush=True)
        except (HTTPError, URLError, ValueError, AssertionError, TimeoutError, KeyError, TypeError) as error:
            detail = error.read().decode(errors="replace") if isinstance(error, HTTPError) else str(error)
            report["status"] = "failed"
            report["error"] = {"question": question, "seconds": round(perf_counter() - started, 2), "detail": detail}
            print(f"  Stopped: {detail}", flush=True)
            break
    else:
        report["status"] = "passed_structure"
    report["discovery_path_present"] = any(
        group["research_directions"]
        for turn in report["turns"] for group in turn["response"].get("groups", [])
    )
    report["manual_review"] = [
        "Do source excerpts support each attributed statement and its negation/uncertainty?",
        "Do stage/model/outcome differences justify the relationship labels?",
        "Do the dated findings support the temporal explanation without implying historical influence?",
        "Does the proposed comparison address its explicit uncertainty, and are design choices labelled as suggestions?",
        "No novelty or clinical-benefit claim is established by this report.",
    ]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {args.output.resolve()}. Scientific correctness still requires the listed review.")
    return 0 if report["status"] == "passed_structure" else 1


if __name__ == "__main__":
    raise SystemExit(main())
