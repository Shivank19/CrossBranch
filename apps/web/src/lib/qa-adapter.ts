import { linkNarrative } from "./claim-linking";
import { buildResearchWorkspace, type Discovery } from "./research-workspace";
import type {
  AnalysisContext,
  Citation,
  EvidenceClaim,
  QAAnswer,
  StudyContext,
  GraphNode,
  GraphEdge,
  Highlight,
} from "./qa-types";
import { shortEvidencePhrase } from "./answer-highlights";
import { conceptHighlights, parseRelationshipGraph } from "./relationship-graph";

type ContextField = { value: string; passage: string };

type BackendContext = {
  population: ContextField;
  model: ContextField;
  disease_stage: ContextField;
  intervention: ContextField;
  method: ContextField;
  outcome: ContextField;
};
type BackendClaim = {
  id: string;
  statement: string;
  paper_id: string;
  passage: string;
  context: BackendContext;
};

type BackendCitation = {
  authors?: string;
  number: number;
  paper_id: string;
  title: string;
  abstract: string;
  year: string | null;
  doi: string | null;
};

export type BackendAnswer = {
  question: string;
  answer: string;
  answer_sentences?: { text: string; claim_ids: string[] }[];
  claims: BackendClaim[];
  citations: BackendCitation[];
  limitations: string[];
  research_directions?: {
    id: string;
    title: string;
    rationale: string;
    proposed_comparison: string;
    claim_ids: string[];
    limitation: string;
  }[];
  retrieved_documents: { paper_id: string }[];
};

function adaptContext(context: BackendContext): StudyContext {
  return {
    population: context.population.value,
    model: context.model.value,
    diseaseStage: context.disease_stage.value,
    intervention: context.intervention.value,
    method: context.method.value,
    outcome: context.outcome.value,
  };
}

export function adaptBackendAnswer(result: BackendAnswer): QAAnswer {
  const orderedSources = [...result.citations].sort((a, b) => a.number - b.number);

  const citations: Citation[] = orderedSources.map((source) => {
    const yearText = source.year?.trim() ?? "";
    const doi = source.doi?.trim();

    return {
      id: `citation-${source.number}`,
      ...(source.authors ? { authors: source.authors } : {}),
      paperId: source.paper_id,
      title: source.title,
      source: "Retrieved Abstract",
      year: /^\d{4}$/.test(yearText) ? Number(yearText) : null,
      ...(doi ? { url: `https://doi.org/${doi}` } : {}),
      passage: source.abstract,
      context: {},
    };
  });

  const claims: EvidenceClaim[] = result.claims.map((claim) => {
    const citation = citations.find((source) => source.paperId === claim.paper_id);

    if (!citation) {
      throw new Error(`Claim ${claim.id} references unknown citation ${claim.paper_id}`);
    }
    return {
      id: claim.id,
      statement: claim.statement,
      status: "supported",
      context: adaptContext(claim.context),
      citationIds: [citation.id],
    };
  });

  const paperNodes: GraphNode[] = citations.map((citation, index) => ({
    id: `paper-${citation.paperId}`,
    label: citation.title,
    type: "evidence",
    x: 0.2,
    y: (index + 1) / (citations.length + 1),
    summary: citation.passage,
    citationIds: [citation.id],
    source: {
      title: citation.title,
      year: citation.year,
      ...(citation.authors ? { authors: citation.authors } : {}),
      ...(citation.url ? { url: citation.url } : {}),
    },
  }));

  const claimNodes: GraphNode[] = result.claims.map((claim, index) => ({
    id: `claim-${claim.id}`,
    label: claim.statement,
    sourceLabel: `[${citations.find((source) => source.paperId === claim.paper_id)?.authors ?? `Source ${citations.findIndex((source) => source.paperId === claim.paper_id) + 1}`}]`,
    source: paperNodes.find((node) => node.id === `paper-${claim.paper_id}`)!.source!,
    type: "evidence",
    x: 0.75,
    y: (index + 1) / (result.claims.length + 1),
    summary: claim.statement,
    context: adaptContext(claim.context),
    citationIds: claims[index]!.citationIds,
  }));

  const edges: GraphEdge[] = result.claims.map((claim, index) => ({
    id: `source-edge-${claim.id}`,
    source: `paper-${claim.paper_id}`,
    target: `claim-${claim.id}`,
    label: "source for",
    status: "supported",
    passage: claim.passage,
    context: adaptContext(claim.context),
    citationIds: claims[index]!.citationIds,
  }));

  // Use the backend's explicit evidence links, not guessed text similarity.
  const highlights: Highlight[] = [];
  let cursor = 0;
  for (const sentence of result.answer_sentences ?? []) {
    if (!sentence.text) continue;
    const start = result.answer.indexOf(sentence.text, cursor);
    const entityIds = sentence.claim_ids
      .filter((id) => claims.some((claim) => claim.id === id))
      .map((id) => `claim-${id}`);
    if (start < 0 || !entityIds.length) continue;
    const supportingClaims = result.claims.filter((claim) => sentence.claim_ids.includes(claim.id));
    const phrase = shortEvidencePhrase(
      sentence.text,
      supportingClaims.flatMap((claim) => [
        claim.context.intervention.value,
        claim.context.model.value,
        claim.context.outcome.value,
        claim.context.population.value,
      ]),
    );
    highlights.push({
      text: phrase,
      start: start + sentence.text.indexOf(phrase),
      type: "evidence",
      entityId: entityIds[0]!,
      entityIds,
    });
    cursor = start + sentence.text.length;
  }

  return {
    id: crypto.randomUUID(),
    question: result.question,
    answer: result.answer,
    limitations: result.limitations,

    citations,
    claims,
    researchDirections: (result.research_directions ?? []).map((direction) => {
      const evidence = direction.claim_ids.map((id) => {
        const claim = claims.find((item) => item.id === id);
        if (!claim) throw new Error(`Research direction references unknown claim ${id}`);
        return claim;
      });
      return {
        id: direction.id,
        title: direction.title,
        rationale: direction.rationale,
        proposedComparison: direction.proposed_comparison,
        claimIds: direction.claim_ids,
        citationIds: [...new Set(evidence.flatMap((claim) => claim.citationIds))],
        limitation: direction.limitation,
      };
    }),

    retrieval: {
      corpusSize: null,
      abstractsRetrieved: result.retrieved_documents.length,
      claimsExtracted: claims.length,
      contextsCompared: 0,
      retrievalMode: "Keyword + semantic retrieval",
    },

    highlights,
    nodes: [...paperNodes, ...claimNodes],
    edges,
    // Context comparison and candidate discovery are not connected yet.
    comparisons: [],
    candidateGaps: [],
    followUps: [],
  };
}

type BackendComparison = {
  investigation?: {
    schema_version: "investigation-v1";
    question: string;
    graph_evidence?: Record<string, BackendComparison["evidence"][number]>;
    papers?: Record<string, { abstract: string }>;
    passages?: Record<string, { paper_id: string; text: string; start: number; end: number }>;
    outputs: Pick<BackendComparison, "narrative" | "groups" | "relationship_graph" | "discovery">;
  };
  analysis_mode: "compare";
  engine_version?: string;
  presentation_version?: string;
  discovery?: Discovery;
  question: string;
  analysis_contexts?: AnalysisContext[];
  relationship_graph?: unknown;
  narrative?: {
    paragraphs: { text: string; paper_ids: string[] }[];
    limitations: string[];
  };
  validation_notes?: string[];
  coverage: {
    retrieved_papers: number;
    selected_papers: number;
    selected_findings: number;
    note: string;
  };
  evidence: {
    finding_id: string;
    paper_id: string;
    title: string;
    authors?: string | null;
    year: string | null;
    doi: string | null;
    statement: string;
    quote: string;
    source_abstract?: string;
    context: Record<keyof BackendContext, string>;
    evidence_type: string;
    review_status: string;
  }[];
  groups: {
    id: string;
    claim: string;
    conclusion: string;
    answer_links?: { text: string; finding_ids: string[] }[];
    evidence_summary: {
      text: string;
      finding_ids: string[];
      highlight_text?: string;
    }[];
    synthesis: string;
    temporal_summary?: {
      text: string;
      finding_ids: string[];
    }[];
    comparison_classification?: EvidenceClaim["status"];
    evidence_assessment?: {
      explanation: string;
      findings_by_relation: Record<
        "supports" | "challenges" | "qualifies" | "insufficient",
        number
      >;
      sources_by_relation: Record<"supports" | "challenges" | "qualifies" | "insufficient", number>;
      selected_sources: number;
      direct_sources: number;
    };
    members: {
      finding_id: string;
      summary?: string;
      relation: "supports" | "challenges" | "qualifies" | "insufficient";
      reason: string;
    }[];
    context_differences: (keyof BackendContext)[];
    unresolved: string[];
    uncertainties?: {
      id: string;
      question: string;
      explanation: string;
      finding_ids: string[];
      context_fields: (keyof BackendContext)[];
    }[];
    research_directions?: {
      id?: string;
      uncertainty_id?: string;
      hypothesis?: string;
      prediction?: string;
      title: string;
      rationale: string;
      proposed_comparison: string;
      finding_ids: string[];
      limitation: string;
    }[];
  }[];
  limitations: string[];
};

function authorLabel(source: BackendCitation): string {
  const authors = (source.authors ?? "").replace(/\s+/g, " ").trim();
  return authors && authors.length <= 140 ? authors : "Source";
}

export function adaptComparisonAnswer(result: BackendComparison): QAAnswer {
  if (result.investigation) {
    if (
      result.investigation.schema_version !== "investigation-v1" ||
      result.investigation.question !== result.question
    ) {
      throw new Error("Unsupported or mismatched investigation record.");
    }
    result = { ...result, ...result.investigation.outputs };
    for (const [id, evidence] of Object.entries(result.investigation?.graph_evidence ?? {})) {
      const passage = result.investigation?.passages?.[id];
      const paper = result.investigation?.papers?.[evidence.paper_id];
      if (
        !passage ||
        !paper ||
        passage.paper_id !== evidence.paper_id ||
        evidence.finding_id !== id ||
        evidence.quote !== passage.text ||
        passage.start < 0 ||
        passage.end <= passage.start ||
        paper.abstract.slice(passage.start, passage.end) !== passage.text
      ) {
        throw new Error("Graph passage does not resolve to the investigation source.");
      }
    }
  }
  const evidenceById = new Map(result.evidence.map((finding) => [finding.finding_id, finding]));

  const usedIds = result.narrative
    ? result.evidence.map((finding) => finding.finding_id)
    : result.groups.length
      ? [
          ...new Set(
            result.groups.flatMap((group) => group.members.map((member) => member.finding_id)),
          ),
        ]
      : result.engine_version === "crossbranch-v1"
        ? []
        : result.evidence.map((finding) => finding.finding_id);

  const findings = usedIds.map((id) => {
    const finding = evidenceById.get(id);
    if (!finding) {
      throw new Error(`Comparison references unknown finding ${id}`);
    }
    const assessment = result.groups
      .flatMap((group) => group.members)
      .find((member) => member.finding_id === id);
    return { ...finding, statement: assessment?.summary ?? finding.statement };
  });

  const paperIds = [...new Set(findings.map((finding) => finding.paper_id))];
  const sourceNumbers = new Map(paperIds.map((id, index) => [id, index + 1]));

  const citations: BackendCitation[] = paperIds.map((paperId) => {
    const sourceFindings = findings.filter((finding) => finding.paper_id === paperId);
    const source = sourceFindings[0]!;

    return {
      number: sourceNumbers.get(paperId)!,
      paper_id: paperId,
      title: source.title,
      ...(source.authors ? { authors: source.authors } : {}),
      year: source.year,
      doi: source.doi,
      abstract:
        source.source_abstract ||
        [...new Set(sourceFindings.map((finding) => finding.quote))].join("\n\n"),
    };
  });

  const contextField = (value: string): ContextField => ({
    value,
    passage: "",
  });

  const claims: BackendClaim[] = findings.map((finding) => ({
    id: finding.finding_id,
    statement: finding.statement,
    paper_id: finding.paper_id,
    passage: finding.quote,
    context: {
      population: contextField(finding.context.population),
      model: contextField(finding.context.model),
      disease_stage: contextField(finding.context.disease_stage),
      intervention: contextField(finding.context.intervention),
      method: contextField(finding.context.method),
      outcome: contextField(finding.context.outcome),
    },
  }));

  // Comparison highlights use exact evidence statements, not guessed prefixes.
  const answerSentences: { text: string; claim_ids: string[] }[] = [];
  const reviewByGroup = new Map<string, string[]>();
  const displayWarnings = new Set<string>();

  const linkedParagraphs: {
    text: string;
    spans: { text: string; start: number; ids: string[] }[];
  }[] = [];

  const displayText = (text: string, allowedIds: string[] = usedIds) =>
    text
      .replace(/\b(?:finding|paper)_[a-zA-Z0-9]+\b/g, (id) => {
        const paperId =
          evidenceById.get(id)?.paper_id ?? (id.startsWith("paper_") ? id : undefined);

        const number = paperId ? sourceNumbers.get(paperId) : undefined;

        const linked = allowedIds.some(
          (allowedId) =>
            allowedId === id ||
            (id.startsWith("paper_") && evidenceById.get(allowedId)?.paper_id === id),
        );

        if (number !== undefined && linked) return `[${number}]`;

        displayWarnings.add(
          "An unresolved internal source reference was withheld from the displayed prose.",
        );
        return "[unresolved source]";
      })
      .replace(/\(\s*((?:\[\d+\][\s,;]*)+)\)/g, "$1")
      .replace(/(\[\d+\])(?:[\s,;]+\1)+/g, "$1");

  const referencesFor = (ids: string[]) => {
    const numbers = [
      ...new Set(
        ids.map((id) => {
          const finding = evidenceById.get(id);
          const number = finding ? sourceNumbers.get(finding.paper_id) : undefined;

          if (number === undefined) {
            throw new Error(`Unknown evidence reference: ${id}`);
          }
          return number;
        }),
      ),
    ].sort((a, b) => a - b);

    return numbers.map((number) => `[${number}]`).join(" ");
  };

  const paragraphs = result.groups.flatMap((group) => {
    const memberIds = group.members.map((member) => member.finding_id);

    if (result.presentation_version === "linked-v1") {
      const linked = linkNarrative(
        displayText(group.conclusion, memberIds),
        (group.answer_links ?? []).map((item) => ({
          ...item,
          text: displayText(item.text, item.finding_ids),
        })),
        referencesFor,
      );
      linkedParagraphs.push(linked);
      reviewByGroup.set(group.id, [
        ...new Set(
          group.members.map((member) => {
            const source = evidenceById.get(member.finding_id)!;
            return `[${sourceNumbers.get(source.paper_id)}] ${member.relation}: ${displayText(member.reason, [member.finding_id])}`;
          }),
        ),
        ...(group.temporal_summary ?? []).map(
          (item) =>
            `Across publication years: ${displayText(item.text, item.finding_ids)} ${referencesFor(item.finding_ids)}`,
        ),
      ]);
      return [linked.text];
    }
    if (result.presentation_version === "narrative-v1") {
      const narrative = displayText(group.conclusion, memberIds);
      const spans: { text: string; start: number; ids: string[] }[] = [];
      for (const entry of group.evidence_summary) {
        const phrase = entry.highlight_text?.trim() ?? "";
        const start = narrative.indexOf(phrase);
        if (!phrase || start < 0 || phrase.split(/\s+/).length > 12) continue;
        const existing = spans.find((span) => span.start === start && span.text === phrase);
        if (existing) existing.ids = [...new Set([...existing.ids, ...entry.finding_ids])];
        else spans.push({ text: phrase, start, ids: entry.finding_ids });
      }
      linkedParagraphs.push({ text: narrative, spans });
      const assessments = group.members.map((member) => {
        const source = evidenceById.get(member.finding_id)!;
        return `[${sourceNumbers.get(source.paper_id)}] ${member.relation}: ${displayText(member.reason, [member.finding_id])}`;
      });
      const temporal = (group.temporal_summary ?? []).map(
        (item) =>
          `Across publication years: ${displayText(item.text, item.finding_ids)} ${referencesFor(item.finding_ids)}`,
      );
      reviewByGroup.set(group.id, [...new Set(assessments), ...temporal]);
      return [narrative];
    }

    const byPaper = new Map<
      string,
      {
        source: BackendCitation;
        entries: { text: string; ids: string[]; highlight: string }[];
      }
    >();

    for (const entry of group.evidence_summary) {
      const sources = entry.finding_ids.map((id) => {
        const finding = evidenceById.get(id);
        if (!finding) {
          throw new Error(`Unknown evidence finding: ${id}`);
        }
        return finding;
      });

      if (!sources.length || new Set(sources.map((item) => item.paper_id)).size !== 1) {
        throw new Error("An evidence explanation must identify one source paper.");
      }

      const paperId = sources[0]!.paper_id;
      const source = citations.find((citation) => citation.paper_id === paperId);
      if (!source) {
        throw new Error("Evidence explanation has no citation.");
      }

      let paper = byPaper.get(paperId);
      if (!paper) {
        paper = { source, entries: [] };
        byPaper.set(paperId, paper);
      }

      const text = displayText(entry.text, entry.finding_ids).trim();

      const duplicate = paper.entries.find((item) => item.text === text);

      if (duplicate) {
        duplicate.ids = [...new Set([...duplicate.ids, ...entry.finding_ids])];
      } else {
        paper.entries.push({
          text,
          ids: [...entry.finding_ids],
          highlight: entry.highlight_text ?? "",
        });
      }
    }

    const evidenceParagraphs = [...byPaper.values()].map(({ source, entries }) => {
      const types = new Set(
        entries.flatMap((entry) => entry.ids.map((id) => evidenceById.get(id)!.evidence_type)),
      );

      const kind =
        types.size === 1 && types.has("review_synthesis")
          ? "review"
          : types.size === 1 && types.has("primary_research")
            ? "study"
            : types.size === 1 && types.has("proposed_hypothesis")
              ? "hypothesis"
              : "paper";

      let text = `${authorLabel(source)} [${source.number}] (${kind}): `;

      const spans: {
        text: string;
        start: number;
        ids: string[];
      }[] = [];

      entries.forEach((entry, index) => {
        if (index > 0) text += " ";
        const start = text.length;
        text += entry.text;

        const highlight = entry.highlight.trim();
        if (
          highlight &&
          entry.text.includes(highlight) &&
          highlight.split(/\s+/).length <= 12 &&
          highlight.length <= 140
        ) {
          spans.push({
            text: highlight,
            start: start + entry.text.indexOf(highlight),
            ids: entry.ids,
          });
        }
      });

      linkedParagraphs.push({ text, spans });
      return text;
    });

    const temporalParagraphs = (group.temporal_summary ?? []).map(
      (entry) =>
        `Across publication years: ${displayText(
          entry.text,
          entry.finding_ids,
        )} ${referencesFor(entry.finding_ids)}`,
    );

    const conclusion = `${displayText(group.conclusion, memberIds)} ` + referencesFor(memberIds);

    // Keep the additional synthesis available in the comparison panel.
    reviewByGroup.set(group.id, [
      conclusion,
      ...evidenceParagraphs,
      displayText(group.synthesis, memberIds),
      ...temporalParagraphs,
    ]);

    // Avoid repeating the synthesis as another summary in chat.
    return [
      conclusion,
      ...evidenceParagraphs,
      ...(result.engine_version === "crossbranch-v1" ? [] : temporalParagraphs),
    ];
  });

  if (result.narrative) {
    if (!result.narrative.paragraphs.length) {
      throw new Error("The backend returned an empty answer synthesis.");
    }
    // The primary explanation is independent of proposition-assessment fallbacks.
    paragraphs.length = 0;
    linkedParagraphs.length = 0;
    answerSentences.length = 0;
    for (const paragraph of result.narrative.paragraphs) {
      if (!paragraph.text.trim() || !paragraph.paper_ids.length) {
        throw new Error("An answer paragraph is missing text or source references.");
      }
      const findingIds = paragraph.paper_ids.map((paperId) => {
        const finding = findings.find((item) => item.paper_id === paperId);
        if (!finding) throw new Error("An answer paragraph references an unknown source.");
        return finding.finding_id;
      });
      paragraphs.push(`${paragraph.text.trim()} ${referencesFor(findingIds)}`);
    }
  }

  const answer = adaptBackendAnswer({
    question: result.question,
    answer:
      paragraphs.join("\n\n") ||
      result.limitations.map((text) => displayText(text)).join(" ") ||
      "The selected findings do not support a meaningful cross-paper comparison.",
    answer_sentences: answerSentences,
    claims,
    citations,
    limitations: [
      ...result.limitations.map((text) => displayText(text)),
      result.coverage.note,
    ].filter(Boolean),
    research_directions: [],
    retrieved_documents: paperIds.map((paper_id) => ({ paper_id })),
  });

  if (result.discovery) answer.discoveryNote = result.discovery.explanation;
  answer.highlights = [];
  let searchFrom = 0;

  for (const paragraph of linkedParagraphs) {
    const paragraphStart = answer.answer.indexOf(paragraph.text, searchFrom);
    if (paragraphStart < 0) continue;

    for (const span of paragraph.spans) {
      const entityIds = span.ids.map((id) => `claim-${id}`);
      if (!span.text || !entityIds.length) continue;

      answer.highlights.push({
        text: span.text,
        start: paragraphStart + span.start,
        type: "evidence",
        entityId: entityIds[0]!,
        entityIds,
      });
    }

    searchFrom = paragraphStart + paragraph.text.length;
  }

  const contextKeys: Record<keyof BackendContext, keyof StudyContext> = {
    population: "population",
    model: "model",
    disease_stage: "diseaseStage",
    intervention: "intervention",
    method: "method",
    outcome: "outcome",
  };
  answer.comparisons = result.groups.map((group) => {
    const relations = group.members.map((member) => member.relation);

    return {
      id: group.id,
      label: group.claim,
      classification:
        group.comparison_classification ??
        (relations.includes("qualifies") || group.context_differences.length > 0
          ? "context-dependent"
          : relations.includes("challenges")
            ? "conflicting"
            : relations.every((relation) => relation === "supports")
              ? "supported"
              : "insufficient"),
      summary: [
        ...(group.evidence_assessment ? [group.evidence_assessment.explanation] : []),
        ...(reviewByGroup.get(group.id) ?? []),
        ...(["narrative-v1", "linked-v1"].includes(result.presentation_version ?? "")
          ? []
          : group.unresolved.map((question) => `Unresolved: ${question}`)),
      ].join("\n\n"),
      differingContexts: group.context_differences.map((field) => contextKeys[field]),
      claimIds: group.members.map((member) => member.finding_id),
    };
  });

  answer.citations = answer.citations.map((citation) => ({
    ...citation,
    source: "Selected abstract excerpts",
  }));

  answer.retrieval.abstractsRetrieved = result.coverage.retrieved_papers;
  answer.retrieval.contextsCompared = result.groups.length;
  answer.followUps = [...new Set(result.groups.flatMap((group) => group.unresolved))].slice(0, 3);

  const findingById = new Map(findings.map((finding) => [finding.finding_id, finding]));

  const citationIdsFor = (ids: string[]) => [
    ...new Set(
      ids.map((id) => {
        const finding = findingById.get(id);
        const citation = answer.citations.find((item) => item.paperId === finding?.paper_id);
        if (!finding || !citation) {
          throw new Error(`Unknown direction or graph finding: ${id}`);
        }
        return citation.id;
      }),
    ),
  ];

  const shortAuthor = (authors?: string | null) => {
    const first = authors?.split(",")[0]?.trim() || "Source";
    return first.length > 30 ? `${first.slice(0, 27)}...` : first;
  };

  // Preserve the existing source metadata and exact evidence passages.
  const sourceNodes: GraphNode[] = answer.nodes
    .filter((node) => node.id.startsWith("paper-"))
    .map((node) => ({
      ...node,
      role: "paper",
      findingIds: findings
        .filter((finding) => `paper-${finding.paper_id}` === node.id)
        .map((finding) => finding.finding_id),
    }));

  const findingNodes: GraphNode[] = answer.nodes
    .filter((node) => node.id.startsWith("claim-"))
    .map((node) => {
      const finding = findings.find((item) => `claim-${item.finding_id}` === node.id)!;
      return {
        ...node,
        role: "finding",
        findingIds: [finding.finding_id],
        sourceLabel: `${shortAuthor(finding.authors)} · ${finding.year || "Year unknown"}`,
      };
    });

  const propositionNodes: GraphNode[] = result.groups.map((group) => ({
    id: `proposition-${group.id}`,
    role: "proposition",
    type: "evidence",
    label: group.claim,
    summary: [group.claim, group.evidence_assessment?.explanation, group.conclusion]
      .filter(Boolean)
      .join("\n\n"),
    findingIds: group.members.map((member) => member.finding_id),
    citationIds: citationIdsFor(group.members.map((member) => member.finding_id)),
    x: 0.25,
    y: 0.5,
  }));

  const relationStatus = {
    supports: "supported",
    challenges: "conflicting",
    qualifies: "context-dependent",
    insufficient: "insufficient",
  } as const;

  const stanceEdges: GraphEdge[] = result.groups.flatMap((group) =>
    group.members.map((member) => {
      const finding = findingById.get(member.finding_id)!;
      const claim = answer.claims.find((item) => item.id === member.finding_id)!;

      return {
        id: `stance-${group.id}-${member.finding_id}`,
        source: `claim-${member.finding_id}`,
        target: `proposition-${group.id}`,
        label: member.relation,
        status: relationStatus[member.relation],
        passage: finding.quote,
        comparisonNote: member.reason,
        context: claim.context,
        findingIds: [member.finding_id],
        citationIds: claim.citationIds,
      };
    }),
  );

  answer.uncertainties = result.groups.flatMap((group) =>
    (group.uncertainties ?? []).map((item) => ({
      id: item.id,
      question: displayText(item.question, item.finding_ids),
      explanation: displayText(item.explanation, item.finding_ids),
      findingIds: item.finding_ids,
      citationIds: citationIdsFor(item.finding_ids),
    })),
  );
  const directions = result.groups.flatMap((group) =>
    (group.research_directions ?? []).map((direction, index) => ({
      ...direction,
      title: displayText(direction.title, direction.finding_ids),
      rationale: displayText(direction.rationale, direction.finding_ids),
      proposed_comparison: displayText(direction.proposed_comparison, direction.finding_ids),
      limitation: displayText(direction.limitation, direction.finding_ids),
      id: direction.id ?? `direction-${group.id}-${index + 1}`,
      groupId: group.id,
    })),
  );

  answer.researchDirections = directions.map((direction) => ({
    id: direction.id,
    ...(direction.uncertainty_id
      ? {
          uncertaintyId: direction.uncertainty_id,
          uncertaintyQuestion:
            answer.uncertainties?.find((item) => item.id === direction.uncertainty_id)?.question ??
            "",
        }
      : {}),
    title: direction.title,
    rationale: direction.rationale,
    proposedComparison: direction.proposed_comparison,
    hypothesis: displayText(direction.hypothesis ?? "", direction.finding_ids),
    prediction: displayText(direction.prediction ?? "", direction.finding_ids),
    claimIds: direction.finding_ids,
    citationIds: citationIdsFor(direction.finding_ids),
    limitation: direction.limitation,
  }));

  answer.candidateGaps = directions.map((direction, index) => ({
    id: direction.id,
    rank: index + 1,
    title: direction.title,
    rationale: direction.rationale,
    proposedComparison: direction.proposed_comparison,
    evidenceBasis:
      `Motivated by ${citationIdsFor(direction.finding_ids).length} sources. ` +
      direction.limitation,
    citationIds: citationIdsFor(direction.finding_ids),
  }));

  const directionNodes: GraphNode[] = directions.map((direction) => ({
    id: direction.id,
    type: "gap",
    parentClaimId: `proposition-${direction.groupId}`,
    label: direction.title,
    summary:
      `Candidate research direction: ${direction.rationale}\n\n` +
      `AI-proposed comparison: ${direction.proposed_comparison}\n\n` +
      "Design details are suggestions requiring methodological justification; " +
      "the citations motivate the question and do not validate the protocol.\n\n" +
      direction.limitation,
    findingIds: direction.finding_ids,
    citationIds: citationIdsFor(direction.finding_ids),
    x: 0.25,
    y: 0.85,
  }));

  const directionEdges: GraphEdge[] = directions.map((direction) => ({
    id: `motivates-${direction.id}`,
    source: direction.uncertainty_id ?? `proposition-${direction.groupId}`,
    target: direction.id,
    label: "motivates",
    status: "candidate-gap",
    passage: direction.rationale,
    comparisonNote: direction.limitation,
    findingIds: direction.finding_ids,
    citationIds: citationIdsFor(direction.finding_ids),
  }));

  const provenanceEdges: GraphEdge[] = answer.edges.map((edge) => ({
    ...edge,
    findingIds: findings
      .filter((finding) => `claim-${finding.finding_id}` === edge.target)
      .map((finding) => finding.finding_id),
  }));

  const uncertaintyNodes: GraphNode[] = result.groups.flatMap((group) =>
    (group.uncertainties ?? []).map((item) => ({
      id: item.id,
      role: "uncertainty",
      type: "evidence",
      parentClaimId: `proposition-${group.id}`,
      label: item.question,
      summary: `${displayText(item.question, item.finding_ids)}\n\n${displayText(item.explanation, item.finding_ids)}\n\nUnresolved in the selected evidence; novelty is not established.`,
      findingIds: item.finding_ids,
      citationIds: citationIdsFor(item.finding_ids),
      x: 0.25,
      y: 0.75,
    })),
  );
  const uncertaintyEdges: GraphEdge[] = result.groups.flatMap((group) =>
    (group.uncertainties ?? []).flatMap((item) =>
      item.finding_ids.map((id) => ({
        id: `uncertainty-edge-${item.id}-${id}`,
        source: `claim-${id}`,
        target: item.id,
        label: "raises question",
        status: "context-dependent",
        passage: findingById.get(id)!.quote,
        comparisonNote: displayText(item.explanation, item.finding_ids),
        findingIds: [id],
        citationIds: citationIdsFor([id]),
      })),
    ),
  );
  answer.nodes = [
    ...sourceNodes,
    ...findingNodes,
    ...propositionNodes,
    ...uncertaintyNodes,
    ...directionNodes,
  ];
  answer.edges = [...provenanceEdges, ...stanceEdges, ...uncertaintyEdges, ...directionEdges];
  const assessmentById = new Map(
    result.groups.flatMap((group) =>
      group.members.map((member) => [member.finding_id, member] as const),
    ),
  );
  answer.claims = answer.claims.map((claim) => ({
    ...claim,
    status: assessmentById.has(claim.id)
      ? relationStatus[assessmentById.get(claim.id)!.relation]
      : "insufficient",
  }));
  if (result.relationship_graph !== undefined) {
    answer.relationshipGraph = parseRelationshipGraph(result.relationship_graph, [
      ...result.evidence,
      ...Object.values(result.investigation?.graph_evidence ?? {}),
    ]);
    answer.highlights = conceptHighlights(answer.answer, answer.relationshipGraph);
  }
  answer.researchWorkspace = buildResearchWorkspace(answer, result.evidence, result.discovery);
  answer.analysisContexts = result.analysis_contexts ?? [];
  answer.limitations = [...new Set([...(answer.limitations ?? []), ...displayWarnings])];
  const internalNote =
    /^(An invalid answer-to-evidence link|The answer and evidence links were rebuilt|Exact answer-to-evidence links are unavailable|Relationship output was absent)/;
  answer.validationNotes = [
    ...new Set([
      ...(result.validation_notes ?? []),
      ...answer.limitations.filter((note) => internalNote.test(note)),
    ]),
  ];
  answer.limitations = answer.limitations.filter((note) => !internalNote.test(note));
  return answer;
}
