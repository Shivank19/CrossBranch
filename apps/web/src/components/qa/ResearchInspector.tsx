import type { ResearchItem } from "../../lib/research-workspace";
import type { Citation } from "../../lib/qa-types";
import { formatInlineCitations } from "../../lib/claim-linking";
import { doiUrl } from "../../lib/relationship-graph";

const roles = {
  comparison: "Possible prior comparisons",
  limit: "Possible limitations or null results",
  related: "Other related passages",
};

const stances = {
  supports: "Supports the original claim",
  qualifies: "Limits the original claim",
  challenges: "Challenges the original claim",
  insufficient: "Insufficient to assess the original claim",
};

function CorpusScreen({ item }: { item: ResearchItem }) {
  const check = item.check;
  if (!check)
    return (
      <p>
        Corpus check unavailable for this saved opportunity. Novelty and feasibility remain open.
      </p>
    );
  const contexts = check.context_fields.map((field) => field.replace(/_/g, " ")).join(", ");
  return (
    <section className="space-y-3 border-y border-border py-3" aria-label="Corpus check">
      <h4 className="font-semibold">Corpus check</h4>
      {check.state === "failed" ? (
        <p role="status">
          The abstract search failed. Coverage is unknown. Retry the question when the index is
          available.
        </p>
      ) : (
        <>
          <p>
            {check.matched} of {check.searched} additional abstracts matched.
          </p>
          {Object.entries(roles).map(([role, label]) => {
            const hits = check.hits.filter((hit) => hit.role === role);
            if (!hits.length) return null;
            return (
              <details key={role}>
                <summary className="cursor-pointer font-medium">
                  {label} ({hits.length})
                </summary>
                {hits.map((hit) => (
                  <article key={hit.passage_id} className="my-3 space-y-2">
                    <p className="font-medium">
                      {hit.title} {hit.year && `(${hit.year})`}
                    </p>
                    <blockquote className="border-l-2 border-primary pl-3">{hit.quote}</blockquote>
                    {doiUrl(hit.doi) && (
                      <a
                        className="text-primary underline"
                        href={doiUrl(hit.doi)!}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open paper
                      </a>
                    )}
                  </article>
                ))}
              </details>
            );
          })}
        </>
      )}
      <p>
        <strong>Novelty unresolved.</strong> Has this comparison already been reported under the
        same conditions, including outside this corpus?
      </p>
      <p>
        <strong>Feasibility unassessed.</strong>{" "}
        {contexts
          ? `Can the proposed studies be matched on ${contexts}?`
          : "Are comparable populations and outcome measures available?"}
      </p>
    </section>
  );
}

export function ResearchInspector({
  item,
  citations,
  onClose,
  onRelationship,
  onInvestigate,
  investigateDisabledReason,
}: {
  item: ResearchItem;
  citations?: Citation[] | undefined;
  onClose: () => void;
  onRelationship: (id: string) => void;
  onInvestigate?: ((id: string) => void) | undefined;
  investigateDisabledReason?: string | undefined;
}) {
  return (
    <aside
      aria-label="Research opportunity evidence"
      className="evidence-inspector research-opportunity-inspector"
    >
      <header className="inspector-heading">
        <div>
          <p className="text-xs text-status-candidate">
            {item.kind === "gap"
              ? "Gap in selected evidence"
              : item.kind === "hypothesis"
                ? "Candidate hypothesis"
                : "Candidate investigation"}
          </p>
          <h3 className="mt-1 font-semibold">{item.title}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-border px-2 py-1 text-sm"
        >
          Close
        </button>
      </header>
      <div className="inspector-content space-y-4 text-sm">
        <section className="space-y-2">
          <button
            type="button"
            disabled={!onInvestigate || Boolean(investigateDisabledReason)}
            onClick={() => onInvestigate?.(item.id)}
            className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            {item.kind === "gap" ? "Investigate this gap" : "Investigate this candidate"}
          </button>

          {investigateDisabledReason && (
            <p className="text-xs text-muted-foreground">{investigateDisabledReason}</p>
          )}
        </section>

        <section>
          <h4 className="font-semibold">Why this follows from the evidence</h4>
          <p>{formatInlineCitations(item.rationale, citations)}</p>
        </section>
        {item.hypothesis && item.prediction && (
          <>
            <section>
              <h4 className="font-semibold">Testable hypothesis</h4>
              <p>{item.hypothesis}</p>
            </section>
            <section>
              <h4 className="font-semibold">Conditional prediction</h4>
              <p>{item.prediction}</p>
            </section>
          </>
        )}
        {item.comparison && (
          <section>
            <h4 className="font-semibold">Proposed investigation</h4>
            <p>{item.comparison}</p>
          </section>
        )}
        {item.limitation && (
          <p>
            <strong>Candidate limitation. </strong>
            {item.limitation}
          </p>
        )}
        <CorpusScreen item={item} />
        {item.relationshipIds.length ? (
          <section className="space-y-2">
            <h4 className="font-semibold">Motivating reported relationships</h4>
            {item.relationshipIds.map((id, index) => (
              <button
                key={id}
                type="button"
                onClick={() => onRelationship(id)}
                className="block text-primary underline"
              >
                Inspect relationship {index + 1}
              </button>
            ))}
          </section>
        ) : (
          <p>
            No validated concept relationship was linked to these findings. The source evidence
            remains inspectable below.
          </p>
        )}
        <h4 className="font-semibold">Evidence behind this question</h4>
        {item.check && <p>Original claim under review — {item.check.claim}</p>}
        {item.evidence.map((finding) => (
          <section
            key={finding.finding_id}
            className="space-y-2 rounded-lg border border-border p-3"
          >
            <h4 className="font-semibold">{finding.title}</h4>
            {item.check?.assessments
              .filter((a) => a.finding_id === finding.finding_id)
              .map((a) => (
                <p key={a.finding_id}>
                  <strong>{stances[a.relation]}. </strong>
                  {a.reason}
                </p>
              ))}
            <p className="text-xs text-muted-foreground">
              Extraction review — {finding.review_status}
            </p>
            <p className="text-xs text-muted-foreground">
              {[
                finding.authors?.trim(),
                finding.year ? `(${finding.year})` : null,
                finding.evidence_type === "primary_research"
                  ? "Primary study"
                  : finding.evidence_type === "review_synthesis"
                    ? "Review"
                    : finding.evidence_type === "proposed_hypothesis"
                      ? "Hypothesis"
                      : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p>{finding.statement}</p>
            <blockquote className="border-l-2 border-primary pl-3">{finding.quote}</blockquote>
            <dl className="space-y-1 text-xs">
              {Object.entries(finding.context).map(([key, value]) => (
                <div key={key}>
                  <dt className="font-medium">{key.replace(/_/g, " ")}</dt>
                  <dd>{value || "Unknown in selected evidence"}</dd>
                </div>
              ))}
            </dl>
            {doiUrl(finding.doi) && (
              <a
                href={doiUrl(finding.doi)!}
                target="_blank"
                rel="noreferrer"
                className="text-primary underline"
              >
                Open paper
              </a>
            )}
          </section>
        ))}
      </div>
    </aside>
  );
}
