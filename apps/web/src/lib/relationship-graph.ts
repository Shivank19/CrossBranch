import { z } from "zod";
import type { Highlight } from "./qa-types";
const conceptKindSchema = z.enum([
  "gene",
  "protein",
  "cell",
  "mechanism",
  "intervention",
  "model",
  "population",
  "outcome",
  "disease",
  "pathology",
  "other",
]);

const predicateSchema = z.enum([
  "reported_effect_on",
  "associated_with",
  "expressed_in",
  "interacts_with",
  "depends_on",
]);

const effectSchema = z.enum([
  "improved",
  "worsened",
  "increased",
  "decreased",
  "no_change",
  "associated",
  "unknown",
]);

const contextSchema = z.object({
  population: z.string(),
  model: z.string(),
  disease_stage: z.string(),
  intervention: z.string(),
  method: z.string(),
  outcome: z.string(),
});

const evidenceSchema = z.object({
  finding_id: z.string().min(1),
  paper_id: z.string().min(1),
  title: z.string(),
  authors: z.string().nullable().optional(),
  year: z.string().nullable(),
  doi: z.string().nullable(),
  statement: z.string(),
  quote: z.string(),
  context: contextSchema,
  evidence_type: z.string(),
  review_status: z.string(),
  record_kind: z.literal("source_passage").optional(),
  passage_id: z.string().optional(),
  linked_finding_ids: z.array(z.string()).optional(),
});

const nodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: conceptKindSchema,
  aliases: z.array(z.string().min(1)).max(12).optional(),
  mentions: z
    .array(
      z.object({
        finding_id: z.string().min(1),
        text: z.string().min(1),
      }),
    )
    .min(1)
    .max(12)
    .optional(),
});

const assessmentSchema = z.object({
  finding_id: z.string().min(1),
  effect: effectSchema,
  source_concept: z.string().min(1),
  target_concept: z.string().min(1),
  condition_phrase: z.string(),
  source_mention: z.string().min(1),
  target_mention: z.string().min(1),
  evidence_phrase: z.string().min(1),
});

const edgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  predicate: predicateSchema,
  label: z.string(),
  causal_arrow: z.literal(false),
  assessments: z.array(assessmentSchema).min(1).max(24),
  finding_ids: z.array(z.string().min(1)).min(1).max(12),
  source_count: z.number().int().positive(),
  reported_effects: z.array(effectSchema),
  assessment_note: z.string(),
});

const graphSchema = z.object({
  schema_version: z.literal("relationship-graph-v1"),
  nodes: z.array(nodeSchema).max(24),
  edges: z.array(edgeSchema).max(12),
  evidence: z.array(evidenceSchema),
  limitations: z.array(z.string()),
  extraction_status: z.enum(["available", "empty", "failed"]).optional(),
  extraction_message: z.string().optional(),
});

export type RelationshipGraph = z.infer<typeof graphSchema>;
export type RelationshipNode = z.infer<typeof nodeSchema>;
export type RelationshipEdge = z.infer<typeof edgeSchema>;
export type RelationshipAssessment = z.infer<typeof assessmentSchema>;
export type RelationshipEvidence = z.infer<typeof evidenceSchema>;

export type RelationshipSelection = { kind: "node"; id: string } | { kind: "edge"; id: string };

export const PREDICATE_LABELS: Record<RelationshipEdge["predicate"], string> = {
  reported_effect_on: "Reported effect on",
  associated_with: "Associated with",
  expressed_in: "Expressed in",
  interacts_with: "Interacts with",
  depends_on: "Depends on",
};

export const EFFECT_LABELS: Record<RelationshipAssessment["effect"], string> = {
  improved: "Improved",
  worsened: "Worsened",
  increased: "Increased",
  decreased: "Decreased",
  no_change: "No Change",
  associated: "Association Reported",
  unknown: "Effect Unspecified",
};

function fail(message: string): never {
  throw new Error(`Invalid relationship graph: ${message}`);
}

function requireUnique(values: string[], description: string): void {
  if (new Set(values).size !== values.length) {
    fail(`duplicate ${description}`);
  }
}

function sameMembers(left: string[], right: string[]): boolean {
  const a = new Set(left);
  const b = new Set(right);

  return a.size === b.size && [...a].every((value) => b.has(value));
}

export function canonicalSourceKey(evidence: RelationshipEvidence): string {
  const doi = evidence.doi
    ?.trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .toLowerCase();

  if (doi) return `doi:${doi}`;

  const title = evidence.title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

  if (title) {
    return `title:${title}|year:${evidence.year ?? ""}`;
  }

  return `paper:${evidence.paper_id}`;
}

export function doiUrl(doi: string | null): string | undefined {
  if (!doi) return undefined;

  const normalized = doi
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "");

  if (!/^10\.\d{4,9}\/\S+$/i.test(normalized)) return undefined;

  return `https://doi.org/${encodeURI(normalized)}`;
}

export function parseRelationshipGraph(
  value: unknown,
  selectedEvidence: unknown,
): RelationshipGraph {
  const parsed = graphSchema.safeParse(value);

  if (!parsed.success) {
    fail("the server returned an unsupported or malformed graph");
  }

  const selected = z.array(evidenceSchema).safeParse(selectedEvidence);

  if (!selected.success) {
    fail("the selected source evidence is malformed");
  }

  const graph = parsed.data;

  requireUnique(
    graph.nodes.map((node) => node.id),
    "concept IDs",
  );

  requireUnique(
    graph.edges.map((edge) => edge.id),
    "relationship IDs",
  );

  requireUnique(
    graph.evidence.map((finding) => finding.finding_id),
    "finding IDs",
  );

  requireUnique(
    selected.data.map((finding) => finding.finding_id),
    "selected finding IDs",
  );

  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const evidence = new Map(graph.evidence.map((finding) => [finding.finding_id, finding]));
  const selectedById = new Map(selected.data.map((finding) => [finding.finding_id, finding]));

  for (const finding of graph.evidence) {
    const original = selectedById.get(finding.finding_id);

    if (!original) {
      fail("a graph finding is absent from the selected evidence");
    }

    const fields = [
      "paper_id",
      "title",
      "year",
      "doi",
      "statement",
      "quote",
      "evidence_type",
      "review_status",
    ] as const;

    if (fields.some((field) => finding[field] !== original[field])) {
      fail("graph evidence differs from the selected source");
    }
    if (
      finding.record_kind !== original.record_kind ||
      finding.passage_id !== original.passage_id ||
      !sameMembers(finding.linked_finding_ids ?? [], original.linked_finding_ids ?? [])
    ) {
      fail("graph passage provenance differs from the investigation");
    }

    if ((finding.authors ?? null) !== (original.authors ?? null)) {
      fail("graph authors differ from the selected source");
    }

    const contextFields = [
      "population",
      "model",
      "disease_stage",
      "intervention",
      "method",
      "outcome",
    ] as const;

    if (contextFields.some((field) => finding.context[field] !== original.context[field])) {
      fail("graph context differs from the selected source");
    }
  }

  const usedNodes = new Set<string>();

  for (const edge of graph.edges) {
    if (edge.source === edge.target || !nodes.has(edge.source) || !nodes.has(edge.target)) {
      fail("a relationship has invalid concept endpoints");
    }

    requireUnique(edge.finding_ids, "relationship finding IDs");

    if (
      !sameMembers(
        edge.finding_ids,
        edge.assessments.map((assessment) => assessment.finding_id),
      )
    ) {
      fail("relationship findings and assessments disagree");
    }

    usedNodes.add(edge.source);
    usedNodes.add(edge.target);

    for (const assessment of edge.assessments) {
      const finding = evidence.get(assessment.finding_id);

      if (!finding) {
        fail("a relationship refers to unavailable evidence");
      }

      if (
        assessment.source_concept === assessment.target_concept ||
        !sameMembers(
          [assessment.source_concept, assessment.target_concept],
          [edge.source, edge.target],
        )
      ) {
        fail("an assessment has invalid concept endpoints");
      }

      if (
        !finding.quote.includes(assessment.evidence_phrase) ||
        !assessment.evidence_phrase.includes(assessment.source_mention) ||
        !assessment.evidence_phrase.includes(assessment.target_mention)
      ) {
        fail("a relationship excerpt or concept mention is not verbatim");
      }

      if (assessment.condition_phrase && !finding.quote.includes(assessment.condition_phrase)) {
        fail("a relationship condition is not present in the source excerpt");
      }

      if (edge.predicate === "reported_effect_on") {
        if (!assessment.condition_phrase.trim()) {
          fail("a reported effect lacks its experimental condition");
        }

        if (finding.evidence_type === "proposed_hypothesis") {
          fail("a proposed hypothesis was presented as an observed effect");
        }
      }

      // These predicates retain a semantic source/target order.
      const symmetric = edge.predicate === "associated_with" || edge.predicate === "interacts_with";

      if (
        !symmetric &&
        (assessment.source_concept !== edge.source || assessment.target_concept !== edge.target)
      ) {
        fail("an assessment reverses a directional relationship");
      }
    }

    // Recompute display summaries from the retained source reports.
    edge.source_count = new Set(
      edge.finding_ids.map((id) => {
        const finding = evidence.get(id);
        if (!finding) fail("a relationship finding is unavailable");
        return canonicalSourceKey(finding);
      }),
    ).size;

    edge.reported_effects = [...new Set(edge.assessments.map((assessment) => assessment.effect))];

    edge.label = PREDICATE_LABELS[edge.predicate];

    edge.assessment_note =
      edge.reported_effects.length > 1
        ? "Reports describe different effects. Compare their conditions and outcomes before interpreting disagreement."
        : "Read the source reports and experimental context before interpreting this relationship.";
  }

  for (const node of graph.nodes) {
    const mentions = node.mentions ?? [];
    for (const mention of mentions) {
      const finding = evidence.get(mention.finding_id);
      if (!finding || !finding.quote.includes(mention.text)) {
        fail("a concept mention is absent from its selected source excerpt");
      }
    }
    if (!usedNodes.has(node.id) && mentions.length === 0) {
      fail("a concept has neither a sourced relationship nor a source mention");
    }
  }

  return graph;
}

export function groupRelationshipReports(graph: RelationshipGraph, edge: RelationshipEdge) {
  const evidence = new Map(graph.evidence.map((finding) => [finding.finding_id, finding]));

  const groups = new Map<
    string,
    {
      key: string;
      paper: RelationshipEvidence;
      reports: {
        finding: RelationshipEvidence;
        assessment: RelationshipAssessment;
      }[];
    }
  >();
  for (const assessment of edge.assessments) {
    const finding = evidence.get(assessment.finding_id);
    if (!finding) continue;

    const key = canonicalSourceKey(finding);
    const group = groups.get(key) ?? {
      key,
      paper: finding,
      reports: [],
    };

    group.reports.push({ finding, assessment });
    groups.set(key, group);
  }

  return [...groups.values()].sort(
    (a, b) =>
      (b.paper.year ?? "").localeCompare(a.paper.year ?? "") ||
      a.paper.title.localeCompare(b.paper.title),
  );
}

function conceptMentionPattern(mention: string): RegExp {
  const escape = (value: string) =>
    value
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\-|[-–—\u2010\u2011\u2212]/g, "[-–—\\u2010\\u2011\\u2212]");
  const trimmed = mention.trim();
  const marker =
    /^([A-Za-z][A-Za-z0-9-]*\d[A-Za-z0-9-]*?)(?:\s*(?:\^\s*\{?)?(high|low|hi|lo|[+−-])\}?)?$/.exec(
      trimmed,
    );
  if (!marker) {
    let pattern: string;
    if (trimmed.length >= 5 && /s$/i.test(trimmed) && !/(?:ss|us|is)$/i.test(trimmed)) {
      pattern = `${escape(trimmed.slice(0, -1)).replace(/\s+/g, "\\s+")}s?`;
    } else {
      pattern = escape(trimmed).replace(/\s+/g, "\\s+");
      if (trimmed.length >= 4 && !/(?:['’]s|s)$/i.test(trimmed)) {
        pattern += "(?:e?s|['’]s)?";
      } else if (/^[A-Z0-9-]{3,}$/.test(trimmed)) {
        pattern += "s?";
      }
    }
    return new RegExp(pattern, "giu");
  }
  const symbol = escape(marker[1]!);
  const qualifier = marker[2];
  const annotation = (value: string) =>
    `(?:\\s*\\^\\s*(?:\\{(?:${value})\\}|(?:${value}))|\\s*(?:${value}))(?![\\p{L}\\p{N}_])`;
  const suffix = qualifier
    ? annotation(escape(qualifier))
    : `(?:${annotation("high|low|hi|lo|[+−-]")})?`;
  return new RegExp(`${symbol}${suffix}`, "giu");
}

/** Mark source-backed concepts while retaining exact answer offsets. */
export function conceptHighlights(text: string, graph: RelationshipGraph): Highlight[] {
  const candidates: Highlight[] = [];

  for (const node of graph.nodes) {
    const edges = graph.edges.filter((edge) => edge.source === node.id || edge.target === node.id);
    const mentions = new Set([
      node.label,
      ...(node.aliases ?? []),
      ...(node.mentions ?? []).map((mention) => mention.text),
    ]);
    for (const edge of edges) {
      for (const assessment of edge.assessments) {
        if (assessment.source_concept === node.id) mentions.add(assessment.source_mention);
        if (assessment.target_concept === node.id) mentions.add(assessment.target_mention);
      }
    }
    const entityIds = [
      ...new Set([
        ...edges.flatMap((edge) => edge.finding_ids),
        ...(node.mentions ?? []).map((mention) => mention.finding_id),
      ]),
    ].flatMap((id) => {
      const evidence = graph.evidence.find((item) => item.finding_id === id);
      return evidence?.record_kind === "source_passage"
        ? (evidence.linked_finding_ids ?? []).map((findingId) => `claim-${findingId}`)
        : [`claim-${id}`];
    });
    for (const mention of mentions) {
      if (mention.length < 2 || mention.length > 90 || mention.split(/\s+/).length > 8) {
        continue;
      }
      const pattern = conceptMentionPattern(mention);
      for (const match of text.matchAll(pattern)) {
        const start = match.index;
        const before = text.slice(0, start).at(-1) ?? "";
        const after = text.slice(start + match[0].length, start + match[0].length + 1);
        if (/[\p{L}\p{N}_]/u.test(before) || /[\p{L}\p{N}_]/u.test(after)) continue;
        candidates.push({
          text: match[0],
          start,
          type: "evidence",
          entityId: node.id,
          entityIds,
        });
      }
    }
  }

  // Prefer the longest concept at a position and keep all spans nonoverlapping.
  candidates.sort((a, b) => a.start! - b.start! || b.text.length - a.text.length);
  const result: Highlight[] = [];
  let end = 0;
  for (const candidate of candidates) {
    if (candidate.start! < end) continue;
    result.push(candidate);
    end = candidate.start! + candidate.text.length;
  }
  return result;
}

/** Merge relationship graphs across turns in an investigation without duplicating nodes or edges. */
export function mergeRelationshipGraphs(graphs: RelationshipGraph[]): RelationshipGraph {
  const valid = graphs.filter(Boolean);
  if (valid.length === 0) {
    return {
      schema_version: "relationship-graph-v1",
      nodes: [],
      edges: [],
      evidence: [],
      limitations: [],
      extraction_status: "empty",
    };
  }
  if (valid.length === 1) return valid[0]!;

  const evidenceMap = new Map<string, RelationshipEvidence>();
  const nodeMap = new Map<string, RelationshipNode>();
  const labelToNodeId = new Map<string, string>();
  const idRemap = new Map<string, string>();
  const edgeMap = new Map<string, RelationshipEdge>();
  const limitations = new Set<string>();

  const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

  for (const graph of valid) {
    for (const item of graph.evidence) {
      if (!evidenceMap.has(item.finding_id)) evidenceMap.set(item.finding_id, item);
    }
    for (const note of graph.limitations) {
      limitations.add(note);
    }
    for (const node of graph.nodes) {
      const keys = [node.label, ...(node.aliases ?? [])].map(norm);
      const existingId =
        (nodeMap.has(node.id) ? node.id : undefined) ??
        keys.map((k) => labelToNodeId.get(k)).find(Boolean);
      if (existingId && nodeMap.has(existingId)) {
        const existing = nodeMap.get(existingId)!;
        idRemap.set(node.id, existingId);
        const aliases = new Set([...(existing.aliases ?? []), ...(node.aliases ?? [])]);
        if (norm(node.label) !== norm(existing.label)) aliases.add(node.label);
        const mentions = [...(existing.mentions ?? [])];
        for (const m of node.mentions ?? []) {
          if (!mentions.some((x) => x.finding_id === m.finding_id && x.text === m.text)) {
            mentions.push(m);
          }
        }
        nodeMap.set(existingId, {
          ...existing,
          ...(aliases.size ? { aliases: [...aliases].slice(0, 12) } : {}),
          ...(mentions.length ? { mentions: mentions.slice(0, 12) } : {}),
        });
        for (const k of keys) labelToNodeId.set(k, existingId);
      } else {
        idRemap.set(node.id, node.id);
        nodeMap.set(node.id, {
          ...node,
          ...(node.aliases ? { aliases: [...node.aliases] } : {}),
          ...(node.mentions ? { mentions: [...node.mentions] } : {}),
        });
        for (const k of keys) labelToNodeId.set(k, node.id);
      }
    }
    for (const edge of graph.edges) {
      const source = idRemap.get(edge.source) ?? edge.source;
      const target = idRemap.get(edge.target) ?? edge.target;
      if (source === target) continue;
      const key = `${source}|${target}|${edge.predicate}`;
      const existing = edgeMap.get(key);
      const remappedAssessments = edge.assessments.map((a) => ({
        ...a,
        source_concept: idRemap.get(a.source_concept) ?? a.source_concept,
        target_concept: idRemap.get(a.target_concept) ?? a.target_concept,
      }));
      if (existing) {
        const assessments = [...existing.assessments];
        for (const a of remappedAssessments) {
          if (
            !assessments.some(
              (x) =>
                x.finding_id === a.finding_id &&
                x.effect === a.effect &&
                x.evidence_phrase === a.evidence_phrase,
            )
          ) {
            assessments.push(a);
          }
        }
        const findingIds = [...new Set([...existing.finding_ids, ...edge.finding_ids])];
        const sourceCount = new Set(
          findingIds
            .map((id) => evidenceMap.get(id))
            .filter((item): item is RelationshipEvidence => Boolean(item))
            .map(canonicalSourceKey),
        ).size;
        const reportedEffects = [...new Set([...existing.reported_effects, ...edge.reported_effects])];
        edgeMap.set(key, {
          ...existing,
          assessments,
          finding_ids: findingIds,
          source_count: Math.max(1, sourceCount),
          reported_effects: reportedEffects,
          assessment_note:
            reportedEffects.length > 1
              ? "Reports vary; inspect conditions before interpreting disagreement."
              : existing.assessment_note,
        });
      } else {
        edgeMap.set(key, {
          ...edge,
          source,
          target,
          assessments: remappedAssessments,
        });
      }
    }
  }

  const statuses = valid.map((g) => g.extraction_status).filter(Boolean);
  const extraction_status = statuses.includes("available")
    ? "available"
    : statuses.includes("empty")
      ? "empty"
      : statuses[0];

  return {
    schema_version: "relationship-graph-v1",
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()],
    evidence: [...evidenceMap.values()],
    limitations: [...limitations],
    ...(extraction_status ? { extraction_status } : {}),
  };
}
