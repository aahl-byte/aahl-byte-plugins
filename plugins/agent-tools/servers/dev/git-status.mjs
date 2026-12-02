import { z } from "zod";
import { defineTool } from "../../lib/tool.mjs";

export const meta = {
  why: "Read-only git status, so a session can see its changes, or confirm the main checkout is untouched, without a shell that can also commit or reset.",
  layer: "type",
  takes: ["read-git-state"],
};

export default defineTool({
  name: "Git_Status",
  description:
    "Show the branch and every changed, staged and untracked file (git status --porcelain) of your working directory, " +
    "or with mainCheckout: true of the repo's main checkout, to confirm your work left it untouched. Read-only.",
  input: { mainCheckout: z.boolean().optional().describe("read the main checkout's status instead of your working directory's") },
  meta,
  readOnly: true,
  async command({ mainCheckout }, ctx) {
    const args = ["--no-pager", "status", "--porcelain=v1", "--branch", "--untracked-files=all"];
    if (!mainCheckout) return { program: "git", args };
    const common = await ctx.run({ program: "git", args: ["rev-parse", "--path-format=absolute", "--git-common-dir"], timeoutMs: 30_000 });
    if (common.exit !== 0) throw new Error(`${ctx.cwd} is not in a git repo`);
    return { program: "git", args, cwd: common.stdout.trim().replace(/\/\.git\/?$/, "") };
  },
});
