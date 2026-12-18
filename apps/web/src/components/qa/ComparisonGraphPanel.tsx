import { claimColorMap } from "@/lib/claim-linking";
import { useEffect, useRef, useState } from "react";
import type { GraphEdge, GraphNode } from "@/lib/qa-types";
import type { GraphSelection } from "./GraphPanel";
import { STATUS_VAR } from "./evidence-styles";

function linesFor(text: string) {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && `${last} ${word}`.length <= 28) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines.length > 3 ? [...lines.slice(0, 2), `${lines[2]}…`] : lines;
}

function nodeColor(node: GraphNode) {
  if (node.role === "uncertainty") return "var(--status-context)";
  if (node.type === "gap") return "var(--entity-gap)";
  if (node.role === "paper") return "var(--graph-paper)";
  if (node.role === "proposition") return "var(--graph-proposition)";
  return "var(--entity-evidence)";
}

export function ComparisonGraphPanel({
  nodes,
  edges,
  selection,
  onSelect,
  highlightedNodeIds = [],
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selection: GraphSelection | null;
  onSelect: (selection: GraphSelection | null) => void;
  highlightedNodeIds?: string[];
}) {
  const claimColors = claimColorMap(nodes);
  const [focusedId, setFocusedId] = useState("");
  const [expanded, setExpanded] = useState(false);
  const mapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selection) return;
    const attribute = selection.kind === "node" ? "data-node-id" : "data-edge-id";
    const element = [...(mapRef.current?.querySelectorAll(`[${attribute}]`) ?? [])].find(
      (item) => item.getAttribute(attribute) === selection.id,
    );
    element?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  }, [selection, nodes]);

  const propositions = nodes.filter((node) => node.role === "proposition");
  const focused = propositions.find((node) => node.id === focusedId) ?? propositions[0];

  if (!focused) return null;

  const stanceEdges = edges.filter(
    (edge) =>
      edge.target === focused.id &&
      nodes.some((node) => node.id === edge.source && node.role === "finding"),
  );
  const findingIds = new Set(stanceEdges.map((edge) => edge.source));
  const findings = nodes
    .filter((node) => findingIds.has(node.id))
    .sort(
      (a, b) => (a.source?.year ?? 9999) - (b.source?.year ?? 9999) || a.id.localeCompare(b.id),
    );

  const uncertainties = nodes.filter(
    (node) => node.role === "uncertainty" && node.parentClaimId === focused.id,
  );
  const uncertaintyIds = new Set(uncertainties.map((node) => node.id));
  const uncertaintyEdges = edges.filter(
    (edge) => findingIds.has(edge.source) && uncertaintyIds.has(edge.target),
  );
  const directionEdges = edges.filter(
    (edge) =>
      edge.status === "candidate-gap" &&
      (edge.source === focused.id || uncertaintyIds.has(edge.source)),
  );
  const directionIds = new Set(directionEdges.map((edge) => edge.target));
  const directions = nodes.filter((node) => directionIds.has(node.id));

  const provenanceEdges = expanded
    ? edges.filter(
        (edge) =>
          findingIds.has(edge.target) &&
          nodes.some((node) => node.id === edge.source && node.role === "paper"),
      )
    : [];

  const paperIds = new Set(provenanceEdges.map((edge) => edge.source));
  const papers = nodes.filter((node) => paperIds.has(node.id));
  const evidenceHeight = Math.max(620, findings.length * 150 + 100);
  const height = evidenceHeight + (uncertainties.length ? 420 : directions.length ? 200 : 0);
  const positions = new Map<string, { x: number; y: number }>();

  findings.forEach((node, index) => {
    positions.set(node.id, {
      x: expanded ? 440 : 680,
      y: 70 + index * 150,
    });
  });

  positions.set(focused.id, {
    x: expanded ? 740 : 210,
    y: evidenceHeight / 2 - 70,
  });

  uncertainties.forEach((node, index) => {
    positions.set(node.id, { x: expanded ? 740 : 210, y: evidenceHeight + 50 + index * 160 });
  });
  directions.forEach((node, index) => {
    positions.set(node.id, {
      x: expanded ? 740 : 210,
      y: height - 100 - index * 150,
    });
  });

  papers.forEach((node) => {
    const linked = provenanceEdges
      .filter((edge) => edge.source === node.id)
      .map((edge) => positions.get(edge.target)!.y);
    positions.set(node.id, {
      x: 135,
      y: linked.reduce((sum, y) => sum + y, 0) / linked.length,
    });
  });

  const visibleNodes = [focused, ...findings, ...uncertainties, ...directions, ...papers];
  const visibleEdges = [...stanceEdges, ...uncertaintyEdges, ...directionEdges, ...provenanceEdges];

  return (
    <div className="flex h-full min-h-0 flex-col rounded-xl border border-border bg-surface">
      <div className="shrink-0 border-b border-border p-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">
          Evidence map
        </p>
        <h2 className="font-display text-lg font-bold">One claim, multiple findings</h2>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          Findings point to the claim they assess. Relationships describe evidence, not biological
          causation. Findings are ordered by publication year; newer does not mean stronger.
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {propositions.length > 1 && (
            <select
              aria-label="Select claim"
              value={focused.id}
              className="max-w-full rounded-lg border border-border bg-background p-2 text-xs"
              onChange={(event) => {
                setFocusedId(event.target.value);
                onSelect(null);
              }}
            >
              {propositions.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
            onClick={() => {
              setExpanded(!expanded);
              onSelect(null);
            }}
          >
            {expanded ? "Hide source papers" : "Show source papers"}
          </button>
        </div>
      </div>

      <div ref={mapRef} className="min-h-0 flex-1 overflow-auto">
        <svg
          viewBox={`0 0 900 ${height}`}
          className="block w-full min-w-[760px]"
          style={{ height }}
          role="group"
          aria-label="Claim, evidence relationships and candidate direction"
        >
          <defs>
            {Object.entries(STATUS_VAR).map(([status, color]) => (
              <marker
                key={status}
                id={`comparison-arrow-${status}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
              </marker>
            ))}
          </defs>

          {visibleEdges.map((edge) => {
            const source = positions.get(edge.source)!;
            const target = positions.get(edge.target)!;
            const distance = Math.hypot(target.x - source.x, target.y - source.y) || 1;
            const endX = target.x - ((target.x - source.x) / distance) * 25;
            const endY = target.y - ((target.y - source.y) / distance) * 25;
            const x = source.x + (target.x - source.x) * 0.55;
            const y = source.y + (target.y - source.y) * 0.55;
            const color = STATUS_VAR[edge.status];
            const selected = selection?.kind === "edge" && selection.id === edge.id;
            const width = edge.label.length * 7 + 20;

            const select = () => onSelect({ kind: "edge", id: edge.id });

            return (
              <g
                key={edge.id}
                data-edge-id={edge.id}
                role="button"
                tabIndex={0}
                aria-label={`${edge.label}: ${edge.comparisonNote ?? edge.passage}`}
                className="cursor-pointer"
                onClick={select}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    select();
                  }
                }}
              >
                <title>{edge.comparisonNote ?? edge.passage}</title>
                <line
                  x1={source.x}
                  y1={source.y}
                  x2={endX}
                  y2={endY}
                  stroke={color}
                  strokeWidth={selected ? 4 : 2}
                  strokeDasharray={edge.status === "supported" ? undefined : "7 5"}
                  markerEnd={`url(#comparison-arrow-${edge.status})`}
                />
                <rect
                  x={x - width / 2}
                  y={y - 13}
                  width={width}
                  height={26}
                  rx={10}
                  fill="var(--background)"
                  stroke={color}
                />
                <text x={x} y={y + 4} textAnchor="middle" fontSize={13} fill={color}>
                  {edge.label}
                </text>
              </g>
            );
          })}

          {visibleNodes.map((node) => {
            const position = positions.get(node.id)!;
            const color = claimColors.get(node.id) ?? nodeColor(node);
            const selected =
              (selection?.kind === "node" && selection.id === node.id) ||
              highlightedNodeIds.includes(node.id);
            const lines = linesFor(node.label);
            const select = () => onSelect({ kind: "node", id: node.id });

            return (
              <g
                key={node.id}
                data-node-id={node.id}
                aria-pressed={selected}
                role="button"
                tabIndex={0}
                aria-label={node.label}
                className="cursor-pointer"
                onClick={select}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    select();
                  }
                }}
              >
                <title>
                  {[node.label, node.source?.title, node.source?.authors, node.source?.url]
                    .filter(Boolean)
                    .join("\n")}
                </title>
                {selected && (
                  <circle cx={position.x} cy={position.y} r={32} fill={color} opacity={0.18} />
                )}
                <circle
                  cx={position.x}
                  cy={position.y}
                  r={23}
                  fill={color}
                  stroke="var(--background)"
                  strokeWidth={3}
                />
                <text
                  x={position.x}
                  y={position.y + 41}
                  textAnchor="middle"
                  fontSize={14}
                  fill="var(--foreground)"
                >
                  {lines.map((line, index) => (
                    <tspan key={index} x={position.x} dy={index === 0 ? 0 : 19}>
                      {line}
                    </tspan>
                  ))}
                </text>
                {node.sourceLabel && (
                  <text
                    x={position.x}
                    y={position.y + 48 + lines.length * 19}
                    textAnchor="middle"
                    fontSize={11}
                    fill="var(--muted-foreground)"
                  >
                    {node.sourceLabel}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <p className="shrink-0 border-t border-border px-4 py-2 text-[10px] text-muted-foreground">
        Finding colours match linked answer claims; line colours indicate evidence relationships.
        Slate: source paper · Amber: unresolved comparison · Violet: candidate direction. Click an
        item for its evidence and context.
      </p>
    </div>
  );
}
