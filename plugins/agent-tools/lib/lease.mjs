// Database clones from the repo's tests.db pool, through groundwork: a fresh clone for one command, or the session's
// own clone, leased on first use by this server process and taken back by the pool when the session ends.

const groundworkBin = (ctx) => `${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`;

/** The spec run under `groundwork tests lease db --`, which leases a clone, runs it with the clone's env and releases the clone. */
export function onLeasedClone(spec, ctx) {
  return { ...spec, program: process.execPath, args: [groundworkBin(ctx), "tests", "lease", "db", "--", spec.program, ...spec.args] };
}

let held;

/** The session's clone: `{ identity, url, env }`, leased once and owned by this process, so it outlives each call. */
export async function sessionClone(ctx) {
  if (held) return held;
  const r = await ctx.run({ program: process.execPath, args: [groundworkBin(ctx), "tests", "lease", "db", "--json", `--owner-pid=${process.pid}`], timeoutMs: 10 * 60 * 1000 });
  if (r.exit !== 0) throw new Error(`leasing the session's clone failed: ${(r.stderr || r.stdout).trim()}`);
  const lease = JSON.parse(r.stdout);
  if (!lease.url) throw new Error("the pool's lease has no url, so the session's clone cannot be reached");
  held = lease;
  return held;
}

/** Gives the session's clone back to the pool and leases a fresh one in its place; returns the new lease. */
export async function resetSessionClone(ctx) {
  if (held) {
    const r = await ctx.run({ program: process.execPath, args: [groundworkBin(ctx), "tests", "release", "db", held.identity], timeoutMs: 5 * 60 * 1000 });
    if (r.exit !== 0) throw new Error(`releasing the session's clone ${held.identity} failed: ${(r.stderr || r.stdout).trim()}`);
    held = undefined;
  }
  return sessionClone(ctx);
}

/**
 * The spec run holding groundwork's machine-wide heavy lock shared: beside other builds and test runs, never on top
 * of a full heavy suite. Outermost, so a run waiting its turn holds no database clone. A `slot`, such as e2e, also
 * holds one of the machine's few slots of that class, so only so many browser runs go at once.
 */
export function sharingHeavy(spec, ctx, { slot } = {}) {
  return { ...spec, program: process.execPath, args: [groundworkBin(ctx), "lock", "heavy", "--shared", ...(slot ? ["--slot", slot] : []), "--", spec.program, ...spec.args] };
}

/**
 * Runs `spec` on a fresh clone of its own, on the session's clone, or with no database when `db` is unset. On a clone,
 * GROUNDWORK_DB_URL holds its url beside the repo's own env names.
 */
export async function withDb(spec, db, ctx) {
  if (db === "fresh") return onLeasedClone(spec, ctx);
  if (db === "session") {
    const clone = await sessionClone(ctx);
    return { ...spec, env: { ...(spec.env ?? {}), ...clone.env, GROUNDWORK_DB_URL: clone.url } };
  }
  return spec;
}
