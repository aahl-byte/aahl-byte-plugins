// Records each test-cost miss as a gate observation, so tune can turn a recurring one into a rule.
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import { ledgerFile, originFromEnv } from "../observe/ledger.ts";
import type { GuardFailure } from "./guards.ts";
import type { SuiteRecord } from "./suites.ts";
import type { Observation } from "../tune/types.ts";


/** A guard that refused an added line. */
export function observeGuard(checkout: string, f: GuardFailure, at: Date): void {
  const sha = git(checkout, ["rev-parse", "--short", "HEAD"]) ?? "worktree";
  append(checkout, {
    at: at.toISOString(),
    source: "gate",
    key: `gate:${sha}:tests-${f.guard}:${f.file}:${f.line}`,
    ...where(checkout),
    file: f.file,
    line: f.line,
    rule: `tests-${f.guard}`,
    what: `added without a reason: ${f.text}`,
    fix: f.fix,
  });
}

/**
 * A suite that ran past one of its lines, filed against its slowest test: `tests-soft-budget` (the run passed, and it
 * calls for the suite's optimizer) or `tests-hard-budget` (the run failed).
 */
export function observeOverBudget(checkout: string, r: SuiteRecord, line: "soft" | "hard"): void {
  const slowest = r.slowest[0];
  const limit = line === "soft" ? r.budgetMs : (r.hardBudgetMs ?? r.budgetMs);
  append(checkout, {
    at: r.ts,
    source: "gate",
    key: `gate:${r.commit ?? "worktree"}:tests-${line}-budget:${r.suite}:${r.ts}`,
    ...where(checkout),
    ...(slowest?.file ? { file: slowest.file } : {}),
    rule: `tests-${line}-budget`,
    what: `${r.suite} took ${Math.round(r.wallMs / 1000)}s against its ${Math.round(limit / 1000)}s ${line} line; slowest ${slowest ? `${slowest.name} at ${slowest.ms}ms` : "unknown"}`,
    fix: null,
  });
}

function where(checkout: string): { branch?: string; sha?: string } {
  const branch = git(checkout, ["branch", "--show-current"]);
  const sha = git(checkout, ["rev-parse", "--short", "HEAD"]);
  return { ...(branch ? { branch } : {}), ...(sha ? { sha } : {}) };
}

/** Appends the miss, with the pipeline origin of the session that ran the tests when there is one. */
function append(checkout: string, o: Observation): void {
  const file = ledgerFile(checkout, "gate");
  const origin = originFromEnv();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(origin ? { ...o, ref: { ...o.ref, origin } } : o)}\n`);
}
