import { z } from "zod";
import { arg, defineTool, gitRev, within } from "../../lib/tool.mjs";
import { fetchOriginRefs } from "../../lib/remote-refs.mjs";

export const meta = {
  why: "Read-only git blame, so an investigator can find the commit behind a line without a shell.",
  layer: "type",
  takes: ["read-git-history"],
};

const line = z.number().int().min(1);

export default defineTool({
  name: "Git_Blame",
  description:
    "Show the commit, author and date that last changed each line of a file. Use it to find why a line is the way it is, then Git_Show the commit. " +
    "start/end: a line range (end defaults to the end of the file). ref: blame the file as it was at that revision. Read-only.",
  input: {
    path: arg("a file relative to the repo root"),
    start: line.optional().describe("first line"),
    end: line.optional().describe("last line"),
    ref: gitRev("a commit, branch or tag (default: the working tree)").optional(),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 400, maxBytes: 60_000 },
  async command({ path, start, end, ref }, ctx) {
    within(ctx.cwd, path);
    await fetchOriginRefs(ctx, [ref]);
    if (end !== undefined && start === undefined) throw new Error("end needs start");
    if (end !== undefined && end < start) throw new Error("end must not be before start");
    return {
      program: "git",
      args: [
        "--no-pager",
        "blame",
        "--no-textconv",
        "--date=short",
        ...(start ? [`-L${start},${end ?? ""}`] : []),
        ...(ref ? [ref] : []),
        "--",
        path,
      ],
    };
  },
});
