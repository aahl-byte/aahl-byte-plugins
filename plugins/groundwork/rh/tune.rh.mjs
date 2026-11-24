#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { each, harness, harnessCli, retry, stage } from "../lib/harness.mjs";
import { readConfig } from "../lib/config.mjs";
import { tuneSummary } from "../lib/tune/summary.mjs";
import gate from "../jobs/shared/gate.mjs";
import ship from "../jobs/shared/ship.mjs";
import collect from "../jobs/tune/collect.mjs";
import classify from "../jobs/tune/classify.mjs";
import plan, { line } from "../jobs/tune/plan.mjs";
import build from "../jobs/tune/build.mjs";
import prove from "../jobs/tune/prove.mjs";
import describe from "../jobs/tune/describe.mjs";

export const meta = { why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.", layer: "check", takes: [] };

const tune = harness("tune", {
  why: meta.why,
  params: ["base", "prBase", "only"],
  prepare,
  summary: tuneSummary,
  stages: [
    stage("survey", [collect, classify, plan]),
    stage("build", each("plan", { as: "cls", worktree: "tune", line, done: "pr-open", gives: "outcomes" }, [retry(2, [build, prove]), gate, describe, ship])),
  ],
});
export default tune;

/** The config from the working tree; the base from --base, then worktrees.base, then gate.base. */
async function prepare(opts, io) {
  const cfg = readConfig(opts.repo);
  const base = opts.base ?? cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main";
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  return { cfg, base, prBase: base.replace(/^origin\//, ""), only: opts.classes ?? [] };
}

harnessCli(import.meta.url, tune, {
  usage: "turn each mistake class seen twice into a fix proven on the real violation",
  list: { flag: "--classes", does: "build only these classes, in this order" },
});
