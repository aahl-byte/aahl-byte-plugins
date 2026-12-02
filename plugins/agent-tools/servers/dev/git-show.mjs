import { arg, defineTool, gitRev, within } from "../../lib/tool.mjs";
import { fetchOriginRefs } from "../../lib/remote-refs.mjs";

export const meta = {
  why: "Read-only git show with external diff and textconv drivers off, so reading history never runs configured programs.",
  layer: "type",
  takes: ["read-git-history"],
};

export default defineTool({
  name: "Git_Show",
  description:
    "Show one commit's message and diff, or with path, that file's whole content as it was at ref. " +
    "Use it after Git_Log or Git_Blame names a commit, or to read a file as it was before a change. Read-only.",
  input: {
    ref: gitRev("a commit, branch or tag, e.g. a1b2c3d or HEAD~1"),
    path: arg("a file relative to the repo root, to read at ref instead of the commit").optional(),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 600, maxBytes: 60_000 },
  async command({ ref, path }, ctx) {
    if (path) within(ctx.cwd, path);
    await fetchOriginRefs(ctx, [ref]);
    return {
      program: "git",
      args: ["--no-pager", "show", "--no-color", "--no-ext-diff", "--no-textconv", path ? `${ref}:./${path}` : ref],
    };
  },
});
