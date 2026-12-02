import { z } from "zod";
import { defineTool, text } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";
import { journeyName } from "../../lib/app-args.mjs";

export const meta = {
  why: "Replays a journey from the project's journeys folder, so a known path through the app is walked the same way each time.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Run",
  description: "Run a journey from the project's journeys folder in the browser, with params as strings, and return what it returns.",
  input: {
    journey: journeyName("the journey's name, e.g. history-filter"),
    params: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]*$/), text("a param's value")).optional().describe("the journey's params by name"),
  },
  meta,
  command({ journey, params = {} }, ctx) {
    return appCommand(ctx, "run", browserSession(ctx), journey, ...Object.entries(params).map(([k, v]) => `--param=${k}=${v}`));
  },
});
