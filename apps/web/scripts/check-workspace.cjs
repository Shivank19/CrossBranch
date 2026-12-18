/* Exercise Workspace callbacks with deterministic hooks; no browser or API calls. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const jsx = require("react/jsx-runtime");

const components = new Map();
function component(name) {
  if (!components.has(name)) components.set(name, () => null);
  return components.get(name);
}
function compile(file, imports) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled)(imports, module, module.exports);
  return module.exports;
}
const memory = compile("src/lib/qa-mode.ts", () => {
  throw Error("Unexpected memory import");
});
const candidateFollowUp = compile("src/lib/candidate-follow-up.ts", () => {
  throw Error("Unexpected candidate follow-up import");
});
const states = [];
let cursor = 0;
let mutation;
let submission;
const Workspace = compile("src/components/qa/Workspace.tsx", (name) => {
  if (name === "react")
    return {
      useEffect: () => {},
      useState: (initial) => {
        const index = cursor++;
        if (!(index in states)) states[index] = initial;
        return [
          states[index],
          (next) => {
            states[index] = typeof next === "function" ? next(states[index]) : next;
          },
        ];
      },
    };
  if (name === "react/jsx-runtime") return jsx;
  if (name === "@tanstack/react-query")
    return {
      useMutation: (options) => {
        mutation = options;
        return {
          isPending: false,
          reset: () => {},
          mutate: (data) => {
            submission = data;
            options.onMutate(data);
          },
        };
      },
    };
  if (name === "@/lib/qa-mode") return memory;
  if (name === "@/lib/candidate-follow-up") return candidateFollowUp;
  if (name === "@/lib/demo-mode") return { DEMO_MODE: false };
  if (name === "@/lib/demo-questions") return { INITIAL_QUESTIONS: [], LIVE_QUESTIONS: [] };
  if (name === "lucide-react" || name.startsWith("./")) {
    return new Proxy({}, { get: (_, key) => component(key) });
  }
  throw Error(`Unexpected Workspace import: ${name}`);
}).Workspace;
function render() {
  cursor = 0;
  return Workspace({
    ask: () => {
      throw Error("No API calls permitted");
    },
  });
}
function find(tree, predicate) {
  if (!tree || typeof tree !== "object") return undefined;
  if (predicate(tree)) return tree;
  for (const child of [tree.props?.children].flat(Infinity)) {
    const found = find(child, predicate);
    if (found) return found;
  }
}
const chat = (tree) => find(tree, (item) => item.type === component("ChatPanel"));
const graph = (tree) => find(tree, (item) => item.type === component("ComparisonGraphPanel"));
function answer(id) {
  return {
    id,
    citations: [{ paperId: `paper-${id}` }],
    analysisContexts: [0, 1].map((index) => ({
      original_question: id,
      claim: `Claim ${id}-${index}`,
      finding_ids: [`finding-${id}-${index}`],
      proposed_comparison: "",
    })),
    nodes: [{ id: `node-${id}`, role: "proposition" }],
    edges: [],
    followUps: [`Follow up ${id}`],
  };
}

let tree = render();
const first = answer("first");
const second = answer("second");
chat(tree).props.onAsk("First question", false);
mutation.onSuccess(first);
tree = render();
chat(tree).props.onAsk("Second question", true);
mutation.onSuccess(second);
tree = render();
find(tree, (item) => item.type === "select").props.onChange({ target: { value: "1" } });
tree = render();
chat(tree).props.onEntityClick("node-first", first);
tree = render();
assert.equal(graph(tree).props.nodes[0].id, "node-first", "Inspection must display the old graph");
assert.equal(
  find(tree, (item) => item.type === "select").props.value,
  1,
  "Inspection must preserve follow-up focus",
);
assert.ok(
  find(tree, (item) => item.type === "button" && item.props.children === "Follow up second"),
);
chat(tree).props.onAsk("Continue the current analysis", true);
assert.equal(submission.parentId, second.id);
assert.deepEqual(submission.previousPaperIds, ["paper-second"]);
assert.deepEqual(submission.analysisContext, second.analysisContexts[1]);
tree = render();
chat(tree).props.onAsk("A different topic", false);
assert.deepEqual(submission.previousPaperIds, []);
assert.equal(submission.analysisContext, undefined);
assert.equal(submission.parentId, undefined);
mutation.onSuccess(answer("third"));
tree = render();
assert.equal(graph(tree).props.nodes[0].id, "node-third");
assert.equal(find(tree, (item) => item.type === "select").props.value, 0);
find(
  tree,
  (item) => item.type === "button" && item.props.children === "New conversation",
).props.onClick();
tree = render();
assert.equal(graph(tree), undefined);
assert.equal(chat(tree).props.turns.length, 0);
chat(tree).props.onAsk("Fresh question");
assert.deepEqual(submission.previousPaperIds, []);
assert.equal(submission.analysisContext, undefined);
const relational = answer("relational");
relational.relationshipGraph = {
  evidence: [],
  nodes: [
    { id: "concept-one", label: "Concept one", kind: "other" },
    { id: "concept-two", label: "Concept two", kind: "outcome" },
  ],
  edges: [
    {
      id: "relationship-one",
      source: "concept-one",
      target: "concept-two",
      finding_ids: ["finding-relational-0"],
    },
  ],
};
mutation.onSuccess(relational);
tree = render();
chat(tree).props.onEntityClick("concept-one", relational, ["claim-finding-relational-0"]);
tree = render();
const relationshipPanel = (value) =>
  find(value, (item) => item.type === component("RelationshipGraphPanel"));
assert.deepEqual(relationshipPanel(tree).props.selection, { kind: "node", id: "concept-one" });
assert.deepEqual(relationshipPanel(tree).props.highlightedEdgeIds, ["relationship-one"]);
assert.deepEqual(chat(tree).props.activeEntityIds, ["claim-finding-relational-0"]);
assert.equal(
  find(tree, (item) => item.type === component("EvidencePanel")),
  undefined,
);
relationshipPanel(tree).props.onSelect({ kind: "edge", id: "relationship-one" });
tree = render();
assert.deepEqual(chat(tree).props.activeEntityIds, ["claim-finding-relational-0"]);
assert.deepEqual(relationshipPanel(tree).props.highlightedEdgeIds, []);
chat(tree).props.onAsk("Follow up after inspection", true);
assert.equal(submission.parentId, relational.id);

relational.researchWorkspace = {
  state: "identified",
  explanation: "Synthetic opportunity.",
  items: [
    {
      id: "gap-relational",
      kind: "gap",
      title: "Does context explain the difference?",
      evidence: [{ finding_id: "finding-relational-0", paper_id: "paper-relational" }],
      findingIds: ["finding-relational-0"],
      relationshipIds: ["relationship-one"],
    },
  ],
};
chat(tree).props.onEntityClick("gap-relational", relational);
tree = render();
assert.equal(relationshipPanel(tree).props.research, relational.researchWorkspace);
assert.deepEqual(relationshipPanel(tree).props.selection, { kind: "node", id: "gap-relational" });
assert.deepEqual(chat(tree).props.activeEntityIds, ["claim-finding-relational-0"]);
assert.deepEqual(relationshipPanel(tree).props.highlightedEdgeIds, ["relationship-one"]);

relational.relationshipGraph.nodes.push({
  id: "source-only",
  label: "ZX91",
  kind: "other",
  mentions: [{ finding_id: "finding-relational-0", text: "ZX91" }],
});
chat(tree).props.onEntityClick("source-only", relational);
tree = render();
assert.deepEqual(relationshipPanel(tree).props.selection, { kind: "node", id: "source-only" });
assert.deepEqual(chat(tree).props.activeEntityIds, ["claim-finding-relational-0"]);

relationshipPanel(tree).props.onInvestigate("gap-relational");
assert.equal(submission.parentId, relational.id);
assert.deepEqual(submission.analysisContext.finding_ids, ["finding-relational-0"]);
assert.equal(
  submission.analysisContext.uncertainty_question,
  "Does context explain the difference?",
);

console.log(
  "Passed: inspecting graph history preserves conversation focus; topic changes and reset clear memory.",
);
