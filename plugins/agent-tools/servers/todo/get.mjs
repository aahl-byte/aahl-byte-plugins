import { z } from "zod";
import { arg, defineTool } from "../../lib/tool.mjs";

export const meta = {
  why: "Reads one todo item in full: its request, tasks, notes and recent log.",
  layer: "type",
  takes: ["read-todo"],
};

export default defineTool({
  name: "Todo_Get",
  description:
    "Show one todo item: request, status, tasks, notes, links and the last dev-log entries. A long item is cut; Todo_Notes and Todo_Logs read single notes and log entries whole.",
  input: {
    query: arg("the item's id, or part of its title"),
    log: z.boolean().optional().describe("show the whole dev log, not just the last 3 entries"),
  },
  meta,
  readOnly: true,
  cap: { more: "Todo_Notes reads whole notes by id and Todo_Logs whole log entries" },
  command({ query, log }) {
    return { program: "todo", args: ["--agent", "get", ...(log ? ["--log"] : []), "--", query] };
  },
});
