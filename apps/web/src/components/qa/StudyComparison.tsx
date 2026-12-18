import { useState } from "react";
import {
  EFFECT_LABELS,
  type RelationshipGraph,
  type RelationshipSelection,
} from "../../lib/relationship-graph";
import {
  CONTEXT_COLUMNS,
  differingContexts,
  explainContextDifferences,
  knownContext,
  studyReports,
  type StudyReport,
} from "../../lib/study-comparison";

export function StudyComparison({
  graph,
  selection,
  activeReportKey,
  onReport,
  onHover,
}: {
  graph: RelationshipGraph;
  selection: RelationshipSelection | null;
  activeReportKey?: string | undefined;
  onReport: (report: StudyReport) => void;
  onHover: (edgeId: string | null) => void;
}) {
  const [differences, setDifferences] = useState(true);
  const reports = studyReports(graph, selection);
  const varying = differingContexts(reports);
  const contextDiffs = explainContextDifferences(reports);
  const labels = new Map(graph.nodes.map((node) => [node.id, node.label]));
  return (
    <section className="study-comparison" aria-label="Study context comparison">
      <div className="comparison-heading">
        <div>
          <h3>Compare the conditions</h3>
          <p>
            Each row is a relationship assessment. Select a source to inspect its passage and
            conditions.
          </p>
        </div>
        <label>
          <input
            type="checkbox"
            checked={differences}
            onChange={(event) => setDifferences(event.target.checked)}
          />{" "}
          Emphasise differences
        </label>
      </div>
      {reports.length > 1 && contextDiffs.length > 0 && (
        <div
          className="mb-3 rounded-lg border border-border bg-surface-2 p-3 text-xs"
          aria-label="Summary of differing experimental conditions"
        >
          <p className="font-semibold text-foreground">
            Where experimental conditions differ across these studies
          </p>
          <ul className="mt-1.5 space-y-1 text-muted-foreground">
            {contextDiffs.map((diff) => (
              <li key={diff.key}>
                <span className="font-medium text-foreground">{diff.label}: </span>
                {diff.values
                  .map((val) => `${val.label} (${val.effects.join(", ")})`)
                  .join(" vs. ")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {reports.length ? (
        <div className="context-table-scroll">
          <table className="context-table">
            <caption className="sr-only">
              Selected relationship assessments and their extracted study context
            </caption>
            <thead>
              <tr>
                <th scope="col">Source / relationship</th>
                <th scope="col">Reported effect</th>
                {CONTEXT_COLUMNS.map(([key, label]) => (
                  <th key={key} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {reports.map((report) => (
                <tr
                  key={report.key}
                  className={activeReportKey === report.key ? "is-selected" : ""}
                  onMouseEnter={() => onHover(report.edge.id)}
                  onMouseLeave={() => onHover(null)}
                  onFocus={() => onHover(report.edge.id)}
                  onBlur={() => onHover(null)}
                >
                  <th scope="row">
                    <button
                      type="button"
                      className="source-report-button"
                      onClick={() => onReport(report)}
                      aria-label={`Inspect ${report.sourceLabel}: ${report.finding.title}, ${EFFECT_LABELS[report.assessment.effect]}`}
                    >
                      <span className={`source-badge source-${report.sourceIndex % 4}`}>
                        {report.sourceLabel}
                      </span>
                      <span>
                        {report.finding.year ?? "Year unknown"}
                        <small>
                          {labels.get(report.edge.source)} / {labels.get(report.edge.target)}
                        </small>
                      </span>
                    </button>
                  </th>
                  <td>
                    <strong>{EFFECT_LABELS[report.assessment.effect]}</strong>
                    <small>{report.assessment.condition_phrase || "Condition not reported"}</small>
                  </td>
                  {CONTEXT_COLUMNS.map(([key]) => {
                    const value = knownContext(report.finding.context[key]);
                    return (
                      <td
                        key={key}
                        className={
                          value && differences && varying.has(key) ? "context-differs" : ""
                        }
                      >
                        {value ?? <span className="context-unknown">Not reported</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="comparison-empty">
          <h3>No relationship reports in this selection</h3>
          <p>
            Select a reported relationship or reset the selection to compare the extracted reports.
            Source-only concepts and candidates remain inspectable in the evidence dock.
          </p>
        </div>
      )}
      {!!reports.length && (
        <p className="comparison-footnote">
          {reports.length} assessments · Shaded: different reported values · Hatched: context not
          reported
        </p>
      )}
    </section>
  );
}
