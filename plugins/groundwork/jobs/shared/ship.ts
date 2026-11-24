// Commits a worktree, pushes its branch and opens a PR into prBase.
import { MINUTE, tail } from "../../lib/rh.ts";
import type { Change, JobMeta, Rh } from "../../lib/types.ts";

export const meta = {
  id: "ship",
  why: "Turns a gated worktree into a PR, so a person or the evaluator reviews it before it merges.",
  effects: ["git:commit", "git:push", "gh:pr-create"],
} satisfies JobMeta;

/** Returns the PR's URL. `change` is `{ subject, bullets, body }`. */
export async function ship(
  rh: Pick<Rh, "io">,
  { worktree, branch, prBase, change: { subject, bullets, body } }: { worktree: string; branch: string; prBase: string; change: Change }
): Promise<string> {
  const must = async (program: string, args: string[]) => {
    const r = await rh.io.run(program, args, { cwd: worktree, timeoutMs: 10 * MINUTE });
    if (r.exit !== 0) throw new Error(`${program} ${args.slice(0, 2).join(" ")} failed: ${tail(r.stderr || r.stdout, 10)}`);
    return r;
  };
  await must("git", ["add", "-A"]);
  await must("git", ["commit", "-m", subject, ...(bullets.length ? ["-m", bullets.map((b) => `- ${b}`).join("\n")] : [])]);
  await must("git", ["push", "-u", "origin", branch]);
  const pr = await must("gh", ["pr", "create", "--base", prBase, "--head", branch, "--title", subject, "--body", body]);
  return tail(pr.stdout, 1).trim();
}
