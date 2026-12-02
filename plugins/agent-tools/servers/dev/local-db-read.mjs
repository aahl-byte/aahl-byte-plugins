import { defineTool, text } from "../../lib/tool.mjs";
import { psqlOnSessionClone } from "../../lib/psql.mjs";

export const meta = {
  why: "Lets a session query its own database clone, such as to find a record with the traits a check needs, without a shell or docker exec.",
  layer: "type",
  takes: ["query-local-db"],
};

export default defineTool({
  name: "LocalDb_Read",
  description:
    "Run read-only SQL on this session's own database clone and return psql's output. The clone is leased on first use and held until the session ends; " +
    "LocalDb_Write, and Test, E2E and Capture with db: session, use the same clone. Every transaction is read-only.",
  input: { sql: text("one or more SQL statements") },
  meta,
  readOnly: true,
  cap: { maxLines: 400, maxBytes: 40_000 },
  command({ sql }, ctx) {
    return psqlOnSessionClone(sql, { readOnly: true }, ctx);
  },
});
