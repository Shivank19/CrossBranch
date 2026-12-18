import type { RelationshipGraph } from "./relationship-graph";
import type { ResearchWorkspace } from "./research-workspace";

export type EntityType =
  "mechanism" | "intervention" | "model" | "population" | "outcome" | "gap" | "evidence";

export type EvidenceStatus =
  "supported" | "conflicting" | "context-dependent" | "insufficient" | "candidate-gap";

export interface StudyContext {
  population: string;
  model: string;
  diseaseStage: string;
  intervention: string;
  method: string;
  outcome: string;
}

export interface Highlight {
  /** Exact substring of the answer text. */
  text: string;
  type: EntityType;
  entityId?: string;
  /** All claims supporting this highlighted answer sentence. */
  entityIds?: string[];
  /** Optional exact position, for repeated answer text. */
  start?: number;
}

export interface Citation {
  authors?: string;
  id: string;
  paperId: string;
  title: string;
  source: string;
  year: number | null;
  url?: string;
  passage: string;
  context: Partial<StudyContext>;
}

export interface EvidenceClaim {
  id: string;
  statement: string;
  status: EvidenceStatus;
  confidence?: number;
  context: StudyContext;
  citationIds: string[];
}

export interface ClaimComparison {
  id: string;
  label: string;
  classification: EvidenceStatus;
  summary: string;
  differingContexts: (keyof StudyContext)[];
  claimIds: string[];
}

export interface CandidateGap {
  id: string;
  rank: number;
  title: string;
  rationale: string;
  proposedComparison: string;
  evidenceBasis: string;
  citationIds: string[];
}

export interface RetrievalSummary {
  corpusSize: number | null;
  abstractsRetrieved: number;
  claimsExtracted: number;
  contextsCompared: number;
  retrievalMode: string;
}

export interface GraphNode {
  sourceLabel?: string;
  source?: { title: string; authors?: string; year: number | null; url?: string };
  id: string;
  label: string;
  type: EntityType;
  /** Normalized layout position from 0 to 1. */
  x: number;
  y: number;
  summary: string;
  confidence?: number;
  citationIds: string[];
  context?: Partial<StudyContext>;
  role?: "proposition" | "finding" | "paper" | "uncertainty";
  parentClaimId?: string;
  findingIds?: string[];
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  status: EvidenceStatus;
  confidence?: number;
  passage: string;
  comparisonNote?: string;
  context?: Partial<StudyContext>;
  citationIds: string[];
  findingIds?: string[];
}

export interface AnalysisContext {
  original_question: string;
  claim: string;
  finding_ids: string[];
  proposed_comparison: string;
  uncertainty_question?: string;
  candidate_hypothesis?: string;
  candidate_prediction?: string;
  previous_summary?: string;
}

export interface EvidenceUncertainty {
  id: string;
  question: string;
  explanation: string;
  findingIds: string[];
  citationIds: string[];
}

export interface QAAnswer {
  researchWorkspace?: ResearchWorkspace;
  discoveryNote?: string;
  uncertainties?: EvidenceUncertainty[];
  analysisContexts?: AnalysisContext[];
  researchDirections?: {
    id: string;
    uncertaintyId?: string;
    uncertaintyQuestion?: string;
    title: string;
    rationale: string;
    proposedComparison: string;
    hypothesis?: string;
    prediction?: string;
    claimIds: string[];
    citationIds: string[];
    limitation: string;
  }[];
  claimHistory?: {
    claimId: string;
    claim: string;
    summary: string;
    coverageNote: string;
    events: {
      year: number;
      citationId: string;
      nodeId: string;
      author: string;
      stance: "supports" | "challenges" | "qualifies";
      finding: string;
      contribution: string;
      context: StudyContext;
    }[];
    unresolved: string[];
  };
  id: string;
  question: string;
  answer: string;
  highlights: Highlight[];
  retrieval: RetrievalSummary;
  claims: EvidenceClaim[];
  comparisons: ClaimComparison[];
  candidateGaps: CandidateGap[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  citations: Citation[];
  followUps: string[];
  limitations?: string[];
  relationshipGraph?: RelationshipGraph;
  validationNotes?: string[];
}
