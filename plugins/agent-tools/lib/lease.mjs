// Runs a tool's command on a database clone of its own, through groundwork's lease of the repo's tests.db pool.

/** The spec run under `groundwork tests lease db --`, which leases a clone, runs it with the clone's env and releases the clone. */
export function onLeasedClone(spec, ctx) {
  const groundwork = `${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`;
  return { ...spec, program: process.execPath, args: [groundwork, "tests", "lease", "db", "--", spec.program, ...spec.args] };
}
