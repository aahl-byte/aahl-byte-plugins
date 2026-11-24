// Runs a harness: sets up the round and hands the harness function `rh`, what every job shares.
import fs from "node:fs";
import path from "node:path";
import { askSession } from "./session.ts";
import { inWorktree } from "./worktree.ts";
import { nextRound, realIo, roundRecords, worktrees } from "../rh.ts";
import type { Harness, HarnessOptions, Io, Rh, RunLine } from "../types.ts";

/** Runs `def.run(rh, params)` and returns the round folder and the latest line of every item. */
export async function runHarness<P extends { base: string }>(
  def: Harness<P>,
  opts: HarnessOptions,
  io: Io = realIo()
): Promise<{ roundDir: string; lines: RunLine[] }> {
  const repo = opts.repo;
  const { cfg, ...params } = await def.prepare(opts, io);
  const round = opts.round ?? nextRound(opts.out ?? path.join(repo, ".groundwork", "rounds", def.name));
  const rec = roundRecords(repo, def.name, round, opts.out);
  const cacheFile = rec.file("cache.json");

  const rh: Rh = {
    io,
    cfg,
    rec,
    repo,
    round,
    base: params.base,
    keep: Boolean(opts.keep),
    worktrees: worktrees(io, repo, cfg, params.base),
    log: (msg) => io.log(`${round}: ${msg}`),
    loadCache: (empty) => (fs.existsSync(cacheFile) ? { ...empty, ...JSON.parse(fs.readFileSync(cacheFile, "utf8")) } : empty),
    saveCache: (cache) => rec.write("cache.json", cache),
    inWorktree: (stem, log, fn) => inWorktree(rh, stem, log, fn),
    session: (meta, spec) => askSession(rh, meta, spec),
  };

  const lines = await def.run(rh, { ...(params as unknown as P), repo, round });
  return { roundDir: rec.dir, lines };
}
