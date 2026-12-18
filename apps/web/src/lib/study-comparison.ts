import {
  canonicalSourceKey,
  EFFECT_LABELS,
  type RelationshipEdge,
  type RelationshipGraph,
  type RelationshipSelection,
} from "./relationship-graph";

export function knownContext(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  return !normalized ||
    ["unknown", "not stated", "not specified", "not reported", "n/a", "none"].includes(normalized)
    ? null
    : value.trim();
}

export const CONTEXT_COLUMNS = [
  ["model", "Model"],
  ["disease_stage", "Disease stage"],
  ["intervention", "Intervention"],
  ["outcome", "Outcome"],
  ["population", "Population"],
  ["method", "Method"],
] as const;

export function studyReports(graph: RelationshipGraph, selection: RelationshipSelection | null) {
  const sourceKeys = [...new Set(graph.evidence.map(canonicalSourceKey))];
  return graph.edges
    .filter(
      (edge) =>
        !selection ||
        (selection.kind === "edge"
          ? edge.id === selection.id
          : edge.source === selection.id || edge.target === selection.id),
    )
    .flatMap((edge) =>
      edge.assessments.flatMap((assessment, index) => {
        const finding = graph.evidence.find((item) => item.finding_id === assessment.finding_id);
        if (!finding) return [];
        const sourceIndex = sourceKeys.indexOf(canonicalSourceKey(finding));
        return [
          {
            key: `${edge.id}:${index}`,
            edge,
            assessment,
            index,
            finding,
            sourceIndex,
            sourceLabel: `S${sourceIndex + 1}`,
          },
        ];
      }),
    );
}

export type StudyReport = ReturnType<typeof studyReports>[number];

export function differingContexts(reports: StudyReport[]): Set<string> {
  return new Set(
    CONTEXT_COLUMNS.filter(
      ([key]) =>
        new Set(
          reports
            .map((report) => knownContext(report.finding.context[key])?.toLowerCase())
            .filter(Boolean),
        ).size > 1,
    ).map(([key]) => key),
  );
}

export function hasConflictingEffects(
  effects: RelationshipEdge["reported_effects"],
): boolean {
  if (effects.length <= 1) return false;
  const set = new Set(effects);
  return (
    (set.has("improved") && (set.has("worsened") || set.has("no_change"))) ||
    (set.has("increased") && (set.has("decreased") || set.has("no_change"))) ||
    (set.has("worsened") && set.has("no_change"))
  );
}

export interface ContextDifference {
  key: string;
  label: string;
  values: Array<{ label: string; effects: string[] }>;
}

export function explainContextDifferences(reports: StudyReport[]): ContextDifference[] {
  const differing = differingContexts(reports);
  if (!differing.size) return [];
  const result: ContextDifference[] = [];
  for (const [key, label] of CONTEXT_COLUMNS) {
    if (!differing.has(key)) continue;
    const byValue = new Map<string, { label: string; effects: Set<string> }>();
    for (const report of reports) {
      const raw = knownContext(report.finding.context[key]);
      if (!raw) continue;
      const norm = raw.toLowerCase();
      const entry = byValue.get(norm) ?? { label: raw, effects: new Set<string>() };
      entry.effects.add(EFFECT_LABELS[report.assessment.effect] ?? report.assessment.effect);
      byValue.set(norm, entry);
    }
    if (byValue.size > 1) {
      result.push({
        key,
        label,
        values: [...byValue.values()].map((item) => ({
          label: item.label,
          effects: [...item.effects],
        })),
      });
    }
  }
  return result;
}
