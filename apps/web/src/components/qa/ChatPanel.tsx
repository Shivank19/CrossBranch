import { useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2 } from "lucide-react";
import type { QAAnswer } from "@/lib/qa-types";
import { AnswerText } from "./AnswerText";
import { ResearchDirections } from "./ResearchDirections";
import { revealSourceEvidence, sourceEvidenceId } from "@/lib/claim-linking";

export interface Turn {
  question: string;
  answer: QAAnswer | null;
  error?: string;
}

export function ChatPanel({
  turns,
  pending,
  onAsk,
  onEntityClick,
  onEntityHover,
  activeEntityId,
  hoveredEntityId,
  activeEntityIds = [],
  activeAnswerId,
  canChooseTopic = false,
}: {
  turns: Turn[];
  pending: boolean;
  onAsk: (q: string, continueTopic?: boolean) => void;
  canChooseTopic?: boolean;
  onEntityClick: (id: string, answer: QAAnswer, linkedIds?: string[]) => void;
  onEntityHover?: ((id: string | null) => void) | undefined;
  activeEntityId?: string | null | undefined;
  hoveredEntityId?: string | null | undefined;
  activeEntityIds?: string[];
  activeAnswerId?: string | undefined;
}) {
  const [value, setValue] = useState("");
  const [continueTopic, setContinueTopic] = useState(true);
  const conversationRef = useRef<HTMLDivElement>(null);
  const latestTurnRef = useRef<HTMLDivElement>(null);
  const sourceEvidenceRefs = useRef(new Map<string, HTMLDetailsElement>());

  useEffect(() => {
    const conversation = conversationRef.current;
    const latestTurn = latestTurnRef.current;
    if (conversation && latestTurn) {
      conversation.scrollTop +=
        latestTurn.getBoundingClientRect().top - conversation.getBoundingClientRect().top;
    }
  }, [turns, pending]);

  return (
    <div className="research-chat">
      <div
        ref={conversationRef}
        className="conversation-scroll"
        aria-label="Conversation messages"
        aria-busy={pending}
      >
        {turns.length === 0 && !pending && (
          <div className="conversation-welcome">
            <p className="workbench-eyebrow">A question is a starting point</p>
            <h2>What would you like to understand?</h2>
            <p>
              Explore Alzheimer&apos;s research through connected findings, experimental context and
              open questions.
            </p>
          </div>
        )}

        {turns.map((turn, index) => (
          <div
            key={index}
            ref={index === turns.length - 1 ? latestTurnRef : null}
            className="space-y-3"
          >
            {turn.question.startsWith("What evidence helps resolve this question:") ? (
              <div className="flex justify-end">
                <div className="question-bubble border-l-2 border-[color:var(--status-supported)] bg-[color:var(--status-supported)]/10">
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[color:var(--status-supported)]">
                    Candidate investigation
                  </div>
                  <p>{turn.question}</p>
                </div>
              </div>
            ) : (
              <div className="flex justify-end">
                <p className="question-bubble">{turn.question}</p>
              </div>
            )}
            {turn.error && (
              <div
                role="alert"
                className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
              >
                <p className="font-medium">Could not generate an answer</p>
                <p className="mt-1">{turn.error}</p>
              </div>
            )}
            {turn.answer && (
              <div className="answer-message">
                <p className="answer-author">Crossbranch</p>
                {(() => {
                  const findings = turn.answer.nodes.filter((n) => n.role === "finding");
                  if (!findings.length) return null;
                  const nodeStatus = (nodeId: string) =>
                    turn.answer!.edges.find((e) => e.source === nodeId || e.target === nodeId)
                      ?.status;
                  const supports = findings.filter((n) => nodeStatus(n.id) === "supported").length;
                  const tensions = findings.length - supports;
                  const gaps = turn.answer.researchWorkspace?.items.length ?? 0;
                  return (
                    <div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 font-medium text-[color:var(--status-supported)]">
                        {supports} supporting
                      </span>
                      <span className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 font-medium text-[color:var(--status-context)]">
                        {tensions} qualifying / conflicting
                      </span>
                      {gaps > 0 && (
                        <span className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 font-medium text-[color:var(--status-candidate)]">
                          {gaps} gap / candidate{gaps === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  );
                })()}
                <AnswerText
                  answer={turn.answer}
                  onEntityClick={(id, linkedIds) => onEntityClick(id, turn.answer!, linkedIds)}
                  onEntityHover={onEntityHover}
                  onCitationClick={(citationId) => {
                    const source = sourceEvidenceRefs.current.get(
                      sourceEvidenceId(turn.answer!.id, citationId),
                    );
                    if (source) revealSourceEvidence(source);
                  }}
                  activeEntityId={turn.answer.id === activeAnswerId ? activeEntityId : null}
                  hoveredEntityId={hoveredEntityId}
                  activeEntityIds={turn.answer.id === activeAnswerId ? activeEntityIds : []}
                />
                <ResearchDirections
                  answer={turn.answer}
                  onInspect={(id) => onEntityClick(id, turn.answer!)}
                />
                {turn.answer.citations.length > 0 && (
                  <details className="mt-3 text-xs">
                    <summary className="cursor-pointer font-medium text-primary">
                      View source evidence
                    </summary>
                    <ol className="mt-3 space-y-3">
                      {turn.answer.citations.map((citation, citationIndex) => (
                        <li key={citation.id}>
                          <details
                            id={sourceEvidenceId(turn.answer!.id, citation.id)}
                            ref={(element) => {
                              const id = sourceEvidenceId(turn.answer!.id, citation.id);
                              if (element) sourceEvidenceRefs.current.set(id, element);
                              else sourceEvidenceRefs.current.delete(id);
                            }}
                            className="scroll-mt-3 rounded-lg border border-border bg-background p-3 open:ring-1 open:ring-primary/30"
                          >
                            <summary className="cursor-pointer font-semibold leading-5">
                              [{citationIndex + 1}] {citation.title}
                            </summary>
                            <p className="mt-2 text-muted-foreground">
                              {[citation.authors, citation.year ?? "Year unavailable"]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                            <p className="mt-2 leading-5 text-muted-foreground">
                              {citation.passage}
                            </p>
                            {citation.url && (
                              <a
                                href={citation.url}
                                target="_blank"
                                rel="noreferrer"
                                className="mt-2 inline-block font-medium text-primary hover:underline"
                              >
                                Open paper
                              </a>
                            )}
                          </details>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            )}
          </div>
        ))}

        {pending && (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Retrieving abstracts and preparing a cited answer…
          </div>
        )}
      </div>

      <form
        className="research-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (!value.trim() || pending) return;
          onAsk(value.trim(), !canChooseTopic || continueTopic);
          setContinueTopic(true);
          setValue("");
        }}
      >
        <div className="min-w-0 flex-1">
          {canChooseTopic && (
            <label className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
              Question focus
              <select
                aria-label="Question focus"
                value={continueTopic ? "continue" : "new"}
                disabled={pending}
                onChange={(event) => setContinueTopic(event.target.value === "continue")}
                className="rounded-lg border border-input bg-background px-2 py-1 text-foreground"
              >
                <option value="continue">Continue current topic</option>
                <option value="new">New topic</option>
              </select>
            </label>
          )}
          <textarea
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            rows={2}
            maxLength={2000}
            aria-label="Message Crossbranch"
            placeholder="Ask a question or follow the evidence…"
            className="min-h-[52px] w-full resize-none rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <button
          type="submit"
          disabled={pending || !value.trim()}
          aria-label="Submit question"
          className="flex h-[52px] w-12 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          <ArrowUp className="h-5 w-5" />
        </button>
      </form>
    </div>
  );
}
