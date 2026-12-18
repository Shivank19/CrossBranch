import { ExternalLink, FileText, X } from "lucide-react";
import type { QAAnswer, StudyContext } from "@/lib/qa-types";
import { ENTITY_CLASS, ENTITY_LABELS } from "./entity-styles";
import { STATUS_CLASS, STATUS_LABELS } from "./evidence-styles";
import type { GraphSelection } from "./GraphPanel";
import { cn } from "@/lib/utils";

const CONTEXT_LABELS: Record<keyof StudyContext, string> = {
  population: "Population",
  model: "Model / system",
  diseaseStage: "Disease stage",
  intervention: "Intervention",
  method: "Method",
  outcome: "Outcome",
};

function Confidence({ value }: { value: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${value * 100}%` }} />
      </div>
      <span className="text-xs font-medium text-muted-foreground">
        {Math.round(value * 100)}% confidence
      </span>
    </div>
  );
}

function ContextGrid({ context }: { context: Partial<StudyContext> }) {
  const entries = Object.entries(context).filter(([, value]) => value);
  if (entries.length === 0) return null;

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1">
      {entries.map(([key, value]) => (
        <div key={key} className="rounded-lg border border-border bg-background p-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {CONTEXT_LABELS[key as keyof StudyContext]}
          </p>
          <p className="mt-0.5 text-xs font-medium leading-5">{value}</p>
        </div>
      ))}
    </div>
  );
}

export function EvidencePanel({
  answer,
  selection,
  onClose,
}: {
  answer: QAAnswer;
  selection: GraphSelection;
  onClose: () => void;
}) {
  const node =
    selection.kind === "node" ? answer.nodes.find((item) => item.id === selection.id) : null;
  const edge =
    selection.kind === "edge" ? answer.edges.find((item) => item.id === selection.id) : null;
  if (!node && !edge) return null;

  const citationIds = node?.citationIds ?? edge?.citationIds ?? [];
  const context = node?.context ?? edge?.context;
  const citations = answer.citations.filter((citation) => citationIds.includes(citation.id));
  const sourceNode = edge ? answer.nodes.find((item) => item.id === edge.source) : null;
  const targetNode = edge ? answer.nodes.find((item) => item.id === edge.target) : null;

  return (
    <aside className="flex h-full w-full flex-col gap-4 overflow-y-auto rounded-xl border border-border bg-surface p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          {node && (
            <span
              className={cn(
                "inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                ENTITY_CLASS[node.type],
              )}
            >
              {node.role === "uncertainty"
                ? "Unresolved comparison"
                : node.role === "proposition"
                  ? "Proposition under assessment"
                  : ENTITY_LABELS[node.type]}
            </span>
          )}
          {edge && (
            <span
              className={cn(
                "inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                STATUS_CLASS[edge.status],
              )}
            >
              {STATUS_LABELS[edge.status]}
            </span>
          )}
          <h3 className="mt-2 font-display text-lg font-bold leading-snug">
            {node ? node.label : `${sourceNode?.label} → ${targetNode?.label}`}
          </h3>
          {edge && <p className="mt-1 text-xs font-medium text-muted-foreground">{edge.label}</p>}
        </div>
        <button
          onClick={onClose}
          aria-label="Close evidence panel"
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {(node?.confidence ?? edge?.confidence) !== undefined && (
        <Confidence value={(node?.confidence ?? edge?.confidence)!} />
      )}

      <p className="rounded-lg bg-surface-2 p-3 text-sm leading-6 text-foreground">
        {node ? node.summary : edge?.passage}
      </p>

      {edge?.comparisonNote && (
        <div className="rounded-lg border border-status-context/30 bg-status-context/5 p-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-status-context">
            Why this relationship
          </p>
          <p className="mt-1 text-xs leading-5 text-foreground">{edge.comparisonNote}</p>
        </div>
      )}

      {/* {edge?.context && (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Experimental context
          </h4>
          <ContextGrid context={edge.context} />
        </div>
      )} */}
      {context && (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Experimental context
          </h4>
          <ContextGrid context={context} />
        </div>
      )}

      <div>
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Source passages
        </h4>
        <ul className="space-y-3">
          {citations.map((citation) => (
            <li key={citation.id} className="rounded-lg border border-border p-3">
              <p className="text-sm italic leading-6 text-foreground">“{citation.passage}”</p>
              <div className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
                <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <div>
                  <p className="font-medium text-foreground">{citation.title}</p>
                  {citation.authors && <p>{citation.authors}</p>}
                  <p>
                    {citation.source} · {citation.year} · {citation.paperId}
                  </p>
                </div>
              </div>
              {citation.url && (
                <a
                  href={citation.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  Open source <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <div className="mt-3">
                <ContextGrid context={citation.context} />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
