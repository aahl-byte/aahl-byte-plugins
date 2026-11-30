// Merges a PR the evaluator passed.
import { tail } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Merged } from "../../lib/cleanup/types.ts";

export const meta = {
  id: "cleanup.merge",
  why: "Merges a passed PR into the cleanup branch, so a person reviews one batch there instead of each item.",
  effects: ["gh:pr-merge"],
} satisfies JobMeta;

/** A refused merge comes back with gh's message rather than throwing, so the caller records it. */
export async function merge(rh: Pick<Rh, "io">, { pr, worktree }: { pr: string; worktree: string }): Promise<Merged> {
  const r = await rh.io.run("gh", ["pr", "merge", pr, "--merge"], { cwd: worktree });
  return r.exit === 0 ? { ok: true } : { ok: false, error: tail(r.stderr || r.stdout, 10) };
}
