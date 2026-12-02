import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";

export const meta = {
  why: "Shows an agent the page as an accessibility tree with element refs, which every action takes.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Snapshot",
  description: "See the page App_Open opened: its accessibility tree, each element with a ref such as e27 that App_Click and App_Fill take.",
  input: {},
  meta,
  readOnly: true,
  command(_input, ctx) {
    return appCommand(ctx, browserSession(ctx), "snapshot");
  },
});
