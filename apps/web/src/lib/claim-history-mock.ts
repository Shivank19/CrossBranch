import type { Citation, QAAnswer, StudyContext } from "./qa-types";
import { DEMO_QUESTIONS } from "./demo-questions";

// A curated external-literature walkthrough, not a result from the local index.
// Evidence excerpts are short verbatim source passages; findings are paraphrases.
const UNKNOWN = "Not specified in this selected excerpt";
const baseContext: StudyContext = {
  population: "Experimental mice",
  model: UNKNOWN,
  diseaseStage: UNKNOWN,
  intervention: "Reduced TREM2 function",
  method: UNKNOWN,
  outcome: "Amyloid-related pathology",
};

const studies = [
  {
    id: "jay-2015",
    year: 2015,
    author: "Jay et al.",
    label: "TREM2 loss reduced amyloid pathology",
    stance: "supports" as const,
    title:
      "TREM2 deficiency eliminates TREM2+ inflammatory macrophages and ameliorates pathology in Alzheimer's disease mouse models",
    url: "https://doi.org/10.1084/jem.20142322",
    // Title excerpt, not represented as an abstract quote.
    passage:
      "TREM2 deficiency eliminates TREM2+ inflammatory macrophages and ameliorates pathology in Alzheimer's disease mouse models",
    source: "J Exp Med · article title excerpt",
    finding:
      "Reduced TREM2 function was associated with lower amyloid pathology in the reported experimental setting.",
    contribution:
      "Supports benefit in a particular mouse setting; it does not establish a benefit at every stage or in humans.",
    context: {
      ...baseContext,
      model: "APPPS1 setting; interpretation supported by the 2017 follow-up",
      diseaseStage: "Early pathology, as contextualized by Jay et al. (2017)",
    },
  },
  {
    id: "wang-2015",
    year: 2015,
    author: "Wang et al.",
    label: "TREM2 loss increased amyloid accumulation",
    stance: "challenges" as const,
    title: "TREM2 lipid sensing sustains the microglial response in an Alzheimer's disease model",
    url: "https://doi.org/10.1016/j.cell.2015.01.049",
    passage:
      "We found that TREM2 deficiency and haploinsufficiency augment β-amyloid (Aβ) accumulation",
    source: "Cell · abstract excerpt",
    finding:
      "TREM2 deficiency or haploinsufficiency increased amyloid accumulation in 5XFAD mice, alongside a disrupted microglial response.",
    contribution:
      "Challenges a general claim of benefit. Different models and experimental settings must be compared before calling this a matched contradiction.",
    context: {
      ...baseContext,
      model: "5XFAD mice",
      outcome: "Amyloid accumulation and plaque-associated microglial response",
    },
  },
  {
    id: "yuan-2016",
    year: 2016,
    author: "Yuan et al.",
    label: "TREM2 loss impaired the microglial barrier",
    stance: "qualifies" as const,
    title:
      "TREM2 Haplodeficiency in Mice and Humans Impairs the Microglia Barrier Function Leading to Decreased Amyloid Compaction and Severe Axonal Dystrophy",
    url: "https://doi.org/10.1016/j.neuron.2016.05.003",
    passage:
      "TREM2 deficiency may disrupt the formation of a neuroprotective microglia barrier that regulates amyloid compaction and insulation.",
    source: "Neuron · abstract excerpt",
    finding:
      "Reduced TREM2 function was linked to impaired microglial coverage, altered plaque compaction, and greater neuritic injury.",
    contribution:
      "Qualifies what 'pathology' means: plaque burden, plaque structure, and neuronal injury are not interchangeable outcomes.",
    context: {
      ...baseContext,
      population: "AD-like mice and human postmortem tissue",
      model: "Mouse models and human TREM2 R47H tissue",
      intervention: "Trem2/DAP12 haplodeficiency; human TREM2 variant",
      method: "High-resolution and STORM microscopy",
      outcome: "Plaque compaction, microglial coverage, and axonal dystrophy",
    },
  },
  {
    id: "jay-2017",
    year: 2017,
    author: "Jay et al.",
    label: "TREM2 loss helped early but worsened late pathology",
    stance: "qualifies" as const,
    title:
      "Disease Progression-Dependent Effects of TREM2 Deficiency in a Mouse Model of Alzheimer's Disease",
    url: "https://doi.org/10.1523/JNEUROSCI.2110-16.2016",
    passage:
      "TREM2 deficiency ameliorates amyloid pathology early, but exacerbates it late in disease progression",
    source: "J Neurosci · abstract excerpt",
    finding:
      "In APPPS1-21 mice, TREM2 deficiency reduced pathology early but worsened it later in disease progression.",
    contribution:
      "Provides a stage-dependent explanation for some earlier disagreement. This is an explicit study finding, not a conclusion inferred simply from its later date.",
    context: {
      ...baseContext,
      model: "APPPS1-21 mice",
      diseaseStage: "Early versus late disease progression",
      outcome: "Amyloid pathology across disease progression",
    },
  },
];

const CLAIM_ID = "trem2-benefit";
const TARGET = "TREM2 deficiency reduces amyloid pathology.";
const SUMMARY =
  "The unqualified claim is too broad. These selected studies indicate that the effect depends on disease stage, model, and the outcome measured; they do not establish a clinical benefit from TREM2 inhibition.";

const cases = {
  history: {
    answer:
      "The evidence does not support a universal benefit from TREM2 deficiency. Jay et al. (2015) reported reduced pathology in their setting [1], while Wang et al. (2015) found increased amyloid accumulation in 5XFAD mice [2]. Yuan et al. (2016) added evidence about plaque compaction and neuritic injury, which are different outcomes from plaque amount [3]. Jay et al. (2017) then demonstrated reduced pathology early but increased pathology later in APPPS1-21 mice [4]. The claim therefore becomes more conditional as evidence accumulates; this selected history does not establish a field-wide consensus or treatment benefit.",
    focus: studies.map((s) => s.id),
    followUps: ["disagreement", "evolution", "historyLimits"],
  },
  disagreement: {
    answer:
      "The 2015 studies give different directions of effect: reduced pathology in Jay et al. [1] versus increased amyloid accumulation in Wang et al. [2]. This is an apparent disagreement around the same broad claim, but not a verified contradiction under matched conditions. Their models and experimental settings differ. The later stage comparison in Jay et al. (2017) shows that TREM2 deficiency can help early and harm later within APPPS1-21 mice [4]. That explains part of the tension, without proving that stage alone accounts for every difference between the earlier papers.",
    focus: ["jay-2015", "wang-2015", "jay-2017"],
    followUps: ["contexts", "evolution", "historyLimits"],
  },
  evolution: {
    answer:
      "In this selected history, the interpretation develops from a simple benefit claim toward a context-dependent one. The two 2015 studies report opposing directions of amyloid-related effects [1, 2]. In 2016, plaque compaction and neuritic damage add another dimension: less compact amyloid need not mean less injury [3]. In 2017, a stage comparison directly reports early benefit and later worsening after TREM2 loss [4]. The later paper refines the claim rather than automatically replacing all earlier findings. Publication order is not proof that researchers changed their personal views.",
    focus: studies.map((s) => s.id),
    followUps: ["contexts", "historyLimits", "history"],
  },
  contexts: {
    answer:
      "Disease stage, model, perturbation, and outcome must remain attached to each finding. Wang et al. studied TREM2 deficiency or haploinsufficiency in 5XFAD mice [2]. Yuan et al. examined microglial coverage, plaque compaction, and neuritic injury in mouse and human tissue settings [3]. Jay et al. directly compared disease progression in APPPS1-21 mice [4]. These findings should be grouped under one broad claim but should not be treated as repeated measurements of an identical experiment. Details absent from the selected excerpts remain unknown.",
    focus: ["wang-2015", "yuan-2016", "jay-2017"],
    followUps: ["disagreement", "historyLimits", "evolution"],
  },
  historyLimits: {
    answer:
      "The selected papers support a conditional interpretation, not a final verdict on all TREM2 biology. We still need comparable evidence separating model, disease stage, degree of TREM2 loss, and outcome [1–4]. The 2017 experiment establishes stage dependence in its model; it does not prove the same pattern in every model or establish an effective human intervention [4]. A researcher should inspect the complete methods, later publications, and any direct replications before generalizing. The two Jay papers also share an author group, so they should not be counted as independent replications.",
    focus: studies.map((s) => s.id),
    followUps: ["contexts", "disagreement", "history"],
  },
} as const;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function generateClaimHistoryAnswer(question: string): QAAnswer | null {
  const key = (Object.keys(cases) as (keyof typeof cases)[]).find(
    (id) => normalize(DEMO_QUESTIONS[id]) === normalize(question),
  );
  if (!key) return null;
  const example = cases[key];
  const citations: Citation[] = studies.map((study) => ({
    id: study.id,
    authors: study.author,
    paperId: `external-demo-${study.id}`,
    title: study.title,
    source: study.source,
    year: study.year,
    url: study.url,
    passage: study.passage,
    context: study.context,
  }));
  const events = studies.map((study) => ({
    year: study.year,
    citationId: study.id,
    nodeId: `finding-${study.id}`,
    author: study.author,
    stance: study.stance,
    finding: study.finding,
    contribution: study.contribution,
    context: study.context,
  }));
  const nodes: QAAnswer["nodes"] = [
    {
      id: CLAIM_ID,
      label: "TREM2 loss reduces pathology?",
      type: "evidence",
      x: 0.15,
      y: 0.5,
      summary: SUMMARY,
      citationIds: studies.map((s) => s.id),
    },
    ...studies.map((study, i) => ({
      id: `finding-${study.id}`,
      label: study.label,
      sourceLabel: `[${study.author}, ${study.year}]`,
      source: { title: study.title, authors: study.author, year: study.year, url: study.url },
      type: "evidence" as const,
      x: 0.78,
      y: 0.1 + i * 0.26,
      summary: study.finding,
      citationIds: [study.id],
      context: study.context,
    })),
  ];
  return {
    id: crypto.randomUUID(),
    question,
    answer: example.answer,
    citations,
    nodes,
    claims: studies.map((study) => ({
      id: `finding-${study.id}`,
      statement: study.finding,
      status: "supported",
      context: study.context,
      citationIds: [study.id],
    })),
    edges: studies.map((study) => ({
      id: `stance-${study.id}`,
      source: `finding-${study.id}`,
      target: CLAIM_ID,
      label: study.stance,
      status: study.stance === "supports" ? "supported" : "context-dependent",
      passage: study.passage,
      comparisonNote: study.contribution,
      context: study.context,
      citationIds: [study.id],
    })),
    highlights: studies
      .filter((study) => example.focus.some((id) => id === study.id))
      .flatMap((study) => {
        const text = `${study.author} (${study.year})`;
        return example.answer.includes(text)
          ? [
              {
                text,
                type: "evidence" as const,
                entityId: `finding-${study.id}`,
                entityIds: [`finding-${study.id}`, CLAIM_ID],
              },
            ]
          : [];
      }),
    retrieval: {
      corpusSize: null,
      abstractsRetrieved: studies.length,
      claimsExtracted: studies.length,
      contextsCompared: 0,
      retrievalMode: "Curated external evidence history",
    },
    comparisons: [],
    candidateGaps: [],
    researchDirections: [
      {
        id: "trem2-stage-model-comparison",
        title: "Test whether the stage-dependent effect persists across models",
        rationale:
          "Opposing amyloid effects and different injury endpoints make a general benefit claim unreliable [1–4]. The 2017 result establishes stage dependence in its model, not every model.",
        proposedComparison:
          "Compare matched degrees of TREM2 reduction at early and late pathology across the reported mouse models, measuring amyloid burden, plaque compaction, microglial coverage, and neuritic injury together.",
        claimIds: studies.map((study) => `finding-${study.id}`),
        citationIds: studies.map((study) => study.id),
        limitation:
          "Candidate inference, not an observed finding or a confirmed novel gap. A broader literature search is needed to check whether this comparison already exists; no human benefit or expected effect is established.",
      },
    ],
    followUps: example.followUps.map((id) => DEMO_QUESTIONS[id]),
    claimHistory: {
      claimId: CLAIM_ID,
      claim: TARGET,
      summary: SUMMARY,
      events,
      coverageNote:
        "Four selected publications, 2015–2017. Curated external sources; not a complete literature search or a result from the 196-paper index. Dates show publication history, not study quality or a consensus vote.",
      unresolved: [
        "Which differences persist when model, stage, perturbation, and endpoints are matched?",
        "How much support comes from independent research groups rather than related follow-up studies?",
        "Does this pattern generalize beyond these models or support a safe intervention in humans?",
      ],
    },
  };
}
