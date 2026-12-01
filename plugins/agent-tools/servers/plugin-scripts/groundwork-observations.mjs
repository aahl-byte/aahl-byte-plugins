import { z } from "zod";
import { defineTool, flag } from "../../lib/tool.mjs";
import { verdictReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Gives tune's classifier the misses agents made in this repo, read from groundwork's observation ledger without a shell.",
  layer: "design",
  takes: ["run-plugin-script", "read-observations"],
};

const SOURCES = ["gate", "todo", "requests", "reviews", "transcripts", "cleanup"];

export default defineTool({
  name: "Groundwork_Observations",
  description:
    "Read the observation ledger, newest first: one JSON line per miss with its key, source, what went wrong, file, rule or tool, fix and ref. " +
    "since: only misses from the last N days. source: only one source.",
  input: {
    since: z.number().int().positive().describe("days back").optional(),
    source: z.enum(SOURCES).describe("one source of misses").optional(),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 1000, maxBytes: 100_000 },
  command({ since, source }, ctx) {
    return {
      program: "node",
      args: [`${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`, "observe", "--read", "--json", ...flag("since", since), ...flag("source", source)],
      cwd: ctx.cwd,
      timeoutMs: 60 * 1000,
    };
  },
  shape(result) {
    return verdictReport("Groundwork_Observations", result, ({ observations = [] }) => ({
      status: `${observations.length} observation${observations.length === 1 ? "" : "s"}, newest first`,
      lines: observations.map((o) => JSON.stringify(o)),
    }));
  },
});
