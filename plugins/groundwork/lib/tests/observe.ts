// Records each test-cost miss as a gate observation, so tune can turn a recurring one into a rule.
import fs from "node:fs";
import path from "node:path";
import { git, mainCheckout } from "../checkout.ts";
import type { GuardFailure } from "./guards.ts";
import type { SuiteRecord } from "./suites.ts";

interface Observation {
  at: string;
  source: "gate";
  key: string;
  branch?: string;
  sha?: string;
  file?: string;
  line?: number;
  rule: string;
  what: string;
  fix: string | null;
}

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

/** A suite that ran past its budget, filed against its slowest test. */
export function observeOverBudget(checkout: string, r: SuiteRecord): void {
  const slowest = r.slowest[0];
  append(checkout, {
    at: r.ts,
    source: "gate",
    key: `gate:${r.commit ?? "worktree"}:tests-budget-${r.suite}:${r.ts}`,
    ...where(checkout),
    ...(slowest?.file ? { file: slowest.file } : {}),
    rule: `tests-budget-${r.suite}`,
    what: `${r.suite} took ${Math.round(r.wallMs / 1000)}s of a ${Math.round(r.budgetMs / 1000)}s budget; slowest ${slowest ? `${slowest.name} at ${slowest.ms}ms` : "unknown"}`,
    fix: null,
  });
}

function where(checkout: string): { branch?: string; sha?: string } {
  const branch = git(checkout, ["branch", "--show-current"]);
  const sha = git(checkout, ["rev-parse", "--short", "HEAD"]);
  return { ...(branch ? { branch } : {}), ...(sha ? { sha } : {}) };
}

function append(checkout: string, o: Observation): void {
  const file = path.join(mainCheckout(checkout), ".groundwork/observations/gate.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(o)}\n`);
}
