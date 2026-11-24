import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askSession } from "../lib/harness/session.ts";
import { roundRecords, worktrees } from "../lib/rh.ts";
import type { Config, Io, Rh, RunOptions, RunResult, SessionResult, SessionSpec } from "../lib/types.ts";

export const PLUGIN = path.resolve(import.meta.dirname, "..");

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-test-"));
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
  env?: Record<string, string>;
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

/** An `rh` for calling one job directly: a fake io, a config and a round folder in a temp repo. */
export function fakeRh({ run, session, cfg = {}, rh: name = "test" }: { run?: FakeRun; session?: FakeSession; cfg?: Config; rh?: string } = {}) {
  const repo = tmpDir();
  const { io, calls, sessions } = fakeIo({ run, session });
  const rh: Rh = {
    io,
    cfg,
    repo,
    round: "round-1",
    base: "origin/main",
    keep: false,
    worktrees: worktrees(io, repo, cfg, "origin/main"),
    rec: roundRecords(repo, name, "round-1"),
    log: () => {},
    loadCache: (empty) => empty,
    saveCache: () => {},
    inWorktree: () => Promise.reject(new Error("fakeRh has no worktrees")),
    session: ((meta, spec) => askSession(rh, meta, spec)) as Rh["session"],
  };
  return { rh, repo, calls, sessions };
}
