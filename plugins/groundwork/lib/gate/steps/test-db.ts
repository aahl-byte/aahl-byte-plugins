// The testDb step: the database tests a change reaches run against a leased clone, so SQL the change touches is
// executed by a test rather than only read.
import fs from "node:fs";
import path from "node:path";
import type { Change } from "../../diff.ts";
import { tail } from "../../rh.ts";
import type { Config } from "../../types.ts";
import { dbTestMatcher, dbTestsBesideSql, dbTestsUnrunnable, runDbTests } from "../db-tests.ts";
import { changeGraph, importersOf } from "../imports.ts";
import type { ChangeStep } from "./index.ts";

/**
 * The database tests the change reaches: each changed one, each one importing a changed file directly or through
 * others, following code that names a file such as a .sql by its path, and each one beside a changed .sql.
 */
export function dbTestsReached(checkout: string, cfg: Config, change: Change): string[] {
  const isDbTest = dbTestMatcher(cfg);
  const graph = changeGraph(checkout, change, cfg.gate?.relatedTest?.linked);
  const reached = new Set(change.files.filter(isDbTest));
  for (const file of change.files) {
    for (const importer of importersOf(graph, file, { types: true, links: "file" }).keys()) if (isDbTest(importer)) reached.add(importer);
  }
  for (const test of dbTestsBesideSql(checkout, cfg, change.files)) reached.add(test);
  return [...reached].filter((f) => fs.existsSync(path.join(checkout, f))).sort();
}

export const testDb: ChangeStep = async ({ checkout, cfg, change, opts }) => {
  const unrunnable = dbTestsUnrunnable(cfg);
  if (unrunnable) return [{ rule: "testDb", ...unrunnable }];
  const tests = dbTestsReached(checkout, cfg, change);
  if (!tests.length) return { skipped: "no database test the change reaches" };
  const run = await runDbTests(checkout, checkout, cfg, tests, opts.base, { FORCE_COLOR: "0" });
  if (run.exit === 0 && !run.timedOut) return [];
  const how = run.timedOut ? `ran past gate.testDb.timeoutSec` : run.exit === null ? "could not start" : `exited ${run.exit}`;
  return [
    {
      rule: "testDb",
      file: tests[0],
      message: `${tests.length} database test file${tests.length === 1 ? "" : "s"} the change reaches (${tests.join(", ")}) ${how} against a leased clone:\n${tail(run.output, 40)}`,
      fix: run.timedOut ? "make the database tests cheaper, or raise gate.testDb.timeoutSec" : "fix what the database tests report above",
    },
  ];
};
