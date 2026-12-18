import type {
  CandidateGap,
  Citation,
  ClaimComparison,
  EvidenceClaim,
  GraphEdge,
  GraphNode,
  QAAnswer,
  StudyContext,
} from "./qa-types";
import { DEMO_QUESTIONS, INITIAL_QUESTIONS, type DemoQuestionId } from "./demo-questions";
import { generateClaimHistoryAnswer } from "./claim-history-mock";

// Curated abstract-grounded cases. No corpus files are imported into the app.
// Passages and IDs checked read-only against the frozen reviewed manifest.
const CITATIONS: Citation[] = [
  {
    id: "asc",
    paperId: "paper_145373b1cbe18d1c71740e3615980e1ca86ae98167b991b6b98f886f0c82b409",
    title: "Microglia-derived ASC specks crossseed amyloid-β in Alzheimer's disease",
    source: "Nature · abstract",
    year: 2017,
    url: "https://doi.org/10.1038/nature25158",
    passage:
      "ASC specks released by microglia bind rapidly to amyloid-β and increase the formation of amyloid-β oligomers and aggregates, acting as an inflammation-driven cross-seed for amyloid-β pathology. Here we show that intrahippocampal injection of ASC specks resulted in spreading of amyloid-β pathology in transgenic double-mutant APPSwePSEN1dE9 mice. By contrast, homogenates from brains of APPSwePSEN1dE9 mice failed to induce seeding and spreading of amyloid-β pathology in ASC-deficient APPSwePSEN1dE9 mice. Moreover, co-application of an anti-ASC antibody blocked the increase in amyloid-β pathology in APPSwePSEN1dE9 mice.",
    context: {
      population: "Experimental mice; human disease discussed",
      model: "APPSwePSEN1dE9 transgenic mice",
      diseaseStage: "Not specified in this abstract",
      intervention: "ASC injection, ASC deficiency, anti-ASC antibody",
      method: "Intrahippocampal injection and antibody co-application",
      outcome: "Amyloid-β aggregation, seeding and spreading",
    },
  },
  {
    id: "cd36",
    paperId: "paper_0ba18f3bcb0e43f4ff0853fddaf75321fdeb35b4ddb4b91d167c6a5a5a703147",
    title:
      "CD36 ligands promote sterile inflammation through assembly of a Toll-like receptor 4 and 6 heterodimer",
    source: "Nature Immunology · abstract",
    year: 2009,
    url: "https://doi.org/10.1038/ni.1836",
    passage:
      "Here we show that oxidized LDL and amyloid-beta trigger inflammatory signaling through a heterodimer of Toll-like receptors 4 and 6. Assembly of this newly identified heterodimer is regulated by signals from the scavenger receptor CD36, a common receptor for these disparate ligands.",
    context: {
      population: "Not specified in this abstract",
      model: "Not specified in this abstract",
      diseaseStage: "Not specified in this abstract",
      intervention: "Mechanistic study of CD36-TLR4-TLR6 signaling",
      method: "Not specified in this abstract",
      outcome: "Inflammatory signaling",
    },
  },
  {
    id: "review",
    paperId: "paper_988dab71890813a99c809563dd293b5113aea3c26792738bc392dfae685e2049",
    title: "The role of inflammation in Alzheimer's disease",
    source: "The International Journal of Biochemistry & Cell Biology · review abstract",
    year: 2004,
    url: "https://doi.org/10.1016/j.biocel.2004.07.009",
    passage:
      "Further substantiation for the role of neuroinflammation in AD has come from studies that demonstrate patients who took non-steroidal anti-inflammatory drugs had a lower risk of AD than those who did not. These same results have led to increased interest in pursuing anti-inflammatory therapy for AD but with poor results.",
    context: {
      population: "Patients discussed in reviewed studies",
      model: "Review of multiple study types",
      diseaseStage: "Not specified in this abstract",
      intervention: "NSAID use and anti-inflammatory therapy discussed",
      method: "Literature review; individual study designs not specified",
      outcome: "AD risk association and treatment results",
    },
  },
];

const UNKNOWN_CONTEXT: StudyContext = {
  population: "Not specified in this abstract",
  model: "Not specified in this abstract",
  diseaseStage: "Not specified in this abstract",
  intervention: "Not specified in this abstract",
  method: "Not specified in this abstract",
  outcome: "Not specified in this abstract",
};

const CLAIMS: EvidenceClaim[] = [
  {
    id: "asc-seeding",
    statement:
      "Microglia-released ASC specks promote amyloid-β aggregation and spreading in the reported experiments.",
    status: "supported",
    context: { ...UNKNOWN_CONTEXT, ...CITATIONS[0]!.context },
    citationIds: ["asc"],
  },
  {
    id: "asc-antibody",
    statement:
      "Anti-ASC antibody co-application blocked the reported increase in amyloid-β pathology in transgenic mice.",
    status: "supported",
    context: { ...UNKNOWN_CONTEXT, ...CITATIONS[0]!.context },
    citationIds: ["asc"],
  },
  {
    id: "cd36-signaling",
    statement:
      "Amyloid-beta triggers TLR4-TLR6 inflammatory signaling, with heterodimer assembly regulated by CD36 signals.",
    status: "supported",
    context: { ...UNKNOWN_CONTEXT, ...CITATIONS[1]!.context },
    citationIds: ["cd36"],
  },
  {
    id: "risk-association",
    statement:
      "The review reports lower AD risk among NSAID users; that association does not establish a treatment effect.",
    status: "context-dependent",
    context: { ...UNKNOWN_CONTEXT, ...CITATIONS[2]!.context },
    citationIds: ["review"],
  },
  {
    id: "therapy-limits",
    statement:
      "The review describes poor anti-inflammatory treatment results without providing trial-level details in its abstract.",
    status: "insufficient",
    context: { ...UNKNOWN_CONTEXT, ...CITATIONS[2]!.context },
    citationIds: ["review"],
  },
];

const COMPARISONS: Record<string, ClaimComparison> = {
  mechanisms: {
    id: "mechanisms",
    label: "Complementary mechanisms, different outcomes",
    classification: "context-dependent",
    summary:
      "ASC experiments measure amyloid seeding and spreading; the CD36 study reports inflammatory signaling. These are different questions, not opposing results. A direct link between the two pathways is not established by these abstracts.",
    differingContexts: ["intervention", "method", "outcome", "model"],
    claimIds: ["asc-seeding", "cd36-signaling"],
  },
  antibody: {
    id: "antibody",
    label: "Perturbations support an experimental role for ASC",
    classification: "supported",
    summary:
      "ASC injection increased spreading; ASC deficiency prevented induced seeding and spreading; antibody co-application blocked the increase in pathology. These results concern experimental mice, not patient treatment.",
    differingContexts: ["intervention"],
    claimIds: ["asc-seeding", "asc-antibody"],
  },
  translation: {
    id: "translation",
    label: "Mechanistic evidence does not establish patient benefit",
    classification: "insufficient",
    summary:
      "Mouse pathology, molecular signaling, patient risk associations, and treatment outcomes are distinct endpoints. This selected evidence set cannot establish that pathway inhibition treats patients.",
    differingContexts: ["population", "model", "intervention", "outcome", "method"],
    claimIds: ["asc-antibody", "risk-association", "therapy-limits"],
  },
};

const GAP: CandidateGap = {
  id: "matched-comparison",
  rank: 1,
  title: "Compare ASC and CD36 pathway perturbations in a shared system",
  rationale:
    "One abstract reports amyloid seeding, another inflammatory signaling. This selected set does not compare pathway perturbations using shared conditions and endpoints. A broader literature search is needed before claiming novelty.",
  proposedComparison:
    "In a system expressing both pathways, compare control, ASC perturbation, CD36 perturbation, and their combination using the same amyloid exposure. Measure both inflammatory signaling and amyloid aggregation or seeding.",
  evidenceBasis:
    "Candidate inferred from differing endpoints in the ASC and CD36 abstracts; it is not an experiment reported by either paper.",
  citationIds: ["asc", "cd36"],
};

const NODE_DEFINITIONS: Record<
  string,
  Pick<GraphNode, "label" | "type" | "summary" | "citationIds">
> = {
  microglia: {
    label: "Microglial ASC release",
    type: "mechanism",
    summary: "The ASC abstract reports specks released by microglia.",
    citationIds: ["asc"],
  },
  asc: {
    label: "ASC specks",
    type: "mechanism",
    summary:
      "ASC specks bind amyloid-β and increase oligomer and aggregate formation in the reported experiments.",
    citationIds: ["asc"],
  },
  amyloid: {
    label: "Amyloid-beta",
    type: "outcome",
    summary:
      "Amyloid-beta participates in both reported mechanisms; their measured outcomes differ.",
    citationIds: ["asc", "cd36"],
  },
  seeding: {
    label: "Amyloid seeding / spreading",
    type: "outcome",
    summary: "Spreading after ASC injection was reported in transgenic mice.",
    citationIds: ["asc"],
  },
  signaling: {
    label: "CD36-TLR4-TLR6 signaling",
    type: "mechanism",
    summary:
      "CD36 signals regulate TLR4-TLR6 heterodimer assembly associated with amyloid-beta-triggered inflammation.",
    citationIds: ["cd36"],
  },
  inflammation: {
    label: "Inflammatory response",
    type: "outcome",
    summary: "The CD36 abstract measures inflammatory signaling rather than amyloid spreading.",
    citationIds: ["cd36"],
  },
  antibody: {
    label: "Anti-ASC antibody",
    type: "intervention",
    summary:
      "Co-application blocked the increase in amyloid pathology in the reported mouse experiment.",
    citationIds: ["asc"],
  },
  nsaid: {
    label: "NSAID use",
    type: "intervention",
    summary: "The review describes a lower-risk association among NSAID users.",
    citationIds: ["review"],
  },
  risk: {
    label: "Lower AD risk association",
    type: "outcome",
    summary: "Reported association in a review; not evidence of a causal treatment effect.",
    citationIds: ["review"],
  },
  benefit: {
    label: "Patient treatment benefit",
    type: "outcome",
    summary: "Not established by this selected set; the review reports poor treatment results.",
    citationIds: ["review", "asc"],
  },
  [GAP.id]: {
    label: "Matched pathway comparison",
    type: "gap",
    summary: GAP.proposedComparison,
    citationIds: ["asc", "cd36"],
  },
};

function edge(
  id: string,
  source: string,
  target: string,
  label: string,
  citationIds: string[],
  status: GraphEdge["status"] = "supported",
  note?: string,
): GraphEdge {
  const citation = CITATIONS.find((item) => item.id === citationIds[0]);
  return {
    id,
    source,
    target,
    label,
    status,
    citationIds,
    passage: note ?? citation?.passage ?? "No supporting abstract available.",
    ...(note ? { comparisonNote: note } : {}),
    ...(status === "supported" && citation ? { context: citation.context } : {}),
  };
}

const EDGES: Record<string, GraphEdge> = {
  release: edge("release", "microglia", "asc", "release", ["asc"]),
  seeding: edge("seeding", "asc", "seeding", "promote", ["asc"]),
  signaling: edge("signaling", "amyloid", "signaling", "triggers", ["cd36"]),
  inflammation: edge("inflammation", "signaling", "inflammation", "mediates", ["cd36"]),
  antibody: edge(
    "antibody",
    "antibody",
    "seeding",
    "blocks pathology increase",
    ["asc"],
    "supported",
    "The abstract reports that co-application of an anti-ASC antibody blocked the increase in amyloid-β pathology in transgenic mice.",
  ),
  association: edge(
    "association",
    "nsaid",
    "risk",
    "associated with",
    ["review"],
    "context-dependent",
    "Lower risk in NSAID users is an association described by a review; causality is not established here.",
  ),
  benefit: edge(
    "benefit",
    "nsaid",
    "benefit",
    "benefit not established",
    ["review"],
    "insufficient",
    "The review describes poor treatment results. Its abstract does not report the trial-level details required to establish clinical benefit.",
  ),
  gapAsc: edge(
    "gap-asc",
    GAP.id,
    "asc",
    "compare perturbation",
    ["asc", "cd36"],
    "candidate-gap",
    GAP.proposedComparison,
  ),
  gapCd36: edge(
    "gap-cd36",
    GAP.id,
    "signaling",
    "compare perturbation",
    ["asc", "cd36"],
    "candidate-gap",
    GAP.proposedComparison,
  ),
};

interface DemoCase {
  answer: string;
  citations: string[];
  claims: string[];
  comparisons: string[];
  edges: string[];
  followUps: DemoQuestionId[];
  gap?: boolean;
}

const CASES: Partial<Record<DemoQuestionId, DemoCase>> = {
  overview: {
    answer:
      "The selected abstracts describe two complementary connections. Microglia release ASC specks that promote amyloid-beta aggregation and spreading in experimental mice [1]. Amyloid-beta also triggers CD36-TLR4-TLR6 inflammatory signaling [2]. Anti-ASC antibody co-application blocked the reported increase in mouse amyloid pathology [1]. That supports an experimental intervention effect, not patient benefit. A review reports lower AD risk among NSAID users but poor anti-inflammatory treatment results [3]. These different mechanisms and endpoints should be compared in context rather than combined into a single clinical conclusion.",
    citations: ["asc", "cd36", "review"],
    claims: ["asc-seeding", "asc-antibody", "cd36-signaling", "risk-association", "therapy-limits"],
    comparisons: ["mechanisms", "translation"],
    edges: ["seeding", "signaling"],
    followUps: ["comparison", "asc", "human"],
  },
  asc: {
    answer:
      "ASC specks released by microglia bind amyloid-beta and increase oligomer and aggregate formation [1]. In the reported transgenic mouse experiments, injecting ASC specks into the hippocampus increased spreading of amyloid pathology. ASC-deficient mice did not show the induced seeding and spreading, and anti-ASC antibody co-application blocked the increase in pathology [1]. The abstract supports a mechanistic role for ASC in this experimental setting. It does not establish an effective treatment for patients or specify the disease stage needed for a stage-matched comparison.",
    citations: ["asc"],
    claims: ["asc-seeding", "asc-antibody"],
    comparisons: ["antibody"],
    edges: ["release", "seeding", "antibody"],
    followUps: ["comparison", "human", "gap"],
  },
  signaling: {
    answer:
      "The CD36 study reports that amyloid-beta triggers inflammatory signaling through a TLR4-TLR6 heterodimer. Signals from the scavenger receptor CD36 regulate assembly of that heterodimer [1]. Oxidized LDL is another ligand described by the same abstract. This identifies a proposed shared mechanism of sterile inflammation in Alzheimer-related and atherosclerotic settings. The abstract does not directly test ASC-mediated amyloid seeding or establish that CD36 inhibition benefits patients.",
    citations: ["cd36"],
    claims: ["cd36-signaling"],
    comparisons: [],
    edges: ["signaling", "inflammation"],
    followUps: ["comparison", "gap", "human"],
  },
  human: {
    answer:
      "No. This selected evidence set does not establish that anti-inflammatory treatment benefits patients. The review reports lower AD risk among NSAID users, but also describes poor anti-inflammatory treatment results [1]. A lower-risk association and a treatment benefit are different claims. The ASC antibody result concerns experimentally induced pathology in transgenic mice [2]. It cannot establish patient efficacy. To assess clinical benefit, we would need trial-level information about patient selection, disease stage, intervention, controls, and measured outcomes, which these abstracts do not provide.",
    citations: ["review", "asc"],
    claims: ["risk-association", "therapy-limits", "asc-antibody"],
    comparisons: ["translation"],
    edges: ["association", "benefit"],
    followUps: ["asc", "comparison", "gap"],
  },
  comparison: {
    answer:
      "They are complementary, not a demonstrated contradiction. The ASC study tests amyloid aggregation, seeding, and spreading, including perturbations in transgenic mice [1]. The CD36 study reports amyloid-beta-triggered inflammatory signaling through TLR4-TLR6 [2]. Neither abstract reports the opposite result under matched conditions. The outcomes and interventions differ, and the CD36 abstract does not specify enough model or stage detail for a direct comparison. Together they motivate a question about how inflammatory signaling and seeding interact, but they do not establish a causal CD36-to-ASC pathway.",
    citations: ["asc", "cd36"],
    claims: ["asc-seeding", "cd36-signaling"],
    comparisons: ["mechanisms"],
    edges: ["seeding", "signaling"],
    followUps: ["gap", "basis", "human"],
    gap: true,
  },
  gap: {
    answer:
      "A candidate experiment would compare ASC perturbation, CD36 perturbation, and their combination with a control in the same system, using identical amyloid exposure. Measure both inflammatory signaling and amyloid aggregation or seeding. The motivation is that the ASC abstract reports seeding effects [1], while the CD36 abstract reports signaling [2], without a shared comparison in this selected set. Before conducting the experiment, verify that the system expresses both pathways and search the wider literature for existing comparisons. This is a proposed research direction, not a result or a confirmed literature-wide gap.",
    citations: ["asc", "cd36"],
    claims: ["asc-seeding", "cd36-signaling"],
    comparisons: ["mechanisms"],
    edges: ["gapAsc", "gapCd36"],
    followUps: ["measurements", "basis", "comparison"],
    gap: true,
  },
  measurements: {
    answer:
      "Use the same model, amyloid preparation, exposure, timing, and sampling schedule across control, ASC-perturbed, CD36-perturbed, and combined-perturbation groups. Confirm that each perturbation affects its intended target and include viability controls. Measure inflammatory signaling and amyloid aggregation or seeding as separate endpoints. The ASC paper motivates the seeding endpoint [1], and the CD36 paper motivates the signaling endpoint [2]. These controls and groups are proposed design choices; the abstracts do not prescribe a protocol, sample size, or expected result.",
    citations: ["asc", "cd36"],
    claims: ["asc-seeding", "cd36-signaling"],
    comparisons: ["mechanisms"],
    edges: ["gapAsc", "gapCd36", "seeding", "inflammation"],
    followUps: ["basis", "gap", "human"],
    gap: true,
  },
  basis: {
    answer:
      "The evidence basis has two parts: microglia-released ASC specks promote amyloid aggregation and spreading in the ASC experiments [1], and amyloid-beta triggers CD36-regulated TLR4-TLR6 inflammatory signaling in the CD36 study [2]. The proposed comparison is an inference from those different endpoints. The abstracts do not establish that CD36 controls ASC release, that the pathways have additive effects, that a shared experiment has never been done, or that either intervention improves patient outcomes. Unknown model and disease-stage details should stay unknown until verified.",
    citations: ["asc", "cd36"],
    claims: ["asc-seeding", "cd36-signaling"],
    comparisons: ["mechanisms"],
    edges: ["release", "seeding", "signaling"],
    followUps: ["measurements", "comparison", "human"],
    gap: true,
  },
};

function normalize(question: string) {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const MOCK_CITATIONS = CITATIONS;

/** Deterministic demo responses; replace this adapter with the real QA service later. */
export function generateMockAnswer(question: string): QAAnswer {
  const history = generateClaimHistoryAnswer(question);
  if (history) return history;
  const matched = (Object.keys(DEMO_QUESTIONS) as DemoQuestionId[]).find(
    (key) => normalize(DEMO_QUESTIONS[key]) === normalize(question),
  );
  const example = matched ? (CASES[matched] ?? null) : null;
  const citations = example
    ? example.citations.map((id) => CITATIONS.find((item) => item.id === id)!)
    : [];
  const claims = example ? example.claims.map((id) => CLAIMS.find((item) => item.id === id)!) : [];
  const edgeIds = example
    ? [...new Set([...example.edges, ...(example.gap ? ["gapAsc", "gapCd36"] : [])])]
    : [];
  const edges = edgeIds.map((id) => EDGES[id]!);
  const nodeIds = [...new Set(edges.flatMap((item) => [item.source, item.target]))];
  const nodes = nodeIds.map((id, index): GraphNode => {
    const definition = NODE_DEFINITIONS[id]!;
    const angle = (index / nodeIds.length) * Math.PI * 2 - Math.PI / 2;
    return {
      id,
      ...definition,
      citationIds: definition.citationIds.filter((citationId) =>
        citations.some((item) => item.id === citationId),
      ),
      x: 0.5 + Math.cos(angle) * 0.33,
      y: 0.5 + Math.sin(angle) * 0.32,
    };
  });
  return {
    id: `a-${matched ?? "unanswered"}-${Math.random().toString(36).slice(2, 9)}`,
    question,
    answer:
      example?.answer ??
      "I don't have an evidence-backed answer for this question in the current question set. Choose a suggested question to explore the available evidence and comparisons.",
    highlights: nodes
      .filter((node) => example?.answer.includes(node.label))
      .map((node) => ({
        text: node.label,
        type: node.type,
        entityId: node.id,
      })),
    retrieval: {
      corpusSize: 196,
      abstractsRetrieved: citations.length,
      claimsExtracted: claims.length,
      contextsCompared: new Set(claims.map((claim) => JSON.stringify(claim.context))).size,
      retrievalMode: "Curated abstract evidence",
    },
    claims,
    comparisons: example ? example.comparisons.map((id) => COMPARISONS[id]!) : [],
    candidateGaps: example?.gap ? [GAP] : [],
    nodes,
    edges,
    citations,
    followUps: example ? example.followUps.map((id) => DEMO_QUESTIONS[id]) : [...INITIAL_QUESTIONS],
  };
}
