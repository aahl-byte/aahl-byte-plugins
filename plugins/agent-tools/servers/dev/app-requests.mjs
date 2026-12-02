import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";

export const meta = {
  why: "Shows an agent the page's network requests and their statuses, where failed API calls show.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Requests",
  description: "Return the page's network requests with method, URL and status.",
  input: {},
  meta,
  readOnly: true,
  command(_input, ctx) {
    return appCommand(ctx, browserSession(ctx), "requests");
  },
});
