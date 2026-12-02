// A worktree reads remote branches from the repo's shared refs, which hold only what was last fetched; a git read
// tool fetches an origin/<branch> it names first, so "unknown revision" never stands in for "not fetched".

/** The origin branches a revision or range names: origin/x in origin/x~2, a..origin/x or origin/x@{1}. */
export function originBranches(revs) {
  const out = new Set();
  for (const rev of revs.filter(Boolean)) {
    for (const side of rev.split(/\.\.\.?/)) {
      const m = /^origin\/([^~^@:]+)/.exec(side);
      if (m) out.add(m[1]);
    }
  }
  return [...out];
}

/** Fetches each origin branch `revs` name that the clone lacks. Throws naming a branch origin doesn't have. */
export async function fetchOriginRefs(ctx, revs) {
  for (const branch of originBranches(revs)) {
    const have = await ctx.run({ program: "git", args: ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], timeoutMs: 30_000 });
    if (have.exit === 0) continue;
    const fetched = await ctx.run({ program: "git", args: ["fetch", "--quiet", "--no-tags", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`], timeoutMs: 2 * 60_000 });
    if (fetched.exit !== 0) throw new Error(`origin/${branch} isn't fetched here, and fetching it failed: ${(fetched.stderr || fetched.stdout).trim().split("\n").slice(-3).join(" ")}`);
  }
}
