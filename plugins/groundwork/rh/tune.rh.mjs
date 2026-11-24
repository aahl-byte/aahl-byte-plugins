#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { harnessCli } from "../lib/harness.mjs";
import { readConfig } from "../lib/config.mjs";
import { tuneSummary } from "../lib/tune/summary.mjs";
import { runGate } from "../jobs/shared/gate.mjs";
import { ship } from "../jobs/shared/ship.mjs";
import { collect } from "../jobs/tune/collect.mjs";
import { classify } from "../jobs/tune/classify.mjs";
import { line, planClasses } from "../jobs/tune/plan.mjs";
import { build } from "../jobs/tune/build.mjs";
import { prove } from "../jobs/tune/prove.mjs";
import { describe } from "../jobs/tune/describe.mjs";

export const meta = { why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.", layer: "check", takes: [] };

const BUILD_ATTEMPTS = 2;

export async function tune(rh, { repo, base, prBase, only }) {
  const pending = await rh.step("pending", () => collect(rh, { repo }));
  const repeats = rh.cfg.observe?.repeatsBeforeConvert ?? 2;
  if (pending.length < repeats) return rh.log(`${pending.length} observations pending and a class needs ${repeats}, so there is nothing to convert`);
  const classes = await rh.step("classes", () => classify(rh, { pending, repo }));
  const plan = await rh.step("plan", () => planClasses({ classes, only }));

  for (const cls of plan) {
    await rh.inWorktree(`tune-${cls.id}`, line(cls), async (wt) => {
      let built;
      let failure = null;
      for (let attempt = 1; attempt <= BUILD_ATTEMPTS; attempt++) {
        built = wt.record("build", await build(rh, { cls, pending, worktree: wt.path, base, failure, attempt }));
        if (!built.answer) return wt.end("build-failed", { keep: true });
        if (built.answer.outcome === "question") return wt.end("question", { keep: built.changed });
        if (built.answer.outcome === "no-change" || !built.changed) return wt.end("no-change", { keep: built.changed });
        const proof = wt.record("prove", await prove(rh, { worktree: wt.path, rules: built.answer.rules ?? [] }));
        if (proof.pass) break;
        if (attempt === BUILD_ATTEMPTS) return wt.end("prove-failed", { keep: true });
        failure = proof.detail;
      }
      const gate = wt.record("gate", await runGate(rh, { worktree: wt.path, base }));
      if (!gate.pass) return wt.end("gate-failed", { keep: true });
      const change = wt.record("change", describe(cls, built.answer));
      wt.record("pr", await ship(rh, { worktree: wt.path, branch: wt.branch, prBase, change }));
      return wt.end("pr-open");
    });
  }
}

/** The config from the working tree; the base from --base, then worktrees.base, then gate.base. */
async function prepare(opts, io) {
  const cfg = readConfig(opts.repo);
  const base = opts.base ?? cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main";
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  return { cfg, base, prBase: base.replace(/^origin\//, ""), only: opts.classes ?? [] };
}

export const harness = {
  name: "tune",
  usage: "turn each mistake class seen twice into a fix proven on the real violation",
  list: { flag: "--classes", does: "build only these classes, in this order" },
  prepare,
  summary: tuneSummary,
  run: tune,
};

harnessCli(import.meta.url, harness);
