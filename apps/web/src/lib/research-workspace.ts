import type { QAAnswer } from "./qa-types";
import type { RelationshipEvidence } from "./relationship-graph";

export interface CorpusCheck {
  state: "matches" | "no_matches" | "failed";
  claim: string;
  query: string;
  searched?: number;
  indexed?: number;
  matched?: number;
  anchors?: string[];
  context_fields: string[];
  novelty: "unresolved";
  feasibility: "unassessed";
  assessments: {
    finding_id: string;
    relation: "supports" | "qualifies" | "challenges" | "insufficient";
    reason: string;
  }[];
  hits: {
    passage_id: string;
    title: string;
    year: string | null;
    doi: string | null;
    quote: string;
    matched_terms: string[];
    role: "comparison" | "limit" | "related";
  }[];
}

export type Discovery = {
  state: string;
  explanation: string;
  checks?: Record<string, CorpusCheck>;
};

export interface ResearchItem {
  id: string;
  kind: "gap" | "investigation" | "hypothesis";
  title: string;
  rationale: string;
  findingIds: string[];
  conceptIds: string[];
  relationshipIds: string[];
  evidence: RelationshipEvidence[];
  parentId?: string | undefined;
  comparison?: string | undefined;
  hypothesis?: string | undefined;
  prediction?: string | undefined;
  limitation?: string | undefined;
  check?: CorpusCheck | undefined;
}

export interface ResearchWorkspace {
  state: "identified" | "not_identified" | "withheld" | "failed" | "unavailable";
  explanation: string;
  items: ResearchItem[];
}

export function buildResearchWorkspace(
  answer: QAAnswer,
  evidence: RelationshipEvidence[],
  discovery?: Discovery,
): ResearchWorkspace {
  const evidenceById = new Map(evidence.map((item) => [item.finding_id, item]));
  const graph = answer.relationshipGraph;

  function links(ids: string[], textHints: string[] = []) {
    const findings = [...new Set(ids)].filter((id) => evidenceById.has(id));
    const matchesFinding = (id: string) =>
      findings.includes(id) ||
      Boolean(
        graph?.evidence
          .find((item) => item.finding_id === id)
          ?.linked_finding_ids?.some((linked) => findings.includes(linked)),
      );
    const edges = graph?.edges.filter((edge) => edge.finding_ids.some(matchesFinding)) ?? [];
    const conceptIds = new Set(edges.flatMap((edge) => [edge.source, edge.target]));

    // Also link mention nodes that share motivating findings or appear in the gap/candidate text.
    const hintText = textHints.filter(Boolean).join(" ").toLowerCase();
    for (const node of graph?.nodes ?? []) {
      if (node.mentions?.some((mention) => matchesFinding(mention.finding_id))) {
        conceptIds.add(node.id);
        continue;
      }
      if (!hintText) continue;
      const terms = [node.label, ...(node.aliases ?? [])]
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
      if (
        terms.some((term) => {
          const escaped = term
            .toLowerCase()
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            .replace(/\\-|[-–—\u2010\u2011\u2212]/g, "[-–—\\u2010\\u2011\\u2212]");
          const suffix = term.length >= 4 && !/s$/i.test(term) ? "s?" : "";
          return new RegExp(
            `(?<![\\p{L}\\p{N}_])${escaped}${suffix}(?![\\p{L}\\p{N}_])`,
            "iu",
          ).test(hintText);
        })
      ) {
        conceptIds.add(node.id);
      }
    }

    return {
      findingIds: findings,
      conceptIds: [...conceptIds],
      relationshipIds: edges.map((edge) => edge.id),
      evidence: ids.every((id) => evidenceById.has(id))
        ? findings.map((id) => evidenceById.get(id)!)
        : [],
    };
  }
  const gaps: ResearchItem[] = (answer.uncertainties ?? [])
    .map((gap) => ({
      id: gap.id,
      kind: "gap" as const,
      title: gap.question,
      rationale: gap.explanation,
      check: discovery?.checks?.[gap.id],
      ...links(gap.findingIds, [gap.question, gap.explanation]),
    }))
    .filter((item) => item.evidence.length > 0);
  const candidates: ResearchItem[] = (answer.researchDirections ?? [])
    .map((direction) => ({
      id: direction.id,
      kind:
        direction.hypothesis && direction.prediction
          ? ("hypothesis" as const)
          : ("investigation" as const),
      title: direction.title,
      rationale: direction.rationale,
      parentId: gaps.find((gap) => gap.id === direction.uncertaintyId)?.id,
      comparison: direction.proposedComparison,
      hypothesis: direction.hypothesis,
      prediction: direction.prediction,
      limitation: direction.limitation,
      check: direction.uncertaintyId ? discovery?.checks?.[direction.uncertaintyId] : undefined,
      ...links(direction.claimIds, [
        direction.title,
        direction.rationale,
        direction.proposedComparison ?? "",
        direction.hypothesis ?? "",
      ]),
    }))
    .filter((item) => item.evidence.length > 0);
  const items = [...gaps, ...candidates];
  const states: ResearchWorkspace["state"][] = [
    "identified",
    "not_identified",
    "withheld",
    "failed",
    "unavailable",
  ];
  const state =
    discovery && states.includes(discovery.state as ResearchWorkspace["state"])
      ? (discovery.state as ResearchWorkspace["state"])
      : "unavailable";
  return {
    state: items.length ? "identified" : state === "identified" ? "withheld" : state,
    explanation:
      state === "identified" && !items.length
        ? "Candidate evidence could not be resolved; no unsupported candidate is displayed."
        : (discovery?.explanation ??
          (items.length
            ? "Research opportunities were identified in the selected evidence."
            : "Research opportunities were not assessed in this response.")),
    items,
  };
}

export function mergeResearchWorkspaces(
  workspaces: (ResearchWorkspace | undefined)[],
): ResearchWorkspace | undefined {
  const valid = workspaces.filter((w): w is ResearchWorkspace => Boolean(w));
  if (!valid.length) return undefined;
  if (valid.length === 1) return valid[0]!;

  const byId = new Map<string, ResearchItem>();
  for (const ws of valid) {
    for (const item of ws.items) {
      const existing = byId.get(item.id);
      if (existing) {
        const evidenceMap = new Map(existing.evidence.map((e) => [e.finding_id, e]));
        for (const e of item.evidence) evidenceMap.set(e.finding_id, e);
        byId.set(item.id, {
          ...item,
          findingIds: [...new Set([...existing.findingIds, ...item.findingIds])],
          conceptIds: [...new Set([...existing.conceptIds, ...item.conceptIds])],
          relationshipIds: [...new Set([...existing.relationshipIds, ...item.relationshipIds])],
          evidence: [...evidenceMap.values()],
        });
      } else {
        byId.set(item.id, item);
      }
    }
  }
  const items = [...byId.values()];
  const latest = valid[valid.length - 1]!;
  return {
    state: items.length ? "identified" : latest.state,
    explanation: items.length
      ? `${items.length} research opportunit${items.length === 1 ? "y" : "ies"} identified across this investigation.`
      : latest.explanation,
    items,
  };
}
