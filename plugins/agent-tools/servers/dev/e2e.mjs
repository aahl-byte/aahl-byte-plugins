import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { arg, defineTool, text, within } from "../../lib/tool.mjs";
import { fill, need } from "../../lib/config.mjs";
import { commandReport, lines, playwrightReport } from "../../lib/shape.mjs";
import { buildKey, buildReport, builtAlready, keepBuild } from "../../lib/build.mjs";
import { sharingHeavy, withDb } from "../../lib/lease.mjs";
import { worktreePort } from "../../lib/port.mjs";
import { PLUGIN_ROOT } from "../../lib/plugins.mjs";
import { workingTreeId } from "../../lib/tree.mjs";
import { keepPassed, passKey, passedBefore } from "../../lib/passed.mjs";

export const meta = {
  why: "Runs one Playwright spec on the worktree's own port, so parallel worktrees never share a server, and returns failures only.",
  layer: "test",
  takes: ["run-e2e"],
};

/** The project's e2e.env, the variables both the build and the specs run with, e.g. VERCEL_ENV. */
function runEnv(e2e) {
  const env = e2e.env ?? {};
  const bad = Object.entries(env).filter(([k, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== "string");
  if (bad.length) throw new Error(`e2e.env must map variable names to strings; fix ${bad.map(([k]) => k).join(", ")}`);
  return env;
}

/**
 * What a passing run is kept under: the exact tree, the spec, project and grep, the database it ran on, and the e2e
 * and app config. Null on the session's clone, whose data other calls change, or when git can't name the tree.
 */
function passKeyOf(ctx, { spec, project, grep, db }) {
  if (db === "session") return null;
  const tree = workingTreeId(ctx.cwd);
  return tree ? passKey([tree, spec, project ?? null, grep ?? null, db ?? null, ctx.config.e2e ?? null, ctx.config.app ?? null]) : null;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The spec run through the with-app runner, which starts the project's app on `port` first and stops it after. */
function withApp(ctx, port, playwright, env) {
  const app = need(ctx.config, "app");
  const plan = { port, start: need(app, "start").map((a) => a.replaceAll("{port}", port)), ready: app.ready, readyTimeoutSec: app.readyTimeoutSec, run: playwright, name: "spec" };
  return { program: process.execPath, args: [path.join(PLUGIN_ROOT, "bin/with-app.mjs")], stdin: JSON.stringify(plan), env: { ...(app.env ?? {}), ...env }, timeoutMs: 40 * 60 * 1000 };
}

export default defineTool({
  name: "E2E",
  description:
    "Run one Playwright spec file on this worktree's port and return the failed and flaky tests, each with file:line, project and error. " +
    "When the project configures an E2E build, it builds first unless its last build of this exact code is still the build output, so it needs no Build before it; a failed build ends the call with the build's errors. That build may skip type checks, so a green E2E proves behavior, and Check proves types. " +
    "spec: a spec file under the e2e directory, e.g. e2e/access.spec.ts. project: one Playwright project (all when omitted). grep: run only the tests whose title contains this text. " +
    "db: run the app and the spec on a database clone, fresh or the session's. A run that passed on this exact code before, with the same spec, project, grep and db, returns its report without running; a run on the session's clone always runs.",
  input: {
    spec: arg("a *.spec.ts file relative to the repo root"),
    project: arg("a Playwright project name").optional(),
    grep: text("run only the tests whose title contains this text").optional(),
    db: z.enum(["fresh", "session"]).optional().describe("fresh: a clone of its own, released after; session: the clone this session holds, which LocalDb_Read and LocalDb_Write also use"),
  },
  meta,
  readOnly: true,
  async command({ spec, project, grep, db }, ctx) {
    const e2e = need(ctx.config, "e2e");
    within(ctx.cwd, spec);
    const specDir = e2e.specDir ?? "e2e";
    if (!/\.spec\.[cm]?[jt]sx?$/.test(spec) || path.relative(specDir, spec).startsWith("..")) {
      throw new Error(`spec must be a *.spec.ts file under ${specDir}/`);
    }
    if (project && e2e.projects && !e2e.projects.includes(project)) throw new Error(`project must be one of ${e2e.projects.join(", ")}`);
    // The same spec on the same code passed before: its report stands, with nothing built or run.
    const key = passKeyOf(ctx, { spec, project, grep, db });
    const kept = key && passedBefore(ctx, "e2e", key);
    if (kept) {
      fs.writeFileSync(ctx.tmp("playwright.json"), kept.report);
      return { done: { exit: 0, stdout: "", stderr: "", cached: true } };
    }
    const port = await worktreePort(ctx);
    const env = runEnv(e2e);
    if (e2e.build) {
      const [buildProgram, ...buildArgs] = fill(e2e.build, ctx.cwd);
      const argv = [buildProgram, ...buildArgs];
      if (!builtAlready(ctx, buildKey(ctx, argv, env), e2e.buildOut)) {
        const built = await ctx.run({ program: buildProgram, args: buildArgs, env, timeoutMs: 15 * 60 * 1000 });
        keepBuild(ctx, built.exit === 0 ? buildKey(ctx, argv, env) : null, e2e.buildOut);
        if (built.exit !== 0) return { done: { ...built, step: "build" } };
      }
    }
    const [program, ...args] = need(ctx.config, "e2e.run");
    const playwright = [program, ...args, "--reporter=json", ...(project ? [`--project=${project}`] : []), ...(grep ? [`--grep=${escapeRegExp(grep)}`] : []), spec];
    const specEnv = { ...env, [e2e.portEnv ?? "E2E_PORT"]: port, PLAYWRIGHT_JSON_OUTPUT_NAME: ctx.tmp("playwright.json") };
    // A repo whose Playwright config starts no server has E2E start the app itself, and stop it after the spec.
    const run = e2e.startApp ? withApp(ctx, port, playwright, specEnv) : { program, args: playwright.slice(1), env: specEnv, timeoutMs: 40 * 60 * 1000 };
    return sharingHeavy(await withDb(run, db, ctx), ctx, { slot: "e2e" });
  },
  shape(result, input, ctx) {
    if (result.step === "build") return buildReport("E2E: build", result);
    const file = ctx.tmp("playwright.json");
    if (!fs.existsSync(file)) return commandReport("E2E", result);
    const text = fs.readFileSync(file, "utf8");
    const report = playwrightReport(JSON.parse(text), ctx.cwd);
    if (result.cached) return { ...report, status: `${report.status} (kept: it passed on this exact code before, so nothing ran)` };
    if (report.failures.length === 0 && result.exit !== 0) report.lines = [...lines(result.stderr), ...lines(result.stdout)].slice(-30);
    if (report.failures.length === 0 && result.exit === 0) {
      const key = passKeyOf(ctx, input);
      if (key) keepPassed(ctx, "e2e", key, { report: text });
    }
    return report;
  },
});
