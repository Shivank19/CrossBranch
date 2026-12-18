# Earlier claim-collection pilot

`collect_evidence.py` is the original optional TREM2 candidate-collection helper.
It has seeded reference studies and a manual candidate-inclusion workflow.
It is retained for reproducibility, not used by the current fixed-corpus pipeline.

The moved helper remains runnable as `python -m pipelines.legacy.collect_evidence`.
For current work, use `pipelines.claims.extract_findings --corpus` and
`pipelines.claims.finalize_findings`; see [the guide](../../docs/finding-extraction.md).
