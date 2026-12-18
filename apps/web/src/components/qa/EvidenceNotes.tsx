import { specificEvidenceNotes } from "../../lib/evidence-notes";

export function EvidenceNotes({ notes = [] }: { notes?: string[] | undefined }) {
  const specific = specificEvidenceNotes(notes);
  if (!specific.length) return null;
  return (
    <details className="evidence-notes">
      <summary>
        Evidence notes <span>({specific.length})</span>
      </summary>
      <ul>
        {specific.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </details>
  );
}
