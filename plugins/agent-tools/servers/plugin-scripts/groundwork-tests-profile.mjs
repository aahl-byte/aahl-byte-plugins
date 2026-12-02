import { z } from "zod";
import { defineTool } from "../../lib/tool.mjs";

export const meta = {
  why: "Shows an agent where a suite's latest run spent its time, with each finding's fast-tests section, so it works on the largest cost first.",
  layer: "test",
  takes: ["run-plugin-script", "read-test-profile"],
};

export default defineTool({
  name: "Groundwork_TestsProfile",
  description:
    "Profile a suite's latest recorded run: setup before the first test, test time against the slots, idle slots, CPU, steps by their own time (navigation, clicks, expects, fixtures), " +
    "the slowest files and tests, and findings each naming the fast-tests section that addresses it. Runs nothing.",
  input: { suite: z.enum(["test", "e2e"]).describe("the suite") },
  meta,
  readOnly: true,
  cap: { maxLines: 600, maxBytes: 60_000 },
  command({ suite }, ctx) {
    return { program: "node", args: [`${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`, "tests", "profile", suite], cwd: ctx.cwd, timeoutMs: 60 * 1000 };
  },
});
