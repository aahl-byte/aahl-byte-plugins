// Merges a PR the evaluator passed.
import { tail } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.merge",
  why: "Merges a passed PR into the cleanup branch, so a person reviews one batch there instead of each item.",
  effects: ["gh:pr-merge"],
};

/** Returns `{ ok }`, with gh's message as `error` when the merge is refused. */
export async function merge(rh, { pr, worktree }) {
  const r = await rh.io.run("gh", ["pr", "merge", pr, "--merge"], { cwd: worktree });
  return r.exit === 0 ? { ok: true } : { ok: false, error: tail(r.stderr || r.stdout, 10) };
}
