// Commits a worktree, pushes its branch and opens a PR into prBase.
import { MINUTE, must, tail } from "../../lib/rh.ts";
import type { Change, JobMeta, Rh, Wt } from "../../lib/types.ts";

export const meta = {
  id: "ship",
  why: "Turns a gated worktree into a PR, so a person or the evaluator reviews it before it merges.",
  effects: ["git:commit", "git:push", "gh:pr-create"],
} satisfies JobMeta;

/** Returns the PR's URL. Throws when any step fails, leaving the steps before it done. */
export async function ship(
  rh: Pick<Rh, "io" | "cfg">,
  { wt, prBase, change: { subject, bullets, body } }: { wt: Wt; prBase: string; change: Change }
): Promise<string> {
  const opts = { cwd: wt.path, timeoutMs: 10 * MINUTE };
  await must(rh.io, "git", ["add", "-A"], opts);
  await must(rh.io, "git", ["commit", "-m", subject, ...(bullets.length ? ["-m", bullets.map((b) => `- ${b}`).join("\n")] : [])], opts);
  // The harness has run the gate already; git.pushEnv lets the repo's own pre-push hook stand down for its push.
  await must(rh.io, "git", ["push", "-u", "origin", wt.branch], { ...opts, env: rh.cfg.git?.pushEnv });
  const pr = await must(rh.io, "gh", ["pr", "create", "--base", prBase, "--head", wt.branch, "--title", subject, "--body", body], opts);
  return tail(pr.stdout, 1).trim();
}
