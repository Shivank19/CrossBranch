import { adaptComparisonAnswer } from "./qa-adapter";
import { generateMockAnswer } from "./qa-mock-data";
import type { QuestionSubmission } from "./qa-mode";
import { parseQuestionSubmission } from "./qa-input";

export function liveEndpoint(value: string, pageProtocol: string): string {
  if (!value.trim())
    throw new Error(
      "Enter a hosted backend URL to use Live mode. Demo mode works without a backend.",
    );
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a complete backend URL, such as https://api.example.org.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Use an HTTP or HTTPS backend URL without credentials, query parameters, or a fragment.",
    );
  }
  if (pageProtocol === "https:" && url.protocol !== "https:") {
    throw new Error(
      "This hosted page needs an HTTPS backend. Your laptop's HTTP server is available only for local development.",
    );
  }
  if (!url.pathname.endsWith("/app/qa")) url.pathname = `${url.pathname.replace(/\/$/, "")}/app/qa`;
  return url.href;
}

export async function askBrowserQuestion({ data: input }: { data: QuestionSubmission }) {
  const data = parseQuestionSubmission(input);
  if (data.mode === "demo") return generateMockAnswer(data.question);
  const endpoint = liveEndpoint(data.backendUrl ?? "", window.location.protocol);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: data.question,
        previous_paper_ids: data.previousPaperIds,
        top_k: 8,
        analysis_mode: "compare",
        analysis_context: data.analysisContext ?? null,
      }),
      signal: AbortSignal.timeout(Number(import.meta.env["VITE_QA_TIMEOUT_MS"]) || 90000),
    });
  } catch {
    throw new Error(
      "Could not reach the live backend. Check its URL, availability, and CORS settings. No scripted answer was substituted.",
    );
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The backend did not return a JSON response. Check the API URL.");
  }
  if (!response.ok)
    throw new Error(
      typeof payload.detail === "string"
        ? payload.detail
        : `Live Q&A failed (HTTP ${response.status}).`,
    );
  return adaptComparisonAnswer(payload);
}
