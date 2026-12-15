import type { Actor } from "@roboco/actorport";

type Stage = "draft" | "review" | "approved";
const next: Partial<Record<Stage, Stage>> = {
  draft: "review",
  review: "approved",
};

// Models the decision log only. It does not grant permission to deploy.
const release: Actor<Stage, { moveTo: Stage }> = {
  version: "release-1",
  initial: "draft",
  reduce(stage, { moveTo }) {
    if (typeof moveTo !== "string" || next[stage] !== moveTo)
      throw Error("Invalid stage transition");
    return moveTo;
  },
};
export default release;
