const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function loadTypeScript(relativePath, dependencies = {}) {
  const source = fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled)(
    (name) => {
      assert.ok(name in dependencies, `Unexpected runtime dependency: ${name}`);
      return dependencies[name];
    },
    module,
    module.exports,
  );
  return module.exports;
}

const questions = loadTypeScript("src/lib/demo-questions.ts");
const history = loadTypeScript("src/lib/claim-history-mock.ts", {
  "./demo-questions": questions,
});
const { generateMockAnswer, MOCK_CITATIONS } = loadTypeScript("src/lib/qa-mock-data.ts", {
  "./demo-questions": questions,
  "./claim-history-mock": history,
});
const questionTexts = Object.values(questions.DEMO_QUESTIONS);
assert.equal(questions.INITIAL_QUESTIONS.length, 5);
assert.ok(questions.INITIAL_QUESTIONS.every((question) => questionTexts.includes(question)));
const answers = questionTexts.map(generateMockAnswer);
assert.equal(new Set(answers.map((answer) => answer.answer)).size, questionTexts.length);

for (const answer of answers) {
  const citationIds = new Set(answer.citations.map((citation) => citation.id));
  const nodeIds = new Set(answer.nodes.map((node) => node.id));
  const claimIds = new Set(answer.claims.map((claim) => claim.id));
  assert.equal(answer.retrieval.abstractsRetrieved, answer.citations.length);
  assert.equal(answer.retrieval.claimsExtracted, answer.claims.length);
  for (const item of [
    ...answer.nodes,
    ...answer.edges,
    ...answer.claims,
    ...answer.candidateGaps,
  ]) {
    assert.ok(item.citationIds.length > 0);
    assert.ok(
      item.citationIds.every((id) => citationIds.has(id)),
      "Dangling citation",
    );
    assert.equal(item.confidence, undefined, "Uncalibrated confidence must stay absent");
  }
  for (const edge of answer.edges) {
    assert.ok(nodeIds.has(edge.source) && nodeIds.has(edge.target), "Dangling graph endpoint");
  }
  for (const comparison of answer.comparisons) {
    assert.ok(
      comparison.claimIds.every((id) => claimIds.has(id)),
      "Dangling claim reference",
    );
  }
  for (const gap of answer.candidateGaps) {
    assert.ok(answer.nodes.some((node) => node.id === gap.id && node.type === "gap"));
    assert.ok(
      answer.edges.some((edge) => edge.source === gap.id && edge.status === "candidate-gap"),
    );
  }
  for (const direction of answer.researchDirections ?? []) {
    assert.ok(
      direction.claimIds.every((id) => claimIds.has(id)),
      "Dangling proposal claim",
    );
    assert.ok(
      direction.citationIds.every((id) => citationIds.has(id)),
      "Dangling proposal citation",
    );
    assert.ok(direction.limitation.length > 0);
  }
  for (const event of answer.claimHistory?.events ?? []) {
    assert.ok(nodeIds.has(event.nodeId) && citationIds.has(event.citationId));
  }
  for (const citationNumber of answer.answer.matchAll(/\[(\d+)\]/g)) {
    const number = Number(citationNumber[1]);
    assert.ok(number >= 1 && number <= answer.citations.length, "Invalid numbered citation");
  }
  for (const followUp of answer.followUps) {
    assert.ok(questionTexts.includes(followUp));
    assert.notEqual(generateMockAnswer(followUp).answer, answer.answer);
  }
}

for (const chain of [
  ["history", "disagreement", "contexts", "historyLimits"],
  ["overview", "comparison", "gap", "measurements", "basis"],
]) {
  for (let index = 0; index < chain.length - 1; index += 1) {
    const current = generateMockAnswer(questions.DEMO_QUESTIONS[chain[index]]);
    assert.ok(current.followUps.includes(questions.DEMO_QUESTIONS[chain[index + 1]]));
  }
}
const unknown = generateMockAnswer("What is the best treatment for an unrelated condition?");
assert.equal(unknown.citations.length, 0);
assert.equal(unknown.nodes.length, 0);
assert.equal(unknown.candidateGaps.length, 0);
assert.match(unknown.answer, /don't have an evidence-backed answer/);

if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(MOCK_CITATIONS));
console.log(
  `Passed: ${answers.length} distinct demo responses, both question chains, valid evidence links, and unanswered fallback.`,
);
