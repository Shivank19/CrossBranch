import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { askQuestion } from "@/lib/qa.functions";
import { Workspace } from "@/components/qa/Workspace";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Crossbranch — Context-aware Alzheimer's literature research" },
      {
        name: "description",
        content:
          "Trace support, disagreement, and changing interpretations around scientific claims in Alzheimer's literature.",
      },
      {
        property: "og:title",
        content: "Crossbranch — Context-aware Alzheimer's literature research",
      },
      {
        property: "og:description",
        content: "Scientific claims, study contexts, and auditable evidence histories.",
      },
    ],
  }),
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const ask = useServerFn(askQuestion);
  return <Workspace ask={ask} />;
}
