const GENERAL_NOTES = new Set([
  "Exact anchors and valid IDs do not prove scientific entailment.",
  "Canonicalization matches normalized names, not a biomedical ontology.",
  "Source counts are heuristic and do not establish independent studies.",
  "Proposed investigations are separate from reported relationships.",
]);

/** General guidance lives in the guide; response-specific omissions remain here. */
export function specificEvidenceNotes(notes: string[] = []) {
  return [...new Set(notes)].filter(
    (note) =>
      note.trim() &&
      !GENERAL_NOTES.has(note.trim()) &&
      !note.startsWith("Comparison covers selected available findings, not the entire literature."),
  );
}
