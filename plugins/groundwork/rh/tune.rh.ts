#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { harnessCli } from "../lib/harness/cli.ts";
import { hasChanges, pickIds } from "../lib/rh.ts";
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
import { changedRules, installRules, stageRules } from "../jobs/tune/rules.ts";
import type { Changed, Harness, HarnessOptions, Io, Rh, RoundParams, RunLine } from "../lib/types.ts";
import type { BuildAnswer, Proof, TuneCache } from "../lib/tune/types.ts";

export const meta = {
  why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};

const BUILD_ATTEMPTS = 2;

export async function tune(rh: Rh, { prBase, only }: RoundParams): Promise<RunLine[]> {
  const { repo, base } = rh;
  const cache = rh.loadCache<TuneCache>({ items: {} });

  const sinceDays = rh.cfg.observe?.sinceDays ?? 30;
  cache.pending ??= await collect(rh, { repo, sinceDays });
  rh.saveCache(cache);
  const pending = cache.pending;
  const repeats = rh.cfg.observe?.repeatsBeforeConvert ?? 2;
  if (pending.length < repeats) {
    rh.rec.write("summary.md", tuneSummary(rh, cache, repeats));
    rh.log(`${pending.length} observations pending and a class needs ${repeats}; nothing to convert`);
    return [];
  }

  cache.classes ??= await classify(rh, { pending, repo, repeats });
  rh.saveCache(cache);
  rh.rec.write("summary.md", tuneSummary(rh, cache, repeats));

  for (const cls of pickIds(cache.classes.classes, only)) {
    const done = cache.items[cls.id];
    const finished = done && done.outcome !== "error";
    const shipped = done?.pr;
    if (finished || shipped) continue;

    const log = line(cls);

    await rh.inWorktree(`tune-${cls.id}`, log, async (wt) => {
      let failure: string | null = null;
      const staged = stageRules(repo, wt.path);

      for (let attempt = 1; attempt <= BUILD_ATTEMPTS; attempt++) {
        const built: Changed<BuildAnswer> = await build(rh, { cls, pending, wt, base, failure, attempt });
        log.build = built;
        const changed = built.changed || changedRules(repo, wt.path).length > 0;
        if (!built.answer) return { outcome: "build-failed", keep: true };
        if (built.answer.outcome === "question") return { outcome: "question", keep: changed };
        if (built.answer.outcome === "no-change" || !changed) {
          return { outcome: "no-change", keep: changed };
        }

        const proof: Proof = await prove(rh, { worktree: wt.path, rules: built.answer.rules ?? [], dir: staged });
        log.prove = proof;
        if (!proof.pass) {
          failure = proof.detail;
          continue;
        }

        log.gate = await runGate(rh, { worktree: wt.path, base });
        if (!log.gate.pass) return { outcome: "gate-failed", keep: true };

        // Proven rules go live before the PR, which carries only the repo's own changes.
        log.installed = installRules(repo, wt.path);
        if (!(await hasChanges(rh.io, wt.path))) return { outcome: "rules-installed" };

        log.change = describe(cls, built.answer);
        log.pr = await ship(rh, { wt, prBase, change: log.change });

        return { outcome: "pr-open" };
      }
      return { outcome: "prove-failed", keep: true };
    });

    cache.items[cls.id] = log;
    rh.saveCache(cache);
    rh.rec.write("summary.md", tuneSummary(rh, cache, repeats));
  }

  return Object.values(cache.items);
}

/** The config from the working tree; the base from --base, then worktrees.base, then gate.base. */
async function prepare(opts: HarnessOptions, io: Io) {
  const cfg = readConfig(opts.repo);
  const base = opts.base ?? cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main";
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  return { cfg, base, prBase: base.replace(/^origin\//, ""), only: opts.only ?? [] };
}

export const harness: Harness = {
  name: "tune",
  usage: "turn each mistake class seen twice into a fix proven on the real violation",
  list: { flag: "--classes", does: "build only these classes, in this order" },
  prepare,
  run: tune,
};

if (import.meta.main) process.exitCode = await harnessCli(harness, process.argv.slice(2));
