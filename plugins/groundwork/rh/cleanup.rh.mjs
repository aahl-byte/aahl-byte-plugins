#!/usr/bin/env node
// The cleanup runner harness: reports what got past the doors, cleans each real item in a fresh no-shell session,
// has an independent evaluator judge each PR, and turns evidenced findings into observations.
import { each, harness, harnessCli, stage } from "../lib/harness.mjs";
import { readConfig, readConfigAt } from "../lib/config.mjs";
import { cleanupSummary } from "../lib/cleanup/summary.mjs";
import gate from "../jobs/shared/gate.mjs";
import ship from "../jobs/shared/ship.mjs";
import checkout from "../jobs/cleanup/checkout.mjs";
import report from "../jobs/cleanup/report.mjs";
import triage from "../jobs/cleanup/triage.mjs";
import plan, { line } from "../jobs/cleanup/plan.mjs";
import clean from "../jobs/cleanup/clean.mjs";
import describe from "../jobs/cleanup/describe.mjs";
import evaluate from "../jobs/cleanup/evaluate.mjs";
import merge from "../jobs/cleanup/merge.mjs";
import observeFindings from "../jobs/cleanup/observe-findings.mjs";

export const meta = { why: "Runs a cleanup round with every git step in code, a fresh cleaner and an independent evaluator per item.", layer: "verify", takes: ["run-cleanup-round"] };

const cleanup = harness("cleanup", {
  why: meta.why,
  params: ["base", "prBase", "only"],
  prepare,
  summary: cleanupSummary,
  stages: [
    stage("survey", [checkout, report, triage, plan]),
    stage("clean", each("plan", { as: "entry", worktree: "cleanup", line, done: "merged", gives: "outcomes" }, [clean, gate, describe, ship, evaluate, merge])),
    stage("learn", [observeFindings]),
  ],
});
export default cleanup;

/** The base from --base or the working tree's cleanup.base; the config as committed at that base. */
async function prepare(opts, io) {
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  const base = opts.base ?? readConfig(opts.repo).cleanup?.base ?? "origin/cleanup";
  const cfg = await readConfigAt(io, opts.repo, base);
  return { cfg, base, prBase: cfg.cleanup?.prBase ?? base.replace(/^origin\//, ""), only: opts.items ?? [] };
}

harnessCli(import.meta.url, cleanup, {
  usage: "report, triage, and one fresh cleaner and evaluator per real item",
  list: { flag: "--items", does: "clean only these triaged-real ids, in this order" },
});
