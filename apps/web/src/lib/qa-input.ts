import { z } from "zod";

/** Shared by the browser and server routes; matches Python's question contract. */
export const MAX_QUESTION_LENGTH = 2000;
export const AskInput = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION_LENGTH),
  parentId: z.string().optional(),
  previousPaperIds: z.array(z.string()).max(10).default([]),
  mode: z.enum(["demo", "live"]).default("demo"),
  backendUrl: z.string().optional(),
  analysisContext: z
    .object({
      original_question: z.string().trim().min(1).max(2000),
      claim: z.string().trim().min(1).max(2000),
      finding_ids: z.array(z.string().min(1)).min(1).max(6),
      proposed_comparison: z.string().trim().max(3000),
      uncertainty_question: z.string().max(1500).optional(),
      candidate_hypothesis: z.string().max(1500).optional(),
      candidate_prediction: z.string().max(1500).optional(),
    })
    .optional(),
});

export function parseQuestionSubmission(input: unknown) {
  const parsed = AskInput.safeParse(input);
  if (parsed.success) return parsed.data;
  const questionIssue = parsed.error.issues.find((issue) => issue.path[0] === "question");
  if (questionIssue)
    throw new Error(
      questionIssue.code === "too_big"
        ? `Keep your question within ${MAX_QUESTION_LENGTH.toLocaleString("en-US")} characters.`
        : "Enter a question before sending.",
    );
  throw new Error(
    "This follow-up's research context is incomplete or too long. Try a focused question or start a new conversation.",
  );
}
