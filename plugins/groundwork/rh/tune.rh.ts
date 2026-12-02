#!/usr/bin/env node
// The tune runner harness: turns each mistake class seen twice into a fix proven on the real violation.
import { harnessCli } from "../lib/harness/cli.ts";
import path from "node:path";
import { MINUTE, eachLimit, hasChanges, lane, pickIds } from "../lib/rh.ts";
import { readConfig } from "../lib/config.ts";
import { tuneSummary } from "../lib/tune/summary.ts";
import { runGate } from "../jobs/shared/gate.ts";
import { pushFix, ship } from "../jobs/shared/ship.ts";
import { closePr, commentOnPr, fixRounds, review, reviewComment, reviewFailure, reviewMode, unresolvedWhy } from "../jobs/shared/review.ts";
import { mergeWhenGreen } from "../jobs/shared/merge.ts";
import { collect } from "../jobs/tune/collect.ts";
import { classify } from "../jobs/tune/classify.ts";
import { line } from "../jobs/tune/plan.ts";
import { build } from "../jobs/tune/build.ts";
import { prove } from "../jobs/tune/prove.ts";
import { describe } from "../jobs/tune/describe.ts";
import { STAGED_FROM, STAGED_RULES, changedRules, installRules, rulesDiff, stageRules } from "../jobs/tune/rules.ts";
import { dropRules, holdRules, releaseRules, syncHeldRules } from "../lib/rules/pending.ts";
import type { Ended, Harness, HarnessOptions, Io, ReviewMode, Rh, RoundParams, RunLine, Wt } from "../lib/types.ts";
import type { MistakeClass, Observation, TuneCache, TuneLine } from "../lib/tune/types.ts";

export const meta = {
  why: "Turns repeated agent mistakes into fixes proven on the real violation, with every git step in code.",
  layer: "check",
  takes: [],
};

/** Builds per class and per fix round: a failed proof or gate goes back to a fresh builder once. */
const BUILD_ATTEMPTS = 2;
/** Outcomes a resumed round runs again: a crash, a builder with no answer, a red gate, another class's rules landing first. */
const RERUN = new Set(["error", "build-failed", "gate-failed", "rules-conflict"]);

/** A class is settled once it opened a PR, or ended in a way running it again would not change. */
const settled = (done: TuneLine | undefined): boolean => Boolean(done && (done.pr || !RERUN.has(done.outcome ?? "")));

export async function tune(rh: Rh, { prBase, only }: RoundParams): Promise<RunLine[]> {
  const { repo } = rh;
  const cache = rh.loadCache<TuneCache>({ items: {} });

  // Rules held for a PR go live once it merges, and are dropped once it closes, whoever merged or closed it.
  for (const s of await syncHeldRules(repo, (pr) => prState(rh, pr))) {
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
  await eachLimit(open, rh.cfg.tune?.concurrency ?? 3, async (cls) => {
    const run = () => tuneClass(rh, { cls, pending, prBase });
    cache.items[cls.id] = cls.fix.kind === "gate-rule" ? await rulesLane(run) : await run();
    rh.saveCache(cache);
    rh.rec.write("summary.md", tuneSummary(rh, cache, repeats));
  });

  return Object.values(cache.items);
}

/** One class in its own worktree: a build proven and gated, its rules installed, its PR, then the PR's review. */
async function tuneClass(rh: Rh, { cls, pending, prBase }: { cls: MistakeClass; pending: Observation[]; prBase: string }): Promise<TuneLine> {
  const { repo, base } = rh;
  const log = line(cls);
  return rh.inWorktree(`tune-${cls.id}`, log, async (wt) => {
    const staged = stageRules(repo, wt.path);
    let attempt = 0;
    const builder = { cls, pending, wt, staged, log, nextAttempt: () => ++attempt };

    const unbuilt = await buildUntilGreen(rh, { ...builder, failure: null });
    if (unbuilt) return unbuilt;

    // A class that changed only rules has no PR to wait for, so its proven rules go live now.
    if (!(await hasChanges(rh.io, wt.path))) {
      const rules = installRules(repo, wt.path);
      if (rules.conflicts.length) return { outcome: "rules-conflict", keep: true, error: `another class installed ${rules.conflicts.join(", ")} first` };
      log.installed = rules.installed;
      return { outcome: "rules-installed" };
    }

    log.change = describe(cls, log.build!.answer!);
    log.pr = await ship(rh, { wt, prBase, change: log.change });
    // Its rules may run code only the PR adds, so they wait in the store's rules-pending/ until the PR merges.
    log.held = holdClassRules(rh, wt, cls, log.pr);

    const kind = `tune.${cls.fix.kind}`;
    const mode = reviewMode(rh.cfg, kind);
    if (mode === "manual") return { outcome: "pr-open" };

    log.reviews = [];
    for (let round = 1; ; round++) {
      const r = await review(rh, { kind, pr: log.pr, wt, base, account: log.change.body, context: reviewContext(wt, log), round });
      log.reviews.push(r);
      await commentOnPr(rh, { pr: log.pr, cwd: wt.path, body: reviewComment(r, round) });
      if (r.verdict === "approve") break;
      const unmerged = { mode, wt, log };
      if (r.verdict === "reject") return closeOrLeave(rh, { ...unmerged, outcome: "review-rejected", why: unresolvedWhy(r) });
      if (r.verdict === "invalid" || round > fixRounds(rh.cfg)) return closeOrLeave(rh, { ...unmerged, outcome: "review-unresolved", why: unresolvedWhy(r) });

      const unfixed = await buildUntilGreen(rh, { ...builder, failure: reviewFailure(r) });
      if (unfixed) return closeOrLeave(rh, { ...unmerged, outcome: "review-unresolved", why: `the fix round ended ${unfixed.outcome}` });
      log.held = holdClassRules(rh, wt, cls, log.pr);
      if (await hasChanges(rh.io, wt.path)) await pushFix(rh, { wt, subject: `fix(${cls.id}): address review ${round}`.slice(0, 100), bullets: log.build!.answer!.changes });
    }

    if (mode === "advise") return { outcome: "approved" };
    log.merge = await mergeWhenGreen(rh, { pr: log.pr, cwd: wt.path });
    if (!log.merge.ok) return { outcome: "merge-failed", keep: true, error: log.merge.error };
    const released = releaseRules(repo, wt.branch);
    log.installed = released.installed;
    if (released.conflicts.length) return { outcome: "merged-rules-held", error: `${released.conflicts.join(", ")} changed in the store and won't merge; see groundwork rules pending` };
    return { outcome: "merged" };
  });
}

/**
 * Builds the class's fix until a build is proven and passes the gate; a failed proof or gate goes to a fresh builder
 * with what failed, BUILD_ATTEMPTS builds in all. Returns how the class ends when no build gets there, or null.
 */
async function buildUntilGreen(
  rh: Rh,
  { cls, pending, wt, staged, log, failure, nextAttempt }: { cls: MistakeClass; pending: Observation[]; wt: Wt; staged: string; log: TuneLine; failure: string | null; nextAttempt: () => number }
): Promise<Ended | null> {
  let failed: Ended = { outcome: "prove-failed", keep: true };
  for (let tries = 0; tries < BUILD_ATTEMPTS; tries++) {
    const built = await build(rh, { cls, pending, wt, base: rh.base, failure, attempt: nextAttempt() });
    log.build = built;
    if (!built.answer) return { outcome: "build-failed", keep: true };
    const changed = built.changed || changedRules(wt.path).length > 0;
    if (built.answer.outcome === "question") return { outcome: "question", keep: changed };
    if (built.answer.outcome === "no-change" || !changed) return { outcome: "no-change", keep: changed };

    log.prove = await prove(rh, { worktree: wt.path, rules: built.answer.rules ?? [], dir: staged });
    if (!log.prove.pass) {
      failure = log.prove.detail;
      failed = { outcome: "prove-failed", keep: true };
      continue;
    }

    log.gate = await runGate(rh, { worktree: wt.path, base: rh.base });
    if (!log.gate.pass) {
      failure = `The gate failed:\n${log.gate.tail}`;
      failed = { outcome: "gate-failed", keep: true };
      continue;
    }
    return null;
  }
  return failed;
}

/** What the reviewer needs beside the PR: the gate's result, and the class's rules, which live in the store. */
function reviewContext(wt: Wt, log: TuneLine): string[] {
  const rules = rulesDiff(wt.path);
  const gate = log.gate ? `The gate passed in ${(log.gate.ms / MINUTE).toFixed(1)} minutes.` : "";
  return [
    ...(gate ? ["", gate] : []),
    ...(rules ? ["", "## Its rules", "", "These go into the repo's rule store, outside the PR, and the gate runs them on every change.", "", "```diff", rules, "```"] : []),
  ];
}

/** In merge mode, closes an unapproved PR with the reason and drops its held rules; otherwise leaves both for a person. */
async function closeOrLeave(rh: Rh, { mode, wt, log, outcome, why }: { mode: ReviewMode; wt: Wt; log: TuneLine; outcome: string; why: string }): Promise<Ended> {
  if (mode === "merge") {
    await closePr(rh, { pr: log.pr!, cwd: wt.path, why: `Closing unmerged: ${why}` });
    log.closed = true;
    dropRules(rh.repo, wt.branch);
  }
  return { outcome, keep: true, error: why };
}

/** Holds the class's changed rules for its PR, replacing an earlier hold, and returns the files held. */
const holdClassRules = (rh: Rh, wt: Wt, cls: MistakeClass, pr: string): string[] =>
  holdRules(rh.repo, { branch: wt.branch, pr, cls: cls.id, files: changedRules(wt.path), stagedDir: path.join(wt.path, STAGED_RULES), fromDir: path.join(wt.path, STAGED_FROM) });

/** A PR's state from gh, or null when gh can't say. */
async function prState(rh: Rh, pr: string): Promise<string | null> {
  const r = await rh.io.run("gh", ["pr", "view", pr, "--json", "state", "-q", ".state"], { cwd: rh.repo, timeoutMs: MINUTE });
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
  prepare,
  run: tune,
};

if (import.meta.main) process.exitCode = await harnessCli(harness, process.argv.slice(2));
