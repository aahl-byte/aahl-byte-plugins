import { z } from "zod";
import { arg, defineTool, gitRev, within } from "../../lib/tool.mjs";
import { fetchOriginRefs } from "../../lib/remote-refs.mjs";

export const meta = {
  why: "Read-only git diff with external diff and textconv drivers off, so reading a diff never runs configured programs.",
  layer: "type",
  takes: ["read-git-state"],
};

export default defineTool({
  name: "Git_Diff",
  description:
    "Show the unstaged diff, the staged one with staged: true, or a whole branch with base: the commits since it left base (base...HEAD), the way a reviewer reads it; " +
    "head reads another branch the same way (base...head). " +
    "Optionally for one path. Read-only.",
  input: {
    path: arg("a file or directory relative to the repo root").optional(),
    staged: z.boolean().optional().describe("diff the index against HEAD instead of the working tree against the index"),
    base: gitRev("a branch or commit, e.g. origin/master; diffs from its merge base with HEAD to HEAD").optional(),
    head: gitRev("with base, the branch or commit to diff in place of HEAD").optional(),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 600, maxBytes: 60_000 },
  async command({ path, staged, base, head }, ctx) {
    if (path) within(ctx.cwd, path);
    await fetchOriginRefs(ctx, [base, head]);
    if (base && staged) throw new Error("give base or staged, not both");
    if (head && !base) throw new Error("head needs a base to diff it from");
    return {
      program: "git",
      args: [
        "--no-pager",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        ...(staged ? ["--staged"] : []),
        ...(base ? [`${base}...${head ?? "HEAD"}`] : []),
        ...(path ? ["--", path] : []),
      ],
    };
  },
});
