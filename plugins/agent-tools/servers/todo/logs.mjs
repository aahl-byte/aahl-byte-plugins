import { z } from "zod";
import { arg, defineTool } from "../../lib/tool.mjs";
import { commandReport } from "../../lib/shape.mjs";
import { pick } from "./notes.mjs";
import { LOG_ENTRY, entries } from "../../lib/todo-entries.mjs";

export const meta = {
  why: "Reads a todo item's dev-log entries whole, by id or the last few, when Todo_Get cut them.",
  layer: "type",
  takes: ["read-todo"],
};

export default defineTool({
  name: "Todo_Logs",
  description: "Read a todo item's dev log whole, oldest first: ids picks entries by their [id], last only the last N. The whole log when neither is given.",
  input: {
    query: arg("the item's id, or part of its title"),
    ids: z.array(z.number().int().min(1)).min(1).optional().describe("the entries' [id]s, as Todo_Get shows them"),
    last: z.number().int().min(1).max(500).optional().describe("only the last N entries"),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 2000, maxBytes: 80_000, more: "ask for fewer ids or a smaller last" },
  command({ query, ids, last }) {
    if (ids && last) throw new Error("give ids or last, not both");
    return { program: "todo", args: ["--agent", "logs", ...(last ? ["-n", String(last)] : []), "--", query] };
  },
  shape(result, { ids }) {
    const report = commandReport("Todo_Logs", result);
    if (result.exit !== 0 || !ids) return report;
    return { ...report, ...pick(entries(report.lines, LOG_ENTRY), ids, "log entry") };
  },
});
