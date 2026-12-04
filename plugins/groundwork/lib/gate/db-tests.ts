// Database tests: test files that need a real database, run through gate.testDb.command against a clone leased for
// the run, so code that reads SQL is proven against a database rather than against its own text.
import fs from "node:fs";
import path from "node:path";
import { HEAVY, underLock } from "../lock.ts";
import { gateEnv } from "../rh.ts";
import { runProgram } from "../sessions.ts";
import { lease, release } from "../tests/db.ts";
import type { Config } from "../types.ts";
import { fileMatcher } from "./test-files.ts";

export const DEFAULT_DB_TESTS = ["**/*.db.test.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"];
/** The env name every database test run carries the leased clone's URL in, whatever names tests.db.env adds. */
export const DB_URL_ENV = "GROUNDWORK_DB_URL";
const DEFAULT_TIMEOUT_SEC = 300;

/** Whether gate.testDb calls a file a database test; never, when the repo has no gate.testDb. */
export function dbTestMatcher(cfg: Config): (file: string) => boolean {
  if (!cfg.gate?.testDb) return () => false;
  return fileMatcher(cfg.gate.testDb.tests ?? DEFAULT_DB_TESTS);
}

/** Why database tests can't run with this config, or null when they can. */
export function dbTestsUnrunnable(cfg: Config): { message: string; fix: string } | null {
  if (!cfg.gate?.testDb?.command?.length) return { message: "gate.testDb.command is not set", fix: "set gate.testDb.command to the command that runs the database test files appended to it" };
  if (!cfg.tests?.db) return { message: "database tests need a clone, and tests.db is not set", fix: "configure tests.db so groundwork can lease a clone" };
  return null;
}

/** The database tests beside a changed .sql file: in its folder or that folder's __tests__. */
export function dbTestsBesideSql(checkout: string, cfg: Config, changed: string[]): string[] {
  const isDbTest = dbTestMatcher(cfg);
  const out = new Set<string>();
  for (const sql of changed.filter((f) => f.endsWith(".sql"))) {
    const dir = path.posix.dirname(sql);
    for (const folder of [dir, path.posix.join(dir, "__tests__")]) {
      const abs = path.join(checkout, folder);
      if (!fs.existsSync(abs)) continue;
      for (const name of fs.readdirSync(abs)) {
        const file = folder === "." ? name : `${folder}/${name}`;
        if (isDbTest(file)) out.add(file);
      }
    }
  }
  return [...out];
}

export interface DbRun {
  exit: number | null;
  output: string;
  timedOut: boolean;
}

/**
 * Leases a clone for the checkout, runs gate.testDb.command with `files` appended in `cwd`, sharing the heavy lock,
 * with the clone's env and its URL in GROUNDWORK_DB_URL, and releases the clone however the run went. A run past
 * gate.testDb.timeoutSec is stopped and reported as timed out.
 */
export async function runDbTests(checkout: string, cwd: string, cfg: Config, files: string[], base: string, env: Record<string, string | undefined> = {}): Promise<DbRun> {
  const testDb = cfg.gate!.testDb!;
  const timeoutSec = testDb.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const clone = lease(checkout, cfg.tests!.db!, process.pid);
  try {
    const [program, ...args] = underLock(HEAVY, [...testDb.command, ...files], { shared: true, timeoutSec });
    const r = await runProgram(program, args, {
      cwd,
      env: { ...gateEnv(cfg, base), ...env, ...clone.env, ...(clone.url ? { [DB_URL_ENV]: clone.url } : {}) },
      // The lock stops the run at timeoutSec; this backstop covers the wait for the lock as well.
      timeoutMs: (timeoutSec + (cfg.gate?.timeoutMin ?? 30) * 60) * 1000,
    });
    const output = `${r.stdout}\n${r.stderr}`;
    return { exit: r.exit, output, timedOut: r.timedOut || r.exit === 124 };
  } finally {
    release(checkout, cfg.tests!.db!, clone.identity);
  }
}
