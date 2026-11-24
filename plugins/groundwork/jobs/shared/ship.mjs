// Commits a worktree, pushes its branch and opens a PR into prBase.
import { MINUTE, tail } from "../../lib/rh.mjs";

export const meta = {
  id: "ship",
  why: "Turns a gated worktree into a PR, so a person or the evaluator reviews it before it merges.",
  effects: ["git:commit", "git:push", "gh:pr-create"],
};

/** Returns the PR's URL. `change` is `{ subject, bullets, body }`. */
export async function ship(rh, { worktree, branch, prBase, change: { subject, bullets = [], body } }) {
  const must = async (program, args) => {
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
