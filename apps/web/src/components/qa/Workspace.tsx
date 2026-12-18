import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Download, GitBranch, Network } from "lucide-react";
import { ResizableWorkspace, ThemeControls } from "./WorkbenchLayout";
import type { QAAnswer } from "@/lib/qa-types";
import { questionMemory, type QaMode, type QuestionSubmission } from "@/lib/qa-mode";
import { ChatPanel, type Turn } from "./ChatPanel";
import { GraphPanel, type GraphSelection } from "./GraphPanel";
import { ComparisonGraphPanel } from "./ComparisonGraphPanel";
import { EvidencePanel } from "./EvidencePanel";
import { DiscoveryPanel } from "./DiscoveryPanel";
import { ProductTour } from "./ProductTour";
import { LIVE_QUESTIONS } from "@/lib/demo-questions";
import { RelationshipGraphPanel } from "./RelationshipGraphPanel";
import { buildCandidateFollowUp } from "@/lib/candidate-follow-up";
import { mergeRelationshipGraphs, type RelationshipGraph } from "@/lib/relationship-graph";
import { mergeResearchWorkspaces } from "@/lib/research-workspace";
import { downloadInvestigationMarkdown } from "@/lib/export-investigation";

export function Workspace({
  ask,
  allowEndpointConfiguration = false,
}: {
  ask: (input: { data: QuestionSubmission }) => Promise<QAAnswer>;
  allowEndpointConfiguration?: boolean;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [current, setCurrent] = useState<QAAnswer | null>(null);
  const [conversationAnswer, setConversationAnswer] = useState<QAAnswer | null>(null);
  const [followUpClaimIndex, setFollowUpClaimIndex] = useState(0);
  const followUpContext =
    conversationAnswer?.analysisContexts?.[followUpClaimIndex] ??
    conversationAnswer?.analysisContexts?.[0];
  const [selection, setSelection] = useState<GraphSelection | null>(null);
  const [hoveredEntityId, setHoveredEntityId] = useState<string | null>(null);
  const [graphScope, setGraphScope] = useState<"full" | "turn">("full");
  const [linkedNodeIds, setLinkedNodeIds] = useState<string[]>([]);
  const selectGraphItem = (value: GraphSelection | null) => {
    setLinkedNodeIds([]);
    setSelection(value);
  };
  const [mode] = useState<QaMode>("live");
  const [backendUrl, setBackendUrl] = useState("");

  useEffect(() => {
    try {
      setBackendUrl(window.localStorage.getItem("crossbranch.backend-url") ?? "");
    } catch {
      /* Storage is optional. */
    }
  }, []);

  const mutation = useMutation({
    mutationFn: (submission: QuestionSubmission) => ask({ data: submission }),
    onMutate: ({ question }: QuestionSubmission) => {
      setTurns((existing) => [...existing, { question, answer: null }]);
      setLinkedNodeIds([]);
      setSelection(null);
    },
    onSuccess: (data) => {
      setTurns((existing) =>
        existing.map((turn, index) =>
          index === existing.length - 1 ? { ...turn, answer: data } : turn,
        ),
      );
      setCurrent(data);
      setConversationAnswer(data);
      setFollowUpClaimIndex(0);
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Could not generate an answer.";
      setTurns((existing) =>
        existing.map((turn, index) =>
          index === existing.length - 1 ? { ...turn, error: message } : turn,
        ),
      );
    },
  });

  function submitQuestion(question: string, continueAnalysis = conversationAnswer !== null) {
    if (mutation.isPending || !question.trim()) return;

    mutation.mutate({
      question: question.trim(),
      mode,
      ...questionMemory(conversationAnswer, followUpContext, continueAnalysis, mode),
      ...(allowEndpointConfiguration ? { backendUrl } : {}),
    });
  }

  function investigateCandidate(itemId: string) {
    if (mutation.isPending || !current) return;

    const followUp = buildCandidateFollowUp(current, itemId, mode);

    if (!followUp.submission) return;

    mutation.mutate({
      ...followUp.submission,
      ...(allowEndpointConfiguration ? { backendUrl } : {}),
    });
  }

  function startNewAnalysis() {
    if (mutation.isPending) return;
    setTurns([]);
    setCurrent(null);
    setConversationAnswer(null);
    setFollowUpClaimIndex(0);
    setLinkedNodeIds([]);
    setSelection(null);
    mutation.reset();
  }

  const followUps = conversationAnswer?.followUps ?? LIVE_QUESTIONS;

  const turnGraphs = turns
    .map((t) => t.answer?.relationshipGraph)
    .filter((g): g is RelationshipGraph => Boolean(g));
  const canToggleScope = turnGraphs.length > 1;
  const relationshipGraph =
    graphScope === "full" && turnGraphs.length > 1
      ? mergeRelationshipGraphs(turnGraphs)
      : current?.relationshipGraph;
  const researchWorkspace =
    graphScope === "full" && turnGraphs.length > 1
      ? mergeResearchWorkspaces(turns.map((t) => t.answer?.researchWorkspace))
      : current?.researchWorkspace;

  const relationshipSelection =
    selection &&
    relationshipGraph &&
    (selection.kind === "node"
      ? relationshipGraph.nodes.some((node) => node.id === selection.id) ||
        !!researchWorkspace?.items.some((item) => item.id === selection.id)
      : relationshipGraph.edges.some((edge) => edge.id === selection.id))
      ? selection
      : null;
  const isComparisonGraph = current?.nodes.some((node) => node.role === "proposition") ?? false;

  const selectedComparisonItem =
    !current || !selection
      ? undefined
      : selection.kind === "node"
        ? current.nodes.find((node) => node.id === selection.id)
        : current.edges.find((edge) => edge.id === selection.id);

  const selectedResearchItem =
    selection?.kind === "node"
      ? researchWorkspace?.items.find((item) => item.id === selection.id)
      : undefined;

  const selectedCandidateFollowUp =
    current && selectedResearchItem
      ? buildCandidateFollowUp(current, selectedResearchItem.id, mode)
      : null;

  const investigateDisabledReason = mutation.isPending
    ? "Wait for the current analysis to finish."
    : (selectedCandidateFollowUp?.reason ?? "");

  const activeClaimNodeIds = (() => {
    if (relationshipGraph) {
      const claimIds = (id: string) => {
        const record = relationshipGraph.evidence.find((item) => item.finding_id === id);
        return (
          record?.record_kind === "source_passage" ? (record.linked_finding_ids ?? []) : [id]
        ).map((findingId) => `claim-${findingId}`);
      };
      const researchItem = current?.researchWorkspace?.items.find(
        (item) => relationshipSelection?.kind === "node" && item.id === relationshipSelection.id,
      );
      if (researchItem) return researchItem.findingIds.map((id) => `claim-${id}`);
      if (relationshipSelection?.kind === "node") {
        return [relationshipSelection.id];
      }
      const selectedEdges = relationshipSelection
        ? relationshipGraph.edges.filter((edge) =>
            relationshipSelection.kind === "edge"
              ? edge.id === relationshipSelection.id
              : edge.source === relationshipSelection.id ||
                edge.target === relationshipSelection.id,
          )
        : [];

      return [...new Set(selectedEdges.flatMap((edge) => edge.finding_ids.flatMap(claimIds)))];
    }

    return isComparisonGraph
      ? (selectedComparisonItem?.findingIds ?? []).map((id) => `claim-${id}`)
      : !current || !selection
        ? []
        : selection.kind === "edge"
          ? current.edges
              .filter((edge) => edge.id === selection.id)
              .map((edge) => (current.claimHistory ? edge.source : edge.target))
          : current.claimHistory
            ? [selection.id]
            : [
                selection.id,
                ...current.edges
                  .filter((edge) => edge.source === selection.id)
                  .map((edge) => edge.target),
              ];
  })();

  return (
    <div className="crossbranch-app">
      <header className="workbench-header">
        <div className="flex items-center gap-2.5">
          <span className="text-primary">
            <GitBranch className="h-7 w-7" />
          </span>
          <div>
            <h1 className="workbench-brand">Crossbranch</h1>
            <p className="workbench-tagline">Research through connected evidence</p>
          </div>
        </div>
        <div className="workbench-actions">
          <ThemeControls />
          {/* Demo mode toggle hidden for live-only presentation; demo fixtures remain intact. */}
          <button
            type="button"
            disabled={!turns.some((turn) => turn.answer)}
            onClick={() => downloadInvestigationMarkdown(turns)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export
          </button>
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={startNewAnalysis}
            className="rounded-lg border border-border px-3 py-2 text-xs font-medium transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
          >
            New conversation
          </button>
          <ProductTour />
        </div>
      </header>

      {mode === "live" && allowEndpointConfiguration && (
        <div className="border-b border-border bg-surface px-5 py-3">
          <label htmlFor="backend-url" className="text-xs font-semibold">
            Live backend URL
          </label>
          <input
            id="backend-url"
            type="url"
            value={backendUrl}
            placeholder="https://your-backend.example.org"
            disabled={mutation.isPending}
            onChange={(event) => {
              const value = event.target.value;
              if (value !== backendUrl) startNewAnalysis();
              setBackendUrl(value);
              try {
                window.localStorage.setItem("crossbranch.backend-url", value);
              } catch {
                /* Optional preference. */
              }
            }}
            className="ml-3 w-full max-w-md rounded-lg border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-ring sm:w-80"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Live mode needs a reachable HTTPS backend that allows this site's origin. The URL is
            saved only in this browser. Demo works without it.
          </p>
        </div>
      )}

      {turns.some((turn) => turn.answer) && (
        <nav
          aria-label="Investigation branches"
          className="flex items-center gap-1.5 overflow-x-auto border-b border-border bg-surface px-5 py-2 text-xs"
        >
          <span className="mr-1 shrink-0 font-semibold text-muted-foreground">Branches:</span>
          {turns
            .filter((turn): turn is Turn & { answer: QAAnswer } => Boolean(turn.answer))
            .map((turn, index) => {
              const active = turn.answer.id === current?.id;
              const hasGap = Boolean(turn.answer.researchWorkspace?.items.length);
              const shortTitle =
                turn.question.length > 42 ? `${turn.question.slice(0, 40)}…` : turn.question;
              return (
                <div key={turn.answer.id} className="flex shrink-0 items-center gap-1.5">
                  {index > 0 && <span className="text-muted-foreground">↳</span>}
                  <button
                    type="button"
                    onClick={() => {
                      setCurrent(turn.answer);
                      setSelection(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                      active
                        ? "border-primary bg-background text-foreground shadow-xs"
                        : "border-border bg-surface-2 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        hasGap ? "bg-[color:var(--status-candidate)]" : "bg-primary"
                      }`}
                    />
                    <span>
                      {index + 1}. {shortTitle}
                    </span>
                  </button>
                </div>
              );
            })}
        </nav>
      )}

      <ResizableWorkspace selectionKey={selection?.id} turnCount={turns.length}>
        <section className="conversation-pane" aria-label="Research conversation">
          <header className="conversation-header">
            <h2>Conversation</h2>
            <span>{mode === "demo" ? "Scripted example" : "Abstract-based research"}</span>
          </header>
          <div className="min-h-0 flex-1">
            <ChatPanel
              turns={turns}
              pending={mutation.isPending}
              onAsk={(question, continueTopic) => submitQuestion(question, continueTopic)}
              canChooseTopic={mode === "live" && conversationAnswer !== null}
              onEntityClick={(id, answer, linkedIds) => {
                const researchItem = answer.researchWorkspace?.items.find((item) => item.id === id);
                if (researchItem) {
                  setCurrent(answer);
                  setLinkedNodeIds(researchItem.relationshipIds);
                  setSelection({ kind: "node", id });
                  return;
                }
                const concept = answer.relationshipGraph?.nodes.find((node) => node.id === id);
                if (concept) {
                  setCurrent(answer);
                  setLinkedNodeIds(
                    answer
                      .relationshipGraph!.edges.filter(
                        (edge) => edge.source === id || edge.target === id,
                      )
                      .map((edge) => edge.id),
                  );
                  setSelection({ kind: "node", id });
                  return;
                }
                const originalIds = linkedIds ?? [id];

                const findingIds = new Set(
                  originalIds.map((value) => value.replace(/^claim-/, "")),
                );

                const matchingEdges =
                  answer.relationshipGraph?.edges.filter((edge) =>
                    edge.finding_ids.some((findingId) => findingIds.has(findingId)),
                  ) ?? [];

                setCurrent(answer);

                if (answer.relationshipGraph) {
                  setLinkedNodeIds(matchingEdges.map((edge) => edge.id));

                  const firstEdge = matchingEdges[0];

                  setSelection(firstEdge ? { kind: "edge", id: firstEdge.id } : null);
                  return;
                }

                setLinkedNodeIds(originalIds);
                setSelection({ kind: "node", id });
              }}
              activeEntityId={selection?.kind === "node" ? selection.id : null}
              hoveredEntityId={hoveredEntityId}
              onEntityHover={setHoveredEntityId}
              activeEntityIds={activeClaimNodeIds}
              activeAnswerId={current?.id}
            />
          </div>

          <details className="follow-up-options" open={turns.length === 0 ? true : undefined}>
            <summary>
              {turns.length ? "Continue this investigation" : "Questions to explore"}
            </summary>
            {mode === "live" && conversationAnswer?.analysisContexts?.length ? (
              <label className="mb-3 block text-xs text-muted-foreground">
                Follow-up focus
                <select
                  value={followUpClaimIndex}
                  disabled={mutation.isPending}
                  onChange={(event) => setFollowUpClaimIndex(Number(event.target.value))}
                  className="mt-1 block w-full rounded-lg border border-border bg-background p-2 text-xs text-foreground"
                >
                  {conversationAnswer.analysisContexts.map((context, index) => (
                    <option key={index} value={index}>
                      {context.claim}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block">
                  Related questions use this claim. Select New topic beside the chat input to change
                  focus without clearing the conversation.
                </span>
              </label>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {followUps.map((followUp) => (
                <button
                  key={followUp}
                  disabled={mutation.isPending}
                  onClick={() => submitQuestion(followUp)}
                  className="rounded-full border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
                >
                  {followUp}
                </button>
              ))}
            </div>
          </details>
        </section>

        <div className="visual-evidence-pane" aria-label="Visual evidence workspace">
          <div className="evidence-primary-view">
            {current ? (
              relationshipGraph ? (
                <RelationshipGraphPanel
                  key={`${current.id}-${graphScope}-${turnGraphs.length}`}
                  graph={relationshipGraph}
                  research={researchWorkspace}
                  citations={current.citations}
                  selection={relationshipSelection}
                  onSelect={selectGraphItem}
                  highlightedEdgeIds={linkedNodeIds}
                  onInvestigate={investigateCandidate}
                  investigateDisabledReason={investigateDisabledReason}
                  onRetryAnalysis={
                    mode === "live" &&
                    (relationshipGraph.extraction_status === "failed" ||
                      current.researchWorkspace?.state === "failed")
                      ? () => submitQuestion(current.question)
                      : undefined
                  }
                  isRetrying={mutation.isPending}
                  graphScope={graphScope}
                  onGraphScopeChange={setGraphScope}
                  canToggleScope={canToggleScope}
                  hoveredEntityId={hoveredEntityId}
                  onEntityHover={setHoveredEntityId}
                  argumentNodes={current.nodes}
                  argumentEdges={current.edges}
                  activeClaim={current.analysisContexts?.[0]?.claim ?? current.question}
                />
              ) : isComparisonGraph ? (
                <ComparisonGraphPanel
                  nodes={current.nodes}
                  edges={current.edges}
                  selection={selection}
                  onSelect={selectGraphItem}
                  highlightedNodeIds={linkedNodeIds}
                />
              ) : (
                <GraphPanel
                  nodes={current.nodes}
                  edges={current.edges}
                  selection={selection}
                  onSelect={selectGraphItem}
                  history={current.claimHistory}
                />
              )
            ) : (
              <div className="evidence-welcome">
                <Network className="h-8 w-8 text-primary/50" />
                <h2 className="mt-4 font-display text-lg font-semibold">Follow the connections</h2>
                <p className="mt-2 max-w-sm text-sm text-muted-foreground">
                  Ask a research question to connect concepts, compare study conditions and inspect
                  what remains uncertain.
                </p>
              </div>
            )}
          </div>
          {!relationshipGraph && current && (
            <div className="legacy-evidence-dock">
              {selection ? (
                <EvidencePanel
                  answer={current}
                  selection={selection}
                  onClose={() => setSelection(null)}
                />
              ) : (
                <DiscoveryPanel
                  answer={current}
                  onSelectGap={(id) => setSelection({ kind: "node", id })}
                />
              )}
            </div>
          )}
        </div>
      </ResizableWorkspace>
    </div>
  );
}
