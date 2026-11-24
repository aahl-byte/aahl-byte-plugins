// A detached checkout of the cleanup base, for the report and triage to read.
import { worktrees } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";

type Where = { repo: string; base: string; round: string };

export const meta = {
  id: "cleanup.checkout",
  why: "Gives the report and triage the base as committed, untouched by any work in progress.",
  effects: ["worktree:detached"],
} satisfies JobMeta;

/** Makes the checkout `cleanup-<round>` and returns its path. */
export const createCheckout = (rh: Pick<Rh, "io" | "cfg">, { repo, base, round }: Where): Promise<string> => worktrees(rh.io, repo, rh.cfg, base).createDetached(`cleanup-${round}`);

/** Removes the checkout, unless the round runs with --keep. */
export async function removeCheckout(rh: Pick<Rh, "io" | "cfg" | "keep">, { repo, base, round }: Where): Promise<void> {
  if (!rh.keep) await worktrees(rh.io, repo, rh.cfg, base).remove(`cleanup-${round}`);
}
