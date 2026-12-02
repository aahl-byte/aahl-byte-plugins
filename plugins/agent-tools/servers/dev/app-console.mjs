import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";

export const meta = {
  why: "Shows an agent the page's console, where client errors land.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Console",
  description: "Return the page's console messages since it opened.",
  input: {},
  meta,
  readOnly: true,
  command(_input, ctx) {
    return appCommand(ctx, browserSession(ctx), "console");
  },
});
