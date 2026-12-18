import type { QAAnswer } from "@/lib/qa-types";
import { formatInlineCitations } from "@/lib/claim-linking";

export function ResearchDirections({
  answer,
  onInspect,
}: {
  answer: QAAnswer;
  onInspect: (nodeId: string) => void;
}) {
  if (!answer.researchDirections?.length) return null;
  return (
    <section
      className="mt-4 space-y-3 border-t border-border pt-3"
      aria-label="Candidate research direction"
    >
      <h3 className="text-xs font-semibold uppercase tracking-wide text-status-candidate">
        Uncertainty and next investigations
      </h3>
      {(answer.uncertainties ?? []).map((gap) => (
        <div
          key={gap.id}
          className="rounded-lg border border-status-candidate/30 bg-background p-3 text-xs leading-5"
        >
          <p className="font-semibold">Gap in selected evidence: {gap.question}</p>
          <p className="mt-2">{gap.explanation}</p>
          <button
            type="button"
            className="mt-2 text-primary underline"
            onClick={() => onInspect(gap.id)}
          >
            Inspect gap and motivating evidence
          </button>
        </div>
      ))}
      {(answer.researchDirections ?? []).map((direction) => (
        <div
          key={direction.id}
          className="rounded-lg border border-status-candidate/30 bg-background p-3"
        >
          <p className="text-sm font-semibold">{direction.title}</p>
          {direction.hypothesis && direction.prediction && (
            <div className="mt-2 text-xs leading-5">
              <p>
                <strong>Candidate hypothesis: </strong>
                {direction.hypothesis}
              </p>
              <p className="mt-2">
                <strong>Conditional prediction: </strong>
                {direction.prediction}
              </p>
            </div>
          )}
          <button
            type="button"
            className="mt-2 text-xs text-primary underline"
            onClick={() => onInspect(direction.id)}
          >
            Inspect candidate and evidence
          </button>
          {direction.uncertaintyQuestion && (
            <p className="mt-2 text-xs leading-5">
              <strong>Uncertainty addressed: </strong>
              {direction.uncertaintyQuestion}
            </p>
          )}
          {direction.uncertaintyId && (
            <button
              type="button"
              onClick={() => onInspect(direction.uncertaintyId!)}
              className="mt-2 text-xs font-medium text-primary hover:underline"
            >
              Inspect the reasoning path
            </button>
          )}
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            <span className="font-semibold text-foreground">Why this follows: </span>
            {formatInlineCitations(direction.rationale, answer.citations)}
          </p>
          <p className="mt-2 text-xs leading-5">
            <span className="font-semibold">Proposed comparison: </span>
            {direction.proposedComparison}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {direction.claimIds.map((id, index) => {
              const node = answer.nodes.find((item) => item.id === id || item.id === `claim-${id}`);
              if (!node) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onInspect(node.id)}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Inspect evidence {index + 1}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}
