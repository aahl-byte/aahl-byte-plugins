#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { harnessCli } from "../lib/harness/cli.ts";
import { MINUTE, eachLimit, lane, pickIds } from "../lib/rh.ts";
import { readConfig } from "../lib/config.ts";
import { tuneSummary } from "../lib/tune/summary.ts";
import { LOCAL, shipTarget } from "../jobs/shared/ship.ts";
import { collect } from "../jobs/tune/collect.ts";
import { classify } from "../jobs/tune/classify.ts";
import { line } from "../jobs/tune/plan.ts";
import { buildClass, settled } from "../jobs/tune/class.ts";
import { syncHeldRules } from "../lib/rules/pending.ts";
import type { Harness, HarnessOptions, Io, Rh, RoundParams, RunLine } from "../lib/types.ts";
import type { TuneCache } from "../lib/tune/types.ts";

export const meta = {
  why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};


export async function tune(rh: Rh, { prBase, only }: RoundParams): Promise<RunLine[]> {
  const { repo } = rh;
  const cache = rh.loadCache<TuneCache>({ items: {} });

  // Rules held for a PR go live once it merges, and are dropped once it closes, whoever merged or closed it.
  for (const s of await syncHeldRules(repo, (pr) => prState(rh, pr, prBase))) {
    if (s.did !== "waiting") rh.log(`rules held for ${s.pr}: ${s.did} ${s.files.join(", ")}`);
  }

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

  const open = pickIds(cache.classes.classes, only).filter((cls) => !settled(cache.items[cls.id]));
  // Classes that write rules take turns, so each stages the rules the one before it installed.
  const rulesLane = lane();
  const target = shipTarget(rh, prBase);
  await eachLimit(open, rh.cfg.tune?.concurrency ?? 3, async (cls) => {
    const run = () => buildClass(rh, { cls, pending, log: line(cls), stem: `tune-${cls.id}`, kind: `tune.${cls.fix.kind}`, rules: true, target });
    cache.items[cls.id] = cls.fix.kind === "gate-rule" ? await rulesLane(run) : await run();
    rh.saveCache(cache);
    rh.rec.write("summary.md", tuneSummary(rh, cache, repeats));
  });

  return Object.values(cache.items);
}

/**
 * A PR's state from gh, or null when gh can't say; a locally shipped branch is MERGED once the base holds it and
 * CLOSED once it is gone.
 */
async function prState(rh: Rh, pr: string, prBase: string): Promise<string | null> {
  const at = { cwd: rh.repo, timeoutMs: MINUTE };
  if (pr.startsWith(LOCAL)) {
    const branch = pr.slice(LOCAL.length);
    if ((await rh.io.run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], at)).exit !== 0) return "CLOSED";
    return (await rh.io.run("git", ["merge-base", "--is-ancestor", branch, prBase], at)).exit === 0 ? "MERGED" : "OPEN";
  }
  const r = await rh.io.run("gh", ["pr", "view", pr, "--json", "state", "-q", ".state"], at);
  return r.exit === 0 ? r.stdout.trim() : null;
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
  background: true,
  prepare,
  run: tune,
};

if (import.meta.main) process.exitCode = await harnessCli(harness, process.argv.slice(2));
