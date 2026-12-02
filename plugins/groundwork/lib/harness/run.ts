// Runs a harness: sets up the round and hands the harness function `rh`, what every job shares.
import fs from "node:fs";
import path from "node:path";
import { askSession } from "./session.ts";
import { inNamedWorktree, inWorktree } from "./worktree.ts";
import { worktrees } from "../rh.ts";
import { storePath } from "../store.ts";
import { runProgram, runSession } from "../sessions.ts";
import { POLITE_ENV } from "../lock.ts";
import type { Config, Harness, HarnessOptions, Io, Records, Rh, RoundParams, RunLine } from "../types.ts";

/** The real world: programs, sessions, the clock and the log. Tests pass their own. */
export function realIo(): Io {
  return {
    run: runProgram,
    session: runSession,
    now: () => new Date(),
    log: (line) => console.log(line),
  };
}

/** The next round's name under a harness's rounds folder: round-1, round-2 ... */
export function nextRound(root: string): string {
  const taken = fs.existsSync(root) ? fs.readdirSync(root).map((d) => /^round-(\d+)$/.exec(d)?.[1]).filter(Boolean).map(Number) : [];
  return `round-${taken.length ? Math.max(...taken) + 1 : 1}`;
}

/** A round's folder, <root>/<round>/, and the harness's run log, runs.jsonl, beside the rounds. */
export function roundRecords(root: string, round: string): Records {
  const dir = path.join(root, round);
  const runsFile = path.join(root, "runs.jsonl");
  fs.mkdirSync(dir, { recursive: true });
  return {
    dir,
    file: (name) => path.join(dir, name),
    write(name, data) {
      fs.writeFileSync(path.join(dir, name), typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    },
    sessionLog: (name) => path.join(dir, "sessions", `${name}.jsonl`),
    append(line) {
      fs.appendFileSync(runsFile, JSON.stringify(line) + "\n");
    },
    runs<L extends RunLine>() {
      return fs.existsSync(runsFile) ? fs.readFileSync(runsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as L) : [];
    },
  };
}

/** The `rh` a round's harness and jobs share. */
export function makeRh({
  io,
  cfg,
  rec,
  repo,
  round,
  base,
  keep,
  briefs = [],
}: {
  io: Io;
  cfg: Config;
  rec: Records;
  repo: string;
  round: string;
  base: string;
  keep: boolean;
  briefs?: string[];
}): Rh {
  const cacheFile = rec.file("cache.json");
  const rh: Rh = {
    io,
    cfg,
    rec,
    repo,
    round,
    base,
    keep,
    briefs,
    worktrees: worktrees(io, repo, cfg, base),
    log: (msg) => io.log(`${round}: ${msg}`),
    loadCache: (empty) => (fs.existsSync(cacheFile) ? { ...empty, ...JSON.parse(fs.readFileSync(cacheFile, "utf8")) } : empty),
    saveCache: (cache) => rec.write("cache.json", cache),
    inWorktree: (stem, log, fn) => inWorktree(rh, stem, log, fn),
    inNamedWorktree: (name, log, fn) => inNamedWorktree(rh, name, log, fn),
    session: (meta, spec) => askSession(rh, meta, spec),
  };
  return rh;
}

/** Runs `def.run(rh, params)` and returns the round folder and the latest line of every item. */
export async function runHarness<P extends RoundParams>(def: Harness<P>, opts: HarnessOptions, io: Io = realIo()): Promise<{ roundDir: string; lines: RunLine[] }> {
  const { cfg, base, ...params } = await def.prepare(opts, io);
  const root = opts.out ?? storePath(opts.repo, "rounds", def.name);
  const round = opts.round ?? nextRound(root);
  const rec = roundRecords(root, round);
  const rh = makeRh({ io, cfg, rec, repo: opts.repo, round, base, keep: Boolean(opts.keep), briefs: def.briefs ? [def.briefs] : [] });
  // Background work yields the machine: every exclusive lock its gates, suites and sessions take waits for a gap.
  const was = process.env[POLITE_ENV];
  if (def.background) process.env[POLITE_ENV] = "1";
  try {
    const lines = await def.run(rh, params as unknown as P);
    return { roundDir: rec.dir, lines };
  } finally {
    if (was === undefined) delete process.env[POLITE_ENV];
    else process.env[POLITE_ENV] = was;
  }
}
