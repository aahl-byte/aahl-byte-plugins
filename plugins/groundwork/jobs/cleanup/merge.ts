// Merges a PR the evaluator passed.
import { tail } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";

export const meta = {
  id: "cleanup.merge",
  why: "Merges a passed PR into the cleanup branch, so a person reviews one batch there instead of each item.",
  effects: ["gh:pr-merge"],
} satisfies JobMeta;

/** Returns `{ ok }`, with gh's message as `error` when the merge is refused. */
export async function merge(rh: Pick<Rh, "io">, { pr, worktree }: { pr: string; worktree: string }): Promise<{ ok: boolean; error?: string }> {
  const r = await rh.io.run("gh", ["pr", "merge", pr, "--merge"], { cwd: worktree });
  return r.exit === 0 ? { ok: true } : { ok: false, error: tail(r.stderr || r.stdout, 10) };
}
