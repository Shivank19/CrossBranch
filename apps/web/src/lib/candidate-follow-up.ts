import type { QAAnswer } from "./qa-types";
import type { QaMode, QuestionSubmission } from "./qa-mode";
import type { ResearchItem } from "./research-workspace";

export interface CandidateFollowUp {
  submission: QuestionSubmission | null;
  reason: string;
}

export function buildCandidateFollowUp(
  answer: QAAnswer,
  itemId: string,
  mode: QaMode,
): CandidateFollowUp {
  const unavailable = (reason: string): CandidateFollowUp => ({
    submission: null,
    reason,
  });

  if (mode !== "live") {
    return unavailable("Switch to live mode from demo mode");
  }

  const item = answer.researchWorkspace?.items.find((candidate) => candidate.id === itemId);

  if (!item) {
    return unavailable("This opportunity is unavailable in the selected answer.");
  }

  const findingIds = [...new Set(item.findingIds)];

  if (
    findingIds.length === 0 ||
    findingIds.length > 6 ||
    findingIds.some((id) => !item.evidence.some((finding) => finding.finding_id === id))
  ) {
    return unavailable("The opportunity needs one to six resolvable motivating findings.");
  }

  // Preserve the scientific claim belonging to this opportunity.
  const focus = answer.analysisContexts?.find((context) =>
    findingIds.every((id) => context.finding_ids.includes(id)),
  );

  if (!focus) {
    return unavailable("The original analysis focus could not be resolved for this opportunity.");
  }

  const parentGap = answer.researchWorkspace?.items.find(
    (candidate) => candidate.id === item.parentId && candidate.kind === "gap",
  );

  const uncertaintyQuestion =
    item.kind === "gap" ? item.title : (parentGap?.title ?? focus.uncertainty_question ?? "");

  const proposedComparison = item.kind === "gap" ? "" : (item.comparison ?? "");

  const question = candidateQuestion(item, uncertaintyQuestion);

  // Match the existing API limits. Do not silently truncate scientific content.
  if (
    question.length > 2000 ||
    uncertaintyQuestion.length > 1500 ||
    proposedComparison.length > 3000 ||
    (item.hypothesis?.length ?? 0) > 1500 ||
    (item.prediction?.length ?? 0) > 1500
  ) {
    return unavailable(
      "This opportunity exceeds the follow-up size limit. Ask a shorter focused question in chat.",
    );
  }

  const retainedIds = [
    ...findingIds,
    ...focus.finding_ids.filter((id) => !findingIds.includes(id)),
  ].slice(0, 6);

  return {
    submission: {
      question,
      mode,
      parentId: answer.id,
      previousPaperIds: [
        ...new Set(
          item.evidence
            .filter((finding) => findingIds.includes(finding.finding_id))
            .map((finding) => finding.paper_id),
        ),
      ].slice(0, 10),
      analysisContext: {
        original_question: focus.original_question,
        claim: focus.claim,
        finding_ids: retainedIds,
        uncertainty_question: uncertaintyQuestion,
        proposed_comparison: proposedComparison,
        ...(item.hypothesis && item.prediction
          ? {
              candidate_hypothesis: item.hypothesis,
              candidate_prediction: item.prediction,
            }
          : {}),
      },
    },
    reason: "",
  };
}

function candidateQuestion(item: ResearchItem, uncertaintyQuestion: string): string {
  const focus = uncertaintyQuestion || item.title;
  return `What evidence helps resolve this question: ${focus}\n\nWhat supports or limits the candidate, and what comparison could test it?`;
}
