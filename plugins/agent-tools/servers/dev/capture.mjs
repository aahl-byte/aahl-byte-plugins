import path from "node:path";
import { z } from "zod";
import { arg, defineTool } from "../../lib/tool.mjs";
import { fill, need } from "../../lib/config.mjs";
import { sharingHeavy, withDb } from "../../lib/lease.mjs";
import { worktreePort } from "../../lib/port.mjs";
import { PLUGIN_ROOT } from "../../lib/plugins.mjs";
import { seedFiles } from "../../lib/app.mjs";
import { forgetBuild } from "../../lib/build.mjs";

export const meta = {
  why: "Captures a project's pictures from the app on the worktree's own port, starting and stopping the app itself, so no agent runs a server.",
  layer: "type",
  takes: ["capture-pictures"],
};

/** Fills {port} beside {worktree} and {cwd}. */
const withPort = (argv, cwd, port) => fill(argv, cwd).map((a) => a.replaceAll("{port}", port));

export default defineTool({
  name: "Capture",
  description:
    "Run one of the project's captures, such as release-notice pictures: build the app, start it on this worktree's port, run the capture's setup and the capture against it, and stop it. " +
    "name: a capture from the project config. only: the items to capture (all when omitted). db: run on a database clone, fresh or the session's. " +
    "flags: switches the capture's config declares, each setting its variables for this call only, such as updateCommitted.",
  input: {
    name: arg("a capture the project config names"),
    only: z.array(arg("one item, e.g. a notice or notice/picture").refine((s) => !s.includes(","), "must not contain a comma")).optional(),
    db: z.enum(["fresh", "session"]).optional().describe("fresh: a clone of its own, released after; session: the clone this session holds, which LocalDb_Read and LocalDb_Write also use"),
    flags: z.array(arg("a flag the capture's config declares")).optional(),
  },
  meta,
  async command({ name, only, db, flags = [] }, ctx) {
    const captures = need(ctx.config, "captures");
    if (!captures[name]) throw new Error(`no capture ${name}; the project config names ${Object.keys(captures).join(", ")}`);
    // A capture runs the same app the App tools do, so it takes app's build, start and readiness unless it names its own.
    const { build, start, ready, readyTimeoutSec, seed, env: appEnv } = ctx.config.app ?? {};
    const c = { build, start, ready, readyTimeoutSec, seed, ...captures[name], env: { ...(appEnv ?? {}), ...(captures[name].env ?? {}) } };
    // A flag is the config's own: it names variables and their values, so an agent switches it on and sets nothing else.
    const declared = c.flags ?? {};
    const unknown = flags.filter((f) => !Object.hasOwn(declared, f));
    if (unknown.length) throw new Error(`capture ${name} declares no flag ${unknown.join(", ")}${Object.keys(declared).length ? `; it declares ${Object.keys(declared).join(", ")}` : ""}`);
    const env = { ...(c.env ?? {}), ...Object.assign({}, ...flags.map((f) => declared[f].env ?? {})) };
    if (Object.values(env).some((v) => typeof v !== "string")) throw new Error(`captures.${name}.env and its flags' env must map variable names to strings`);
    if (only?.length && !c.onlyEnv) throw new Error(`capture ${name} has no onlyEnv, so it always captures everything`);
    const port = await worktreePort(ctx);
    const argv = (key) => (c[key] ? withPort(c[key], ctx.cwd, port) : undefined);
    const plan = {
      port,
      build: argv("build"),
      start: argv("start") ?? need(c, "start"),
      ready: c.ready,
      readyTimeoutSec: c.readyTimeoutSec,
      // The seed goes only on a clone: with no db, the app reads a database the capture doesn't own.
      seed: db ? seedFiles(ctx, c.seed) : [],
      setup: argv("setup"),
      run: argv("run") ?? need(c, "run"),
      baseUrlEnv: need(c, "baseUrlEnv"),
      onlyEnv: c.onlyEnv,
      only,
      name: "capture",
    };
    if (plan.build) forgetBuild(ctx);
    const spec = { program: process.execPath, args: [path.join(PLUGIN_ROOT, "bin/with-app.mjs")], stdin: JSON.stringify(plan), env, timeoutMs: 60 * 60 * 1000 };
    // A capture builds and runs the app, so it shares the machine with other builds and runs and waits out a full suite.
    return sharingHeavy(await withDb(spec, db, ctx), ctx);
  },
});
