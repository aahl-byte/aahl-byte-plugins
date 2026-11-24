// Runs the repo's gate in the item's worktree.
import { job, stop } from "../../lib/harness.mjs";
import { runGate } from "../../lib/rh.mjs";

export const meta = {
  id: "gate",
  why: "Proves the worktree passes the repo's own checks before anything ships.",
  needs: ["worktree", "base"],
  gives: "gate",
  effects: ["runs:gate"],
};

export default job({
  ...meta,
  async run({ io, cfg }, { worktree, base }) {
    const r = await runGate(io, cfg, worktree, base);
    return r.pass ? r : stop("gate-failed", { keep: true, value: r });
  },
});
