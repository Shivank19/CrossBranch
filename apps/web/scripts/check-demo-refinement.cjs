/* Offline adapter/graph tests. The fixture is synthetic, never a scientific result. */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const crypto = require("node:crypto");
const dependencies = createRequire(path.join(process.cwd(), "package.json"));
const ts = dependencies("typescript");
const repo = path.resolve(process.cwd(), "../..");
const arg = process.argv.indexOf("--bundle");
const bundlePath = arg >= 0 ? path.resolve(process.argv[arg + 1]) : null;
let bundle = bundlePath ? JSON.parse(fs.readFileSync(bundlePath, "utf8")) : [];

async function main() {
  if (process.argv.includes("--format-bundle")) {
    if (!bundlePath) throw Error("Formatting requires --bundle.");
    const prettier = dependencies("prettier");
    const options = (await prettier.resolveConfig(path.join(process.cwd(), ".prettierrc"))) ?? {};
    for (const item of bundle) {
      if (!/\.(tsx?|cjs|json)$/.test(item.path)) continue;
      item.content = await prettier.format(item.content, {
        ...options,
        filepath: path.join(repo, item.path),
      });
      item.after_sha256 = crypto.createHash("sha256").update(item.content).digest("hex");
      const out = path.join(path.dirname(bundlePath), "files", item.path);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, item.content);
    }
    fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2));
  }

  const drafts = new Map(bundle.map((item) => [path.resolve(repo, item.path), item.content]));
  const source = (file) => drafts.get(path.resolve(file)) ?? fs.readFileSync(file, "utf8");
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} };
    cache.set(file, mod);
    const js = ts.transpileModule(source(file), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const localRequire = (id) => {
      if (id.startsWith(".") || id.startsWith("@/")) {
        const base = id.startsWith("@/")
          ? path.resolve("src", id.slice(2))
          : path.resolve(path.dirname(file), id);
        return load(
          fs.existsSync(base + ".ts") || drafts.has(base + ".ts") ? base + ".ts" : base + ".tsx",
        );
      }
      return dependencies(id);
    };
    new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
    return mod.exports;
  }

  const fixturePath = path.resolve("scripts/reasoning-fixture.json");
  const input = JSON.parse(source(fixturePath));
  const adapt = load(path.resolve("src/lib/qa-adapter.ts")).adaptComparisonAnswer;
  const answer = adapt(input);
  const uncertainty = answer.uncertainties[0];
  const direction = answer.researchDirections[0];
  assert.equal(direction.uncertaintyId, uncertainty.id);
  assert.equal(answer.nodes.find((n) => n.id === uncertainty.id).role, "uncertainty");
  const evidenceEdges = answer.edges.filter((e) => e.target === uncertainty.id);
  assert.equal(evidenceEdges.length, 2);
  assert.deepEqual(
    new Set(evidenceEdges.flatMap((e) => e.findingIds)),
    new Set(uncertainty.findingIds),
  );
  assert.ok(answer.edges.some((e) => e.source === uncertainty.id && e.target === direction.id));
  assert.ok(
    !answer.edges.some((e) => e.source.startsWith("proposition-") && e.target === direction.id),
  );
  assert.equal(
    answer.edges.find(
      (e) => e.findingIds?.includes(input.evidence[1].finding_id) && e.label === "qualifies",
    ).status,
    "context-dependent",
  );
  assert.equal(answer.claims[1].status, "context-dependent");
  assert.equal(answer.highlights.length, 2);
  for (const mark of answer.highlights) {
    assert.equal(answer.answer.slice(mark.start, mark.start + mark.text.length), mark.text);
    assert.ok(mark.text.split(/\s+/).length <= 12);
    assert.ok(!["review", "Across publication years"].includes(mark.text));
  }
  assert.ok(answer.highlights.some((mark) => mark.text.includes("no additional effect")));
  assert.ok(!/\bfinding_[a-z0-9]+\b/.test(answer.answer));
  assert.ok(!answer.answer.includes("Across publication years:"));
  assert.ok(answer.comparisons[0].summary.includes("Across publication years:"));
  assert.deepEqual(answer.analysisContexts, input.analysis_contexts);

  const React = dependencies("react");
  const server = dependencies("react-dom/server");
  const Graph = load(
    path.resolve("src/components/qa/ComparisonGraphPanel.tsx"),
  ).ComparisonGraphPanel;
  const graph = server.renderToStaticMarkup(
    React.createElement(Graph, {
      nodes: answer.nodes,
      edges: answer.edges,
      selection: null,
      onSelect: () => {},
    }),
  );
  assert.ok(graph.includes(uncertainty.id));
  assert.ok(graph.includes(direction.id));
  assert.ok(graph.includes("raises question"));
  assert.ok(graph.includes("motivates"));
  const Discovery = load(path.resolve("src/components/qa/DiscoveryPanel.tsx")).DiscoveryPanel;
  const panel = server.renderToStaticMarkup(
    React.createElement(Discovery, { answer, onSelectGap: () => {} }),
  );
  assert.ok(panel.includes("Unresolved comparisons"));
  assert.ok(panel.includes(uncertainty.question));
  const absent = structuredClone(input);
  absent.groups[0].uncertainties = [];
  absent.groups[0].research_directions = [];
  const noProposal = adapt(absent);
  assert.equal(noProposal.researchDirections.length, 0);
  assert.equal(noProposal.uncertainties.length, 0);
  assert.ok(!noProposal.nodes.some((n) => n.type === "gap"));

  // New presentation: chat is a narrative, assessments explain relationships.
  const narrativeInput = structuredClone(input);
  narrativeInput.presentation_version = "narrative-v1";
  const first = narrativeInput.evidence[0].finding_id;
  const second = narrativeInput.evidence[1].finding_id;
  narrativeInput.groups[0].conclusion = `The early context improved the measured outcome ${first}.\n\nThe later context had no additional effect ${second}. A matched comparison could clarify whether context explains the difference.`;
  const narrative = adapt(narrativeInput);
  assert.ok(narrative.answer.includes("[1]"));
  assert.ok(narrative.answer.includes("[2]"));
  assert.ok(!narrative.answer.includes("Fixture Author"));
  assert.ok(!narrative.answer.includes("finding_"));
  assert.ok(!narrative.answer.includes("(study):"));
  assert.ok(narrative.comparisons[0].summary.includes("qualifies:"));
  assert.ok(!narrative.comparisons[0].summary.includes("A matched comparison could clarify"));
  assert.equal(narrative.highlights.length, 2);
  for (const mark of narrative.highlights) {
    assert.equal(narrative.answer.slice(mark.start, mark.start + mark.text.length), mark.text);
    assert.ok(mark.entityIds.length > 0);
  }

  const memory = load(path.resolve("src/lib/qa-mode.ts")).questionMemory;
  const focus = narrative.analysisContexts[0];
  const continued = memory(narrative, focus, true, "live");
  assert.deepEqual(continued.analysisContext, focus);
  assert.equal(continued.parentId, narrative.id);
  assert.ok(continued.previousPaperIds.length > 0);
  assert.deepEqual(memory(narrative, focus, false, "live"), { previousPaperIds: [] });
  assert.deepEqual(memory(null, focus, true, "live"), { previousPaperIds: [] });
  assert.ok(!memory(narrative, focus, true, "demo").analysisContext);
  const Chat = load(path.resolve("src/components/qa/ChatPanel.tsx")).ChatPanel;
  const composer = server.renderToStaticMarkup(
    React.createElement(Chat, {
      turns: [],
      pending: false,
      canChooseTopic: true,
      onAsk: () => {},
      onEntityClick: () => {},
    }),
  );
  assert.ok(composer.includes("Continue current topic"));
  assert.ok(composer.includes("New topic"));
  const assessment = server.renderToStaticMarkup(
    React.createElement(Discovery, {
      answer: narrative,
      onSelectGap: () => {},
    }),
  );
  assert.ok(assessment.includes("Evidence assessment"));
  assert.ok(!assessment.includes("A matched comparison could clarify"));

  const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const host = ts.createCompilerHost(parsed.options);
  const get = host.getSourceFile.bind(host);
  host.getSourceFile = (file, version, onError, fresh) =>
    drafts.has(path.resolve(file))
      ? ts.createSourceFile(file, drafts.get(path.resolve(file)), version, true)
      : get(file, version, onError, fresh);
  const diagnostics = ts.getPreEmitDiagnostics(
    ts.createProgram(parsed.fileNames, parsed.options, host),
  );
  if (diagnostics.length) {
    throw Error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => process.cwd(),
        getNewLine: () => "\n",
      }),
    );
  }
  const { ESLint } = dependencies("eslint");
  const eslint = new ESLint({ cwd: process.cwd() });
  const lintTargets = bundle.length
    ? bundle.filter((item) => /\.(tsx?|cjs)$/.test(item.path) && item.path.startsWith("apps/web/"))
    : [
        "src/lib/qa-adapter.ts",
        "src/lib/qa-types.ts",
        "src/components/qa/ComparisonGraphPanel.tsx",
      ].map((p) => ({ path: "apps/web/" + p, content: source(path.resolve(p)) }));
  let errors = 0;
  for (const item of lintTargets) {
    const reports = await eslint.lintText(item.content, { filePath: path.join(repo, item.path) });
    for (const report of reports) {
      errors += report.errorCount;
      if (report.messages.length) console.log(report.filePath, report.messages);
    }
  }
  assert.equal(errors, 0, "ESLint reported errors.");
  console.log(
    "Narrative citations/highlights, distinct evidence panel, topic-memory reset, graph, TypeScript and lint checks passed. No API calls.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
