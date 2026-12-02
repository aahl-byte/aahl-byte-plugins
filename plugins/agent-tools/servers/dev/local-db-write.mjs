import { defineTool, text } from "../../lib/tool.mjs";
import { psqlOnSessionClone } from "../../lib/psql.mjs";

export const meta = {
  why: "Lets a session change its own throwaway database clone, to try a schema script or set up a bug's state, without a shell or docker exec.",
  layer: "type",
  takes: ["write-local-db"],
};

export default defineTool({
  name: "LocalDb_Write",
  description:
    "Run SQL that changes this session's own database clone, such as a schema script to try or the rows that reproduce a bug, and return psql's output. " +
    "The clone is a throwaway copy, leased on first use and returned when the session ends; nothing reaches a shared database. " +
    "Test, E2E and Capture with db: session then run against what you set up. The first failing statement stops the script.",
  input: { sql: text("one or more SQL statements") },
  meta,
  cap: { maxLines: 400, maxBytes: 40_000 },
  command({ sql }, ctx) {
    return psqlOnSessionClone(sql, { readOnly: false }, ctx);
  },
});
