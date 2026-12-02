#!/usr/bin/env node
// The cleanup runner harness: reports what got past the doors, cleans each real item in a fresh no-shell session,
// has an independent evaluator judge each PR, merges or leaves it as review.modes.cleanup says, and turns evidenced
// findings into observations.
import { harnessCli } from "../lib/harness/cli.ts";
import { pickIds } from "../lib/rh.ts";
import { readConfig } from "../lib/config.ts";
import { cleanupSummary } from "../lib/cleanup/summary.ts";
import { runGate } from "../jobs/shared/gate.ts";
import { ship } from "../jobs/shared/ship.ts";
import { makeReport } from "../jobs/cleanup/report.ts";
import { triageReport } from "../jobs/cleanup/triage.ts";
import { line, planItems } from "../jobs/cleanup/plan.ts";
import { clean } from "../jobs/cleanup/clean.ts";
import { describe } from "../jobs/cleanup/describe.ts";
import { evaluate, evaluationComment } from "../jobs/cleanup/evaluate.ts";
import { commentOnPr, reviewMode } from "../jobs/shared/review.ts";
import { mergeWhenGreen } from "../jobs/shared/merge.ts";
import { observeFindings } from "../jobs/cleanup/observe-findings.ts";
import type { Harness, HarnessOptions, Io, Rh, RoundParams, RunLine } from "../lib/types.ts";
import type { CleanupCache } from "../lib/cleanup/types.ts";

export const meta = {
  why: "Runs a cleanup round with every git step in code, a fresh cleaner and an independent evaluator per item.",
  layer: "verify",
  takes: ["run-cleanup-round"],
};

export async function cleanup(rh: Rh, { prBase, only }: RoundParams): Promise<RunLine[]> {
  const { repo, round, base } = rh;
  const cache = rh.loadCache<CleanupCache>({ items: {} });

  if (!cache.report || !cache.triage) {
    const name = await rh.worktrees.freshName(`cleanup-${round}`);
    const checkout = await rh.worktrees.createDetached(name);
    try {
      cache.report ??= await makeReport(rh, { checkout });
      rh.saveCache(cache);
      cache.triage ??= await triageReport(rh, { report: cache.report, checkout, base });
      rh.saveCache(cache);
    } finally {
      if (!rh.keep) await rh.worktrees.remove(name);
    }
  }

  cache.plan ??= planItems({ triage: cache.triage, report: cache.report });
  rh.saveCache(cache);
  rh.rec.write("summary.md", cleanupSummary(rh, cache));

  for (const entry of pickIds(cache.plan, only)) {
    const done = cache.items[entry.id];
    const finished = done && done.outcome !== "error";
    const shipped = done?.pr;
    if (finished || shipped) continue;

    const log = line(entry);

    await rh.inWorktree(`cleanup-${entry.id}`, log, async (wt) => {
      log.clean = await clean(rh, { entry, wt, base });
      if (!log.clean.answer) return { outcome: "clean-failed", keep: true };
      if (log.clean.answer.outcome === "no-change" || !log.clean.changed) {
        return { outcome: "no-change", keep: log.clean.changed };
      }

      log.gate = await runGate(rh, { worktree: wt.path, base });
      if (!log.gate.pass) return { outcome: "gate-failed", keep: true };

      log.change = describe(entry, log.clean.answer);
      log.pr = await ship(rh, { wt, prBase, change: log.change });

      // The evaluator is cleanup's reviewer; review.modes.cleanup says whether it runs and whether its PASS merges.
      const mode = reviewMode(rh.cfg, "cleanup");
      if (mode === "manual") return { outcome: "pr-open" };

      log.evaluate = await evaluate(rh, { entry, cleaned: log.clean.answer, pr: log.pr, wt, base });
      await commentOnPr(rh, { pr: log.pr, cwd: wt.path, body: evaluationComment(log.evaluate) });
      if (log.evaluate.verdict === "INVALID") return { outcome: "evaluate-failed", keep: true };
      if (log.evaluate.verdict === "FAIL") return { outcome: "left-open" };
      if (mode === "advise") return { outcome: "approved" };

      log.merge = await mergeWhenGreen(rh, { pr: log.pr, cwd: wt.path });
      if (!log.merge.ok) return { outcome: "merge-failed", error: log.merge.error };

      return { outcome: "merged" };
    });

    cache.items[entry.id] = log;
    rh.saveCache(cache);
    observeFindings({ logs: [log], repo });
    rh.rec.write("summary.md", cleanupSummary(rh, cache));
  }

  return Object.values(cache.items);
}

/** The project's config, and the base from --base or cleanup.base. */
async function prepare(opts: HarnessOptions, io: Io) {
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  const cfg = readConfig(opts.repo);
  const base = opts.base ?? cfg.cleanup?.base ?? "origin/cleanup";
  return {
    cfg,
    base,
    prBase: cfg.cleanup?.prBase ?? base.replace(/^origin\//, ""),
    only: opts.only ?? [],
  };
}

export const harness: Harness = {
  name: "cleanup",
  usage: "report, triage, and one fresh cleaner and evaluator per real item",
  list: { flag: "--items", does: "clean only these triaged-real ids, in this order" },
  background: true,
  prepare,
  run: cleanup,
};

if (import.meta.main) process.exitCode = await harnessCli(harness, process.argv.slice(2));
