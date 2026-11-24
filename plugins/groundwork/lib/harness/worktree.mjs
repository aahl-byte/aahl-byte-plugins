// Runs one item in its own worktree and writes the item's runs.jsonl line.
import { worktrees } from "../rh.mjs";

const END = Symbol("end");

/**
 * Makes a fresh worktree named `stem` (or stem-2 …) and calls `fn(wt)`. `fn` returns `wt.end(outcome, { keep })`.
 * `wt.record(name, value)` puts a value on the item's line and returns it. The worktree is removed unless the item
 * ends with `keep`, throws, or the round runs with --keep. Returns the line, which is also appended to runs.jsonl.
 */
export async function inWorktree(rh, stem, fields, fn) {
  const wts = worktrees(rh.io, rh.repo, rh.cfg, rh.base);
  const line = { ts: rh.io.now().toISOString(), round: rh.round, ...fields };
  const wt = {
    line,
    record(name, value) {
      line[name] = value;
      return value;
    },
    end: (outcome, { keep = false, error } = {}) => ({ [END]: true, outcome, keep, error }),
  };
  let keep = false;
  try {
    wt.branch = line.branch = await wts.freshName(stem);
    wt.path = line.worktree = await wts.create(wt.branch);
    const ended = await fn(wt);
    if (!ended?.[END]) throw new Error(`${stem}: the item finished without wt.end(outcome)`);
    line.outcome = ended.outcome;
    if (ended.error) line.error = ended.error;
    keep = ended.keep;
  } catch (err) {
    line.outcome = "error";
    line.error = err.message;
    keep = true;
  }
  line.finished = rh.io.now().toISOString();
  if (wt.path && !keep && !rh.keep) await wts.remove(wt.branch).catch((e) => (line.cleanupError = e.message));
  rh.rec.append(line);
  rh.lines.push(line);
  rh.writeSummary();
  rh.log(`${stem} ${line.outcome}${line.pr ? ` ${line.pr}` : ""}`);
  return line;
}
