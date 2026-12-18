/** Select a short, exact excerpt for display; this does not infer a new entity. */
export function shortEvidencePhrase(text: string, contextValues: string[] = []): string {
  for (const value of contextValues) {
    const candidate = value.trim();
    if (!candidate || candidate.toLowerCase() === "unknown" || candidate.length > 60) continue;
    const words = candidate.match(/\S+/g) ?? [];
    if (words.length < 2 || words.length > 6) continue;
    const start = text.toLowerCase().indexOf(candidate.toLowerCase());
    if (start >= 0) return text.slice(start, start + candidate.length);
  }
  const words = [...text.matchAll(/\S+/g)].slice(0, 3);
  if (!words.length) return "";
  const filler = /^(a|an|the|in|of|to|and|is|are|with|by|that)$/i;
  while (words.length > 1 && filler.test(words[0]![0])) words.shift();
  while (words.length > 1 && filler.test(words.at(-1)![0])) words.pop();
  const start = words[0]!.index!;
  const last = words.at(-1)!;
  return text.slice(start, last.index! + last[0].length).replace(/[.,;:!?]+$/, "");
}
