import { useMemo, useState } from "react";
import type { GraphEdge, GraphNode, QAAnswer } from "@/lib/qa-types";
import { ENTITY_LABELS, ENTITY_VAR } from "./entity-styles";
import { STATUS_LABELS, STATUS_VAR } from "./evidence-styles";

const W = 760;
const H = 720;
const PAD = 68;

export interface GraphSelection {
  kind: "node" | "edge";
  id: string;
}

function labelLines(label: string): string[] {
  const lines: string[] = [];
  for (const word of label.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && last.length + word.length + 1 <= 29) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length > 3) return [...lines.slice(0, 2), `${lines[2]}…`];
  return lines;
}

export function GraphPanel({
  nodes,
  edges,
  selection,
  onSelect,
  history,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selection: GraphSelection | null;
  onSelect: (selection: GraphSelection | null) => void;
  history?: QAAnswer["claimHistory"];
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const provenanceOnly = nodes.length > 0 && nodes.every((node) => node.type === "evidence");
  const hoveredNode = nodes.find((node) => node.id === hover);

  const visibleEdges = useMemo(() => {
    if (expanded || provenanceOnly || nodes.length <= 6) return edges;
    const coreIds = new Set(
      nodes
        .filter((node) => node.type === "mechanism" || node.type === "outcome")
        .map((node) => node.id),
    );
    return edges.filter(
      (edge) =>
        edge.status === "candidate-gap" ||
        (edge.status === "supported" && coreIds.has(edge.source) && coreIds.has(edge.target)) ||
        (selection?.kind === "node" &&
          (edge.source === selection.id || edge.target === selection.id)) ||
        (selection?.kind === "edge" && edge.id === selection.id),
    );
  }, [edges, nodes, expanded, selection, provenanceOnly]);

  const visibleNodes = useMemo(() => {
    if (expanded) return nodes;
    const ids = new Set(visibleEdges.flatMap((edge) => [edge.source, edge.target]));
    if (selection?.kind === "node") ids.add(selection.id);
    return nodes.filter((node) => ids.has(node.id));
  }, [nodes, visibleEdges, expanded, selection]);

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    for (const [index, node] of visibleNodes.entries()) {
      const simple = !expanded && !provenanceOnly;
      const angle = (index / visibleNodes.length) * Math.PI * 2 - Math.PI / 2;
      map.set(node.id, {
        x: simple ? W / 2 + Math.cos(angle) * 220 : PAD + node.x * (W - PAD * 2),
        y: simple ? H / 2 + Math.sin(angle) * 210 : PAD + node.y * (H - PAD * 2),
      });
    }
    return map;
  }, [visibleNodes, expanded, provenanceOnly]);

  const activeNodeId = selection?.kind === "node" ? selection.id : null;
  const connected = new Set<string>();
  if (activeNodeId) {
    for (const edge of visibleEdges) {
      if (edge.source === activeNodeId) connected.add(edge.target);
      if (edge.target === activeNodeId) connected.add(edge.source);
    }
  }

  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-xl border border-border bg-surface"
      onMouseLeave={() => setHover(null)}
    >
      <div className="absolute left-4 right-4 top-4 z-10">
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">
          Evidence map
        </p>
        <h2 className="font-display text-lg font-bold">
          {history
            ? "One claim, multiple studies"
            : expanded
              ? "Full evidence map"
              : "Main relationships"}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {history
            ? "Read the studies from top to bottom by year. Arrows describe each finding's relation to the claim, not a causal effect. Click to inspect the source."
            : provenanceOnly
              ? "Circles are papers and claims. Each arrow links a claim to its source. Click to see the evidence and matching answer text."
              : "Circles are concepts. Read each arrow as a sentence. Click a circle or arrow to see its evidence."}
        </p>
        <button
          className="mt-2 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:border-primary hover:text-primary"
          onClick={() => {
            setExpanded(!expanded);
            onSelect(null);
          }}
        >
          {expanded
            ? "Show main relationships"
            : provenanceOnly
              ? "Show full evidence map"
              : "Show interventions, study contexts and candidate gaps"}
        </button>
        {(expanded || visibleEdges.some((edge) => edge.status !== "supported")) && (
          <p className="mt-1 text-[10px] text-muted-foreground">
            Solid lines: supported evidence. Dashed lines: context limits, uncertainty, or a
            suggested comparison.
          </p>
        )}
      </div>

      <div className="pointer-events-none absolute bottom-3 left-3 right-3 z-10 flex flex-wrap gap-1.5">
        {[...new Set(visibleNodes.map((node) => node.type))].map((type) => (
          <span
            key={type}
            className="flex items-center gap-1.5 rounded-full border border-border bg-background/90 px-2 py-1 text-[10px] font-medium backdrop-blur"
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ENTITY_VAR[type] }} />
            {ENTITY_LABELS[type]}
          </span>
        ))}
      </div>

      {hoveredNode?.source && (
        <div
          role="group"
          aria-label="Source details"
          className="absolute bottom-12 left-3 z-20 w-72 max-w-[calc(100%-1.5rem)] rounded-lg border border-border bg-surface p-3 shadow-lg"
        >
          <p className="text-[10px] font-semibold uppercase tracking-wide text-primary">
            Source paper
          </p>
          <p className="mt-1 text-xs font-semibold leading-5">{hoveredNode.source.title}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {hoveredNode.source.authors ?? "Authors not available in this index"}
            {hoveredNode.source.year ? ` · ${hoveredNode.source.year}` : ""}
          </p>
          {hoveredNode.source.url && (
            <a
              href={hoveredNode.source.url}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block text-xs font-medium text-primary hover:underline"
            >
              Open source paper ↗
            </a>
          )}
        </div>
      )}

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-full w-full pt-32 pb-10"
        onClick={() => {
          onSelect(null);
          setHover(null);
        }}
        role="img"
        aria-label="Graph of evidence, experimental contexts and candidate research gaps"
      >
        <defs>
          {Object.entries(STATUS_VAR).map(([status, color]) => (
            <marker
              key={status}
              id={`arrow-${status}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
            </marker>
          ))}
          <pattern id="grid" width="34" height="34" patternUnits="userSpaceOnUse">
            <path
              d="M 34 0 L 0 0 0 34"
              fill="none"
              stroke="var(--color-border)"
              strokeWidth="1"
              opacity="0.55"
            />
          </pattern>
        </defs>
        <rect width={W} height={H} fill="url(#grid)" />

        {visibleEdges.map((edge) => {
          const source = positions.get(edge.source);
          const target = positions.get(edge.target);
          if (!source || !target) return null;
          const selected = selection?.kind === "edge" && selection.id === edge.id;
          const dimmed =
            (activeNodeId && edge.source !== activeNodeId && edge.target !== activeNodeId) ||
            (selection?.kind === "edge" && !selected);
          const labelFraction = history ? 0.55 : provenanceOnly ? 0.72 : 0.5;
          const midpointX = source.x + (target.x - source.x) * labelFraction;
          const midpointY = source.y + (target.y - source.y) * labelFraction;
          const color = STATUS_VAR[edge.status];
          const dashed = edge.status !== "supported";
          const distance = Math.hypot(target.x - source.x, target.y - source.y);
          const endX = target.x - ((target.x - source.x) / (distance || 1)) * 30;
          const endY = target.y - ((target.y - source.y) / (distance || 1)) * 30;

          return (
            <g
              key={edge.id}
              className="cursor-pointer"
              opacity={dimmed ? 0.16 : 1}
              onClick={(event) => {
                event.stopPropagation();
                onSelect({ kind: "edge", id: edge.id });
              }}
              onMouseEnter={() => setHover(edge.id)}
            >
              <line
                x1={source.x}
                y1={source.y}
                x2={endX}
                y2={endY}
                stroke={color}
                strokeWidth={selected || hover === edge.id ? 3 : 1.8}
                strokeDasharray={dashed ? "7 5" : undefined}
                markerEnd={`url(#arrow-${edge.status})`}
                opacity={0.85}
              />
              <rect
                x={midpointX - edge.label.length * 4 - 9}
                y={midpointY - 13}
                width={edge.label.length * 8 + 18}
                height={26}
                rx={10}
                fill="var(--color-background)"
                stroke={color}
                strokeWidth={selected ? 2 : 1}
              />
              <text
                x={midpointX}
                y={midpointY + 4.5}
                textAnchor="middle"
                fontSize="14"
                fontWeight={selected ? 700 : 500}
                fill={color}
              >
                {edge.label}
              </text>
              <title>{`${STATUS_LABELS[edge.status]}: ${edge.label}`}</title>
            </g>
          );
        })}

        {visibleNodes.map((node) => {
          const position = positions.get(node.id)!;
          const selected = activeNodeId === node.id;
          const dimmed = Boolean(activeNodeId) && !selected && !connected.has(node.id);
          const radius = 25;
          const color = ENTITY_VAR[node.type];
          const lines = labelLines(node.label);

          return (
            <g
              key={node.id}
              role="button"
              tabIndex={0}
              aria-label={`${node.label}${node.sourceLabel ? ` ${node.sourceLabel}` : ""}`}
              className="cursor-pointer"
              opacity={dimmed ? 0.22 : 1}
              onClick={(event) => {
                event.stopPropagation();
                onSelect({ kind: "node", id: node.id });
              }}
              onMouseEnter={() => setHover(node.id)}
              onFocus={() => setHover(node.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect({ kind: "node", id: node.id });
                }
                if (event.key === "Escape") setHover(null);
              }}
            >
              <title>
                {[
                  node.summary || node.label,
                  node.source?.title,
                  node.source?.authors,
                  node.source?.url,
                ]
                  .filter(Boolean)
                  .join("\n")}
              </title>
              {(selected || hover === node.id) && (
                <circle
                  cx={position.x}
                  cy={position.y}
                  r={radius + 8}
                  fill={color}
                  opacity={0.16}
                />
              )}
              <circle
                cx={position.x}
                cy={position.y}
                r={radius}
                fill={color}
                stroke="var(--color-background)"
                strokeWidth={3}
              />
              <text
                x={position.x}
                y={position.y + radius + 15}
                textAnchor="middle"
                fontSize="17"
                fontWeight={selected ? 700 : 500}
                fill="var(--color-foreground)"
              >
                {lines.map((line, index) => (
                  <tspan key={line} x={position.x} dy={index === 0 ? 0 : 21}>
                    {line}
                  </tspan>
                ))}
              </text>
              {node.sourceLabel && (
                <text
                  x={position.x}
                  y={position.y + radius + 19 + lines.length * 21}
                  textAnchor="middle"
                  fontSize="12"
                  fill="var(--color-muted-foreground)"
                >
                  {node.sourceLabel}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
