import { useState, useRef, useEffect } from "react";
import { StudyComparison } from "./StudyComparison";
import {
  explainContextDifferences,
  hasConflictingEffects,
  studyReports,
  type StudyReport,
} from "../../lib/study-comparison";
import { conceptColor } from "../../lib/claim-linking";
import type { ResearchWorkspace } from "../../lib/research-workspace";
import type { Citation, GraphEdge, GraphNode } from "../../lib/qa-types";
import { ResearchInspector } from "./ResearchInspector";
import type { PointerEvent as ReactPointerEvent } from "react";

import {
  canonicalSourceKey,
  doiUrl,
  EFFECT_LABELS,
  groupRelationshipReports,
  PREDICATE_LABELS,
} from "../../lib/relationship-graph";

import type {
  RelationshipEdge,
  RelationshipGraph,
  RelationshipSelection,
  RelationshipEvidence,
} from "../../lib/relationship-graph";

type Point = { x: number; y: number };

function LinkedFindings({
  evidence,
  graph,
}: {
  evidence: RelationshipEvidence;
  graph: RelationshipGraph;
}) {
  if (evidence.record_kind !== "source_passage") return null;
  const findings = graph.evidence.filter((item) =>
    evidence.linked_finding_ids?.includes(item.finding_id),
  );
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-primary">
        Associated extracted findings ({findings.length})
      </summary>
      {findings.length === 0 && (
        <p>
          No selected extracted finding is linked to this passage. It remains inspectable as source
          text.
        </p>
      )}
      {findings.map((finding) => (
        <section key={finding.finding_id} className="mt-3 space-y-2">
          <p>{finding.statement}</p>
          <p className="text-xs text-muted-foreground">
            {finding.evidence_type.replace(/_/g, " ")}
          </p>
          <dl>
            {Object.entries(finding.context).map(([key, value]) => (
              <div key={key}>
                <dt className="text-xs text-muted-foreground">{key.replace(/_/g, " ")}</dt>
                <dd>{contextValue(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </details>
  );
}
type View = { x: number; y: number; width: number; height: number };

type Props = {
  graph: RelationshipGraph;
  selection: RelationshipSelection | null;
  onSelect: (selection: RelationshipSelection | null) => void;
  highlightedEdgeIds?: string[];
  research?: ResearchWorkspace | undefined;
  onInvestigate?: ((id: string) => void) | undefined;
  investigateDisabledReason?: string | undefined;
  onRetryAnalysis?: (() => void) | undefined;
  isRetrying?: boolean | undefined;
  graphScope?: "full" | "turn" | undefined;
  onGraphScopeChange?: ((scope: "full" | "turn") => void) | undefined;
  canToggleScope?: boolean | undefined;
  hoveredEntityId?: string | null | undefined;
  onEntityHover?: ((id: string | null) => void) | undefined;
  argumentNodes?: GraphNode[] | undefined;
  argumentEdges?: GraphEdge[] | undefined;
  activeClaim?: string | undefined;
  citations?: Citation[] | undefined;
};

type Gesture =
  | {
      kind: "pan";
      start: Point;
      view: View;
      scaleX: number;
      scaleY: number;
    }
  | {
      kind: "node";
      id: string;
      start: Point;
      original: Point;
      scaleX: number;
      scaleY: number;
    };

const INITIAL_VIEW: View = {
  x: 0,
  y: 0,
  width: 1000,
  height: 700,
};

function pillSize(label: string) {
  const lines = labelLines(label, 20, 2);
  const maxChars = Math.max(...lines.map((line) => line.length), 4);
  const width = Math.max(96, Math.min(188, Math.round(maxChars * 8.4 + 34)));
  const height = lines.length === 1 ? 42 : 58;
  return { lines, width, height, rx: height / 2 };
}

function initialPositions(
  graph: RelationshipGraph,
  research?: ResearchWorkspace,
): Record<string, Point> {
  const degree = new Map<string, number>();

  for (const edge of graph.edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
  }

  const sorted = [...graph.nodes].sort(
    (a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.label.localeCompare(b.label),
  );

  const connected = sorted.filter((n) => (degree.get(n.id) ?? 0) > 0);
  const isolated = sorted.filter((n) => (degree.get(n.id) ?? 0) === 0);
  const points: Record<string, Point> = {};

  const hasResearch = Boolean(research?.items.length);
  const centerX = hasResearch ? 340 : 500;

  if (connected.length === 1) {
    points[connected[0]!.id] = { x: centerX, y: 320 };
  } else if (connected.length === 2) {
    points[connected[0]!.id] = { x: centerX - 210, y: 315 };
    points[connected[1]!.id] = { x: centerX + 210, y: 315 };
  } else if (connected.length > 2) {
    // Hub-and-cluster: offset hub slightly below ring center so chords between opposite neighbors never cross the hub.
    const hub = connected[0]!;
    points[hub.id] = { x: centerX, y: 365 };
    const ring = connected.slice(1);
    ring.forEach((node, index) => {
      const angle = (index / ring.length) * Math.PI * 2 - Math.PI / 2;
      points[node.id] = {
        x: centerX + Math.cos(angle) * 340,
        y: 320 + Math.sin(angle) * 230,
      };
    });
  }

  if (isolated.length > 0) {
    // Compact dual-ring / spiral around the core so nodes stay clear of edge pills.
    const innerCount = Math.min(isolated.length, 10);
    const outerCount = Math.max(0, isolated.length - innerCount);
    isolated.forEach((node, index) => {
      if (isolated.length === 1 && connected.length === 0) {
        points[node.id] = { x: centerX, y: 320 };
        return;
      }
      const isOuter = index >= innerCount;
      const ringIndex = isOuter ? index - innerCount : index;
      const ringTotal = isOuter ? outerCount : innerCount;
      const rx = connected.length > 0 ? (isOuter ? 580 : 475) : isOuter ? 330 : 220;
      const ry = connected.length > 0 ? (isOuter ? 390 : 320) : isOuter ? 235 : 155;
      const angle =
        (ringIndex / Math.max(1, ringTotal)) * Math.PI * 2 - (isOuter ? Math.PI / 6 : Math.PI / 2);
      points[node.id] = {
        x: centerX + Math.cos(angle) * rx,
        y: 320 + Math.sin(angle) * ry,
      };
    });
  }

  // Light bounding-box repulsion pass to guarantee zero overlapping pills.
  const sizes = new Map(graph.nodes.map((node) => [node.id, pillSize(node.label)]));
  for (let step = 0; step < 16; step += 1) {
    for (let i = 0; i < graph.nodes.length; i += 1) {
      for (let j = i + 1; j < graph.nodes.length; j += 1) {
        const a = graph.nodes[i]!;
        const b = graph.nodes[j]!;
        const pa = points[a.id];
        const pb = points[b.id];
        const sa = sizes.get(a.id);
        const sb = sizes.get(b.id);
        if (!pa || !pb || !sa || !sb) continue;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const minX = (sa.width + sb.width) / 2 + 18;
        const minY = (sa.height + sb.height) / 2 + 16;
        const overlapX = minX - Math.abs(dx);
        const overlapY = minY - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          if (overlapX < overlapY) {
            const push = (overlapX / 2) * (dx >= 0 ? 1 : -1 || 1);
            pa.x -= push;
            pb.x += push;
          } else {
            const push = (overlapY / 2) * (dy >= 0 ? 1 : -1 || 1);
            pa.y -= push;
            pb.y += push;
          }
        }
      }
    }
  }

  // Place research gaps/candidates in a clean vertical column to the right of all concept nodes.
  const researchItems = research?.items ?? [];
  if (researchItems.length > 0) {
    const conceptPoints = Object.values(points);
    const maxConceptX = conceptPoints.length
      ? Math.max(...conceptPoints.map((p) => p.x)) + 130
      : 540;
    const researchX = maxConceptX + 210;
    const spacing = 148;
    const startY = 320 - ((researchItems.length - 1) * spacing) / 2;
    researchItems.forEach((item, index) => {
      points[item.id] = {
        x: researchX,
        y: startY + index * spacing,
      };
    });
  }
  return points;
}

function fitView(points: Record<string, Point>, aspect = 10 / 7): View {
  const values = Object.values(points);
  if (!values.length) return INITIAL_VIEW;

  const minX = Math.min(...values.map((point) => point.x)) - 120;
  const maxX = Math.max(...values.map((point) => point.x)) + 120;
  const minY = Math.min(...values.map((point) => point.y)) - 55;
  const maxY = Math.max(...values.map((point) => point.y)) + 55;

  const width = Math.max(420, maxX - minX, (maxY - minY) * aspect);
  const height = width / aspect;

  return {
    x: (minX + maxX - width) / 2,
    y: (minY + maxY - height) / 2,
    width,
    height,
  };
}

function focusView(
  selection: RelationshipSelection | null,
  graph: RelationshipGraph,
  research: ResearchWorkspace | undefined,
  points: Record<string, Point>,
  aspect = 10 / 7,
): View {
  if (!selection) return fitView(points, aspect);
  const focusIds = new Set<string>();
  if (selection.kind === "node") {
    focusIds.add(selection.id);
    const item = research?.items.find((entry) => entry.id === selection.id);
    if (item && points[selection.id]) {
      const center = points[selection.id]!;
      const nearest = [...item.conceptIds]
        .filter((cid) => Boolean(points[cid]))
        .sort(
          (a, b) =>
            Math.hypot(points[a]!.x - center.x, points[a]!.y - center.y) -
            Math.hypot(points[b]!.x - center.x, points[b]!.y - center.y),
        )
        .slice(0, 2);
      for (const cid of nearest) focusIds.add(cid);
    } else if (item) {
      for (const cid of item.conceptIds) focusIds.add(cid);
    } else {
      for (const edge of graph.edges) {
        if (edge.source === selection.id) focusIds.add(edge.target);
        if (edge.target === selection.id) focusIds.add(edge.source);
      }
    }
  } else {
    const edge = graph.edges.find((entry) => entry.id === selection.id);
    if (edge) {
      focusIds.add(edge.source);
      focusIds.add(edge.target);
    }
  }
  const subset: Record<string, Point> = {};
  for (const id of focusIds) {
    if (points[id]) subset[id] = points[id]!;
  }
  return Object.keys(subset).length ? fitView(subset, aspect) : fitView(points, aspect);
}

function edgePillLabel(edge: RelationshipEdge): string {
  const count = `${edge.source_count}p`;
  if (edge.reported_effects.length > 1) {
    return `${hasConflictingEffects(edge.reported_effects) ? "⚡ Conflict" : "⚡ Varied"} · ${count}`;
  }
  const effect = edge.reported_effects[0] ?? "unknown";
  const labels: Record<RelationshipEdge["reported_effects"][number], string> = {
    improved: "↑ Improved",
    worsened: "↓ Worsened",
    increased: "↑ Increased",
    decreased: "↓ Decreased",
    no_change: "No change",
    associated: "Associated",
    unknown: PREDICATE_LABELS[edge.predicate],
  };
  return `${labels[effect]} · ${count}`;
}

function shortLabel(value: string, max = 25): string {
  return value.length > max ? `${value.slice(0, max - 1)}...` : value;
}

function labelLines(value: string, max = 26, count = 2): string[] {
  const lines: string[] = [];
  for (const word of value.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && last.length + word.length + 1 <= max) lines[lines.length - 1] += ` ${word}`;
    else lines.push(word);
  }
  if (lines.length > count)
    return [...lines.slice(0, count - 1), shortLabel(lines.slice(count - 1).join(" "), max)];
  return lines.map((line) => shortLabel(line, max));
}

function contextValue(value: string): string {
  const normalized = value.trim().toLowerCase();

  if (
    !normalized ||
    ["unknown", "not stated", "not specified", "not reported", "n/a", "none"].includes(normalized)
  ) {
    return "Unknown in extracted evidence";
  }

  return value;
}

function edgeGeometry(
  edge: RelationshipEdge,
  graph: RelationshipGraph,
  points: Record<string, Point>,
) {
  const source = points[edge.source];
  const target = points[edge.target];

  if (!source || !target) return null;

  const siblings = graph.edges
    .filter(
      (candidate) =>
        (candidate.source === edge.source && candidate.target === edge.target) ||
        (candidate.source === edge.target && candidate.target === edge.source),
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const index = siblings.findIndex((candidate) => candidate.id === edge.id);
  const offset = (index - (siblings.length - 1) / 2) * 115;

  // A canonical orientation keeps parallel curves separated even when
  // individual relationships have opposite source/target orders.
  const start = edge.source.localeCompare(edge.target) < 0 ? source : target;
  const end = start === source ? target : source;

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.max(1, Math.hypot(dx, dy));

  const control = {
    x: (source.x + target.x) / 2 - (dy / length) * offset,
    y: (source.y + target.y) / 2 + (dx / length) * offset,
  };

  return {
    path: `M ${source.x} ${source.y} Q ${control.x} ${control.y} ${target.x} ${target.y}`,
    label: {
      x: source.x / 4 + control.x / 2 + target.x / 4,
      y: source.y / 4 + control.y / 2 + target.y / 4,
    },
  };
}

function EvidenceDrawer({
  graph,
  selection,
  onSelect,
  reportKey,
  onCompare,
}: {
  graph: RelationshipGraph;
  selection: RelationshipSelection;
  onSelect: Props["onSelect"];
  reportKey?: string | undefined;
  onCompare: () => void;
}) {
  const selectedNode =
    selection.kind === "node" ? graph.nodes.find((node) => node.id === selection.id) : undefined;

  const selectedEdge =
    selection.kind === "edge" ? graph.edges.find((edge) => edge.id === selection.id) : undefined;

  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));

  const edgeTitle = (edge: RelationshipEdge) =>
    `${nodeById.get(edge.source)?.label ?? "Concept"} — ${
      nodeById.get(edge.target)?.label ?? "Concept"
    }`;

  return (
    <aside aria-label="Relationship evidence" className="evidence-inspector">
      <div className="inspector-heading">
        <div>
          <p className="workbench-eyebrow">Source evidence</p>
          <h3 className="mt-1 font-semibold">
            {selectedNode?.label ??
              (selectedEdge ? edgeTitle(selectedEdge) : "Selection unavailable")}
          </h3>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="dock-action" onClick={onCompare}>
            Compare conditions
          </button>
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="rounded border border-border px-2 py-1 text-sm"
            aria-label="Close evidence inspector"
          >
            Close
          </button>
        </div>
      </div>

      <div className="inspector-content space-y-5 text-sm">
        {selectedNode && (
          <>
            <p className="text-muted-foreground">
              {selectedNode.kind === "other" ? "Source-backed concept" : selectedNode.kind}. Source
              mentions establish occurrence in selected evidence. Relationships, when available,
              have separate evidence and interpretation.
            </p>
            {(selectedNode.mentions ?? []).map((mention) => {
              const finding = graph.evidence.find((item) => item.finding_id === mention.finding_id);
              if (!finding) return null;
              return (
                <section
                  key={`${mention.finding_id}-${mention.text}`}
                  className="space-y-2 rounded-lg border border-border p-3"
                >
                  <p className="font-semibold">{finding.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {finding.year ?? "Year unavailable"} ·{" "}
                    {finding.evidence_type.replace(/_/g, " ")}
                  </p>
                  <p>
                    Exact source mention: <strong>{mention.text}</strong>
                  </p>
                  <blockquote className="border-l-2 border-primary pl-3">
                    {finding.quote}
                  </blockquote>
                  <LinkedFindings evidence={finding} graph={graph} />
                  {doiUrl(finding.doi) && (
                    <a
                      href={doiUrl(finding.doi)!}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary underline"
                    >
                      Open paper
                    </a>
                  )}
                </section>
              );
            })}
            {!graph.edges.some(
              (edge) => edge.source === selectedNode.id || edge.target === selectedNode.id,
            ) && (
              <p className="text-xs text-muted-foreground">
                No validated relationship is attached to this concept in this response. Its source
                mention remains inspectable above.
              </p>
            )}

            {graph.edges
              .filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id)
              .map((edge) => (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => onSelect({ kind: "edge", id: edge.id })}
                  className="block w-full rounded-lg border border-border p-3 text-left hover:bg-muted"
                >
                  <span className="block font-medium">{edgeTitle(edge)}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {PREDICATE_LABELS[edge.predicate]} · {edge.source_count} source
                    {edge.source_count === 1 ? "" : "s"}
                  </span>
                </button>
              ))}
          </>
        )}

        {selectedEdge && (
          <>
            <div className="space-y-2">
              <p className="font-medium">{PREDICATE_LABELS[selectedEdge.predicate]}</p>

              <p className="text-muted-foreground">
                {selectedEdge.assessments.length} source report
                {selectedEdge.assessments.length === 1 ? "" : "s"} from {selectedEdge.source_count}{" "}
                source
                {selectedEdge.source_count === 1 ? "" : "s"}.
              </p>

              <p>{selectedEdge.assessment_note}</p>

              {(() => {
                const edgeReports = studyReports(graph, { kind: "edge", id: selectedEdge.id });
                const diffs = explainContextDifferences(edgeReports);
                if (!diffs.length) return null;
                const conflicting = hasConflictingEffects(selectedEdge.reported_effects);
                return (
                  <div
                    className={`rounded-lg border p-3 text-xs ${
                      conflicting
                        ? "border-[color:var(--status-conflict)]/40 bg-[color:var(--status-conflict)]/5"
                        : "border-border bg-surface-2"
                    }`}
                  >
                    <p
                      className={`font-semibold ${
                        conflicting ? "text-[color:var(--status-conflict)]" : "text-foreground"
                      }`}
                    >
                      {conflicting
                        ? "Why these studies conflict — differing conditions"
                        : "Differing experimental conditions"}
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {diffs.map((diff) => (
                        <li key={diff.key} className="leading-relaxed">
                          <span className="font-medium text-foreground">{diff.label}: </span>
                          {diff.values
                            .map((val) => `${val.label} (${val.effects.join(", ")})`)
                            .join(" vs. ")}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })()}
            </div>

            {groupRelationshipReports(graph, selectedEdge)
              .filter(
                (group) =>
                  !reportKey ||
                  group.reports.some(
                    ({ assessment }) =>
                      `${selectedEdge.id}:${selectedEdge.assessments.indexOf(assessment)}` ===
                      reportKey,
                  ),
              )
              .map((group) => {
                const href = doiUrl(group.paper.doi);

                return (
                  <section
                    key={group.key}
                    className="space-y-4 rounded-lg border border-border p-3"
                  >
                    <header className="space-y-1">
                      <h4 className="font-semibold">{group.paper.title || "Untitled source"}</h4>

                      <p className="text-xs text-muted-foreground">
                        {[
                          group.paper.authors,
                          group.paper.year ? `Year: ${group.paper.year}` : "Year unavailable",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>

                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-block text-xs text-primary underline"
                        >
                          DOI: {group.paper.doi}
                        </a>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          DOI: {group.paper.doi || "Unavailable"}
                        </p>
                      )}
                    </header>

                    {group.reports
                      .filter(
                        ({ assessment }) =>
                          !reportKey ||
                          `${selectedEdge.id}:${selectedEdge.assessments.indexOf(assessment)}` ===
                            reportKey,
                      )
                      .map(({ finding, assessment }, index) => {
                        const sourceLabel = nodeById.get(assessment.source_concept)?.label;

                        const targetLabel = nodeById.get(assessment.target_concept)?.label;

                        const contexts: [string, string][] = [
                          ["Population", finding.context.population],
                          ["Model", finding.context.model],
                          ["Disease stage", finding.context.disease_stage],
                          ["Intervention", finding.context.intervention],
                          ["Method", finding.context.method],
                          ["Outcome", finding.context.outcome],
                        ];

                        return (
                          <article
                            key={`${finding.finding_id}-${index}`}
                            className="space-y-3 border-t border-border pt-3"
                          >
                            <div className="flex flex-wrap gap-2 text-xs">
                              <span className="rounded bg-muted px-2 py-1">
                                {EFFECT_LABELS[assessment.effect]}
                              </span>

                              <span className="rounded bg-muted px-2 py-1">
                                {finding.evidence_type.replace(/_/g, " ")}
                              </span>
                            </div>

                            <p className="text-xs text-muted-foreground">
                              Report endpoints: {sourceLabel} / {targetLabel}
                            </p>

                            <div>
                              <p className="font-medium">Experimental condition / perturbation</p>
                              <p className="mt-1">
                                {assessment.condition_phrase ||
                                  "No explicit condition attached to this relationship."}
                              </p>
                            </div>

                            <div>
                              <p className="mb-2 font-medium">Exact relationship excerpt</p>
                              <blockquote className="border-l-2 border-primary pl-3">
                                {assessment.evidence_phrase}
                              </blockquote>
                            </div>

                            <LinkedFindings evidence={finding} graph={graph} />
                            <dl className="space-y-2">
                              {contexts.map(([label, value]) => (
                                <div key={label}>
                                  <dt className="text-xs text-muted-foreground">{label}</dt>
                                  <dd>{contextValue(value)}</dd>
                                </div>
                              ))}
                            </dl>

                            <details>
                              <summary className="cursor-pointer text-primary">
                                {finding.record_kind === "source_passage"
                                  ? "Full source passage"
                                  : "Full selected excerpt and extracted finding"}
                              </summary>
                              <p className="mt-2">{finding.quote}</p>
                              <p className="mt-3 text-muted-foreground">
                                Extracted finding: {finding.statement}
                              </p>
                            </details>
                          </article>
                        );
                      })}
                  </section>
                );
              })}
          </>
        )}

        {!selectedNode && !selectedEdge && (
          <p>This selection is not available in the current graph.</p>
        )}
      </div>
    </aside>
  );
}

export function RelationshipGraphPanel({
  graph,
  selection,
  onSelect,
  highlightedEdgeIds = [],
  research,
  onInvestigate,
  investigateDisabledReason,
  onRetryAnalysis,
  isRetrying = false,
  graphScope = "full",
  onGraphScopeChange,
  canToggleScope = false,
  hoveredEntityId,
  onEntityHover,
  argumentNodes = [],
  argumentEdges = [],
  activeClaim,
  citations,
}: Props) {
  const [points, setPoints] = useState(() => initialPositions(graph, research));
  const [view, setView] = useState(() => fitView(initialPositions(graph, research)));
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<"connections" | "argument" | "compare">("connections");
  const [reportFocus, setReportFocus] = useState<StudyReport | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);

  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [expanded]);

  const svgRef = useRef<SVGSVGElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const draggedRef = useRef(false);
  const aspectRef = useRef(10 / 7);
  const autoFitRef = useRef(true);
  const selectionRef = useRef(selection);

  useEffect(() => {
    selectionRef.current = selection;
    autoFitRef.current = !selection;
    setView(focusView(selection, graph, research, points, aspectRef.current));
  }, [selection]);
  const pointsRef = useRef(points);
  useEffect(() => {
    pointsRef.current = points;
  }, [points]);
  useEffect(() => {
    const stage = svgRef.current?.parentElement;
    if (!stage) return;
    const observer = new ResizeObserver(() => {
      if (!stage.clientWidth || !stage.clientHeight) return;
      aspectRef.current = stage.clientWidth / stage.clientHeight;
      setView((previous) => {
        if (selectionRef.current) {
          return focusView(selectionRef.current, graph, research, pointsRef.current, aspectRef.current);
        }
        if (autoFitRef.current) return fitView(pointsRef.current, aspectRef.current);
        const height = previous.width / aspectRef.current;
        return { ...previous, y: previous.y + (previous.height - height) / 2, height };
      });
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  function pointerScale() {
    const matrix = svgRef.current?.getScreenCTM();

    return {
      scaleX: matrix ? 1 / Math.max(Math.abs(matrix.a), 0.0001) : 1,
      scaleY: matrix ? 1 / Math.max(Math.abs(matrix.d), 0.0001) : 1,
    };
  }

  function startPan(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    draggedRef.current = false;

    gestureRef.current = {
      kind: "pan",
      start: { x: event.clientX, y: event.clientY },
      view: { ...view },
      ...pointerScale(),
    };

    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function startNodeDrag(event: ReactPointerEvent<SVGGElement>, nodeId: string) {
    if (event.button !== 0) return;
    draggedRef.current = false;

    event.stopPropagation();

    const original = points[nodeId];
    if (!original) return;

    gestureRef.current = {
      kind: "node",
      id: nodeId,
      start: { x: event.clientX, y: event.clientY },
      original: { ...original },
      ...pointerScale(),
    };

    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePointer(event: ReactPointerEvent<SVGSVGElement>) {
    const gesture = gestureRef.current;
    if (!gesture) return;
    if (Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) < 3) return;
    autoFitRef.current = false;
    draggedRef.current = true;

    const dx = (event.clientX - gesture.start.x) * gesture.scaleX;
    const dy = (event.clientY - gesture.start.y) * gesture.scaleY;

    if (gesture.kind === "pan") {
      setView({
        ...gesture.view,
        x: gesture.view.x - dx,
        y: gesture.view.y - dy,
      });
      return;
    }

    setPoints((previous) => ({
      ...previous,
      [gesture.id]: {
        x: gesture.original.x + dx,
        y: gesture.original.y + dy,
      },
    }));
  }

  function zoom(factor: number) {
    autoFitRef.current = false;
    setView((previous) => {
      const width = Math.max(300, Math.min(2600, previous.width * factor));
      const height = width / aspectRef.current;

      return {
        x: previous.x + (previous.width - width) / 2,
        y: previous.y + (previous.height - height) / 2,
        width,
        height,
      };
    });
  }

  const selectedNode = selection?.kind === "node" ? selection.id : undefined;

  const selectedEdge = selection?.kind === "edge" ? selection.id : undefined;
  const selectedResearch = research?.items.find((item) => item.id === selectedNode);
  const focusedReport = reportFocus?.edge.id === selectedEdge ? reportFocus : null;
  function chooseReport(report: StudyReport) {
    setReportFocus(report);
    onSelect({ kind: "edge", id: report.edge.id });
  }
  function selectItem(value: RelationshipSelection | null) {
    setReportFocus(null);
    onSelect(value);
  }

  const validSelection =
    selection &&
    (selection.kind === "node"
      ? graph.nodes.some((node) => node.id === selection.id) || !!selectedResearch
      : graph.edges.some((edge) => edge.id === selection.id));

  return (
    <section
      className={expanded ? "relationship-workspace is-expanded" : "relationship-workspace"}
      aria-label="Concept relationship graph"
    >
      <header className="relationship-heading">
        <div>
          <p className="workbench-eyebrow">Visual evidence workspace</p>
          <h2>Connected evidence</h2>
          <p className="relationship-summary">
            {graph.nodes.length} concepts · {graph.edges.length} relationships ·{" "}
            {new Set(graph.evidence.map(canonicalSourceKey)).size} sources in graph
          </p>
        </div>

        <div className="graph-controls">
          {[
            ["Zoom in", () => zoom(0.8)],
            ["Zoom out", () => zoom(1.25)],
            [
              "Fit",
              () => {
                autoFitRef.current = true;
                setView(fitView(points, aspectRef.current));
              },
            ],
            [
              "Reset layout",
              () => {
                const next = initialPositions(graph, research);
                setPoints(next);
                autoFitRef.current = true;
                setView(fitView(next, aspectRef.current));
              },
            ],
            [expanded ? "Return" : "Expand", () => setExpanded((previous) => !previous)],
          ].map(([label, action]) => (
            <button
              key={label as string}
              type="button"
              onClick={action as () => void}
              className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
            >
              {label as string}
            </button>
          ))}
        </div>
      </header>
      <div className="relationship-tabs">
        <div role="tablist" aria-label="Evidence view">
          {(["connections", "argument", "compare"] as const).map((value) => (
            <button
              key={value}
              id={`evidence-tab-${value}`}
              type="button"
              role="tab"
              aria-selected={tab === value}
              aria-controls={`evidence-view-${value}`}
              onClick={() => setTab(value)}
              onKeyDown={(event) => {
                const order = ["connections", "argument", "compare"] as const;
                const idx = order.indexOf(tab);
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "connections"
                    : event.key === "End"
                      ? "compare"
                      : event.key === "ArrowRight"
                        ? order[(idx + 1) % order.length]!
                        : order[(idx - 1 + order.length) % order.length]!;
                setTab(next);
                document.getElementById(`evidence-tab-${next}`)?.focus();
              }}
            >
              {value === "connections"
                ? "Connections"
                : value === "argument"
                  ? "Argument map"
                  : "Compare studies"}
            </button>
          ))}
        </div>
        {canToggleScope && onGraphScopeChange && (
          <div
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-2 p-0.5 text-xs"
            role="group"
            aria-label="Mind map scope"
          >
            <button
              type="button"
              aria-pressed={graphScope === "full"}
              onClick={() => onGraphScopeChange("full")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                graphScope === "full"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Full mind map
            </button>
            <button
              type="button"
              aria-pressed={graphScope === "turn"}
              onClick={() => onGraphScopeChange("turn")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                graphScope === "turn"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              This turn
            </button>
          </div>
        )}
        <button
          type="button"
          className="dock-action"
          onClick={() => {
            setReportFocus(null);
            onSelect(null);
          }}
        >
          Reset focus
        </button>
      </div>

      {!!research?.items.length && (
        <details className="discovery-status">
          <summary>Research opportunities</summary>
          <p>{research.explanation}</p>
          {!!research.items.length && (
            <p className="text-muted-foreground">
              Dashed amber links show evidence motivating a gap or candidate; they are not reported
              scientific effects. Select an opportunity to inspect its reasoning and sources.
            </p>
          )}
          {graph.edges.length === 0 && !!research.items.length && (
            <p>
              {graph.extraction_message ??
                "No validated reported relationships were extracted. Candidate source evidence remains available."}
            </p>
          )}
        </details>
      )}
      {graph.nodes.length > 0 && graph.edges.length === 0 && graph.extraction_status === "failed" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 text-xs text-muted-foreground">
          <p>Connection mapping could not be completed for this response.</p>
          {onRetryAnalysis && (
            <button
              type="button"
              onClick={onRetryAnalysis}
              disabled={isRetrying}
              className="inline-flex items-center rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              {isRetrying ? "Retrying…" : "Retry Graph & Gap Analysis"}
            </button>
          )}
        </div>
      )}
      <div
        className="graph-stage"
        id="evidence-view-connections"
        role="tabpanel"
        aria-labelledby="evidence-tab-connections"
        hidden={tab !== "connections"}
      >
        {graph.nodes.length === 0 && !research?.items.length ? (
          <div className="flex min-h-[420px] flex-1 items-center justify-center p-8">
            <div className="max-w-md space-y-3 text-center">
              <h3 className="font-medium">
                {graph.extraction_status === "failed"
                  ? "The relationship graph could not be generated"
                  : "No sourced relationships were returned"}
              </h3>
              <p className="text-sm text-muted-foreground">
                {graph.extraction_message ??
                  "No explicit relationships were extracted from the selected evidence. This does not establish that none exist in the literature."}
              </p>
              {graph.extraction_status === "failed" && onRetryAnalysis && (
                <button
                  type="button"
                  onClick={onRetryAnalysis}
                  disabled={isRetrying}
                  className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  {isRetrying ? "Retrying…" : "Retry Graph & Gap Analysis"}
                </button>
              )}
            </div>
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
            className="relationship-canvas touch-none select-none"
            aria-label="Interactive concepts and relationships"
            onPointerDown={startPan}
            onPointerMove={movePointer}
            onPointerUp={() => {
              gestureRef.current = null;
            }}
            onPointerCancel={() => {
              gestureRef.current = null;
            }}
          >
            {graph.edges.map((edge) => {
              const geometry = edgeGeometry(edge, graph, points);
              if (!geometry) return null;

              const active =
                selectedEdge === edge.id ||
                selectedNode === edge.source ||
                selectedNode === edge.target ||
                hoveredEntityId === edge.source ||
                hoveredEntityId === edge.target ||
                highlightedEdgeIds.includes(edge.id) ||
                !!selectedResearch?.relationshipIds.includes(edge.id) ||
                hoveredEdge === edge.id;

              const varied = edge.reported_effects.length > 1;
              const unspecified =
                edge.reported_effects.length === 1 && edge.reported_effects[0] === "unknown";

              const conflicting = hasConflictingEffects(edge.reported_effects);
              const color = active
                ? "var(--primary)"
                : conflicting
                  ? "var(--status-conflict)"
                  : varied
                    ? "var(--status-context)"
                    : unspecified
                      ? "var(--muted-foreground)"
                      : "var(--foreground)";

              const dashArray = varied ? "8 5" : unspecified ? "3 4" : undefined;

              const effectText = conflicting
                ? "Conflicting reports: inspect differing conditions"
                : varied
                  ? "Varied reports: inspect context"
                  : EFFECT_LABELS[edge.reported_effects[0] ?? "unknown"];

              return (
                <g
                  key={edge.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${edge.label}; ${effectText}; ${edge.source_count} sources`}
                  className="cursor-pointer outline-none focus:opacity-70"
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseEnter={() => setHoveredEdge(edge.id)}
                  onMouseLeave={() => setHoveredEdge(null)}
                  onClick={() => selectItem({ kind: "edge", id: edge.id })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      selectItem({ kind: "edge", id: edge.id });
                    }
                  }}
                >
                  <title>{`${edge.label}. ${effectText}. Select to inspect evidence.`}</title>

                  <path
                    d={geometry.path}
                    fill="none"
                    stroke={color}
                    strokeWidth={22}
                    strokeOpacity={0}
                    pointerEvents="stroke"
                  />

                  <path
                    d={geometry.path}
                    fill="none"
                    stroke={color}
                    strokeWidth={active ? 4 : varied ? 2.8 : 2.4}
                    strokeDasharray={dashArray}
                    strokeOpacity={active || varied ? 1 : unspecified ? 0.6 : 0.72}
                    pointerEvents="none"
                  />

                  <rect
                    x={geometry.label.x - 76}
                    y={geometry.label.y - 12}
                    width={152}
                    height={24}
                    rx={12}
                    fill="var(--surface)"
                    stroke={active || varied ? color : "var(--border)"}
                    strokeWidth={active ? 1.5 : 1}
                    strokeOpacity={active || varied ? 0.85 : 0.55}
                  />

                  <text
                    x={geometry.label.x}
                    y={geometry.label.y + 4}
                    textAnchor="middle"
                    fill={
                      active
                        ? color
                        : conflicting
                          ? "var(--status-conflict)"
                          : varied
                            ? "var(--status-context)"
                            : "var(--foreground)"
                    }
                    fontSize={11.5}
                    fontWeight={600}
                  >
                    {edgePillLabel(edge)}
                  </text>
                </g>
              );
            })}

            {selectedEdge &&
              studyReports(graph, { kind: "edge", id: selectedEdge }).map(
                (report, index, reports) => {
                  const geometry = edgeGeometry(report.edge, graph, points);
                  if (!geometry) return null;
                  const offset = (index - (reports.length - 1) / 2) * 30;
                  return (
                    <g
                      key={report.key}
                      role="button"
                      tabIndex={0}
                      aria-label={`${report.sourceLabel}: ${EFFECT_LABELS[report.assessment.effect]}, ${report.finding.title}`}
                      className="graph-report-marker"
                      transform={`translate(${geometry.label.x + 123},${geometry.label.y + offset})`}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => chooseReport(report)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          chooseReport(report);
                        }
                      }}
                    >
                      <title>{`${report.finding.title}: ${EFFECT_LABELS[report.assessment.effect]}`}</title>
                      <rect
                        x={-20}
                        y={-12}
                        width={40}
                        height={24}
                        rx={12}
                        fill={`var(--source-${report.sourceIndex % 4}-wash)`}
                        stroke={
                          focusedReport?.key === report.key ? "var(--primary)" : "var(--border)"
                        }
                      />
                      <text textAnchor="middle" y={4} fontSize={11} fill="var(--foreground)">
                        {report.sourceLabel}
                      </text>
                    </g>
                  );
                },
              )}
            {(research?.items ?? []).map((item) => {
              const point = points[item.id];
              if (!point) return null;
              const isSelected = selectedNode === item.id;
              const allParents = [...new Set([...item.conceptIds, ...(item.parentId ? [item.parentId] : [])])];
              const parents = isSelected
                ? allParents
                : [...new Set([...(item.parentId ? [item.parentId] : []), ...item.conceptIds.slice(0, 2)])];
              return (
                <g key={item.id}>
                  {parents.map((id) => {
                    const parent = points[id];
                    return parent ? (
                      <line
                        key={id}
                        x1={parent.x}
                        y1={parent.y}
                        x2={point.x}
                        y2={point.y}
                        stroke="var(--status-context)"
                        strokeWidth={isSelected ? 2.5 : 1.25}
                        strokeOpacity={isSelected ? 0.9 : 0.28}
                        strokeDasharray="7 6"
                        pointerEvents="none"
                      >
                        <title>
                          Evidence motivates this research question; no observed effect is asserted.
                        </title>
                      </line>
                    ) : null;
                  })}
                  <g
                    transform={`translate(${point.x}, ${point.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${item.kind}: ${item.title}`}
                    className="cursor-grab outline-none focus:opacity-70"
                    onPointerDown={(event) => startNodeDrag(event, item.id)}
                    onClick={() => {
                      if (!draggedRef.current) selectItem({ kind: "node", id: item.id });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        selectItem({ kind: "node", id: item.id });
                      }
                    }}
                  >
                    <title>{item.title}</title>
                    <rect
                      x={-150}
                      y={-53}
                      width={300}
                      height={106}
                      rx={15}
                      fill="var(--gap-surface)"
                      stroke="var(--status-context)"
                      strokeWidth={selectedNode === item.id ? 3 : 2}
                      strokeDasharray="7 5"
                    />
                    <text
                      y={-31}
                      textAnchor="middle"
                      fill="var(--status-context)"
                      fontSize={12}
                      fontWeight={600}
                    >
                      {item.kind === "gap"
                        ? "Gap in selected evidence"
                        : item.kind === "hypothesis"
                          ? "Candidate hypothesis"
                          : "Candidate investigation"}
                    </text>
                    <text textAnchor="middle" fill="var(--foreground)" fontSize={12}>
                      {labelLines(
                        item.kind === "hypothesis" && item.hypothesis
                          ? item.hypothesis
                          : item.title,
                        38,
                        3,
                      ).map((line, index) => (
                        <tspan key={index} x={0} y={-9 + index * 15}>
                          {line}
                        </tspan>
                      ))}
                    </text>
                    <text y={43} textAnchor="middle" fill="var(--muted-foreground)" fontSize={10}>
                      {item.evidence.length} motivating findings · select to inspect
                    </text>
                  </g>
                </g>
              );
            })}
            {graph.nodes.map((node) => {
              const point = points[node.id];
              if (!point) return null;
              const mentionOnly = !graph.edges.some(
                (edge) => edge.source === node.id || edge.target === node.id,
              );

              const active =
                selectedNode === node.id ||
                hoveredEntityId === node.id ||
                (hoveredEdge !== null &&
                  graph.edges.some(
                    (edge) =>
                      edge.id === hoveredEdge &&
                      (edge.source === node.id || edge.target === node.id),
                  ));

              return (
                <g
                  key={node.id}
                  transform={`translate(${point.x}, ${point.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.label}, ${node.kind}`}
                  className="cursor-grab outline-none focus:opacity-70"
                  onPointerDown={(event) => startNodeDrag(event, node.id)}
                  onMouseEnter={() => onEntityHover?.(node.id)}
                  onMouseLeave={() => onEntityHover?.(null)}
                  onClick={() => {
                    if (!draggedRef.current) selectItem({ kind: "node", id: node.id });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      selectItem({ kind: "node", id: node.id });
                      return;
                    }

                    const movement: Record<string, Point> = {
                      ArrowLeft: { x: -12, y: 0 },
                      ArrowRight: { x: 12, y: 0 },
                      ArrowUp: { x: 0, y: -12 },
                      ArrowDown: { x: 0, y: 12 },
                    };

                    const delta = movement[event.key];
                    if (!delta) return;

                    event.preventDefault();

                    setPoints((previous) => ({
                      ...previous,
                      [node.id]: {
                        x: point.x + delta.x,
                        y: point.y + delta.y,
                      },
                    }));
                  }}
                >
                  <title>{`${node.label}${mentionOnly ? " (source mention)" : ` (${node.kind})`}`}</title>

                  {(() => {
                    const nodeColor = conceptColor(node.id);
                    const { lines, width, height, rx } = pillSize(node.label);
                    return (
                      <>
                        <rect
                          x={-width / 2}
                          y={-height / 2}
                          width={width}
                          height={height}
                          rx={rx}
                          fill="var(--surface)"
                        />
                        <rect
                          x={-width / 2}
                          y={-height / 2}
                          width={width}
                          height={height}
                          rx={rx}
                          fill={active ? `${nodeColor}28` : `${nodeColor}14`}
                          stroke={active ? nodeColor : `${nodeColor}88`}
                          strokeWidth={active ? 2 : 1.25}
                          strokeDasharray={mentionOnly ? "5 3" : undefined}
                          strokeLinecap="round"
                        />

                        <text textAnchor="middle" fill="var(--foreground)" fontSize={14} fontWeight={500}>
                          {lines.map((line, index) => (
                            <tspan key={index} x={0} y={(lines.length === 1 ? 5 : -4) + index * 17}>
                              {line}
                            </tspan>
                          ))}
                        </text>
                      </>
                    );
                  })()}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div
        className="graph-stage overflow-y-auto p-5"
        id="evidence-view-argument"
        role="tabpanel"
        aria-labelledby="evidence-tab-argument"
        hidden={tab !== "argument"}
      >
        {(() => {
          const findings = argumentNodes.filter((n) => n.role === "finding");
          const nodeStatus = (nodeId: string) =>
            argumentEdges.find((e) => e.source === nodeId || e.target === nodeId)?.status ??
            "context-dependent";
          const supports = findings.filter((n) => nodeStatus(n.id) === "supported");
          const tensions = findings.filter((n) => nodeStatus(n.id) !== "supported");
          const claimText =
            activeClaim ||
            argumentNodes.find((n) => n.role === "proposition")?.label ||
            "Active investigation claim";

          if (!findings.length && !research?.items.length) {
            return (
              <div className="flex min-h-[360px] items-center justify-center p-6 text-center text-sm text-muted-foreground">
                No argument structure was extracted for this turn yet. Switch to Connections to
                inspect source concepts.
              </div>
            );
          }

          return (
            <div className="mx-auto flex max-w-4xl flex-col gap-5">
              {/* Central Claim Hub */}
              <div className="rounded-xl border border-primary/40 bg-surface p-4 text-center shadow-xs">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-primary">
                  Central Claim
                </div>
                <p className="mt-1 text-sm font-medium text-foreground">{claimText}</p>
                <div className="mt-2 flex justify-center gap-3 text-xs text-muted-foreground">
                  <span className="text-[color:var(--status-supported)]">{supports.length} supporting</span>
                  <span>·</span>
                  <span className="text-[color:var(--status-context)]">{tensions.length} qualifying / conflicting</span>
                  <span>·</span>
                  <span className="text-[color:var(--status-candidate)]">
                    {research?.items.length ?? 0} open gap{(research?.items.length ?? 0) === 1 ? "" : "s"}
                  </span>
                </div>
              </div>

              {/* Supports vs. Conflicts/Qualifies Branches */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2.5 rounded-xl border border-[color:var(--status-supported)]/30 bg-[color:var(--status-supported)]/5 p-3.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-[color:var(--status-supported)]">
                    <span>Supporting Evidence</span>
                    <span>{supports.length}</span>
                  </div>
                  {supports.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No direct empirical support identified in selected excerpts.
                    </p>
                  ) : (
                    supports.map((node) => (
                      <div
                        key={node.id}
                        className="rounded-lg border border-[color:var(--status-supported)]/25 bg-surface p-3 text-xs"
                      >
                        <div className="font-medium text-[color:var(--status-supported)]">
                          {node.sourceLabel || node.label}
                        </div>
                        <p className="mt-1 leading-relaxed text-foreground">
                          {node.summary || node.label}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2.5 rounded-xl border border-[color:var(--status-context)]/30 bg-[color:var(--status-context)]/5 p-3.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-[color:var(--status-context)]">
                    <span>Conflicts, Limits &amp; Context</span>
                    <span>{tensions.length}</span>
                  </div>
                  {tensions.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No conflicting or context-limiting findings flagged.
                    </p>
                  ) : (
                    tensions.map((node) => (
                      <div
                        key={node.id}
                        className="rounded-lg border border-[color:var(--status-context)]/25 bg-surface p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[color:var(--status-context)]">
                            {node.sourceLabel || node.label}
                          </span>
                          <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-[color:var(--status-context)]">
                            {nodeStatus(node.id).replace(/-/g, " ")}
                          </span>
                        </div>
                        <p className="mt-1 leading-relaxed text-foreground">
                          {node.summary || node.label}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Open Gap & Candidate Branch */}
              {!!research?.items.length && (
                <div className="space-y-2.5 rounded-xl border border-dashed border-[color:var(--status-candidate)]/50 bg-[color:var(--status-candidate)]/5 p-4">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[color:var(--status-candidate)]">
                    Open Gap &amp; Candidate Investigation
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    {research.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectItem({ kind: "node", id: item.id })}
                        className="rounded-lg border border-[color:var(--status-candidate)]/30 bg-surface p-3 text-left transition-colors hover:border-[color:var(--status-candidate)]"
                      >
                        <div className="text-[11px] font-medium text-[color:var(--status-candidate)]">
                          {item.kind === "gap"
                            ? "Open Question"
                            : item.kind === "hypothesis"
                              ? "Candidate Hypothesis"
                              : "Candidate Investigation"}
                        </div>
                        <div className="mt-1 text-xs font-semibold text-foreground">
                          {item.title}
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {item.evidence.length} motivating findings · Click to inspect or branch
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>
      <div
        className="comparison-stage"
        id="evidence-view-compare"
        role="tabpanel"
        aria-labelledby="evidence-tab-compare"
        hidden={tab !== "compare"}
      >
        <StudyComparison
          graph={
            selectedResearch
              ? {
                  ...graph,
                  edges: graph.edges.filter((edge) =>
                    selectedResearch.relationshipIds.includes(edge.id),
                  ),
                }
              : graph
          }
          selection={selectedResearch ? null : selection}
          activeReportKey={focusedReport?.key}
          onReport={chooseReport}
          onHover={setHoveredEdge}
        />
      </div>

      <footer className="graph-legend" aria-label="Graph legend">
        <span>
          <i className="legend-solid" /> Reported relationship
        </span>
        <span>
          <i className="legend-conflict" /> Conflicting findings
        </span>
        <span>
          <i className="legend-dashed" /> Gap / candidate
        </span>
        <span>
          <i className="legend-dotted" /> Source mention
        </span>
        {!selectedResearch && !validSelection && (
          <span className="ml-auto text-muted-foreground">
            Click any node or link to inspect sources
          </span>
        )}
      </footer>

      {(selectedResearch || validSelection || !!research?.items.length) && (
        <div className="evidence-selection-dock" aria-label="Selected evidence">
          {selectedResearch ? (
            <ResearchInspector
              item={selectedResearch}
              citations={citations}
              onClose={() => selectItem(null)}
              onRelationship={(id) => selectItem({ kind: "edge", id })}
              onInvestigate={onInvestigate}
              investigateDisabledReason={investigateDisabledReason}
            />
          ) : validSelection ? (
            <EvidenceDrawer
              graph={graph}
              selection={selection}
              onSelect={selectItem}
              reportKey={focusedReport?.key}
              onCompare={() => setTab("compare")}
            />
          ) : (
            <div className="evidence-overview">
              <div className="opportunity-shortcuts">
                {research?.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectItem({ kind: "node", id: item.id })}
                  >
                    <span>
                      {item.kind === "gap"
                        ? "Open question"
                        : item.kind === "hypothesis"
                          ? "Candidate hypothesis"
                          : "Candidate investigation"}
                    </span>
                    {item.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
