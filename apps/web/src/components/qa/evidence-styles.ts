import type { EvidenceStatus } from "@/lib/qa-types";

export const STATUS_LABELS: Record<EvidenceStatus, string> = {
  supported: "Supported",
  conflicting: "Conflicting",
  "context-dependent": "Context-dependent",
  insufficient: "Insufficient evidence",
  "candidate-gap": "Candidate gap",
};

export const STATUS_CLASS: Record<EvidenceStatus, string> = {
  supported: "border-status-supported/35 bg-status-supported/10 text-status-supported",
  conflicting: "border-status-conflict/35 bg-status-conflict/10 text-status-conflict",
  "context-dependent": "border-status-context/35 bg-status-context/10 text-status-context",
  insufficient: "border-status-insufficient/35 bg-status-insufficient/10 text-status-insufficient",
  "candidate-gap": "border-status-candidate/35 bg-status-candidate/10 text-status-candidate",
};

export const STATUS_VAR: Record<EvidenceStatus, string> = {
  supported: "var(--status-supported)",
  conflicting: "var(--status-conflict)",
  "context-dependent": "var(--status-context)",
  insufficient: "var(--status-insufficient)",
  "candidate-gap": "var(--status-candidate)",
};
