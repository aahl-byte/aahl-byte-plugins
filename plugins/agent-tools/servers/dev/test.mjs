import fs from "node:fs";
import { z } from "zod";
import { arg, defineTool, within } from "../../lib/tool.mjs";
import { need } from "../../lib/config.mjs";
import { sharingHeavy, withDb } from "../../lib/lease.mjs";
import { commandReport, jestReport, lines, vitestReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Runs the unit tests and returns only the failures with file:line, so an agent reads what broke instead of pages of passing output.",
  layer: "test",
  takes: ["run-unit-tests"],
};

/** Per runner: the flags that write its JSON report to `out`, how it takes test files, and how its report reads. */
const RUNNERS = {
  vitest: {
    reportArgs: (out) => ["--reporter=json", `--outputFile=${out}`],
    fileArgs: (files) => files,
    report: vitestReport,
  },
  jest: {
    reportArgs: (out) => ["--json", `--outputFile=${out}`, "--testLocationInResults"],
    // Jest reads bare arguments as path regexes; --runTestsByPath takes them as the files named.
    fileArgs: (files, related) => (related || !files.length ? files : ["--runTestsByPath", ...files]),
    report: jestReport,
  },
};

export const WHOLE_SUITE_REFUSAL =
  "the harness runs the whole suite at its gate, so Test runs only what an edit touched: name the test files your edit touched in files, or the source files it touched with related: true";

/** The devpipe roles' sessions are gated by devpipe's harness, which runs the whole suite itself. */
const harnessRunsSuite = (role) => Boolean(role?.startsWith("devpipe-"));

/** test.runner from the project config, vitest when unset. */
function runnerOf(config) {
  const name = config.test?.runner ?? "vitest";
  if (!RUNNERS[name]) throw new Error(`test.runner is "${name}"; use one of ${Object.keys(RUNNERS).join(", ")}`);
  return { name, ...RUNNERS[name] };
}

export default defineTool({
  name: "Test",
  description:
    "Run the project's unit tests (vitest, or jest when the project config says so) and return only the failures, each as file:line, test name and assertion message. " +
    "files: test files to run, relative to the repo root (all tests when empty; a devpipe session must name the files its edit touched, since devpipe's harness runs the whole suite at its gate). related: treat files as source files and run the tests that import them. " +
    "db: run them on a database clone, fresh or the session's.",
  input: {
    files: z.array(arg("a path relative to the repo root")).optional(),
    related: z.boolean().optional().describe("run the tests related to these source files"),
    db: z.enum(["fresh", "session"]).optional().describe("fresh: a clone of its own, released after; session: the clone this session holds, which LocalDb_Read and LocalDb_Write also use"),
  },
  meta,
  readOnly: true,
  async command({ files = [], related = false, db }, ctx) {
    if (!files.length && harnessRunsSuite(ctx.role)) throw new Error(WHOLE_SUITE_REFUSAL);
    for (const f of files) within(ctx.cwd, f);
    if (related && !files.length) throw new Error("related needs at least one file");
    const runner = runnerOf(ctx.config);
    const [program, ...args] = need(ctx.config, related ? "test.related" : "test.run");
    const spec = {
      program,
      args: [...args, ...runner.reportArgs(ctx.tmp(`${runner.name}.json`)), ...runner.fileArgs(files, related)],
      timeoutMs: 15 * 60 * 1000,
    };
    return sharingHeavy(await withDb(spec, db, ctx), ctx);
  },
  shape(result, _input, ctx) {
    const runner = runnerOf(ctx.config);
    const file = ctx.tmp(`${runner.name}.json`);
    if (!fs.existsSync(file)) return commandReport("Test", result);
    const report = runner.report(JSON.parse(fs.readFileSync(file, "utf8")), ctx.cwd);
    if (report.failures.length === 0 && result.exit !== 0) report.lines = [...lines(result.stderr), ...lines(result.stdout)].slice(-20);
    return report;
  },
});
