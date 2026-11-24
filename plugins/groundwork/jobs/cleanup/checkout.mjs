// Makes a detached checkout of the cleanup base for the report and triage to read.
import { job } from "../../lib/harness.mjs";
import { worktrees } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.checkout",
  why: "Gives the report and triage the base as committed, untouched by any work in progress, and removes it after the survey.",
  needs: ["repo", "base", "round"],
  gives: "checkout",
  effects: ["worktree:detached"],
};

export default job({
  ...meta,
  record: false,
  async run({ io, cfg, defer }, { repo, base, round }) {
    const wts = worktrees(io, repo, cfg, base);
    const dir = await wts.createDetached(`cleanup-${round}`);
    defer(() => wts.remove(`cleanup-${round}`));
    return dir;
  },
});
