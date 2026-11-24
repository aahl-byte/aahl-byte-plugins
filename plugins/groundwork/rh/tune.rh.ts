#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { harnessCli } from "../lib/harness.ts";
import { pickIds } from "../lib/rh.ts";
import { readConfig } from "../lib/config.ts";
import { tuneSummary } from "../lib/tune/summary.ts";
import { runGate } from "../jobs/shared/gate.ts";
import { ship } from "../jobs/shared/ship.ts";
import { collect } from "../jobs/tune/collect.ts";
import { classify } from "../jobs/tune/classify.ts";
import { line } from "../jobs/tune/plan.ts";
import { build } from "../jobs/tune/build.ts";
import { prove } from "../jobs/tune/prove.ts";
import { describe } from "../jobs/tune/describe.ts";
import type { Harness, HarnessOptions, Io, Rh, RunLine } from "../lib/types.ts";
import type { Built, Proof, TuneCache } from "../lib/tune/types.ts";

type Params = { base: string; prBase: string; only: string[] };

export const meta = {
  why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};

const BUILD_ATTEMPTS = 2;

export async function tune(rh: Rh, { repo, base, prBase, only }: Params & { repo: string }): Promise<RunLine[]> {
  const cache = rh.loadCache<TuneCache>({ items: {} });

  cache.pending ??= await collect(rh, { repo });
  rh.saveCache(cache);
  const pending = cache.pending;
  const repeats = rh.cfg.observe?.repeatsBeforeConvert ?? 2;
  if (pending.length < repeats) {
    rh.rec.write("summary.md", tuneSummary(rh, cache));
    rh.log(`${pending.length} observations pending and a class needs ${repeats}; nothing to convert`);
    return [];
  }

  cache.classes ??= await classify(rh, { pending, repo });
  rh.saveCache(cache);
  rh.rec.write("summary.md", tuneSummary(rh, cache));

  for (const cls of pickIds(cache.classes.classes, only)) {
    const done = cache.items[cls.id];
    const finished = done && done.outcome !== "error";
    const shipped = done?.pr;
    if (finished || shipped) continue;

    const log = line(cls);

    await rh.inWorktree(`tune-${cls.id}`, log, async (wt) => {
      let failure: string | null = null;

      for (let attempt = 1; ; attempt++) {
        const built: Built = await build(rh, { cls, pending, worktree: wt.path, base, failure, attempt });
        log.build = built;
        if (!built.answer) return { outcome: "build-failed", keep: true };
        if (built.answer.outcome === "question") return { outcome: "question", keep: built.changed };
        if (built.answer.outcome === "no-change" || !built.changed) {
          return { outcome: "no-change", keep: built.changed };
        }

        const proof: Proof = await prove(rh, { worktree: wt.path, rules: built.answer.rules ?? [] });
        log.prove = proof;
        if (!proof.pass) {
          if (attempt === BUILD_ATTEMPTS) return { outcome: "prove-failed", keep: true };
          failure = proof.detail ?? "a rule failed its proof";
          continue;
        }

        log.gate = await runGate(rh, { worktree: wt.path, base });
        if (!log.gate.pass) return { outcome: "gate-failed", keep: true };

        log.change = describe(cls, built.answer);
        log.pr = await ship(rh, { worktree: wt.path, branch: wt.branch, prBase, change: log.change });

        return { outcome: "pr-open" };
      }
    });

    cache.items[cls.id] = log;
    rh.saveCache(cache);
    rh.rec.write("summary.md", tuneSummary(rh, cache));
  }

  return Object.values(cache.items);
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
  run: tune,
};

harnessCli(import.meta.url, harness);
