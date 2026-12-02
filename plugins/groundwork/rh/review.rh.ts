#!/usr/bin/env node
// The review runner harness: has a fresh reviewer judge PRs already open, such as one devpipe opened from an optimizer
// round, and merges, closes or leaves each as review.modes says for the kind given.
import { harnessCli } from "../lib/harness/cli.ts";
import { must } from "../lib/rh.ts";
import { readConfig } from "../lib/config.ts";
import { closePr, commentOnPr, review, reviewComment, reviewMode, unresolvedWhy } from "../jobs/shared/review.ts";
import { mergeWhenGreen } from "../jobs/shared/merge.ts";
import type { Harness, HarnessOptions, Io, Merged, Review, Rh, RoundParams, RunLine } from "../lib/types.ts";

export const meta = {
  why: "Reviews a PR no harness of groundwork's opened, so its kind's review mode still applies.",
  layer: "verify",
  takes: [],
};

/** A reviewed PR's line in rounds/review/runs.jsonl. */
export interface ReviewLine extends RunLine {
  pr: string;
  kind: string;
  review?: Review;
  merge?: Merged;
}

interface ReviewParams extends RoundParams {
  prs: string[];
  kind: string;
}

/** The PR's number, from a number or a PR URL. */
const prNumber = (pr: string): string => /(\d+)\/?$/.exec(pr)?.[1] ?? pr.replace(/\W+/g, "-");

export async function reviewPrs(rh: Rh, { prs, kind }: ReviewParams): Promise<RunLine[]> {
  const mode = reviewMode(rh.cfg, kind);
  const lines: ReviewLine[] = [];
  for (const pr of prs) {
    const log: ReviewLine = { pr, kind };
    await rh.inWorktree(`review-${prNumber(pr)}`, log, async (wt) => {
      const view = JSON.parse((await must(rh.io, "gh", ["pr", "view", pr, "--json", "url,title,body,baseRefName"], { cwd: wt.path })).stdout);
      log.pr = view.url ?? pr;
      await must(rh.io, "gh", ["pr", "checkout", pr, "--detach"], { cwd: wt.path });

      log.review = await review(rh, { kind, pr: log.pr, wt, base: `origin/${view.baseRefName}`, account: `${view.title}\n\n${view.body ?? ""}` });
      await commentOnPr(rh, { pr: log.pr, cwd: wt.path, body: reviewComment(log.review, 1) });
      if (log.review.verdict === "changes") return { outcome: "changes-requested" };
      if (log.review.verdict !== "approve") {
        const outcome = log.review.verdict === "reject" ? "review-rejected" : "review-unresolved";
        if (mode === "merge" && outcome === "review-rejected") await closePr(rh, { pr: log.pr, cwd: wt.path, why: `Closing unmerged: ${unresolvedWhy(log.review)}` });
        return { outcome, error: unresolvedWhy(log.review) };
      }
      if (mode !== "merge") return { outcome: "approved" };

      log.merge = await mergeWhenGreen(rh, { pr: log.pr, cwd: wt.path });
      if (!log.merge.ok) return { outcome: "merge-failed", error: log.merge.error };
      return { outcome: "merged" };
    });
    lines.push(log);
  }
  return lines;
}

/** The config, the PRs from the arguments and --prs, and the kind whose review mode applies. */
async function prepare(opts: HarnessOptions, io: Io) {
  const cfg = readConfig(opts.repo);
  const base = opts.base ?? cfg.worktrees?.base ?? cfg.gate?.base ?? "origin/main";
  await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  const prs = [...(opts.args ?? []), ...(opts.only ?? [])];
  if (!prs.length) throw new Error("name at least one PR, by number or URL");
  const kind = typeof opts.flags?.kind === "string" ? opts.flags.kind : "pr";
  return { cfg, base, prBase: base.replace(/^origin\//, ""), only: [], prs, kind };
}

export const harness: Harness<ReviewParams> = {
  name: "review",
  usage: "have a fresh reviewer judge open PRs, then merge, close or leave each as review.modes says for --kind",
  list: { flag: "--prs", does: "more PRs to review, as numbers or URLs" },
  args: "<pr> [<pr> ...]",
  flags: { kind: { type: "string", does: "the kind of change, whose review mode applies, such as optimize (default: pr)" } },
  background: true,
  prepare,
  run: reviewPrs,
  exitCode: (lines) => (lines.every((l) => l.outcome === "approved" || l.outcome === "merged") ? 0 : 1),
};

if (import.meta.main) process.exitCode = await harnessCli(harness, process.argv.slice(2));
