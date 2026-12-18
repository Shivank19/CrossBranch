import { useEffect, useState } from "react";
import { CircleHelp } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const GUIDE_KEY = "crossbranch-research-guide-v2";

export function ResearchGuide() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    try {
      if (!localStorage.getItem(GUIDE_KEY)) setOpen(true);
    } catch {
      setOpen(true);
    }
  }, []);
  function changeOpen(value: boolean) {
    setOpen(value);
    if (!value)
      try {
        localStorage.setItem(GUIDE_KEY, "seen");
      } catch {
        /* Optional preference. */
      }
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button type="button" className="guide-trigger">
          <CircleHelp size={15} /> Guide &amp; limitations
        </button>
      </DialogTrigger>
      <DialogContent className="research-guide">
        <DialogHeader className="text-left pr-7">
          <p className="workbench-eyebrow">Welcome to Crossbranch</p>
          <DialogTitle>Explore evidence. Inspect interpretations.</DialogTitle>
          <DialogDescription>
            A research workspace for connecting findings, comparing study conditions and developing
            candidate investigations.
          </DialogDescription>
        </DialogHeader>
        <section>
          <h3>How to use the workspace</h3>
          <p>
            Ask a question in chat. Select a concept or relationship to inspect its sources below
            the graph. Compare studies to see model, stage, intervention and outcome side by side.
            Investigating a candidate starts a new analysis using its motivating evidence. Drag
            concepts to arrange them and the background to pan; Fit restores the overview.
          </p>
        </section>
        <section>
          <h3>Read the graph</h3>
          <dl className="guide-legend">
            <div>
              <dt>
                <i className="legend-solid" /> Reported relationship
              </dt>
              <dd>
                Attached excerpts support a reported connection; a line does not establish
                causation.
              </dd>
            </div>
            <div>
              <dt>
                <i className="legend-dashed" /> Gap / candidate
              </dt>
              <dd>
                Amber dashed links show motivating evidence for an open question or unverified
                hypothesis.
              </dd>
            </div>
            <div>
              <dt>
                <i className="legend-dotted" /> Source mention
              </dt>
              <dd>
                A dotted node occurs in a source but has no validated relationship in this response.
              </dd>
            </div>
          </dl>
        </section>
        <section>
          <h3>What needs your judgement</h3>
          <ul>
            <li>
              Answers, relationship labels and candidates are AI-generated interpretations and can
              be wrong. Exact excerpts establish provenance, not scientific validity.
            </li>
            <li>
              The indexed abstracts are a limited snapshot. Missing evidence is not proof of
              absence, and older studies do not establish current clinical practice.
            </li>
            <li>
              Different models, stages or outcomes are not automatically contradictory. Paper counts
              do not guarantee independent studies; concept names are not an ontology.
            </li>
            <li>
              Candidate novelty and feasibility remain unchecked. Review the cited evidence and
              proposed methods with domain expertise. This is research support, not clinical advice.
            </li>
          </ul>
        </section>
        <div className="guide-footer">
          <p>
            Answer-specific evidence notes remain available beside each result. Reopen this guide
            from the header at any time.
          </p>
          <button type="button" onClick={() => changeOpen(false)}>
            Open workspace
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
