// A detached checkout of the cleanup base, for the report and triage to read.
import { worktrees } from "../../lib/rh.mjs";

export const meta = {
  id: "cleanup.checkout",
  why: "Gives the report and triage the base as committed, untouched by any work in progress.",
  effects: ["worktree:detached"],
};

/** Makes the checkout `cleanup-<round>` and returns its path. */
export const createCheckout = (rh, { repo, base, round }) => worktrees(rh.io, repo, rh.cfg, base).createDetached(`cleanup-${round}`);

/** Removes the checkout, unless the round runs with --keep. */
export async function removeCheckout(rh, { repo, base, round }) {
  if (!rh.keep) await worktrees(rh.io, repo, rh.cfg, base).remove(`cleanup-${round}`);
}
