import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";
import { elementRef } from "../../lib/app-args.mjs";

export const meta = {
  why: "Clicks an element the snapshot named, as a person would.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Click",
  description: "Click the element with this ref from App_Snapshot; snapshot again to see where it led.",
  input: { ref: elementRef("the element's ref from App_Snapshot, e.g. e27") },
  meta,
  command({ ref }, ctx) {
    return appCommand(ctx, browserSession(ctx), "click", ref);
  },
});
