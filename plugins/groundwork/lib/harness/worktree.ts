// Runs one item in its own worktree and writes the item's runs.jsonl line.
import { worktrees } from "../rh.ts";
import type { Ended, Rh, RunLine, Wt } from "../types.ts";

const ENDED = new WeakSet<Ended>();

/**
 * Makes a fresh worktree named `stem` (or stem-2 …) and calls `fn(wt)`. `fn` returns `wt.end(outcome, { keep })`.
 * `wt.record(name, value)` puts a value on the item's line and returns it. The worktree is removed unless the item
 * ends with `keep`, throws, or the round runs with --keep. Returns the line, which is also appended to runs.jsonl.
 */
export async function inWorktree(rh: Rh, stem: string, fields: Record<string, unknown>, fn: (wt: Wt) => Promise<Ended>): Promise<RunLine> {
  const wts = worktrees(rh.io, rh.repo, rh.cfg, rh.base);
  const line: RunLine = { ts: rh.io.now().toISOString(), round: rh.round, ...fields };
  const wt: Wt = {
    branch: "",
    path: "",
    line,
    record(name, value) {
      line[name] = value;
      return value;
    },
    end(outcome, { keep = false, error } = {}) {
      const ended = { outcome, keep, ...(error ? { error } : {}) };
      ENDED.add(ended);
      return ended;
    },
  };
  let keep = false;
  try {
    wt.branch = line.branch = await wts.freshName(stem);
    wt.path = line.worktree = await wts.create(wt.branch);
    const ended = await fn(wt);
    if (!ENDED.has(ended)) throw new Error(`${stem}: the item finished without wt.end(outcome)`);
    line.outcome = ended.outcome;
    if (ended.error) line.error = ended.error;
    keep = ended.keep;
  } catch (err) {
    line.outcome = "error";
    line.error = (err as Error).message;
    keep = true;
  }
  line.finished = rh.io.now().toISOString();
  if (wt.path && !keep && !rh.keep) await wts.remove(wt.branch).catch((e: Error) => (line.cleanupError = e.message));
  rh.rec.append(line);
  rh.lines.push(line);
  rh.writeSummary();
  rh.log(`${stem} ${line.outcome}${line.pr ? ` ${line.pr}` : ""}`);
  return line;
}
