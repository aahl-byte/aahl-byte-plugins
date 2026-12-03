import { defineTool } from "../../lib/tool.mjs";
import { need } from "../../lib/config.mjs";
import { buildReport, forgetBuild } from "../../lib/build.mjs";

export const meta = {
  why: "Runs the project's own build and returns only its errors, so an agent learns the app no longer compiles before E2E or review does.",
  layer: "check",
  takes: ["run-build"],
};

export default defineTool({
  name: "Build",
  description:
    "Run the project's production build and return ok, or each error with the lines that follow it. " +
    "Use it after changing anything the build compiles (pages, routes, config, server code) and before handing the work on. It writes build output.",
  input: {},
  meta,
  command(_input, ctx) {
    const [program, ...args] = need(ctx.config, "build");
    forgetBuild(ctx);
    return { program, args, timeoutMs: 15 * 60 * 1000 };
  },
  shape(result) {
    return buildReport("Build", result);
  },
});
