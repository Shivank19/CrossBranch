/* Replay the real source fixture through the production answer adapter. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (name) => {
      if (!name.startsWith(".")) return require(name);
      const base = path.resolve(path.dirname(file), name);
      return load([base + ".ts", base + ".tsx"].find(fs.existsSync));
    },
    module,
    module.exports,
  );
  return module.exports;
}
const { adaptComparisonAnswer } = load(path.resolve("src/lib/qa-adapter.ts"));
const input = JSON.parse(
  fs.readFileSync(path.resolve("../../pipelines/claims/fixtures/trem2_replay.json"), "utf8"),
);
const answer = adaptComparisonAnswer(input);
const apo = answer.highlights.filter((h) => h.text === "APOE" || h.text === "apolipoprotein E");
assert.ok(apo.some((h) => h.text === "APOE"));
assert.ok(apo.some((h) => h.text === "apolipoprotein E"));
assert.equal(new Set(apo.map((h) => h.entityId)).size, 1);
for (const h of apo) assert.equal(answer.answer.slice(h.start, h.start + h.text.length), h.text);
assert.equal(
  answer.relationshipGraph.edges.length,
  1,
  "Only the reference relationship may create an edge",
);
const report = answer.relationshipGraph.evidence.find(
  (e) => e.finding_id === answer.relationshipGraph.edges[0].finding_ids[0],
);
assert.equal(report.record_kind, "source_passage");
assert.equal(report.linked_finding_ids.length, 0);
assert.ok(!input.evidence.some((f) => f.quote.includes(report.quote)));
assert.ok(
  answer.highlights.some((h) => h.text === "triggering receptor expressed on myeloid cells 2"),
);
assert.equal(answer.researchDirections?.length ?? 0, 0);
const conflictingLegacy = structuredClone(input);
conflictingLegacy.narrative.paragraphs[0].text = "WRONG LEGACY COPY";
assert.equal(adaptComparisonAnswer(conflictingLegacy).answer, answer.answer);
const bad = structuredClone(input);
bad.investigation.question = "different investigation";
assert.throws(() => adaptComparisonAnswer(bad), /mismatched investigation/);
const altered = structuredClone(input);
altered.investigation.graph_evidence[report.finding_id].quote = "invented passage";
assert.throws(() => adaptComparisonAnswer(altered), /does not resolve/);
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { RelationshipGraphPanel } = load(
  path.resolve("src/components/qa/RelationshipGraphPanel.tsx"),
);
const markup = renderToStaticMarkup(
  React.createElement(RelationshipGraphPanel, {
    graph: answer.relationshipGraph,
    selection: { kind: "edge", id: answer.relationshipGraph.edges[0].id },
    onSelect: () => {},
  }),
);
assert.ok(markup.includes("Exact relationship excerpt"));
assert.ok(markup.includes("No selected extracted finding is linked to this passage"));
assert.ok(markup.includes("up-regulated on myeloid cells"));
const { ResearchInspector } = load(path.resolve("src/components/qa/ResearchInspector.tsx"));
const { buildResearchWorkspace } = load(path.resolve("src/lib/research-workspace.ts"));
const fid = input.evidence[0].finding_id;
const check = {
  state: "matches",
  searched: 12,
  matched: 1,
  indexed: 15,
  query: "Synthetic comparison",
  context_fields: ["model"],
  claim: "Original claim",
  assessments: [{ finding_id: fid, relation: "insufficient", reason: "Outcome missing." }],
  hits: [
    {
      passage_id: "p",
      title: "Other paper",
      role: "limit",
      matched_terms: ["zx91", "clearance"],
      quote: "ZX91 did not improve clearance.",
    },
  ],
};
const workspace = buildResearchWorkspace(
  {
    uncertainties: [{ id: "g", question: "Gap", explanation: "Unresolved", findingIds: [fid] }],
    researchDirections: [
      {
        id: "d",
        uncertaintyId: "g",
        title: "Proposed comparison",
        claimIds: [fid],
        limitation: "Limited context",
      },
    ],
  },
  input.evidence,
  { state: "identified", checks: { g: check } },
);
assert.equal(workspace.items.length, 2);
for (const item of workspace.items) {
  const render = (state) =>
    renderToStaticMarkup(
      React.createElement(ResearchInspector, {
        item: { ...item, check: { ...item.check, state } },
      }),
    );
  assert.ok(render("matches").includes("ZX91 did not improve clearance."));
  assert.ok(render("matches").includes("Insufficient to assess the original claim"));
  assert.ok(render("matches").includes("Novelty unresolved"));
  assert.ok(render("failed").includes("Coverage is unknown"));
}
console.log(
  "Passed real-source replay: shared outputs, citation adaptation, alias identity and exact highlight offsets. No inference.",
);
