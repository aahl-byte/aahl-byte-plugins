// Machine-wide named readers-writer locks, so heavy work from different repos takes turns. A full heavy suite holds
// the lock exclusively; every other CPU-heavy step holds it shared, beside other shared holders and never beside an
// exclusive one. Each hold is an flock(1) held by a helper process for as long as the command runs, so the lock goes
// when the holder goes, however it ends.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "./checkout.ts";
import { groundwork } from "./rh.ts";
import { dataRoot } from "./store.ts";
import { recordSpan } from "./tests/timeline.ts";

/** The lock every suite, build or gate that loads the machine takes. */
export const HEAVY = "heavy";

export type LockMode = "exclusive" | "shared";

/** The names this process holds, `heavy` or `heavy:shared`, inherited by everything it runs, so a nested take passes straight through. */
const HELD_ENV = "GROUNDWORK_LOCKS";

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Who holds a lock or waits for it, and how. */
export interface LockParty {
  pid: number;
  mode: LockMode;
  repo: string;
  branch: string;
  command: string[];
  since: string;
}

export interface LockState {
  name: string;
  holders: LockParty[];
  waiters: LockParty[];
}

const locksDir = (env = process.env) => path.join(dataRoot(env), "locks");
const lockFile = (name: string, env = process.env) => path.join(locksDir(env), `${name}.lock`);
// The turnstile: every taker passes it, and an exclusive taker keeps it shut while it waits, so a stream of shared
// takers can't starve a suite.
const gateFile = (name: string, env = process.env) => path.join(locksDir(env), `${name}.gate`);
const partiesDir = (name: string, kind: "holders" | "waiters", env = process.env) => path.join(locksDir(env), `${name}.${kind}`);

/** How this process holds `name`, or null. */
export function heldMode(name: string, env = process.env): LockMode | null {
  const held = (env[HELD_ENV] ?? "").split(",");
  return held.includes(name) ? "exclusive" : held.includes(`${name}:shared`) ? "shared" : null;
}

export const heldHere = (name: string, env = process.env): boolean => heldMode(name, env) !== null;

/** Whether a take in `mode` is already covered by what this process holds. */
const covered = (name: string, mode: LockMode, env = process.env) => {
  const held = heldMode(name, env);
  return held === "exclusive" || (held === "shared" && mode === "shared");
};

/** `argv` as it runs under the lock in `mode`, or unchanged when this process already holds enough of it. */
export function underLock(name: string, argv: string[], { shared = false, polite = false }: { shared?: boolean; polite?: boolean } = {}, env = process.env): string[] {
  return covered(name, shared ? "shared" : "exclusive", env) ? argv : groundwork("lock", name, ...(shared ? ["--shared"] : polite ? ["--polite"] : []), "--", ...argv);
}

function party(command: string[], mode: LockMode): LockParty {
  const cwd = process.cwd();
  const repo = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  return { pid: process.pid, mode, repo, branch: git(cwd, ["branch", "--show-current"]) ?? "", command, since: new Date().toISOString() };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

function readParties(dir: string): LockParty[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((f) => {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as LockParty;
        return alive(p.pid) ? { ...p, mode: p.mode ?? "exclusive" } : null;
      } catch {
        return null;
      }
    })
    .filter((p): p is LockParty => p !== null);
}

/** Each lock's live holders and waiters; a record left by a process that has exited counts for nothing. */
export function lockStates(env = process.env): LockState[] {
  if (!fs.existsSync(locksDir(env))) return [];
  const names = fs.readdirSync(locksDir(env)).filter((f) => f.endsWith(".lock")).map((f) => f.slice(0, -".lock".length));
  return names.sort().map((name) => ({ name, holders: readParties(partiesDir(name, "holders", env)), waiters: readParties(partiesDir(name, "waiters", env)) }));
}

/** A party as people read it: pid, how it holds, repo and branch, the command, and how long ago in Boise time. */
export function describeParty(p: LockParty, now = Date.now()): string {
  const since = new Date(p.since);
  const clock = since.toLocaleTimeString("en-US", { timeZone: "America/Boise", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const mins = Math.round((now - since.getTime()) / 60_000);
  return `pid ${p.pid} (${p.mode}) in ${p.repo}${p.branch ? ` (${p.branch})` : ""}, running \`${p.command.join(" ")}\`, since ${clock} (${mins} min)`;
}

/** An flock on `file` held by a helper process until `release`; resolves once the helper holds it. */
interface Hold {
  release(): Promise<void>;
}

const HOLDER = `process.stdout.write("held\\n"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0));`;

function hold(file: string, mode: LockMode): { held: Promise<Hold>; child: ChildProcess } {
  const child = spawn("flock", [mode === "shared" ? "-s" : "-x", file, process.execPath, "-e", HOLDER], { stdio: ["pipe", "pipe", "inherit"] });
  const held = new Promise<Hold>((resolve, reject) => {
    child.on("error", (e) => reject(new Error(`flock could not start: ${e.message}; install util-linux's flock`)));
    child.on("exit", (code) => reject(new Error(`flock on ${file} ended (${code}) before it held the lock`)));
    child.stdout!.once("data", () =>
      resolve({
        release: () =>
          new Promise<void>((done) => {
            if (child.exitCode !== null) return done();
            child.removeAllListeners("exit");
            child.once("exit", () => done());
            child.stdin!.end();
          }),
      }),
    );
  });
  return { held, child };
}

/**
 * Runs `command` holding the named lock in `mode` and returns its exit code. A process already holding enough of it
 * runs the command straight away; one holding it shared can't take it exclusively. A busy lock prints who holds it,
 * lists this process as a waiter, and blocks; the wait goes on the run's timeline, when there is one. A polite
 * exclusive taker, asked for or under a background harness's GROUNDWORK_POLITE, skips the turnstile, so it waits for a
 * gap and never holds up shared takers behind it.
 */
/** Set by a background harness, such as tune or cleanup: every exclusive take beneath it is polite. */
export const POLITE_ENV = "GROUNDWORK_POLITE";

export async function runLocked(name: string, command: string[], { waitMsg, shared = false, polite: politeAsked = false }: { waitMsg?: string; shared?: boolean; polite?: boolean } = {}): Promise<number> {
  const polite = politeAsked || process.env[POLITE_ENV] === "1";
  if (!NAME.test(name)) throw new Error(`a lock name is lowercase letters, digits and dashes, not ${name}`);
  if (!command.length) throw new Error("name the command to run after --");
  const mode: LockMode = shared ? "shared" : "exclusive";
  if (covered(name, mode)) return run(command);
  if (heldMode(name) === "shared") throw new Error(`this process holds ${name} shared, and a shared holder can't take it exclusively; take it exclusively around the whole command instead`);

  for (const kind of ["holders", "waiters"] as const) fs.mkdirSync(partiesDir(name, kind), { recursive: true });
  const me = party(command, mode);
  const waiter = path.join(partiesDir(name, "waiters"), `${process.pid}.json`);
  const holder = path.join(partiesDir(name, "holders"), `${process.pid}.json`);
  fs.writeFileSync(waiter, JSON.stringify(me));
  const asked = Date.now();
  const announce = setTimeout(() => {
    const holders = readParties(partiesDir(name, "holders"));
    const who = holders.length ? holders.map((h) => describeParty(h)).join("; ") : "an exclusive taker ahead of this one";
    console.error(`groundwork lock ${name}: waiting to take it ${mode}; held by ${who}${waitMsg ? `\n${waitMsg}` : ""}`);
  }, 300);

  let main: Hold;
  try {
    if (polite && mode === "exclusive") main = await hold(lockFile(name), mode).held;
    else {
      const gate = await hold(gateFile(name), "exclusive").held;
      try {
        main = await hold(lockFile(name), mode).held;
      } finally {
        await gate.release();
      }
    }
  } finally {
    clearTimeout(announce);
    fs.rmSync(waiter, { force: true });
  }
  const acquired = Date.now();
  if (acquired - asked > 100) recordSpan({ name: `wait for the ${name} lock`, cat: "setup", kind: "lock-wait", start: asked, end: acquired });
  fs.writeFileSync(holder, JSON.stringify({ ...me, since: new Date(acquired).toISOString() }));
  try {
    const held = [...(process.env[HELD_ENV] ?? "").split(",").filter(Boolean), shared ? `${name}:shared` : name].join(",");
    return run(command, { [HELD_ENV]: held });
  } finally {
    fs.rmSync(holder, { force: true });
    await main.release();
  }
}

function run(command: string[], extraEnv: Record<string, string> = {}): number {
  const r = spawnSync(command[0], command.slice(1), { stdio: "inherit", env: { ...process.env, ...extraEnv } });
  if (r.error) throw new Error(`${command[0]} could not start: ${r.error.message}`);
  return r.status ?? 1;
}
