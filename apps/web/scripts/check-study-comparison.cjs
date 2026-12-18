/* Context comparisons must preserve assessment identity and missing values. No APIs. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const server = require("react-dom/server");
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
      const resolved = [base + ".ts", base + ".tsx"].find(fs.existsSync);
      return resolved ? load(resolved) : require(base);
    },
    module,
    module.exports,
  );
  return module.exports;
}
const tools = load(path.resolve("src/lib/study-comparison.ts"));
const { StudyComparison } = load(path.resolve("src/components/qa/StudyComparison.tsx"));
const context = {
  model: "Model A",
  disease_stage: "Early",
  intervention: "Perturbation X",
  outcome: "Outcome Y",
  population: "Not stated",
  method: "Unknown",
};
const finding = (id, doi, stage, model) => ({
  finding_id: id,
  paper_id: id,
  title: `Synthetic source ${id}`,
  authors: "Fixture",
  year: "2020",
  doi,
  statement: "Synthetic finding",
  quote: "Synthetic passage",
  context: { ...context, disease_stage: stage, model },
  evidence_type: "experimental",
  review_status: "pending",
});
const assessment = (id, effect) => ({
  finding_id: id,
  effect,
  source_concept: "x",
  target_concept: "y",
  condition_phrase: "Perturbation X",
  source_mention: "X",
  target_mention: "Y",
  evidence_phrase: "Synthetic passage",
});
const edge = {
  id: "xy",
  source: "x",
  target: "y",
  predicate: "reported_effect_on",
  label: "X and Y",
  causal_arrow: false,
  assessments: [
    assessment("a", "increased"),
    assessment("b", "decreased"),
    assessment("c", "unknown"),
  ],
  finding_ids: ["a", "b", "c"],
  source_count: 2,
  reported_effects: ["increased", "decreased", "unknown"],
  assessment_note: "Illustrative only",
};
const graph = {
  schema_version: "relationship-graph-v1",
  nodes: [
    { id: "x", label: "X", kind: "gene" },
    { id: "y", label: "Y", kind: "outcome" },
  ],
  edges: [edge],
  evidence: [
    finding("a", "10.000/one", "Early", "Model A"),
    finding("b", "10.000/two", "Late", "Model A"),
    finding("c", "https://doi.org/10.000/one", "Not reported", "Unknown"),
  ],
  limitations: ["Synthetic fixtures."],
};
const reports = tools.studyReports(graph, null);
assert.equal(reports.length, 3);
assert.deepEqual(
  reports.map((report) => report.key),
  ["xy:0", "xy:1", "xy:2"],
);
assert.deepEqual(
  reports.map((report) => report.sourceLabel),
  ["S1", "S2", "S1"],
);
assert.deepEqual([...tools.differingContexts(reports)], ["disease_stage"]);
assert.equal(tools.knownContext(" Not reported "), null);
assert.equal(tools.knownContext(" Model A "), "Model A");
assert.equal(tools.studyReports(graph, { kind: "edge", id: "missing" }).length, 0);
assert.equal(tools.studyReports(graph, { kind: "node", id: "x" }).length, 3);
assert.equal(tools.studyReports(graph, { kind: "node", id: "source-only" }).length, 0);
const html = server.renderToStaticMarkup(
  React.createElement(StudyComparison, {
    graph,
    selection: null,
    activeReportKey: "xy:1",
    onReport: () => {},
    onHover: () => {},
  }),
);
for (const text of [
  "Compare the conditions",
  "Increased",
  "Decreased",
  "Not reported",
  "context-differs",
  'class="is-selected"',
  "S1",
  "S2",
])
  assert.ok(html.includes(text), text);
const empty = server.renderToStaticMarkup(
  React.createElement(StudyComparison, {
    graph,
    selection: { kind: "node", id: "source-only" },
    onReport: () => {},
    onHover: () => {},
  }),
);
assert.ok(empty.includes("No relationship reports in this selection"));
console.log(
  "Study comparison preserves report/source identity, selection, unknown context and real context differences. No API calls.",
);
