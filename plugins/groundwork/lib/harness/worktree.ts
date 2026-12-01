// Runs one item in a worktree, a fresh one or a long-lived one by name, and writes the item's runs.jsonl line.
import fs from "node:fs";
import type { Ended, Rh, RunLine, Wt } from "../types.ts";

/**
 * Makes a fresh worktree named `stem` (or stem-2 ...) and calls `fn(wt)`, which returns how the item ended.
 * `log` is the item's line, which the harness fills while the item runs; this adds the worktree, the outcome and the
 * finish time, and appends it to runs.jsonl however the item ends. The worktree is removed unless the item ends with
 * `keep`, throws, or the round runs with --keep; a failed removal goes on the line as cleanupError, not up as a throw.
 */
export async function inWorktree<L extends RunLine>(rh: Rh, stem: string, log: L, fn: (wt: Wt) => Promise<Ended>): Promise<L> {
  log.ts = rh.io.now().toISOString();
  log.round = rh.round;
  const wt: Wt = { branch: "", path: "" };
  let keep = false;
  try {
    wt.branch = log.branch = await rh.worktrees.freshName(stem);
    wt.path = log.worktree = await rh.worktrees.create(wt.branch);
    const ended = await fn(wt);
    log.outcome = ended.outcome;
    if (ended.error) log.error = ended.error;
    keep = ended.keep ?? false;
  } catch (err) {
    log.outcome = "error";
    log.error = (err as Error).message;
    keep = true;
  }
  log.finished = rh.io.now().toISOString();
  const created = wt.path !== "";
  if (created && !keep && !rh.keep) {
    try {
      await rh.worktrees.remove(wt.branch);
    } catch (err) {
      log.cleanupError = (err as Error).message;
    }
  }
  // ts and round lead the line, ahead of the fields the harness set first.
  rh.rec.append({ ts: log.ts, round: log.round, ...log });
  rh.log(`${stem} ${log.outcome}${log.pr ? ` ${log.pr}` : ""}`);
  return log;
}

/**
 * Runs an item in the worktree called `name`: made when it is missing, reused as it stands when it exists, and never
 * removed, so a later round or stage resumes the same work; `wt gc` collects it once its work is merged or idle.
 * Writes `log` to runs.jsonl however the item ends, as inWorktree does; a throw is recorded as outcome error.
 */
export async function inNamedWorktree<L extends RunLine>(rh: Rh, name: string, log: L, fn: (wt: Wt) => Promise<Ended>): Promise<L> {
  log.ts = rh.io.now().toISOString();
  log.round = rh.round;
  const wt: Wt = { branch: name, path: rh.worktrees.at(name) };
  log.branch = wt.branch;
  log.worktree = wt.path;
  try {
    if (!fs.existsSync(wt.path)) await rh.worktrees.create(name);
    const ended = await fn(wt);
    log.outcome = ended.outcome;
    if (ended.error) log.error = ended.error;
  } catch (err) {
    log.outcome = "error";
    log.error = (err as Error).message;
  }
  log.finished = rh.io.now().toISOString();
  rh.rec.append({ ts: log.ts, round: log.round, ...log });
  rh.log(`${name} ${log.outcome}${log.pr ? ` ${log.pr}` : ""}`);
  return log;
}
