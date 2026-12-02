import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeRh, roundRecords } from "../lib/harness/run.ts";
import { PLUGIN } from "../lib/rh.ts";
import type { Report } from "../lib/cleanup/types.ts";
import type { Classes } from "../lib/tune/types.ts";
import type { Config, Io, RunOptions, RunResult, SessionResult, SessionSpec } from "../lib/types.ts";

export { PLUGIN };
export const EXAMPLES = path.join(PLUGIN, "examples/records");
export const CLASSES: Classes = JSON.parse(fs.readFileSync(path.join(EXAMPLES, "rounds/tune/2026-11-28/classes.json"), "utf8"));
export const REPORT_FILE = path.join(PLUGIN, "test/fixtures/cleanup-report.json");
export const REPORT: Report = JSON.parse(fs.readFileSync(REPORT_FILE, "utf8"));

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-test-"));
}

// Every test's project stores go under a scratch root, never the real ~/.groundwork; child processes inherit it.
process.env.GROUNDWORK_DATA = tmpDir();

/**
 * Links `repo` to a todo store named `key`, as `todo link` does, so groundwork can name its project; writes `config`
 * as the project's config when given. Returns the project's store folder.
 */
export function linkProject(repo: string, config?: string | object, key = `p-${path.basename(repo)}`): string {
  const todo = path.join(tmpDir(), "projects", key, ".TODO");
  fs.mkdirSync(todo, { recursive: true });
  fs.rmSync(path.join(repo, ".TODO"), { force: true });
  fs.symlinkSync(todo, path.join(repo, ".TODO"));
  const store = path.join(process.env.GROUNDWORK_DATA!, key);
  fs.mkdirSync(store, { recursive: true });
  if (config !== undefined) fs.writeFileSync(path.join(store, "config.jsonc"), typeof config === "string" ? config : JSON.stringify(config));
  return store;
}

export const ok = (stdout = ""): RunResult => ({ exit: 0, stdout, stderr: "", ms: 1 });
export const fail = (stdout = "", stderr = ""): RunResult => ({ exit: 1, stdout, stderr, ms: 1 });

/** Reads a JSON-lines file into objects; an absent file reads as none. */
export function readLines<T = Record<string, any>>(file: string): T[] {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : [];
}

export interface Call {
  program: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export type FakeRun = (program: string, args: string[], opts: RunOptions) => RunResult | Promise<RunResult>;
export type FakeSession = (s: SessionSpec, n: number) => Partial<SessionResult>;

/** A session result with no cost or turns, for fakes that only care about the answer. */
export const answered = (structured: unknown, more: Partial<SessionResult> = {}): SessionResult => ({
  exit: 0,
  structured,
  costUsd: null,
  durationMs: null,
  turns: null,
  sessionId: null,
  ...more,
});

/** An io whose programs and sessions answer from the given functions, recording every call. */
export function fakeIo({ run = () => ok(), session = () => ({}), now = "2026-11-28T12:00:00Z" }: { run?: FakeRun; session?: FakeSession; now?: string } = {}) {
  const calls: Call[] = [];
  const sessions: SessionSpec[] = [];
  const io: Io = {
    run: async (program, args, opts = {}) => (calls.push({ program, args, cwd: opts.cwd, env: opts.env }), run(program, args, opts)),
    session: async (s) => (sessions.push(s), answered(null, session(s, sessions.length))),
    now: () => new Date(now),
    log: () => {},
  };
  return { io, calls, sessions };
}

/** An `rh` for calling one job directly: a fake io, a config and a round folder of `harness` in a temp repo. */
export function fakeRh({ run, session, cfg = {}, harness = "test" }: { run?: FakeRun; session?: FakeSession; cfg?: Config; harness?: string } = {}) {
  const repo = tmpDir();
  const store = linkProject(repo);
  const { io, calls, sessions } = fakeIo({ run, session });
  const rh = makeRh({ io, cfg, rec: roundRecords(path.join(store, "rounds", harness), "round-1"), repo, round: "round-1", base: "origin/main", keep: false });
  return { rh, repo, store, calls, sessions };
}
