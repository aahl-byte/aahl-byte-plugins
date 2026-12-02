import { z } from "zod";
import { arg, defineTool } from "../../lib/tool.mjs";
import { commandReport } from "../../lib/shape.mjs";
import { NOTE, entries } from "../../lib/todo-entries.mjs";

export const meta = {
  why: "Reads a todo item's notes whole, by id or kind, when Todo_Get cut them.",
  layer: "type",
  takes: ["read-todo"],
};

const KINDS = ["context", "ticket-request", "comment", "qa-rejection", "link", "clarification", "relation", "dependency"];

export default defineTool({
  name: "Todo_Notes",
  description: "Read a todo item's notes whole: ids picks notes by their [id], kind only that kind (e.g. clarification). All notes when neither is given.",
  input: {
    query: arg("the item's id, or part of its title"),
    ids: z.array(z.number().int().min(1)).min(1).optional().describe("the notes' [id]s, as Todo_Get shows them"),
    kind: z.enum(KINDS).optional().describe("only notes of this kind"),
  },
  meta,
  readOnly: true,
  cap: { maxLines: 2000, maxBytes: 80_000, more: "ask for fewer ids" },
  command({ query, kind }) {
    return { program: "todo", args: ["--agent", "notes", ...(kind ? ["--kind", kind] : []), "--", query] };
  },
  shape(result, { ids }) {
    const report = commandReport("Todo_Notes", result);
    if (result.exit !== 0 || !ids) return report;
    return { ...report, ...pick(entries(report.lines, NOTE), ids, "note") };
  },
});

/** The entries with the asked ids, and a status naming any id the item doesn't have. */
export function pick(all, ids, what) {
  const found = all.filter((e) => ids.includes(e.id));
  const missing = ids.filter((id) => !found.some((e) => e.id === id));
  return {
    status: `${found.length} of ${ids.length} ${what === "note" ? "notes" : "log entries"}${missing.length ? `; no ${what} ${missing.map((i) => `[${i}]`).join(", ")}` : ""}`,
    lines: found.flatMap((e) => e.lines),
    isError: found.length === 0,
  };
}
