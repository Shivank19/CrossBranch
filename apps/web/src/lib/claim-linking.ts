import type { CSSProperties } from "react";
import type { GraphNode } from "./qa-types";

export function sourceEvidenceId(answerId: string, citationId: string): string {
  return `source-evidence-${answerId}-${citationId}`;
}

export function revealSourceEvidence(source: HTMLDetailsElement): void {
  const group = source.parentElement?.closest("details") as HTMLDetailsElement | null;
  if (group) group.open = true;
  source.open = true;
  source.scrollIntoView({ behavior: "smooth", block: "nearest" });
  source.querySelector("summary")?.focus({ preventScroll: true });
}

const COLOURS = [
  "#4b6b94",
  "#4a7c66",
  "#9e6b3b",
  "#5c677d",
  "#6b7280",
  "#7c6354",
  "#4d7480",
  "#647a57",
  "#8a7046",
  "#586f8c",
  "#8c5c5c",
  "#527873",
];

export function conceptColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return COLOURS[hash % COLOURS.length]!;
}

export function conceptHighlightStyle(color: string): CSSProperties {
  return {
    color: "var(--foreground)",
    background: `${color}2e`,
    borderBottom: `1.5px solid ${color}`,
    borderRadius: "4px",
    padding: "0 3px",
  };
}

function firstAuthorLabel(authors?: string): string {
  if (!authors) return "";
  const parts = authors.split(/[;,]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return "";
  const first = parts[0]!;
  const tokens = first.split(/\s+/).filter(Boolean);
  const last = tokens.length > 1 && tokens[tokens.length - 1]!.length > 1
    ? tokens[tokens.length - 1]!
    : tokens[0]!;
  return parts.length > 1 ? `${last} et al.` : last;
}

export function formatInlineCitations(
  text: string,
  citations?: Array<{ id?: string; authors?: string }>,
): string {
  if (!text || !citations?.length) return text;
  return text.replace(/\[(\d+)\]/g, (match, numStr: string, offset: number) => {
    const before = text.slice(Math.max(0, offset - 20), offset);
    if (/et al\.?\s*$/i.test(before)) return match;
    const idx = Number(numStr) - 1;
    const cite =
      citations.find((c) => c.id === numStr || c.id === `cit-${numStr}`) ?? citations[idx];
    const author = firstAuthorLabel(cite?.authors);
    return author ? `${author} ${match}` : match;
  });
}

export function claimColorMap(nodes: GraphNode[]): Map<string, string> {
  return new Map(
    nodes
      .filter((node) => node.role === "finding")
      .map((node, index) => [node.id, COLOURS[index % COLOURS.length]!]),
  );
}

export function claimHighlightStyle(
  ids: string[],
  map: Map<string, string>,
): CSSProperties | undefined {
  const colours = [
    ...new Set(ids.map((id) => map.get(id)).filter((colour): colour is string => !!colour)),
  ];
  if (!colours.length) return undefined;
  return {
    color: "var(--foreground)",
    background:
      colours.length === 1
        ? `${colours[0]}22`
        : `linear-gradient(90deg, ${colours.map((colour, index) => `${colour}22 ${(index / colours.length) * 100}%, ${colour}22 ${((index + 1) / colours.length) * 100}%`).join(", ")})`,
    borderBottom: `2px solid ${colours[0]}`,
  };
}

export function linkNarrative(
  text: string,
  links: { text: string; finding_ids: string[] }[],
  references: (ids: string[]) => string,
): { text: string; spans: { text: string; start: number; ids: string[] }[] } {
  const candidates = links
    .map((link) => ({ ...link, start: text.indexOf(link.text) }))
    .filter((link) => link.text.trim() && link.start >= 0 && link.finding_ids.length)
    .sort((a, b) => a.start - b.start || b.text.length - a.text.length);
  const merged: typeof candidates = [];
  for (const link of candidates) {
    const duplicate = merged.find(
      (other) => other.start === link.start && other.text === link.text,
    );
    if (duplicate)
      duplicate.finding_ids = [...new Set([...duplicate.finding_ids, ...link.finding_ids])];
    else merged.push({ ...link, finding_ids: [...link.finding_ids] });
  }
  let cursor = 0;
  let output = "";
  const spans: { text: string; start: number; ids: string[] }[] = [];
  for (const link of merged) {
    if (link.start < cursor) continue; // Never create overlapping clickable text.
    output += text.slice(cursor, link.start);
    spans.push({ text: link.text, start: output.length, ids: link.finding_ids });
    output += link.text + " " + references(link.finding_ids);
    cursor = link.start + link.text.length;
  }
  return { text: output + text.slice(cursor), spans };
}
