import type { QAAnswer } from "./qa-types";
import { formatInlineCitations } from "./claim-linking";
import { doiUrl, PREDICATE_LABELS, EFFECT_LABELS } from "./relationship-graph";

export interface ExportTurn {
  question: string;
  answer: QAAnswer | null;
}

export function buildInvestigationMarkdown(turns: ExportTurn[]): string {
  const answered = turns.filter(
    (turn): turn is { question: string; answer: QAAnswer } => Boolean(turn.answer),
  );
  const lines: string[] = [
    "# Crossbranch Investigation",
    "",
    `Exported: ${new Date().toISOString()}`,
    `Turns: ${answered.length}`,
    "",
  ];

  answered.forEach((turn, idx) => {
    const { question, answer } = turn;
    lines.push("---", "", `## ${idx + 1}. ${question}`, "");
    if (question.startsWith("What evidence helps resolve this question:")) {
      lines.push("*Type: Candidate investigation*", "");
    }

    lines.push("### Answer", "", answer.answer.trim(), "");

    if (answer.limitations?.length) {
      lines.push("### Limitations", "");
      for (const lim of answer.limitations) {
        lines.push(`- ${lim}`);
      }
      lines.push("");
    }

    const graph = answer.relationshipGraph;
    if (graph?.edges.length) {
      const nodeById = new Map(graph.nodes.map((n) => [n.id, n.label]));
      const evById = new Map(graph.evidence.map((e) => [e.finding_id, e]));
      lines.push("### Reported Relationships & Study Comparisons", "");
      for (const edge of graph.edges) {
        const src = nodeById.get(edge.source) ?? edge.source;
        const tgt = nodeById.get(edge.target) ?? edge.target;
        const pred = PREDICATE_LABELS[edge.predicate] ?? edge.predicate;
        const eff = edge.reported_effects
          .map((e) => EFFECT_LABELS[e] ?? e)
          .join(", ");
        lines.push(`- **${src}** — *${pred}* (${eff}) → **${tgt}** (${edge.source_count} paper${edge.source_count === 1 ? "" : "s"})`);
        for (const fid of edge.finding_ids) {
          const ev = evById.get(fid);
          if (!ev) continue;
          const ctxParts = Object.entries(ev.context)
            .filter(([, val]) => val && val.toLowerCase() !== "unknown")
            .map(([k, val]) => `${k.replace(/_/g, " ")}: ${val}`);
          const meta = [ev.authors, ev.year].filter(Boolean).join(" · ");
          lines.push(`  - *${ev.title}*${meta ? ` (${meta})` : ""}: ${ev.statement}`);
          if (ctxParts.length) {
            lines.push(`    - Conditions: ${ctxParts.join(" | ")}`);
          }
        }
      }
      lines.push("");
    }

    if (answer.researchWorkspace?.items.length) {
      lines.push("### Open Questions & Candidate Hypotheses", "");
      for (const item of answer.researchWorkspace.items) {
        const kindLabel =
          item.kind === "gap"
            ? "Open question"
            : item.kind === "hypothesis"
              ? "Candidate hypothesis"
              : "Candidate investigation";
        lines.push(`#### ${kindLabel}: ${item.title}`, "");
        if (item.hypothesis) {
          lines.push(`- **Testable hypothesis:** ${item.hypothesis}`);
        }
        if (item.prediction) {
          lines.push(`- **Conditional prediction:** ${item.prediction}`);
        }
        if (item.rationale) {
          lines.push(
            `- **Why this follows:** ${formatInlineCitations(item.rationale, answer.citations)}`,
          );
        }
        if (item.comparison) {
          lines.push(`- **Proposed investigation:** ${item.comparison}`);
        }
        if (item.check) {
          lines.push(
            `- **Corpus check:** ${item.check.matched ?? 0} of ${item.check.searched ?? 0} additional abstracts matched.`,
          );
        }
        lines.push("");
      }
    }

    if (answer.citations.length) {
      lines.push("### Citations", "");
      answer.citations.forEach((cit, cIdx) => {
        const meta = [cit.authors, cit.year].filter(Boolean).join(" · ");
        const url = cit.url || doiUrl(cit.source) || "";
        lines.push(
          `[${cIdx + 1}] **${cit.title}**${meta ? ` (${meta})` : ""}${url ? ` — ${url}` : ""}`,
        );
        if (cit.passage) {
          lines.push(`> ${cit.passage}`);
        }
        lines.push("");
      });
    }
  });

  return lines.join("\n");
}

export function downloadInvestigationMarkdown(turns: ExportTurn[]): void {
  const markdown = buildInvestigationMarkdown(turns);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `crossbranch-investigation-${stamp}.md`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
