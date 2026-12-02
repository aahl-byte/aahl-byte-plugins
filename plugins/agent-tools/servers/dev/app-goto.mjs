import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";
import { appPath } from "../../lib/app-args.mjs";

export const meta = {
  why: "Opens another page of the same app without reopening the browser.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Goto",
  description: "Open a path on the app in the browser, such as /history?status=open.",
  input: { path: appPath("the path to open") },
  meta,
  command({ path }, ctx) {
    return appCommand(ctx, browserSession(ctx), "goto", path);
  },
});
