// Builds one mistake class's fix in its own worktree and ships it: the job tune runs per class, and the fleet round
// runs for a class the pipeline owns.
import path from "node:path";
import { MINUTE, hasChanges } from "../../lib/rh.ts";
import { runGate } from "../shared/gate.ts";
import type { ShipTarget } from "../shared/ship.ts";
import { fixRounds, review, reviewComment, reviewFailure, reviewMode, unresolvedWhy } from "../shared/review.ts";
import { build } from "./build.ts";
import { prove } from "./prove.ts";
import { describe } from "./describe.ts";
import { STAGED_FROM, STAGED_RULES, changedRules, installRules, rulesDiff, stageRules } from "./rules.ts";
import { dropRules, holdRules, releaseRules } from "../../lib/rules/pending.ts";
import type { Ended, JobMeta, ReviewMode, Rh, Wt } from "../../lib/types.ts";
import type { MistakeClass, Observation, TuneLine } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.class",
  why: "Takes one class from build to merge with every decision in code: proof, gate, ship, review, fix rounds and merge.",
  effects: ["worktree:tune-<class>", "git:commit", "git:push", "gh:pr-create", "writes:<store>/rules"],
} satisfies JobMeta;

/** Builds per class and per fix round: a failed proof or gate goes back to a fresh builder once. */
const BUILD_ATTEMPTS = 2;
/** Outcomes a resumed round runs again: a crash, a builder with no answer, a red gate, another class's rules landing first. */
const RERUN = new Set(["error", "build-failed", "gate-failed", "rules-conflict"]);

/** A class is settled once it opened a PR, or ended in a way running it again would not change. */
export const settled = (done: TuneLine | undefined): boolean => Boolean(done && (done.pr || !RERUN.has(done.outcome ?? "")));

/**
 * One class in its own worktree: a build proven and gated, its rules installed or held, the change shipped to
 * `target`, then its review as `kind`, fix rounds, and the merge or close the kind's review mode says.
 */
export async function buildClass<L extends TuneLine>(
  rh: Rh,
  { cls, pending, log, stem, kind, rules, target }: { cls: MistakeClass; pending: Observation[]; log: L; stem: string; kind: string; rules: boolean; target: ShipTarget }
): Promise<L> {
  const { repo, base } = rh;
  return rh.inWorktree(stem, log, async (wt) => {
    // A repo with no groundwork store has no rules for a class to stage or hold.
    const staged = rules ? stageRules(repo, wt.path) : "";
    let attempt = 0;
    const builder = { cls, pending, wt, staged, log, nextAttempt: () => ++attempt };

    const unbuilt = await buildUntilGreen(rh, { ...builder, failure: null });
    if (unbuilt) return unbuilt;

    // A class that changed only rules has no PR to wait for, so its proven rules go live now.
    if (!(await hasChanges(rh.io, wt.path))) {
      const installed = installRules(repo, wt.path);
      if (installed.conflicts.length) return { outcome: "rules-conflict", keep: true, error: `another class installed ${installed.conflicts.join(", ")} first` };
      log.installed = installed.installed;
      return { outcome: "rules-installed" };
    }

    log.change = describe(cls, log.build!.answer!);
    log.pr = await target.open(wt, log.change);
    // Its rules may run code only the PR adds, so they wait in the store's rules-pending/ until the PR merges.
    if (rules) log.held = holdClassRules(rh, wt, cls, log.pr);

    const mode = reviewMode(rh.cfg, kind);
    if (mode === "manual") return { outcome: "pr-open" };

    log.reviews = [];
    for (let round = 1; ; round++) {
      const r = await review(rh, { kind, pr: log.pr, wt, base, account: log.change.body, context: reviewContext(wt, log), round });
      log.reviews.push(r);
      await target.comment(log.pr, wt.path, reviewComment(r, round));
      if (r.verdict === "approve") break;
      const unmerged = { mode, wt, log, target };
      if (r.verdict === "reject") return closeOrLeave(rh, { ...unmerged, outcome: "review-rejected", why: unresolvedWhy(r) });
      if (r.verdict === "invalid" || round > fixRounds(rh.cfg)) return closeOrLeave(rh, { ...unmerged, outcome: "review-unresolved", why: unresolvedWhy(r) });

      const unfixed = await buildUntilGreen(rh, { ...builder, failure: reviewFailure(r) });
      if (unfixed) return closeOrLeave(rh, { ...unmerged, outcome: "review-unresolved", why: `the fix round ended ${unfixed.outcome}` });
      if (rules) log.held = holdClassRules(rh, wt, cls, log.pr);
      if (await hasChanges(rh.io, wt.path)) await target.pushFix(wt, `fix(${cls.id}): address review ${round}`.slice(0, 100), log.build!.answer!.changes);
    }

    if (mode === "advise") return { outcome: "approved" };
    log.merge = await target.merge(log.pr, wt.path);
    if (!log.merge.ok) return { outcome: "merge-failed", keep: true, error: log.merge.error };
    if (!rules) return { outcome: "merged" };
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
async function closeOrLeave(
  rh: Rh,
  { mode, wt, log, target, outcome, why }: { mode: ReviewMode; wt: Wt; log: TuneLine; target: ShipTarget; outcome: string; why: string }
): Promise<Ended> {
  if (mode === "merge") {
    await target.close(log.pr!, wt.path, `Closing unmerged: ${why}`);
    log.closed = true;
    dropRules(rh.repo, wt.branch);
  }
  return { outcome, keep: true, error: why };
}

/** Holds the class's changed rules for its PR, replacing an earlier hold, and returns the files held. */
const holdClassRules = (rh: Rh, wt: Wt, cls: MistakeClass, pr: string): string[] =>
  holdRules(rh.repo, { branch: wt.branch, pr, cls: cls.id, files: changedRules(wt.path), stagedDir: path.join(wt.path, STAGED_RULES), fromDir: path.join(wt.path, STAGED_FROM) });

