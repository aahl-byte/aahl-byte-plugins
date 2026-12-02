import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession, stopApp } from "../../lib/app.mjs";

export const meta = {
  why: "Closes the session's browser and stops its app, so the worktree's port and the machine's CPU are free again.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Close",
  description: "Close the browser App_Open opened and stop the app. The session ending does the same.",
  input: {},
  meta,
  async command(_input, ctx) {
    await stopApp();
    return appCommand(ctx, "close", browserSession(ctx));
  },
});
