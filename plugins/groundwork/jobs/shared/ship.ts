// Commits a worktree, pushes its branch and opens a PR into prBase; a fix round pushes onto the open PR.
import { MINUTE, must, tail } from "../../lib/rh.ts";
import type { Change, JobMeta, Rh, Wt } from "../../lib/types.ts";

export const meta = {
  id: "ship",
  why: "Turns a gated worktree into a PR, so a reviewer, a person or the evaluator judges it before it merges.",
  effects: ["git:commit", "git:push", "gh:pr-create"],
} satisfies JobMeta;

/** Commits everything in the worktree and pushes its branch. Throws when a step fails. */
async function commitAndPush(rh: Pick<Rh, "io" | "cfg">, wt: Wt, subject: string, bullets: string[]): Promise<void> {
  const opts = { cwd: wt.path, timeoutMs: 10 * MINUTE };
  await must(rh.io, "git", ["add", "-A"], opts);
  await must(rh.io, "git", ["commit", "-m", subject, ...(bullets.length ? ["-m", bullets.map((b) => `- ${b}`).join("\n")] : [])], opts);
  // The harness has run the gate already; git.pushEnv lets the repo's own pre-push hook stand down for its push.
  await must(rh.io, "git", ["push", "-u", "origin", wt.branch], { ...opts, env: rh.cfg.git?.pushEnv });
}

/** Returns the PR's URL. Throws when any step fails, leaving the steps before it done. */
export async function ship(
  rh: Pick<Rh, "io" | "cfg">,
  { wt, prBase, change: { subject, bullets, body } }: { wt: Wt; prBase: string; change: Change }
): Promise<string> {
  await commitAndPush(rh, wt, subject, bullets);
  const pr = await must(rh.io, "gh", ["pr", "create", "--base", prBase, "--head", wt.branch, "--title", subject, "--body", body], { cwd: wt.path, timeoutMs: 10 * MINUTE });
  return tail(pr.stdout, 1).trim();
}

/** Commits a fix round's changes and pushes them onto the worktree's open PR. Throws when a step fails. */
export async function pushFix(rh: Pick<Rh, "io" | "cfg">, { wt, subject, bullets }: { wt: Wt; subject: string; bullets: string[] }): Promise<void> {
  await commitAndPush(rh, wt, subject, bullets);
}
