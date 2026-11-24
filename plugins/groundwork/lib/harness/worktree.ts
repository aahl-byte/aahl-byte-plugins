// Runs one item in its own worktree and writes the item's runs.jsonl line.
import { worktrees } from "../rh.ts";
import type { Ended, Rh, RunLine, Wt } from "../types.ts";

const ENDED = new WeakSet<Ended>();

/**
 * Makes a fresh worktree named `stem` (or stem-2 ...) and calls `fn(wt)`, which returns `wt.end(outcome, { keep })`.
 * `log` is the item's line, which the harness fills while the item runs; this adds the worktree, the outcome and the
 * finish time, and appends it to runs.jsonl however the item ends. The worktree is removed unless the item ends with
 * `keep`, throws, or the round runs with --keep.
 */
export async function inWorktree<L extends RunLine>(rh: Rh, stem: string, log: L, fn: (wt: Wt) => Promise<Ended>): Promise<L> {
  const wts = worktrees(rh.io, rh.repo, rh.cfg, rh.base);
  log.ts = rh.io.now().toISOString();
  log.round = rh.round;
  const wt: Wt = {
    branch: "",
    path: "",
    end(outcome, { keep = false, error } = {}) {
      const ended = { outcome, keep, ...(error ? { error } : {}) };
      ENDED.add(ended);
      return ended;
    },
  };
  let keep = false;
  try {
    wt.branch = log.branch = await wts.freshName(stem);
    wt.path = log.worktree = await wts.create(wt.branch);
    const ended = await fn(wt);
    if (!ENDED.has(ended)) throw new Error(`${stem}: the item finished without wt.end(outcome)`);
    log.outcome = ended.outcome;
    if (ended.error) log.error = ended.error;
    keep = ended.keep;
  } catch (err) {
    log.outcome = "error";
    log.error = (err as Error).message;
    keep = true;
  }
  log.finished = rh.io.now().toISOString();
  if (wt.path && !keep && !rh.keep) await wts.remove(wt.branch).catch((e: Error) => (log.cleanupError = e.message));
  rh.rec.append({ ts: log.ts, round: log.round, ...log });
  rh.lines.push(log);
  rh.writeSummary();
  rh.log(`${stem} ${log.outcome}${log.pr ? ` ${log.pr}` : ""}`);
  return log;
}
