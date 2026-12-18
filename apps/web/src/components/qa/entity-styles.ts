import type { EntityType } from "@/lib/qa-types";

export const ENTITY_LABELS: Record<EntityType, string> = {
  mechanism: "Mechanism",
  intervention: "Intervention",
  model: "Model / system",
  population: "Population",
  outcome: "Outcome",
  gap: "Candidate gap",
  evidence: "Evidence phrase",
};

/** background / text / border utility triplets driven by design tokens */
export const ENTITY_CLASS: Record<EntityType, string> = {
  mechanism: "bg-entity-mechanism/15 text-entity-mechanism border-entity-mechanism/35",
  intervention: "bg-entity-intervention/15 text-entity-intervention border-entity-intervention/35",
  model: "bg-entity-model/15 text-entity-model border-entity-model/35",
  population: "bg-entity-population/15 text-entity-population border-entity-population/35",
  outcome: "bg-entity-outcome/15 text-entity-outcome border-entity-outcome/35",
  gap: "bg-entity-gap/15 text-entity-gap border-entity-gap/35",
  evidence: "bg-entity-evidence/15 text-entity-evidence border-entity-evidence/35",
};

export const ENTITY_VAR: Record<EntityType, string> = {
  mechanism: "var(--entity-mechanism)",
  intervention: "var(--entity-intervention)",
  model: "var(--entity-model)",
  population: "var(--entity-population)",
  outcome: "var(--entity-outcome)",
  gap: "var(--entity-gap)",
  evidence: "var(--entity-evidence)",
};

export const ENTITY_ORDER: EntityType[] = [
  "mechanism",
  "intervention",
  "model",
  "population",
  "outcome",
  "gap",
  "evidence",
];
