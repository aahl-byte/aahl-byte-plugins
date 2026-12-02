import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";
import { keyName } from "../../lib/app-args.mjs";

export const meta = {
  why: "Presses a key in the page, such as Enter to submit a form.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Press",
  description: "Press a key or chord in the page, such as Enter, Escape, ArrowDown or Shift+Tab.",
  input: { key: keyName("the key, e.g. Enter") },
  meta,
  command({ key }, ctx) {
    return appCommand(ctx, browserSession(ctx), "press", key);
  },
});
