import { z } from "zod";
import { arg, defineTool, gitRange, within } from "../../lib/tool.mjs";
import { fetchOriginRefs } from "../../lib/remote-refs.mjs";

export const meta = {
  why: "Read-only git log, so an investigator can see what changed and when without a shell that can also commit or reset.",
  layer: "type",
  takes: ["read-git-history"],
};

export const MAX_COMMITS = 200;

export default defineTool({
  name: "Git_Log",
  description:
    "List recent commits, one per line as short sha, date, author and subject. Use it to find when and in which commit something changed; " +
    "then Git_Show reads that commit. path: only commits touching it. range: a revision or a..b (default HEAD); an origin/<branch> not yet fetched is fetched first. " +
    "all: every branch and tag, local and remote, e.g. to find which branches hold a file's history. count: how many (default 20). Read-only.",
  input: {
    path: arg("a file or directory relative to the repo root").optional(),
    range: gitRange("a revision or range, e.g. origin/master..HEAD").optional(),
    all: z.boolean().optional().describe("list commits on every ref, not just range or HEAD"),
    count: z.number().int().min(1).max(MAX_COMMITS).optional().describe(`how many commits, at most ${MAX_COMMITS}`),
  },
  meta,
  readOnly: true,
  async command({ path, range, all, count = 20 }, ctx) {
    if (path) within(ctx.cwd, path);
    if (all && range) throw new Error("give range or all, not both");
    await fetchOriginRefs(ctx, [range]);
    return {
      program: "git",
      args: [
        "--no-pager",
        "log",
        "--no-color",
        `--max-count=${count}`,
        "--date=short",
        "--format=%h %ad %an %s",
        ...(all ? ["--all"] : range ? [range] : []),
        ...(path ? ["--", path] : []),
      ],
    };
  },
});
