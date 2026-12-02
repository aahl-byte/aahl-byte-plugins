import { z } from "zod";
import { defineTool } from "../../lib/tool.mjs";
import { appCommand, browserSession } from "../../lib/app.mjs";

export const meta = {
  why: "Lets an agent see how the page looks, beside what its snapshot says.",
  layer: "type",
  takes: ["drive-app"],
};

export default defineTool({
  name: "App_Screenshot",
  description: "Save a screenshot of the page, or of the whole scrolled page with fullPage, and return the file's path to Read.",
  input: { fullPage: z.boolean().optional().describe("the whole scrolled page, not only the viewport") },
  meta,
  readOnly: true,
  command({ fullPage }, ctx) {
    return appCommand(ctx, browserSession(ctx), "screenshot", ...(fullPage ? ["--full-page"] : []));
  },
});
