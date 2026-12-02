import { z } from "zod";
import { defineTool, text } from "../../lib/tool.mjs";
import { commandReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Read-only SQL against a configured environment; the SQL goes on stdin, so no query text can reach the launcher's flag parsing.",
  layer: "type",
  takes: ["query-db"],
};

export const dbEnv = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "an environment name such as dev or staging")
  .describe("a configured environment, e.g. dev or staging");

/** How long a query may run on the server: dbQuery.timeoutSec in the project config, 60 s by default. */
const DEFAULT_TIMEOUT_SEC = 60;
/** The most a call may ask for: dbQuery.maxTimeoutSec, 300 s by default. */
const DEFAULT_MAX_TIMEOUT_SEC = 300;

/** The call's limit in seconds: its own timeoutSec, refused above the config's cap, else the config's default. */
function limitSec(config, asked) {
  const { timeoutSec = DEFAULT_TIMEOUT_SEC, maxTimeoutSec = DEFAULT_MAX_TIMEOUT_SEC } = config.dbQuery ?? {};
  if (asked !== undefined && asked > maxTimeoutSec) throw new Error(`timeoutSec ${asked} is over the ${maxTimeoutSec} s this project allows (dbQuery.maxTimeoutSec); narrow the query instead`);
  return asked ?? timeoutSec;
}

export default defineTool({
  name: "Db_Query",
  description:
    "Run SQL in one read-only transaction against a configured environment (the server rejects writes). " +
    "Returns the last statement's rows, cut at 200 lines; add a LIMIT for big tables. " +
    "The server cancels a query that runs past its limit (60 s unless the project says otherwise); timeoutSec asks for more, up to the project's cap.",
  input: {
    env: dbEnv,
    sql: text("the SQL to run"),
    format: z.enum(["table", "vertical", "json", "csv"]).optional().describe("output format (default table; vertical suits wide rows)"),
    timeoutSec: z.number().int().min(1).optional().describe("how long the query may run on the server, up to the project's cap"),
  },
  meta,
  readOnly: true,
  command({ env, sql, format = "table", timeoutSec }, ctx) {
    const limit = limitSec(ctx.config, timeoutSec);
    // The server enforces the limit inside the query's own transaction, so a slow query ends in seconds, not at the tool's timeout.
    const limited = `SET LOCAL statement_timeout = '${limit}s';\n${sql}`;
    return { program: "explore-db", args: [`--${env}`, `--format=${format}`, "--no-pager"], stdin: limited, timeoutMs: (limit + 60) * 1000 };
  },
  shape(result, { timeoutSec }, ctx) {
    if (result.exit !== 0 && /statement timeout/.test(`${result.stdout}\n${result.stderr}`)) {
      const limit = limitSec(ctx.config, timeoutSec);
      return { status: `Db_Query: the query ran past its ${limit} s limit and the server canceled it`, failures: ["narrow it: add a WHERE on an indexed column, a LIMIT, or a date range"], lines: [] };
    }
    return commandReport("Db_Query", result);
  },
});
