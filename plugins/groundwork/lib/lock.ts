// Machine-wide named locks, so heavy work from different repos takes turns: an flock(1) on <data root>/locks/<name>.lock
// held for as long as the command runs, with who holds it written beside it and each waiter listed.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "./checkout.ts";
import { groundwork } from "./rh.ts";
import { recordSpan } from "./tests/timeline.ts";
import { dataRoot } from "./store.ts";

/** The lock every suite, build or gate that saturates the machine takes. */
export const HEAVY = "heavy";

/** The names this process already holds, inherited by everything it runs, so a nested lock passes straight through. */
const HELD_ENV = "GROUNDWORK_LOCKS";

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Who holds a lock or waits for it. */
export interface LockParty {
  pid: number;
  repo: string;
  branch: string;
  command: string[];
  since: string;
}

export interface LockState {
  name: string;
  holder: LockParty | null;
  waiters: LockParty[];
}

const locksDir = (env = process.env) => path.join(dataRoot(env), "locks");
const lockFile = (name: string, env = process.env) => path.join(locksDir(env), `${name}.lock`);
const holderFile = (name: string, env = process.env) => path.join(locksDir(env), `${name}.holder.json`);
const waitersDir = (name: string, env = process.env) => path.join(locksDir(env), `${name}.waiters`);

export const heldHere = (name: string, env = process.env): boolean => (env[HELD_ENV] ?? "").split(",").includes(name);

/** `argv` as it runs under the lock, or unchanged when this process already holds it. */
export function underLock(name: string, argv: string[], env = process.env): string[] {
  return heldHere(name, env) ? argv : groundwork("lock", name, "--", ...argv);
}

function party(command: string[], pid = process.pid): LockParty {
  const cwd = process.cwd();
  const repo = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  return { pid, repo, branch: git(cwd, ["branch", "--show-current"]) ?? "", command, since: new Date().toISOString() };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

function readParty(file: string): LockParty | null {
  try {
    const p = JSON.parse(fs.readFileSync(file, "utf8")) as LockParty;
    return alive(p.pid) ? p : null;
  } catch {
    return null;
  }
}

/** Each lock's live holder and waiters; a file left by a process that has exited counts for nothing. */
export function lockStates(env = process.env): LockState[] {
  if (!fs.existsSync(locksDir(env))) return [];
  const names = fs.readdirSync(locksDir(env)).filter((f) => f.endsWith(".lock")).map((f) => f.slice(0, -".lock".length));
  return names.sort().map((name) => {
    const dir = waitersDir(name, env);
    const waiters = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => readParty(path.join(dir, f))).filter((p): p is LockParty => p !== null) : [];
    return { name, holder: readParty(holderFile(name, env)), waiters };
  });
}

/** A party as people read it: pid, repo and branch, the command, and how long ago in Boise time. */
export function describeParty(p: LockParty, now = Date.now()): string {
  const since = new Date(p.since);
  const clock = since.toLocaleTimeString("en-US", { timeZone: "America/Boise", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const mins = Math.round((now - since.getTime()) / 60_000);
  return `pid ${p.pid} in ${p.repo}${p.branch ? ` (${p.branch})` : ""}, running \`${p.command.join(" ")}\`, since ${clock} (${mins} min)`;
}

/**
 * Runs `command` holding the named lock and returns its exit code. A process already holding it runs the command
 * straight away; otherwise a busy lock prints who holds it, lists this process as a waiter, and blocks until free.
 */
export function runLocked(name: string, command: string[], waitMsg?: string): number {
  if (!NAME.test(name)) throw new Error(`a lock name is lowercase letters, digits and dashes, not ${name}`);
  if (!command.length) throw new Error("name the command to run after --");
  if (heldHere(name)) return run(command);
  fs.mkdirSync(waitersDir(name), { recursive: true });
  const waiter = path.join(waitersDir(name), `${process.pid}.json`);
  if (spawnSync("flock", ["-n", lockFile(name), "true"]).status !== 0) {
    fs.writeFileSync(waiter, JSON.stringify(party(command)));
    const holder = readParty(holderFile(name));
    console.error(`groundwork lock ${name}: waiting; held by ${holder ? describeParty(holder) : "a process that has not said who it is"}${waitMsg ? `\n${waitMsg}` : ""}`);
  }
  try {
    const asked = Date.now();
    const r = spawnSync("flock", [lockFile(name), ...groundwork("lock", "--holding", name, "--waiter", waiter, "--asked", String(asked), "--", ...command)], { stdio: "inherit" });
    if (r.error) throw new Error(`flock could not start: ${r.error.message}; install util-linux's flock`);
    return r.status ?? 1;
  } finally {
    fs.rmSync(waiter, { force: true });
  }
}

/**
 * Inside the flock: says who holds the lock, runs the command with the lock marked held, and clears the record after.
 * A wait for the lock goes on the run's timeline, when there is one, so a timed run can leave it out.
 */
export function holdAndRun(name: string, waiter: string, command: string[], asked?: number): number {
  fs.rmSync(waiter, { force: true });
  const acquired = Date.now();
  if (asked !== undefined && acquired - asked > 100) recordSpan({ name: `wait for the ${name} lock`, cat: "setup", kind: "lock-wait", start: asked, end: acquired });
  const record = holderFile(name);
  fs.writeFileSync(record, JSON.stringify(party(command, process.pid)));
  try {
    return run(command, { [HELD_ENV]: [...(process.env[HELD_ENV] ?? "").split(",").filter(Boolean), name].join(",") });
  } finally {
    if (readParty(record)?.pid === process.pid) fs.rmSync(record, { force: true });
  }
}

function run(command: string[], extraEnv: Record<string, string> = {}): number {
  const r = spawnSync(command[0], command.slice(1), { stdio: "inherit", env: { ...process.env, ...extraEnv } });
  if (r.error) throw new Error(`${command[0]} could not start: ${r.error.message}`);
  return r.status ?? 1;
}
