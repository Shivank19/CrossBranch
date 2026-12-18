export const DEMO_QUESTIONS = {
  history:
    "How has the evidence for TREM2 deficiency reducing amyloid pathology developed over time?",
  disagreement:
    "Which studies disagree about TREM2 loss, and are they testing the same conditions?",
  evolution: "How did the TREM2 claim become more specific between 2015 and 2017?",
  contexts:
    "Which models, disease stages, and outcomes explain the differences in the TREM2 findings?",
  historyLimits:
    "What is still unresolved about the TREM2 claim, and what evidence would clarify it?",
  overview:
    "What evidence connects microglial activation and neuroinflammation to amyloid-beta pathology, and which interventions modify this relationship?",
  asc: "What role do microglia-derived ASC specks play in amyloid-beta spreading?",
  signaling: "How does amyloid-beta trigger CD36-TLR4-TLR6 inflammatory signaling?",
  human: "Do these abstracts establish that anti-inflammatory treatment benefits patients?",
  comparison: "Are the ASC-speck and CD36 studies contradictory or complementary?",
  gap: "What experiment could test the missing comparison between ASC seeding and CD36 signaling?",
  measurements: "What should the proposed ASC-versus-CD36 experiment measure and control?",
  basis:
    "Which evidence supports the proposed ASC-versus-CD36 comparison, and what remains uncertain?",
} as const;

export type DemoQuestionId = keyof typeof DEMO_QUESTIONS;

export const INITIAL_QUESTIONS = [
  DEMO_QUESTIONS.history,
  DEMO_QUESTIONS.disagreement,
  DEMO_QUESTIONS.evolution,
  DEMO_QUESTIONS.contexts,
  DEMO_QUESTIONS.historyLimits,
];

export const LIVE_QUESTIONS = [
  DEMO_QUESTIONS.overview,
  DEMO_QUESTIONS.asc,
  DEMO_QUESTIONS.signaling,
  DEMO_QUESTIONS.human,
];
