import { z } from "zod";
import { arg, defineTool } from "../../lib/tool.mjs";
import { CONFIG_FILE } from "../../lib/config.mjs";
import { commandReport } from "../../lib/shape.mjs";

export const meta = {
  why: "Runs one of the project's named lint commands, narrowed by its filter, so an agent proves what a task asks it to lint without a shell.",
  layer: "check",
  takes: ["run-lint"],
};

const NAME = /^[a-z][a-z0-9-]*$/;

/** The project's `lint.<name>` entry: its argv, and the flag words that carry a filter when it takes one. */
function linterOf(config, name) {
  const linters = config.lint ?? {};
  if (!NAME.test(name) || !Object.hasOwn(linters, name) || !Array.isArray(linters[name].run)) {
    const known = Object.keys(linters);
    throw new Error(`no lint command "${name}" in ${CONFIG_FILE}; ${known.length ? `the project has ${known.join(", ")}` : 'add a "lint" section there (see the agent-tools README)'}`);
  }
  return linters[name];
}

/** The filter without the entry's `filterRelativeTo` folder, for a linter that matches paths relative to it. */
function relativeFilter(filter, dir) {
  if (typeof dir !== "string" || dir === "") return filter;
  const base = dir.replace(/^\.\//, "").replace(/\/+$/, "");
  const path = filter.replace(/^\.\//, "");
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : filter;
}

export default defineTool({
  name: "Lint",
  description:
    "Run one of the project's named lint commands, such as sql, and return its output. " +
    "name: the command's name from the project's lint section. filter: narrows the run to the files or routes the command's filter matches, for the commands that take one. " +
    "A linter that exits 0 may still print a verdict per file: read its lines for the file you changed.",
  input: {
    name: arg("a lint command named in the project's lint section, such as sql"),
    filter: arg("narrows the run, such as calendar/appointment/tags").optional(),
  },
  meta,
  readOnly: true,
  command({ name, filter }, ctx) {
    const { run, filter: filterArgs, filterRelativeTo } = linterOf(ctx.config, name);
    if (filter !== undefined && !Array.isArray(filterArgs)) throw new Error(`lint "${name}" takes no filter; its entry in ${CONFIG_FILE} has no "filter"`);
    const [program, ...args] = run;
    return { program, args: [...args, ...(filter === undefined ? [] : [...filterArgs, relativeFilter(filter, filterRelativeTo)])], timeoutMs: 15 * 60 * 1000 };
  },
  shape(result, { name, filter }, ctx) {
    const report = commandReport("Lint", result);
    const { emptyPattern } = linterOf(ctx.config, name);
    if (filter === undefined || !emptyPattern || result.exit !== 0) return report;
    if (!new RegExp(emptyPattern).test(`${result.stdout}\n${result.stderr}`)) return report;
    return { status: `Lint: no files matched the filter "${filter}"; nothing was linted`, failures: [], lines: report.lines, isError: true };
  },
});
