import { ArrowRight, FlaskConical, GitCompareArrows, TriangleAlert } from "lucide-react";
import type { QAAnswer } from "@/lib/qa-types";
import { STATUS_CLASS, STATUS_LABELS } from "./evidence-styles";
import { cn } from "@/lib/utils";
import { ClaimHistoryPanel } from "./ClaimHistoryPanel";

export function DiscoveryPanel({
  answer,
  onSelectGap,
}: {
  answer: QAAnswer;
  onSelectGap: (id: string) => void;
}) {
  if (answer.claimHistory) return <ClaimHistoryPanel answer={answer} onSelect={onSelectGap} />;
  return (
    <aside className="flex h-full min-h-0 flex-col overflow-y-auto rounded-xl border border-border bg-surface">
      <div className="border-b border-border p-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">
          Analysis output
        </p>
        <h2 className="mt-1 font-display text-lg font-bold">Evidence and reasoning</h2>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          Inspect relationship assessments and unresolved comparisons. Select a graph item for its
          source evidence.
        </p>
      </div>

      <div className="space-y-5 p-4">
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <GitCompareArrows className="h-3.5 w-3.5" /> Evidence assessment
          </h3>
          <div className="space-y-2">
            {answer.comparisons.length === 0 && (
              <p className="text-xs leading-5 text-muted-foreground">
                No cross-study comparison is supported by this answer's selected evidence.
              </p>
            )}
            {answer.comparisons.map((comparison) => (
              <div key={comparison.id} className="rounded-lg border border-border p-3">
                <span
                  className={cn(
                    "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                    STATUS_CLASS[comparison.classification],
                  )}
                >
                  {STATUS_LABELS[comparison.classification]}
                </span>
                <p className="mt-2 text-sm font-semibold leading-5">{comparison.label}</p>
                <p className="mt-1 whitespace-pre-line text-xs leading-5 text-muted-foreground">
                  {comparison.summary}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {comparison.differingContexts.map((field) => (
                    <span
                      key={field}
                      className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                    >
                      {field.replace(/([A-Z])/g, " $1").toLowerCase()}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        {!!answer.uncertainties?.length && (
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Unresolved comparisons
            </h3>
            <div className="space-y-2">
              {answer.uncertainties.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-status-context/30 bg-status-context/5 p-3"
                >
                  <p className="text-sm font-semibold">{item.question}</p>
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">{item.explanation}</p>
                  <p className="mt-2 text-[10px] text-muted-foreground">
                    Unresolved in the selected evidence; not proof of novelty.
                  </p>
                  <button
                    type="button"
                    onClick={() => onSelectGap(item.id)}
                    className="mt-2 text-xs font-medium text-primary hover:underline"
                  >
                    Inspect motivating findings
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <FlaskConical className="h-3.5 w-3.5" /> Candidate research directions
          </h3>
          <div className="space-y-3">
            {answer.candidateGaps.length === 0 && (
              <p className="text-xs leading-5 text-muted-foreground">
                {answer.discoveryNote ??
                  "No candidate comparison was identified in this response’s selected evidence."}
              </p>
            )}
            {answer.candidateGaps.map((gap) => (
              <div
                key={gap.id}
                className="rounded-xl border border-status-candidate/35 bg-status-candidate/5 p-3"
              >
                <div className="flex items-start gap-2">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-status-candidate text-xs font-bold text-white">
                    {gap.rank}
                  </span>
                  <div>
                    <p className="text-sm font-semibold leading-5">{gap.title}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{gap.rationale}</p>
                  </div>
                </div>
                <div className="mt-3 rounded-lg bg-background p-2.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Proposed comparison
                  </p>
                  <p className="mt-1 flex gap-1.5 text-xs leading-5">
                    <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-candidate" />
                    {gap.proposedComparison}
                  </p>
                </div>
                <p className="mt-2 text-[10px] leading-5 text-muted-foreground">
                  {gap.evidenceBasis}
                </p>
                <p className="mt-2 text-[10px] leading-5 text-muted-foreground">
                  Design details are AI suggestions requiring methodological justification.
                  Citations motivate the question, not a validated study protocol.
                </p>
                <button
                  onClick={() => onSelectGap(gap.id)}
                  className="mt-2 text-xs font-semibold text-status-candidate hover:underline"
                >
                  Show in graph
                </button>
              </div>
            ))}
          </div>
        </section>

        <div className="flex gap-2 rounded-lg border border-status-context/30 bg-status-context/5 p-3 text-xs leading-5 text-muted-foreground">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-status-context" />
          Candidate gaps are auditable suggestions from the compared evidence. They are not
          established findings.
        </div>
      </div>
    </aside>
  );
}
