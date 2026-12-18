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

  const proposalInput = structuredClone(input);
  const proposal = proposalInput.groups[0].research_directions[0];
  const knownId = proposal.finding_ids[0];
  for (const field of ["title", "rationale", "proposed_comparison", "limitation"]) {
    proposal[field] = `Inspect ${knownId} and finding_missing.`;
  }
  const formattedProposal = adapt(proposalInput);
  const directionId = formattedProposal.researchDirections[0].id;
  const proposalViews = [
    formattedProposal.researchDirections[0],
    formattedProposal.candidateGaps[0],
    formattedProposal.nodes.find((node) => node.id === directionId),
    formattedProposal.edges.find((edge) => edge.target === directionId),
  ];
  for (const view of proposalViews) {
    for (const field of [
      "title",
      "label",
      "rationale",
      "proposedComparison",
      "limitation",
      "evidenceBasis",
      "summary",
      "passage",
      "comparisonNote",
    ]) {
      if (typeof view[field] !== "string" || (view === proposalViews[3] && field === "label"))
        continue;
      assert.ok(!view[field].includes("finding_"), `${field} leaked an internal ID`);
      assert.ok(view[field].includes("[1]"));
      assert.ok(view[field].includes("[unresolved source]"));
    }
  }
  assert.ok(formattedProposal.limitations.some((text) => text.includes("unresolved internal")));

  const scopedInput = structuredClone(input);
  scopedInput.groups[0].comparison_classification = "insufficient";
  scopedInput.groups[0].evidence_assessment = {
    findings_by_relation: { supports: 1, challenges: 0, qualifies: 0, insufficient: 1 },
    sources_by_relation: { supports: 1, challenges: 0, qualifies: 0, insufficient: 1 },
    selected_sources: 2,
    direct_sources: 1,
    explanation:
      "One source directly supports the proposition; cross-paper agreement is not established.",
  };
  const scopedAnswer = adapt(scopedInput);
  assert.equal(scopedAnswer.comparisons[0].classification, "insufficient");
  assert.ok(
    scopedAnswer.comparisons[0].summary.includes(
      scopedInput.groups[0].evidence_assessment.explanation,
    ),
  );
  assert.ok(
    scopedAnswer.nodes
      .find((node) => node.role === "proposition")
      .summary.includes(scopedInput.groups[0].evidence_assessment.explanation),
  );

  const React = dependencies("react");
  const server = dependencies("react-dom/server");
  const relationshipTools = load(path.resolve("src/lib/relationship-graph.ts"));
  const relationFinding = {
    ...input.evidence[0],
    quote: "Kinase Q reduces Marker Z in cultured cells.",
    statement: "Kinase Q reduces Marker Z in cultured cells.",
  };
  const relationInput = {
    ...input,
    evidence: [relationFinding, ...input.evidence.slice(1)],
    relationship_graph: {
      schema_version: "relationship-graph-v1",
      nodes: [
        { id: "concept-q", label: "Kinase Q", kind: "protein" },
        { id: "concept-z", label: "Marker Z", kind: "outcome" },
      ],
      edges: [
        {
          id: "relationship-qz",
          source: "concept-q",
          target: "concept-z",
          predicate: "reported_effect_on",
          label: "reported effect on",
          causal_arrow: false,
          assessments: [
            {
              finding_id: relationFinding.finding_id,
              effect: "decreased",
              source_concept: "concept-q",
              target_concept: "concept-z",
              condition_phrase: "cultured cells",
              source_mention: "Kinase Q",
              target_mention: "Marker Z",
              evidence_phrase: relationFinding.quote,
            },
          ],
          finding_ids: [relationFinding.finding_id],
          source_count: 1,
          reported_effects: ["decreased"],
          assessment_note: "Synthetic fixture.",
        },
      ],
      evidence: [relationFinding],
      limitations: ["Synthetic fixture, not scientific evidence."],
    },
  };
  relationInput.groups = structuredClone(input.groups);
  relationInput.presentation_version = "linked-v1";
  relationInput.groups[0].conclusion = relationFinding.quote;
  relationInput.groups[0].answer_links = [
    {
      text: relationFinding.quote,
      finding_ids: [relationFinding.finding_id],
    },
  ];
  const relationAnswer = adapt(relationInput);
  const synthesizedInput = structuredClone(relationInput);
  synthesizedInput.groups[0].conclusion =
    "The selected evidence needs a narrower interpretation than the initial assessment suggested.";
  synthesizedInput.evidence[0].source_abstract =
    "Background information from the complete abstract. " + relationFinding.quote;
  synthesizedInput.narrative = {
    paragraphs: [
      {
        text: "Kinase Q is discussed in the supplied research.",
        paper_ids: [relationFinding.paper_id],
      },
      {
        text: "The source reports decreased Marker Z in cultured cells.",
        paper_ids: [relationFinding.paper_id],
      },
    ],
    limitations: ["Synthetic evidence; no clinical efficacy claim."],
  };
  synthesizedInput.limitations = synthesizedInput.narrative.limitations;
  synthesizedInput.validation_notes = [
    "An indirect outcome was conservatively labelled insufficient.",
  ];
  const synthesizedAnswer = adapt(synthesizedInput);
  assert.ok(synthesizedAnswer.answer.startsWith("Kinase Q is discussed"));
  assert.ok(synthesizedAnswer.answer.includes("decreased Marker Z"));
  assert.ok(!synthesizedAnswer.answer.includes("narrower interpretation"));
  assert.ok(!synthesizedAnswer.answer.includes("conservatively labelled"));
  assert.ok(synthesizedAnswer.citations[0].passage.includes("complete abstract"));
  assert.ok(synthesizedAnswer.validationNotes.includes(synthesizedInput.validation_notes[0]));
  assert.ok(
    synthesizedAnswer.highlights.every((mark) => ["Kinase Q", "Marker Z"].includes(mark.text)),
  );
  const withoutAssessment = structuredClone(synthesizedInput);
  withoutAssessment.groups = [];
  withoutAssessment.relationship_graph.nodes = [];
  withoutAssessment.relationship_graph.edges = [];
  assert.ok(adapt(withoutAssessment).answer.includes("decreased Marker Z"));
  const unknownNarrativeSource = structuredClone(synthesizedInput);
  unknownNarrativeSource.narrative.paragraphs[0].paper_ids = ["unknown-paper"];
  assert.throws(() => adapt(unknownNarrativeSource), /unknown source/);
  for (const kind of ["disease", "pathology"]) {
    const categoryGraph = structuredClone(relationInput.relationship_graph);
    categoryGraph.nodes[1].kind = kind;
    const parsedCategory = relationshipTools.parseRelationshipGraph(
      categoryGraph,
      relationInput.evidence,
    );
    assert.equal(parsedCategory.nodes[1].kind, kind);
  }
  assert.deepEqual(
    relationAnswer.highlights.map((mark) => mark.text),
    ["Kinase Q", "Marker Z"],
  );
  assert.deepEqual(
    relationAnswer.highlights.map((mark) => mark.entityId),
    ["concept-q", "concept-z"],
  );
  assert.ok(relationAnswer.highlights.every((mark) => mark.text !== relationFinding.quote));
  const boundaryMarks = relationshipTools.conceptHighlights(
    "Kinase QX and Kinase Q influence Marker Z.",
    relationAnswer.relationshipGraph,
  );
  assert.equal(boundaryMarks.filter((mark) => mark.entityId === "concept-q").length, 1);
  const invalidGraph = structuredClone(relationInput.relationship_graph);
  invalidGraph.edges[0].assessments[0].condition_phrase = "Invented context";
  assert.throws(() =>
    relationshipTools.parseRelationshipGraph(invalidGraph, relationInput.evidence),
  );
  const RelationPanel = load(
    path.resolve("src/components/qa/RelationshipGraphPanel.tsx"),
  ).RelationshipGraphPanel;
  const inspectedRelation = server.renderToStaticMarkup(
    React.createElement(RelationPanel, {
      graph: relationAnswer.relationshipGraph,
      selection: { kind: "edge", id: "relationship-qz" },
      onSelect: () => {},
    }),
  );
  for (const text of [
    "Kinase Q",
    "Marker Z",
    "cultured cells",
    relationFinding.title,
    "Exact relationship excerpt",
  ]) {
    assert.ok(inspectedRelation.includes(text), `Missing relationship inspection field: ${text}`);
  }
  assert.ok(!inspectedRelation.includes("marker-end"), "Relations must not imply causal arrows");
  const research = relationAnswer.researchWorkspace;
  assert.equal(research.state, "identified");
  const gap = research.items.find((item) => item.kind === "gap");
  const candidate = research.items.find((item) => item.kind === "investigation");
  assert.equal(candidate.parentId, gap.id);
  assert.ok(gap.conceptIds.includes("concept-q"));
  assert.ok(candidate.relationshipIds.includes("relationship-qz"));
  const unresolvedAnswer = structuredClone(relationAnswer);
  unresolvedAnswer.uncertainties[0].findingIds.push("missing-finding");
  unresolvedAnswer.researchDirections = [];
  const unresolvedResearch = load(
    path.resolve("src/lib/research-workspace.ts"),
  ).buildResearchWorkspace(unresolvedAnswer, relationInput.evidence, {
    state: "identified",
    explanation: "Candidate returned.",
  });
  assert.equal(unresolvedResearch.state, "withheld");
  assert.equal(unresolvedResearch.items.length, 0);
  assert.deepEqual(new Set(gap.findingIds), new Set(uncertainty.findingIds));
  const inspectedOpportunity = server.renderToStaticMarkup(
    React.createElement(RelationPanel, {
      graph: relationAnswer.relationshipGraph,
      research,
      selection: { kind: "node", id: candidate.id },
      onSelect: () => {},
    }),
  );
  for (const text of [
    "Research opportunity evidence",
    "Gap in selected evidence",
    "Candidate investigation",
    relationFinding.quote,
    "Unverified",
    "Inspect relationship 1",
  ])
    assert.ok(inspectedOpportunity.includes(text), `Missing research workspace field: ${text}`);
  assert.ok(inspectedOpportunity.includes('stroke-dasharray="7 6"'));
  const hypothesisInput = structuredClone(relationInput);
  hypothesisInput.groups[0].research_directions[0].hypothesis = "Context may modify the response.";
  hypothesisInput.groups[0].research_directions[0].prediction =
    "Matched measurements would retain a context-dependent difference.";
  assert.equal(adapt(hypothesisInput).researchWorkspace.items.at(-1).kind, "hypothesis");
  hypothesisInput.groups[0].research_directions[0].prediction = "";
  assert.equal(adapt(hypothesisInput).researchWorkspace.items.at(-1).kind, "investigation");
  for (const state of ["not_identified", "withheld", "failed", "unavailable"]) {
    const emptyInput = structuredClone(relationInput);
    emptyInput.groups = [];
    emptyInput.discovery = { state, explanation: `Discovery outcome: ${state}` };
    const emptyAnswer = adapt(emptyInput);
    assert.equal(emptyAnswer.researchWorkspace.state, state);
    assert.equal(emptyAnswer.researchWorkspace.items.length, 0);
    const markup = server.renderToStaticMarkup(
      React.createElement(RelationPanel, {
        graph: emptyAnswer.relationshipGraph,
        research: emptyAnswer.researchWorkspace,
        selection: null,
        onSelect: () => {},
      }),
    );
    assert.ok(!markup.includes(`Discovery outcome: ${state}`));
    assert.ok(!markup.includes("Research opportunities"));
  }
  const noGraph = server.renderToStaticMarkup(
    React.createElement(RelationPanel, {
      graph: {
        ...relationAnswer.relationshipGraph,
        edges: [],
        nodes: [],
        extraction_status: "failed",
      },
      research: {
        ...research,
        items: research.items.map((item) => ({ ...item, conceptIds: [], relationshipIds: [] })),
      },
      selection: { kind: "node", id: gap.id },
      onSelect: () => {},
    }),
  );
  assert.ok(noGraph.includes("No validated concept relationship was linked"));
  assert.ok(noGraph.includes(relationFinding.quote));
  const failedRelation = server.renderToStaticMarkup(
    React.createElement(RelationPanel, {
      graph: {
        ...relationAnswer.relationshipGraph,
        nodes: [],
        edges: [],
        extraction_status: "failed",
        extraction_message: "Extraction failed validation.",
      },
      selection: null,
      onSelect: () => {},
    }),
  );
  assert.ok(failedRelation.includes("could not be generated"));
  assert.ok(failedRelation.includes("Extraction failed validation."));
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

  const linkedInput = structuredClone(narrativeInput);
  linkedInput.presentation_version = "linked-v1";
  linkedInput.groups[0].conclusion =
    "The intervention improved the measured outcome in early context. In the later context it had no additional effect. A matched comparison could clarify the difference.";
  linkedInput.groups[0].answer_links = [
    { text: "improved the measured outcome", finding_ids: [first] },
    { text: "no additional effect", finding_ids: [second] },
  ];
  linkedInput.discovery = {
    state: "withheld",
    explanation: "The comparison needs two distinct source papers.",
  };
  const linked = adapt(linkedInput);
  assert.equal(linked.highlights.length, 2);
  assert.ok(!linked.answer.includes("finding_"));
  assert.ok(linked.answer.includes("[1]"));
  assert.ok(linked.answer.includes("[2]"));
  assert.equal(linked.discoveryNote, linkedInput.discovery.explanation);
  for (const mark of linked.highlights) {
    assert.equal(linked.answer.slice(mark.start, mark.start + mark.text.length), mark.text);
  }
  const links = load(path.resolve("src/lib/claim-linking.ts"));
  const map = links.claimColorMap(linked.nodes);
  assert.notEqual(map.get(`claim-${first}`), map.get(`claim-${second}`));
  const Answer = load(path.resolve("src/components/qa/AnswerText.tsx")).AnswerText;
  const markerFinding = {
    ...relationFinding,
    quote: "CD45 hi Ly6C + cells lack P2RY12 +; ZX91 is measured.",
  };
  const markerGraph = relationshipTools.parseRelationshipGraph(
    {
      schema_version: "relationship-graph-v1",
      edges: [],
      evidence: [markerFinding],
      limitations: [],
      extraction_status: "failed",
      nodes: ["CD45", "Ly6C", "P2RY12", "ZX91"].map((label) => ({
        id: `mention-${label}`,
        label,
        kind: "other",
        mentions: [{ finding_id: markerFinding.finding_id, text: label }],
      })),
    },
    [markerFinding],
  );
  const markerText = "CD45^{hi} Ly6C^+ cells lack P2RY12^{+}; ZX91 and P2RY120 differ. [1]";
  const markerHighlights = relationshipTools.conceptHighlights(markerText, markerGraph);
  assert.deepEqual(
    markerHighlights.map((mark) => mark.text),
    ["CD45^{hi}", "Ly6C^+", "P2RY12^{+}", "ZX91"],
  );
  for (const mark of markerHighlights) {
    assert.equal(markerText.slice(mark.start, mark.start + mark.text.length), mark.text);
    assert.deepEqual(mark.entityIds, [`claim-${markerFinding.finding_id}`]);
  }
  const markerAnswer = {
    ...relationAnswer,
    answer: markerText,
    relationshipGraph: markerGraph,
    highlights: markerHighlights,
  };
  const markerMarkup = server.renderToStaticMarkup(
    React.createElement(Answer, {
      answer: markerAnswer,
      onEntityClick: () => {},
      onCitationClick: () => {},
    }),
  );
  assert.equal((markerMarkup.match(/<sup\b/g) ?? []).length, 3);
  assert.ok(!markerMarkup.includes("^{hi}"));
  assert.ok(markerMarkup.includes("data-citation-id"));
  const unhighlighted = server.renderToStaticMarkup(
    React.createElement(Answer, {
      answer: { ...markerAnswer, highlights: [] },
      onEntityClick: () => {},
    }),
  );
  assert.equal((unhighlighted.match(/<sup\b/g) ?? []).length, 3);
  for (const qualifier of ["+", "-"]) {
    const qualified = structuredClone(markerGraph);
    qualified.nodes = [
      { ...qualified.nodes[0], label: `CD45^{${qualifier}}`, mentions: undefined },
    ];
    assert.equal(relationshipTools.conceptHighlights(`CD45^{${qualifier}}`, qualified).length, 1);
    assert.equal(
      relationshipTools.conceptHighlights(`CD45^{${qualifier === "+" ? "-" : "+"}}`, qualified)
        .length,
      0,
    );
  }
  const invalidMention = structuredClone(markerGraph);
  invalidMention.nodes[0].mentions[0].text = "invented-marker";
  assert.throws(() => relationshipTools.parseRelationshipGraph(invalidMention, [markerFinding]));
  const unanchored = structuredClone(markerGraph);
  delete unanchored.nodes[0].mentions;
  assert.throws(() => relationshipTools.parseRelationshipGraph(unanchored, [markerFinding]));
  const markerInspector = server.renderToStaticMarkup(
    React.createElement(RelationPanel, {
      graph: markerGraph,
      selection: { kind: "node", id: "mention-CD45" },
      onSelect: () => {},
    }),
  );
  assert.ok(markerInspector.includes("Exact source mention:"));
  assert.ok(markerInspector.includes(markerFinding.quote));
  assert.ok(markerInspector.includes("Relationship extraction could not be completed"));
  assert.ok(markerInspector.includes("Source mention · no relationship"));
  const generalConceptGraph = structuredClone(markerGraph);
  generalConceptGraph.evidence[0].quote = "Ibuprofen affects microglia and amyloid plaques.";
  generalConceptGraph.nodes = ["Ibuprofen", "microglia", "amyloid plaques"].map((text) => ({
    id: `mention-${text}`,
    label: text,
    kind: "other",
    mentions: [{ finding_id: markerFinding.finding_id, text }],
  }));
  relationshipTools.parseRelationshipGraph(generalConceptGraph, generalConceptGraph.evidence);
  const generalHighlights = relationshipTools.conceptHighlights(
    "Ibuprofen affects microglia and amyloid plaques.",
    generalConceptGraph,
  );
  assert.deepEqual(
    generalHighlights.map((highlight) => highlight.text),
    ["Ibuprofen", "microglia", "amyloid plaques"],
  );
  const { ResearchDirections } = load(path.resolve("src/components/qa/ResearchDirections.tsx"));
  const withoutCandidate = {
    ...relationAnswer,
    researchDirections: [],
    researchWorkspace: { ...relationAnswer.researchWorkspace, explanation: "Assessment failed." },
  };
  assert.equal(
    server.renderToStaticMarkup(
      React.createElement(ResearchDirections, {
        answer: withoutCandidate,
        onInspect: () => {},
      }),
    ),
    "",
  );
  const { ChatPanel } = load(path.resolve("src/components/qa/ChatPanel.tsx"));
  const polishedChat = server.renderToStaticMarkup(
    React.createElement(ChatPanel, {
      turns: [{ question: "A researcher question", answer: withoutCandidate }],
      pending: false,
      onAsk: () => {},
      onEntityClick: () => {},
    }),
  );
  assert.ok(!polishedChat.includes("Evidence notes"));
  assert.ok(!polishedChat.includes("extracted findings"));
  assert.ok(!polishedChat.includes("Uncertainty and next investigations"));
  assert.ok(polishedChat.includes("View source evidence"));
  const candidateFollowUp = load(
    path.resolve("src/lib/candidate-follow-up.ts"),
  ).buildCandidateFollowUp;
  const candidateAnswer = structuredClone(relationAnswer);
  const candidateItem = candidateAnswer.researchWorkspace.items.find(
    (item) => item.kind === "investigation",
  );
  candidateAnswer.analysisContexts = [
    {
      original_question: candidateAnswer.question,
      claim: "Synthetic claim.",
      finding_ids: candidateItem.findingIds,
      proposed_comparison: "",
    },
  ];
  const followUp = candidateFollowUp(candidateAnswer, candidateItem.id, "live");
  assert.equal(followUp.submission.parentId, candidateAnswer.id);
  assert.deepEqual(followUp.submission.analysisContext.finding_ids, candidateItem.findingIds);
  assert.equal(candidateFollowUp(candidateAnswer, candidateItem.id, "demo").submission, null);
  assert.equal(candidateFollowUp(candidateAnswer, "missing", "live").submission, null);
  const { parseQuestionSubmission } = load(path.resolve("src/lib/qa-input.ts"));
  assert.equal(
    parseQuestionSubmission({ question: "x".repeat(600), mode: "live" }).question.length,
    600,
  );
  assert.equal(
    parseQuestionSubmission({ question: "x".repeat(2000), mode: "live" }).question.length,
    2000,
  );
  assert.throws(() => parseQuestionSubmission({ question: "x".repeat(2001) }), /2,000 characters/);
  assert.throws(() => parseQuestionSubmission({ question: "   " }), /Enter a question/);
  candidateItem.hypothesis =
    "A proposed mechanism could explain these context-dependent observations.";
  candidateItem.prediction = "A matched comparison would distinguish the proposed explanations.";
  const structuredFollowUp = candidateFollowUp(
    candidateAnswer,
    candidateItem.id,
    "live",
  ).submission;
  assert.equal(structuredFollowUp.analysisContext.candidate_hypothesis, candidateItem.hypothesis);
  assert.equal(structuredFollowUp.analysisContext.candidate_prediction, candidateItem.prediction);
  assert.ok(!structuredFollowUp.question.includes("Conditional prediction:"));
  assert.ok(!structuredFollowUp.question.includes("Do not assume novelty"));
  assert.deepEqual(
    parseQuestionSubmission(structuredFollowUp).analysisContext.finding_ids,
    candidateItem.findingIds,
  );
  const notes = load(path.resolve("src/components/qa/EvidenceNotes.tsx"));
  const { specificEvidenceNotes } = load(path.resolve("src/lib/evidence-notes.ts"));
  assert.deepEqual(
    specificEvidenceNotes([
      "Exact anchors and valid IDs do not prove scientific entailment.",
      "The selected sources do not report human outcomes.",
    ]),
    ["The selected sources do not report human outcomes."],
  );
  const sourceNotes = server.renderToStaticMarkup(
    React.createElement(notes.EvidenceNotes, {
      notes: ["The selected sources do not report human outcomes."],
    }),
  );
  assert.ok(sourceNotes.includes("Evidence notes"));
  assert.ok(sourceNotes.includes("human outcomes"));
  assert.ok(!sourceNotes.includes("<details open"));
  const markedAnswer = server.renderToStaticMarkup(
    React.createElement(Answer, {
      answer: linked,
      onEntityClick: () => {},
      activeEntityId: `claim-${first}`,
    }),
  );
  assert.ok(markedAnswer.includes(`data-linked-nodes="claim-${first}"`));
  assert.ok(markedAnswer.includes(map.get(`claim-${first}`)));
  let clicked;
  const answerElement = Answer({
    answer: linked,
    onEntityClick: (id, ids) => {
      clicked = { id, ids };
    },
  });
  const claimButton = React.Children.toArray(answerElement.props.children).find(
    (item) => React.isValidElement(item) && item.props["data-linked-nodes"] === `claim-${first}`,
  );
  assert.ok(claimButton);
  claimButton.props.onClick();
  assert.deepEqual(clicked, { id: `claim-${first}`, ids: [`claim-${first}`] });
  let clickedCitation;
  const citationElement = Answer({
    answer: linked,
    onEntityClick: () => {},
    onCitationClick: (id) => {
      clickedCitation = id;
    },
  });
  function findCitation(element, id) {
    if (!React.isValidElement(element)) return undefined;
    if (element.props["data-citation-id"] === id) return element;
    for (const child of React.Children.toArray(element.props.children)) {
      const found = findCitation(child, id);
      if (found) return found;
    }
  }
  const citationButton = findCitation(citationElement, linked.citations[0].id);
  assert.ok(citationButton, "Reference numbers must be interactive");
  citationButton.props.onClick();
  assert.equal(clickedCitation, linked.citations[0].id);
  assert.equal(
    citationButton.props["aria-controls"],
    links.sourceEvidenceId(linked.id, clickedCitation),
  );
  const parentDisclosure = { open: false };
  let scrolled = false;
  let focused = false;
  const sourceDisclosure = {
    open: false,
    parentElement: { closest: () => parentDisclosure },
    scrollIntoView: () => {
      scrolled = true;
    },
    querySelector: () => ({
      focus: () => {
        focused = true;
      },
    }),
  };
  links.revealSourceEvidence(sourceDisclosure);
  assert.ok(parentDisclosure.open, "Citation must expand the source list");
  assert.ok(sourceDisclosure.open, "Citation must expand the particular source");
  assert.ok(scrolled && focused, "Citation must scroll and move focus to the source");
  const sourceMarkup = server.renderToStaticMarkup(
    React.createElement(Chat, {
      turns: [{ question: "Synthetic question", answer: linked }],
      pending: false,
      onAsk: () => {},
      onEntityClick: () => {},
    }),
  );
  assert.ok(sourceMarkup.includes(`id="${citationButton.props["aria-controls"]}"`));
  assert.ok(
    links.sourceEvidenceId("older-answer", clickedCitation) !==
      citationButton.props["aria-controls"],
  );
  const markedGraph = server.renderToStaticMarkup(
    React.createElement(Graph, {
      nodes: linked.nodes,
      edges: linked.edges,
      selection: { kind: "node", id: `claim-${first}` },
      highlightedNodeIds: [`claim-${first}`, `claim-${second}`],
      onSelect: () => {},
    }),
  );
  assert.ok(markedGraph.includes(`fill="${map.get(`claim-${first}`)}"`));
  assert.ok(markedGraph.includes(`fill="${map.get(`claim-${second}`)}"`));
  assert.ok((markedGraph.match(/aria-pressed="true"/g) ?? []).length >= 2);
  const overlaps = links.linkNarrative(
    "alpha beta gamma",
    [
      { text: "alpha beta", finding_ids: [first] },
      { text: "beta gamma", finding_ids: [second] },
    ],
    () => "[1]",
  );
  assert.equal(overlaps.spans.length, 1);
  const combined = links.linkNarrative(
    "no additional effect",
    [
      { text: "no additional effect", finding_ids: [first] },
      { text: "no additional effect", finding_ids: [second] },
    ],
    () => "[1] [2]",
  );
  assert.deepEqual(combined.spans[0].ids, [first, second]);
  assert.ok(
    links
      .claimHighlightStyle([`claim-${first}`, `claim-${second}`], map)
      .background.includes("linear-gradient"),
  );
  const noLinks = structuredClone(linkedInput);
  noLinks.groups[0].answer_links = [];
  assert.equal(adapt(noLinks).highlights.length, 0);
  const noDirection = structuredClone(linked);
  noDirection.candidateGaps = [];
  const explanation = server.renderToStaticMarkup(
    React.createElement(Discovery, { answer: noDirection, onSelectGap: () => {} }),
  );
  assert.ok(explanation.includes(linkedInput.discovery.explanation));

  const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const host = ts.createCompilerHost(parsed.options);
  const exists = host.fileExists.bind(host);
  const read = host.readFile.bind(host);
  host.fileExists = (file) => drafts.has(path.resolve(file)) || exists(file);
  host.readFile = (file) => drafts.get(path.resolve(file)) ?? read(file);
  const get = host.getSourceFile.bind(host);
  host.getSourceFile = (file, version, onError, fresh) =>
    drafts.has(path.resolve(file))
      ? ts.createSourceFile(file, drafts.get(path.resolve(file)), version, true)
      : get(file, version, onError, fresh);
  const diagnostics = ts.getPreEmitDiagnostics(
    ts.createProgram(
      [
        ...new Set([
          ...parsed.fileNames,
          ...[...drafts.keys()].filter((file) => /\.tsx?$/.test(file)),
        ]),
      ],
      parsed.options,
      host,
    ),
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
    "Structured links, matching claim/node colours, selection rendering, discovery explanations and frontend regression checks passed. No API calls.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
