// SQL on the session's clone through psql, with the statements on stdin so no SQL ever reaches argv.
import { sessionClone } from "./lease.mjs";

/** psql's argv that runs one SQL file against `url`, stopping at the first error. */
export const psqlFileArgv = (url, file) => ["psql", "--no-psqlrc", "--set=ON_ERROR_STOP=1", "--quiet", `--dbname=${url}`, `--file=${file}`];

/** The psql spec for `sql` on the session's clone; read-only sets every transaction read-only on the server. */
export async function psqlOnSessionClone(sql, { readOnly }, ctx) {
  const { url } = await sessionClone(ctx);
  return {
    program: "psql",
    args: ["--no-psqlrc", "--set=ON_ERROR_STOP=1", "--pset=pager=off", `--dbname=${url}`, "--file=-"],
    stdin: sql,
    env: readOnly ? { PGOPTIONS: "-c default_transaction_read_only=on" } : {},
    timeoutMs: 5 * 60 * 1000,
  };
}
