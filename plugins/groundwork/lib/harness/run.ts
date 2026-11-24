// Runs a harness: sets up the round and hands the harness function `rh`, what every job and step shares.
import fs from "node:fs";
import path from "node:path";
import { askSession } from "./session.ts";
import { inWorktree } from "./worktree.ts";
import { nextRound, realIo, roundRecords } from "../rh.ts";
import type { Harness, HarnessOptions, Io, Rh, RunLine } from "../types.ts";

/** Thrown by rh.step to end the round after the step --until names. */
class Until extends Error {
  step: string;
  constructor(step: string) {
    super(`until ${step}`);
    this.step = step;
  }
}

/**
 * Runs `def.run(rh, params)`. `def.prepare(opts, io)` reads the config and works out the params. `rh` holds io, cfg,
 * the round's records and the shared calls: step, inWorktree and session. summary.md is rewritten after every step
 * and every item. Returns the round folder, every step's value by name, and every item's line as `outcomes`.
 */
export async function runHarness<P extends { base: string }>(
  def: Harness<P>,
  opts: HarnessOptions,
  io: Io = realIo()
): Promise<{ roundDir: string; until: string | null; outcomes: RunLine[]; [step: string]: unknown }> {
  const repo = opts.repo;
  const { cfg, ...params } = await def.prepare(opts, io);
  const round = opts.round ?? nextRound(opts.out ?? path.join(repo, ".groundwork", "rounds", def.name));
  const rec = roundRecords(repo, def.name, round, opts.out);
  let reachedFrom = !opts.from;
  let until: string | null = null;

  const rh: Rh = {
    io,
    cfg,
    rec,
    repo,
    round,
    base: params.base,
    keep: Boolean(opts.keep),
    values: {},
    lines: [],
    log: (msg) => io.log(`${round}: ${msg}`),
    writeSummary: () => def.summary && rec.write("summary.md", def.summary({ ...rh.values, outcomes: rh.lines }, rh)),

    /**
     * Runs `fn`, saves its value as <round>/<name>.json and returns it. With --from, steps before the named one load
     * that file instead of running; with --until, the round ends after the named step.
     */
    async step(name, fn) {
      const file = rec.file(`${name}.json`);
      if (opts.from === name) reachedFrom = true;
      let value: Awaited<ReturnType<typeof fn>>;
      if (reachedFrom) {
        value = await fn();
        fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
      } else {
        if (!fs.existsSync(file)) throw new Error(`--from ${opts.from} needs ${file} from an earlier run of round ${round}`);
        value = JSON.parse(fs.readFileSync(file, "utf8"));
      }
      rh.values[name] = value;
      rh.writeSummary();
      if (opts.until === name) throw new Until(name);
      return value;
    },
    inWorktree: (stem, fields, fn) => inWorktree(rh, stem, fields, fn),
    session: (meta, spec) => askSession(rh, meta, spec),
  };

  try {
    await def.run(rh, { ...(params as unknown as P), repo, round });
    if (opts.from && !reachedFrom) throw new Error(`--from ${opts.from}: the round has no step by that name`);
  } catch (err) {
    if (!(err instanceof Until)) throw err;
    until = err.step;
    rh.log(`stopping after ${until}`);
  } finally {
    rh.writeSummary();
  }
  return { roundDir: rec.dir, until, ...rh.values, outcomes: rh.lines };
}
