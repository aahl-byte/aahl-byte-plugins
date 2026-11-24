#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { harnessCli } from "../lib/harness.ts";
import { readConfig } from "../lib/config.ts";
import { tuneSummary } from "../lib/tune/summary.ts";
import { runGate } from "../jobs/shared/gate.ts";
import { ship } from "../jobs/shared/ship.ts";
import { collect } from "../jobs/tune/collect.ts";
import { classify } from "../jobs/tune/classify.ts";
import { line, planClasses } from "../jobs/tune/plan.ts";
import { build } from "../jobs/tune/build.ts";
import { prove } from "../jobs/tune/prove.ts";
import { describe } from "../jobs/tune/describe.ts";
import type { Harness, HarnessOptions, Io, Rh } from "../lib/types.ts";
import type { Built, Proof } from "../lib/tune/types.ts";

type Params = { base: string; prBase: string; only: string[] };

export const meta = {
  why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};

const BUILD_ATTEMPTS = 2;

export async function tune(rh: Rh, { repo, base, prBase, only }: Params & { repo: string }): Promise<void> {
  const pending = await rh.step("pending", () => collect(rh, { repo }));
  const repeats = rh.cfg.observe?.repeatsBeforeConvert ?? 2;
  if (pending.length < repeats) {
    return rh.log(`${pending.length} observations pending and a class needs ${repeats}; nothing to convert`);
  }

  const classes = await rh.step("classes", () => classify(rh, { pending, repo }));
  const plan = await rh.step("plan", () => planClasses({ classes, only }));

  // Each class's log becomes its line in .groundwork/rounds/tune/runs.jsonl. inWorktree adds the worktree,
  // the outcome and the finish time, and writes it however the class ends. For example:
  //
  // {
  //   "ts": "2026-11-28T10:14:52Z",
  //   "round": "round-3",
  //   "class": "tsconfig-rewrite",
  //   "fix": "gate-rule",
  //   "observations": [
  //     "gate:3f2a9c1:tsconfig-untouched:tsconfig.json",
  //     "gate:8b41d07:tsconfig-untouched:tsconfig.json"
  //   ],
  //   "branch": "tune-tsconfig-rewrite",
  //   "worktree": ".claude/worktrees/tune-tsconfig-rewrite",
  //   "build": {
  //     "answer": { "outcome": "built", "rules": ["tsconfig-untouched"], ... },
  //     "session": { "costUsd": 0.41, ... },
  //     "changed": true
  //   },
  //   "prove": { "pass": true, "rules": [{ "id": "tsconfig-untouched", "pass": true }] },
  //   "gate": { "pass": true, "ms": 41200, "tail": "check: pass" },
  //   "change": { "subject": "chore(rules): fail a change that edits tsconfig.json", ... },
  //   "pr": "https://github.com/example/app/pull/1",
  //   "outcome": "pr-open",
  //   "finished": "2026-11-28T10:19:07Z"
  // }
  //
  // The whole line is in examples/records/rounds/tune/runs.jsonl.
  for (const cls of plan) {
    const log = line(cls);

    await rh.inWorktree(`tune-${cls.id}`, log, async (wt) => {
      let failure: string | null = null;

      for (let attempt = 1; ; attempt++) {
        const built: Built = await build(rh, { cls, pending, worktree: wt.path, base, failure, attempt });
        log.build = built;
        if (!built.answer) return wt.end("build-failed", { keep: true });
        if (built.answer.outcome === "question") return wt.end("question", { keep: built.changed });
        if (built.answer.outcome === "no-change" || !built.changed) {
          return wt.end("no-change", { keep: built.changed });
        }

        const proof: Proof = await prove(rh, { worktree: wt.path, rules: built.answer.rules ?? [] });
        log.prove = proof;
        if (!proof.pass) {
          if (attempt === BUILD_ATTEMPTS) return wt.end("prove-failed", { keep: true });
          failure = proof.detail ?? "a rule failed its proof";
          continue;
        }

        log.gate = await runGate(rh, { worktree: wt.path, base });
        if (!log.gate.pass) return wt.end("gate-failed", { keep: true });

        log.change = describe(cls, built.answer);
        log.pr = await ship(rh, { worktree: wt.path, branch: wt.branch, prBase, change: log.change });

        return wt.end("pr-open");
      }
    });
  }
}

/** The config from the working tree; the base from --base, then worktrees.base, then gate.base. */
async function prepare(opts: HarnessOptions, io: Io) {
  const cfg = readConfig(opts.repo);
  const base = opts.base ?? cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main";
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  return { cfg, base, prBase: base.replace(/^origin\//, ""), only: opts.classes ?? [] };
}

export const harness: Harness<Params> = {
  name: "tune",
  usage: "turn each mistake class seen twice into a fix proven on the real violation",
  list: { flag: "--classes", does: "build only these classes, in this order" },
  prepare,
  summary: tuneSummary,
  run: tune,
};

harnessCli(import.meta.url, harness);
