#!/usr/bin/env node
// The cleanup runner harness: reports what got past the doors, cleans each real item in a fresh no-shell session,
// has an independent evaluator judge each PR, and turns evidenced findings into observations.
import { harnessCli } from "../lib/harness.ts";
import { readConfig, readConfigAt } from "../lib/config.ts";
import { cleanupSummary } from "../lib/cleanup/summary.ts";
import { runGate } from "../jobs/shared/gate.ts";
import { ship } from "../jobs/shared/ship.ts";
import { createCheckout, removeCheckout } from "../jobs/cleanup/checkout.ts";
import { makeReport } from "../jobs/cleanup/report.ts";
import { triageReport } from "../jobs/cleanup/triage.ts";
import { line, planItems } from "../jobs/cleanup/plan.ts";
import { clean } from "../jobs/cleanup/clean.ts";
import { describe } from "../jobs/cleanup/describe.ts";
import { evaluate } from "../jobs/cleanup/evaluate.ts";
import { merge } from "../jobs/cleanup/merge.ts";
import { observeFindings } from "../jobs/cleanup/observe-findings.ts";
import type { Harness, HarnessOptions, Io, Rh } from "../lib/types.ts";
import type { CleanupLine, Report, Triage } from "../lib/cleanup/types.ts";

type Params = { base: string; prBase: string; only: string[] };

export const meta = {
  why: "Runs a cleanup round with every git step in code, a fresh cleaner and an independent evaluator per item.",
  layer: "verify",
  takes: ["run-cleanup-round"],
};

export async function cleanup(
  rh: Rh,
  { repo, round, base, prBase, only }: Params & { repo: string; round: string }
): Promise<void> {
  const checkout = await createCheckout(rh, { repo, base, round });
  let report: Report;
  let triage: Triage;
  try {
    report = await rh.step("report", () => makeReport(rh, { checkout }));
    triage = await rh.step("triage", () => triageReport(rh, { report, checkout, base }));
  } finally {
    await removeCheckout(rh, { repo, base, round });
  }

  const plan = await rh.step("plan", () => planItems({ triage, report, only }));

  // Each item's log becomes its line in .groundwork/rounds/cleanup/runs.jsonl. inWorktree adds the worktree,
  // the outcome and the finish time, and writes it however the item ends. For example:
  //
  // {
  //   "ts": "2026-11-23T06:24:01Z",
  //   "round": "round-0",
  //   "item": "seed-stale-disables",
  //   "kind": "seed",
  //   "title": "Two eslint-disable comments disable nothing",
  //   "size": { "files": 1, "lines": 2 },
  //   "triage": { "verdict": "real", "reason": "...", "plan": "Drop the two directives from src/db/index.ts." },
  //   "branch": "cleanup-seed-stale-disables",
  //   "worktree": ".claude/worktrees/cleanup-seed-stale-disables",
  //   "clean": {
  //     "answer": { "outcome": "changed", "behavior": "Check: ok ...", ... },
  //     "session": { "costUsd": 0.19, ... },
  //     "changed": true
  //   },
  //   "gate": { "pass": true, "ms": 27484, "tail": "check: pass" },
  //   "change": { "subject": "chore(db): drop two unused no-var eslint-disable directives", ... },
  //   "pr": "https://github.com/example/app/pull/170",
  //   "evaluate": {
  //     "answer": { "verdict": "PASS", "findings": [], ... },
  //     "verdict": "PASS",
  //     "session": { "costUsd": 0.67, ... }
  //   },
  //   "merge": { "ok": true },
  //   "outcome": "merged",
  //   "finished": "2026-11-23T06:31:40Z"
  // }
  //
  // The whole line is in examples/records/rounds/cleanup/runs.jsonl.
  const logs: CleanupLine[] = [];
  for (const entry of plan) {
    const log = line(entry);

    await rh.inWorktree(`cleanup-${entry.id}`, log, async (wt) => {
      log.clean = await clean(rh, { entry, worktree: wt.path, base });
      if (!log.clean.answer) return wt.end("clean-failed", { keep: true });
      if (log.clean.answer.outcome === "no-change" || !log.clean.changed) {
        return wt.end("no-change", { keep: log.clean.changed });
      }

      log.gate = await runGate(rh, { worktree: wt.path, base });
      if (!log.gate.pass) return wt.end("gate-failed", { keep: true });

      log.change = describe(entry, log.clean.answer);
      log.pr = await ship(rh, { worktree: wt.path, branch: wt.branch, prBase, change: log.change });

      log.evaluate = await evaluate(rh, {
        entry,
        cleaned: log.clean.answer,
        pr: log.pr,
        worktree: wt.path,
        base,
      });
      if (log.evaluate.verdict !== "PASS") return wt.end("left-open");

      log.merge = await merge(rh, { pr: log.pr, worktree: wt.path });
      if (!log.merge.ok) return wt.end("merge-failed", { error: log.merge.error });

      return wt.end("merged");
    });

    logs.push(log);
  }

  await observeFindings({ logs, plan, repo });
}

/** The base from --base or the working tree's cleanup.base; the config as committed at that base. */
async function prepare(opts: HarnessOptions, io: Io) {
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  const base = opts.base ?? readConfig(opts.repo).cleanup?.base ?? "origin/cleanup";
  const cfg = await readConfigAt(io, opts.repo, base);
  return {
    cfg,
    base,
    prBase: cfg.cleanup?.prBase ?? base.replace(/^origin\//, ""),
    only: opts.items ?? [],
  };
}

export const harness: Harness<Params> = {
  name: "cleanup",
  usage: "report, triage, and one fresh cleaner and evaluator per real item",
  list: { flag: "--items", does: "clean only these triaged-real ids, in this order" },
  prepare,
  summary: cleanupSummary,
  run: cleanup,
};

harnessCli(import.meta.url, harness);
