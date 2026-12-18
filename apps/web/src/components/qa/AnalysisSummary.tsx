import { BookOpenText, Braces, GitCompareArrows, Search } from "lucide-react";
import type { QAAnswer } from "@/lib/qa-types";
import { STATUS_CLASS, STATUS_LABELS } from "./evidence-styles";
import { cn } from "@/lib/utils";

export function AnalysisSummary({ answer }: { answer: QAAnswer }) {
  const stats = [
    {
      label: answer.claimHistory ? "Papers" : "Corpus",
      value: answer.claimHistory ? answer.citations.length : answer.retrieval.corpusSize,
      icon: BookOpenText,
    },
    {
      label: "Retrieved",
      value: answer.retrieval.abstractsRetrieved,
      icon: Search,
    },
    {
      label: answer.claimHistory ? "Findings" : "Claims",
      value: answer.retrieval.claimsExtracted,
      icon: Braces,
    },
    {
      label: answer.claimHistory ? "Years" : "Contexts",
      value: answer.claimHistory
        ? new Set(answer.claimHistory.events.map((event) => event.year)).size
        : answer.retrieval.contextsCompared,
      icon: GitCompareArrows,
    },
  ];

  return (
    <div className="mt-4 space-y-3 border-t border-border pt-3">
      <div className="grid grid-cols-4 gap-1.5">
        {stats.map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-lg border border-border bg-background px-2 py-2">
            <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              <Icon className="h-3 w-3" /> {label}
            </div>
            <p className="mt-1 font-display text-lg font-bold">{value}</p>
          </div>
        ))}
      </div>

      <div>
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {answer.claimHistory ? "Interpretation across studies" : "Comparison result"}
        </p>
        <div className="space-y-2">
          {answer.claimHistory && (
            <p className="rounded-lg border border-border bg-background p-2.5 text-xs leading-5 text-muted-foreground">
              {answer.claimHistory.summary}
            </p>
          )}
          {answer.comparisons.map((comparison) => (
            <div
              key={comparison.id}
              className="rounded-lg border border-border bg-background p-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                    STATUS_CLASS[comparison.classification],
                  )}
                >
                  {STATUS_LABELS[comparison.classification]}
                </span>
                <span className="text-xs font-semibold">{comparison.label}</span>
              </div>
              <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{comparison.summary}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
