import { createServerFn } from "@tanstack/react-start";
import { parseQuestionSubmission } from "./qa-input";
import { adaptComparisonAnswer } from "./qa-adapter";
import { generateMockAnswer } from "./qa-mock-data";

/**
 * Calls the local Python Q&A API and adapts its answer for the frontend.
 */
export const askQuestion = createServerFn({ method: "POST" })
  .validator(parseQuestionSubmission)
  .handler(async ({ data }) => {
    if (data.mode === "demo") return generateMockAnswer(data.question);
    const endpoint = process.env["CROSSBRANCH_QA_API_URL"] ?? "http://127.0.0.1:8000/app/qa";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: data.question,
        previous_paper_ids: data.previousPaperIds ?? [],
        top_k: 8,
        analysis_mode: "compare",
        analysis_context: data.analysisContext ?? null,
      }),
    });

    const payload = await response.json();

    if (!response.ok) {
      throw new Error(
        typeof payload.detail === "string" ? payload.detail : "Could not generate an answer.",
      );
    }
    return adaptComparisonAnswer(payload);
  });
