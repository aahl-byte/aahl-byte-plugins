// Merges a PR the evaluator passed.
import { job, stop } from "../../lib/harness.mjs";
import { tail } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.merge",
  why: "Merges a passed PR into the cleanup branch, so a person reviews one batch there instead of each item.",
  needs: ["pr", "worktree"],
  gives: "merged",
  effects: ["gh:pr-merge"],
};

export default job({
  ...meta,
  async run({ io }, { pr, worktree }) {
    const r = await io.run("gh", ["pr", "merge", pr, "--merge"], { cwd: worktree });
    return r.exit === 0 ? true : stop("merge-failed", { value: false, error: tail(r.stderr || r.stdout, 10) });
  },
});
