import type { AnalysisContext, QAAnswer } from "./qa-types";

export type QaMode = "demo" | "live";

export type QuestionSubmission = {
  question: string;
  previousPaperIds: string[];
  mode: QaMode;
  parentId?: string;
  /** Only the static frontend uses this browser-configured, non-secret URL. */
  backendUrl?: string;
  analysisContext?: AnalysisContext;
};

/** A topic change must not silently inherit another claim's sources/proposal. */
export function questionMemory(
  previous: QAAnswer | null,
  focus: AnalysisContext | undefined,
  continueTopic: boolean,
  mode: QaMode,
): Pick<QuestionSubmission, "previousPaperIds" | "parentId" | "analysisContext"> {
  if (!continueTopic || !previous) return { previousPaperIds: [] };
  const summary = previous.answer.replace(/\s+/g, " ").trim().slice(0, 320);
  return {
    previousPaperIds: [...new Set(previous.citations.map((source) => source.paperId))].slice(0, 10),
    parentId: previous.id,
    ...(mode === "live" && focus
      ? {
          analysisContext: summary
            ? { ...focus, previous_summary: summary }
            : focus,
        }
      : {}),
  };
}
