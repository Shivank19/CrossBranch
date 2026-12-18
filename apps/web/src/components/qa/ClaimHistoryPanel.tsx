import { BookOpenText, GitCompareArrows, TriangleAlert } from "lucide-react";
import type { QAAnswer } from "@/lib/qa-types";

const STANCE = {
  supports: {
    label: "Supports in context",
    color: "text-status-supported bg-status-supported/10 border-status-supported/30",
  },
  challenges: {
    label: "Challenges generalization",
    color: "text-status-context bg-status-context/10 border-status-context/30",
  },
  qualifies: {
    label: "Refines the claim",
    color: "text-status-context bg-status-context/10 border-status-context/30",
  },
};

export function ClaimHistoryPanel({
  answer,
  onSelect,
}: {
  answer: QAAnswer;
  onSelect: (id: string) => void;
}) {
  const history = answer.claimHistory;
  if (!history) return null;
  return (
    <aside className="flex h-full min-h-0 flex-col overflow-y-auto rounded-xl border border-border bg-surface">
      <div className="border-b border-border p-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">
          Claim evidence history
        </p>
        <h2 className="mt-1 font-display text-lg font-bold">{history.claim}</h2>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">{history.summary}</p>
      </div>
      <div className="space-y-5 p-4">
        <section>
          <h3 className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <BookOpenText className="h-3.5 w-3.5" /> How the evidence develops
          </h3>
          <ol className="space-y-3 border-l border-border pl-3">
            {history.events.map((event) => (
              <li key={event.nodeId}>
                <button
                  type="button"
                  onClick={() => onSelect(event.nodeId)}
                  className="w-full rounded-lg border border-border p-3 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <p className="text-xs font-semibold text-primary">
                    {event.year} · {event.author}
                  </p>
                  <span
                    className={`mt-2 inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STANCE[event.stance].color}`}
                  >
                    {STANCE[event.stance].label}
                  </span>
                  <p className="mt-2 text-xs font-medium leading-5">{event.finding}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {event.contribution}
                  </p>
                  <p className="mt-2 text-[10px] text-primary">
                    Inspect source and study context →
                  </p>
                </button>
              </li>
            ))}
          </ol>
        </section>
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <GitCompareArrows className="h-3.5 w-3.5" /> Still unresolved
          </h3>
          <ul className="list-disc space-y-2 pl-4 text-xs leading-5 text-muted-foreground">
            {history.unresolved.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
        </section>
        <div className="flex gap-2 rounded-lg border border-status-context/30 bg-status-context/5 p-3 text-xs leading-5 text-muted-foreground">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-status-context" />
          {history.coverageNote}
        </div>
      </div>
    </aside>
  );
}
