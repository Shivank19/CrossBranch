import {
  claimColorMap,
  claimHighlightStyle,
  conceptColor,
  conceptHighlightStyle,
  sourceEvidenceId,
} from "@/lib/claim-linking";
import type { Highlight, QAAnswer } from "@/lib/qa-types";
import { ENTITY_CLASS, ENTITY_LABELS } from "./entity-styles";
import { cn } from "@/lib/utils";
import { shortEvidencePhrase } from "@/lib/answer-highlights";

interface Segment {
  text: string;
  highlight?: Highlight;
}

function segment(answer: string, highlights: Highlight[]): Segment[] {
  const marks: { start: number; end: number; h: Highlight }[] = [];
  for (const original of highlights) {
    // Also keep already-loaded answers readable after a frontend update.
    // const phrase = original.text.length > 70 ? shortEvidencePhrase(original.text) : original.text;
    const phrase =
      original.start === undefined && original.text.length > 70
        ? shortEvidencePhrase(original.text)
        : original.text;
    const h = {
      ...original,
      text: phrase,
      ...(original.start !== undefined
        ? { start: original.start + original.text.indexOf(phrase) }
        : {}),
    };
    if (!h.text) continue;
    if (h.start !== undefined) {
      if (answer.slice(h.start, h.start + h.text.length) === h.text) {
        marks.push({ start: h.start, end: h.start + h.text.length, h });
      }
      continue;
    }
    let from = 0;
    for (;;) {
      const i = answer.indexOf(h.text, from);
      if (i === -1) break;
      if (!marks.some((m) => i < m.end && i + h.text.length > m.start)) {
        marks.push({ start: i, end: i + h.text.length, h });
      }
      from = i + h.text.length;
    }
  }
  marks.sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let cursor = 0;
  for (const m of marks) {
    if (m.start < cursor) continue;
    if (m.start > cursor) out.push({ text: answer.slice(cursor, m.start) });
    out.push({ text: answer.slice(m.start, m.end), highlight: m.h });
    cursor = m.end;
  }
  if (cursor < answer.length) out.push({ text: answer.slice(cursor) });
  return out;
}

function scientificText(text: string) {
  const pattern = /\^(\{(?:hi|lo|high|low|[+−-])\}|(?:high|low|hi|lo)(?![A-Za-z])|[+−-])/g;
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > cursor) parts.push(text.slice(cursor, start));
    const value = match[1]!.replace(/^\{|\}$/g, "");
    parts.push(
      <sup key={`sup-${start}`} className="text-[0.75em] leading-none">
        {value}
      </sup>,
    );
    cursor = start + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

export function AnswerText({
  answer,
  onEntityClick,
  onEntityHover,
  onCitationClick,
  activeEntityId,
  hoveredEntityId,
  activeEntityIds = [],
}: {
  answer: QAAnswer;
  onEntityClick: (entityId: string, linkedIds?: string[]) => void;
  onEntityHover?: ((entityId: string | null) => void) | undefined;
  onCitationClick?: (citationId: string) => void;
  activeEntityId?: string | null | undefined;
  hoveredEntityId?: string | null | undefined;
  activeEntityIds?: string[];
}) {
  const segments = segment(answer.answer, answer.highlights);
  const colours = claimColorMap(answer.nodes);

  function references(text: string) {
    return text.split(/(\[\d+\])/g).map((part, index) => {
      const match = /^\[(\d+)\]$/.exec(part);
      const number = match ? Number(match[1]) : 0;
      const citation = number > 0 ? answer.citations[number - 1] : undefined;
      if (!citation) return <span key={index}>{scientificText(part)}</span>;
      return (
        <button
          key={index}
          type="button"
          data-citation-id={citation.id}
          aria-label={`Show source ${number}: ${citation.title}`}
          aria-controls={sourceEvidenceId(answer.id, citation.id)}
          onClick={() => onCitationClick?.(citation.id)}
          className="inline cursor-pointer rounded-sm px-0.5 font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:outline-2 focus-visible:outline-ring"
        >
          {part}
        </button>
      );
    });
  }

  return (
    <p className="whitespace-pre-line text-[0.95rem] leading-7 text-foreground">
      {segments.map((s, i) =>
        s.highlight ? (
          <button
            key={i}
            type="button"
            title={
              answer.relationshipGraph
                ? "Inspect this concept's source mentions and any sourced relationships"
                : s.highlight.entityIds?.length
                  ? "View the supporting claim and source evidence"
                  : ENTITY_LABELS[s.highlight.type]
            }
            disabled={!s.highlight.entityId}
            onClick={() =>
              s.highlight?.entityId && onEntityClick(s.highlight.entityId, s.highlight.entityIds)
            }
            onMouseEnter={() => s.highlight?.entityId && onEntityHover?.(s.highlight.entityId)}
            onMouseLeave={() => onEntityHover?.(null)}
            data-linked-nodes={s.highlight.entityIds?.join(" ")}
            style={
              answer.relationshipGraph && s.highlight.entityId
                ? conceptHighlightStyle(conceptColor(s.highlight.entityId))
                : claimHighlightStyle(
                    s.highlight.entityIds ?? [s.highlight.entityId ?? ""],
                    colours,
                  )
            }
            className={cn(
              "inline rounded-sm border-0 px-0.5 py-0 text-left align-baseline font-medium [box-decoration-break:clone] transition-colors",
              ENTITY_CLASS[s.highlight.type],
              s.highlight.entityId && "cursor-pointer hover:brightness-95",
              (s.highlight.entityIds ?? [s.highlight.entityId]).some(
                (id) =>
                  id &&
                  (id === activeEntityId ||
                    id === hoveredEntityId ||
                    activeEntityIds.includes(id)),
              ) && "ring-2 ring-ring",
            )}
          >
            {scientificText(s.text)}
          </button>
        ) : (
          <span key={i}>{references(s.text)}</span>
        ),
      )}
    </p>
  );
}
