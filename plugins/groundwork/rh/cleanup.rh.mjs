#!/usr/bin/env node
// The cleanup runner harness: reports what got past the doors, cleans each real item in a fresh no-shell session,
// has an independent evaluator judge each PR, and turns evidenced findings into observations.
import { harnessCli } from "../lib/harness.mjs";
import { readConfig, readConfigAt } from "../lib/config.mjs";
import { cleanupSummary } from "../lib/cleanup/summary.mjs";
import { runGate } from "../jobs/shared/gate.mjs";
import { ship } from "../jobs/shared/ship.mjs";
import { createCheckout, removeCheckout } from "../jobs/cleanup/checkout.mjs";
import { makeReport } from "../jobs/cleanup/report.mjs";
import { triageReport } from "../jobs/cleanup/triage.mjs";
import { line, planItems } from "../jobs/cleanup/plan.mjs";
import { clean } from "../jobs/cleanup/clean.mjs";
import { describe } from "../jobs/cleanup/describe.mjs";
import { evaluate } from "../jobs/cleanup/evaluate.mjs";
import { merge } from "../jobs/cleanup/merge.mjs";
import { observeFindings } from "../jobs/cleanup/observe-findings.mjs";

export const meta = { why: "Runs a cleanup round with every git step in code, a fresh cleaner and an independent evaluator per item.", layer: "verify", takes: ["run-cleanup-round"] };

export async function cleanup(rh, { repo, round, base, prBase, only }) {
  const checkout = await createCheckout(rh, { repo, base, round });
  let report, triage;
  try {
    report = await rh.step("report", () => makeReport(rh, { checkout }));
    triage = await rh.step("triage", () => triageReport(rh, { report, checkout, base }));
  } finally {
    await removeCheckout(rh, { repo, base, round });
  }
  const plan = await rh.step("plan", () => planItems({ triage, report, only }));

  const outcomes = [];
  for (const entry of plan) {
    const outcome = await rh.inWorktree(`cleanup-${entry.id}`, line(entry), async (wt) => {
      const cleaned = wt.record("clean", await clean(rh, { entry, worktree: wt.path, base }));
      if (!cleaned.answer) return wt.end("clean-failed", { keep: true });
      if (cleaned.answer.outcome === "no-change" || !cleaned.changed) return wt.end("no-change", { keep: cleaned.changed });
      const gate = wt.record("gate", await runGate(rh, { worktree: wt.path, base }));
      if (!gate.pass) return wt.end("gate-failed", { keep: true });
      const change = wt.record("change", describe(entry, cleaned.answer));
      const pr = wt.record("pr", await ship(rh, { worktree: wt.path, branch: wt.branch, prBase, change }));
      const verdict = wt.record("evaluate", await evaluate(rh, { entry, cleaned: cleaned.answer, pr, worktree: wt.path, base }));
      if (verdict.verdict !== "PASS") return wt.end("left-open");
      const merged = wt.record("merge", await merge(rh, { pr, worktree: wt.path }));
      return merged.ok ? wt.end("merged") : wt.end("merge-failed", { error: merged.error });
    });
    outcomes.push(outcome);
  }

  await observeFindings(rh, { outcomes, plan, repo });
}

/** The base from --base or the working tree's cleanup.base; the config as committed at that base. */
async function prepare(opts, io) {
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  const base = opts.base ?? readConfig(opts.repo).cleanup?.base ?? "origin/cleanup";
  const cfg = await readConfigAt(io, opts.repo, base);
  return { cfg, base, prBase: cfg.cleanup?.prBase ?? base.replace(/^origin\//, ""), only: opts.items ?? [] };
}

export const harness = {
  name: "cleanup",
  usage: "report, triage, and one fresh cleaner and evaluator per real item",
  list: { flag: "--items", does: "clean only these triaged-real ids, in this order" },
  prepare,
  summary: cleanupSummary,
  run: cleanup,
};

harnessCli(import.meta.url, harness);
