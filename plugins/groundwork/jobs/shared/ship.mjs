// Commits the worktree, pushes its branch and opens a PR into the round's PR base.
import { job } from "../../lib/harness.mjs";
import { ship } from "../../lib/rh.mjs";

export const meta = {
  id: "ship",
  why: "Turns a gated worktree into a PR, so a person or the evaluator reviews it before it merges.",
  needs: ["worktree", "branch", "prBase", "change"],
  gives: "pr",
  effects: ["git:commit", "git:push", "gh:pr-create"],
};

export default job({
  ...meta,
  run: ({ io }, { worktree, branch, prBase, change }) => ship(io, worktree, { branch, prBase, ...change }),
});
