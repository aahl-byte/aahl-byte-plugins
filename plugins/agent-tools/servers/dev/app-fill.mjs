import { defineTool, text } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";
import { elementRef } from "../../lib/app-args.mjs";

export const meta = {
  why: "Fills a field the snapshot named, as a person would type into it.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Fill",
  description: "Fill the field with this ref from App_Snapshot with text, replacing what it holds.",
  input: { ref: elementRef("the field's ref from App_Snapshot"), text: text("what to put in the field") },
  meta,
  command({ ref, text }, ctx) {
    return appCommand(ctx, browserSession(ctx), "fill", ref, "--", text);
  },
});
