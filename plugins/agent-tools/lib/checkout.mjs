// The main checkout a session's folder belongs to, which every worktree of the repo shares.

/** The main checkout's path, from git's common directory; throws when the folder is not in a git repo. */
export async function mainCheckout(ctx) {
  const common = await ctx.run({ program: "git", args: ["rev-parse", "--path-format=absolute", "--git-common-dir"], timeoutMs: 30_000 });
  if (common.exit !== 0) throw new Error(`${ctx.cwd} is not in a git repo`);
  return common.stdout.trim().replace(/\/\.git\/?$/, "");
}
