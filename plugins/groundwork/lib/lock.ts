// Machine-wide named readers-writer locks, so heavy work from different repos takes turns. A full heavy suite holds
// the lock exclusively; every other CPU-heavy step holds it shared, beside other shared holders and never beside an
// exclusive one. A shared holder that runs a browser suite also takes one of a few slots, so only so many run at once.
// Each hold is an flock(1) held by a helper process for as long as the command runs, so the lock goes when the holder
// goes, however it ends.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "./checkout.ts";
import { parseJsonc } from "./config.ts";
import { signalGroup, track, untrack } from "./reaper.ts";
import { groundwork } from "./rh.ts";
import { dataRoot } from "./store.ts";
import { recordSpan } from "./tests/timeline.ts";

/** The lock every suite, build or gate that loads the machine takes. */
export const HEAVY = "heavy";

export type LockMode = "exclusive" | "shared";

/** A command stopped at its timeout exits with this, as timeout(1)'s does. */
export const TIMED_OUT_EXIT = 124;

/** How long a timed-out command's group gets after SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 10_000;

/** Slots each class has when the machine config names no count. */
const DEFAULT_SLOTS = 2;

/** The names this process holds, `heavy`, `heavy:shared` or `heavy:slot:<class>`, inherited by everything it runs, so a nested take passes straight through. */
const HELD_ENV = "GROUNDWORK_LOCKS";

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Who holds a lock or waits for it, and how. */
export interface LockParty {
  pid: number;
  /** the process's boot and start time, so a pid the kernel has since given another process counts for nothing */
  start?: string;
  mode: LockMode;
  /** the class of slot it holds or waits for beside the lock, such as e2e */
  slot?: string;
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
const slotFile = (name: string, slot: string, i: number, env = process.env) => path.join(locksDir(env), `${name}.slot-${slot}-${i}.lock`);

/** The machine's slot count for `slot`: `locks.slots.<slot>` in the data root's config.jsonc, else 2. */
export function slotCount(slot: string, env = process.env): number {
  const file = path.join(dataRoot(env), "config.jsonc");
  const cfg = fs.existsSync(file) ? (parseJsonc(fs.readFileSync(file, "utf8")) as { locks?: { slots?: Record<string, number> } }) : {};
  const n = cfg.locks?.slots?.[slot];
  return Number.isInteger(n) && n! > 0 ? n! : DEFAULT_SLOTS;
}

/** How this process holds `name`, or null. */
export function heldMode(name: string, env = process.env): LockMode | null {
  const held = (env[HELD_ENV] ?? "").split(",");
  return held.includes(name) ? "exclusive" : held.includes(`${name}:shared`) ? "shared" : null;
}

export const heldHere = (name: string, env = process.env): boolean => heldMode(name, env) !== null;

/** Whether this process holds one of `slot`'s slots beside `name`, or holds `name` alone, which leaves no one to share a slot with. */
const slotCovered = (name: string, slot: string, env = process.env) =>
  heldMode(name, env) === "exclusive" || (env[HELD_ENV] ?? "").split(",").includes(`${name}:slot:${slot}`);

/** Whether a take in `mode` is already covered by what this process holds. */
const covered = (name: string, mode: LockMode, env = process.env) => {
  const held = heldMode(name, env);
  return held === "exclusive" || (held === "shared" && mode === "shared");
};

export interface LockOptions {
  shared?: boolean;
  polite?: boolean;
  /** a class of slot to hold beside the lock shared, such as e2e */
  slot?: string;
  /** stops the command's whole process group this long after the lock is held */
  timeoutSec?: number;
}

/**
 * `argv` as it runs under the lock, or unchanged when this process already holds enough of it and no timeout is asked;
 * with a timeout it always runs through the lock command, which keeps the time.
 */
export function underLock(name: string, argv: string[], { shared = false, polite = false, slot, timeoutSec }: LockOptions = {}, env = process.env): string[] {
  const mode: LockMode = shared || slot ? "shared" : "exclusive";
  if (covered(name, mode, env) && (!slot || slotCovered(name, slot, env)) && !timeoutSec) return argv;
  const flags = [...(mode === "shared" ? ["--shared"] : polite ? ["--polite"] : []), ...(slot ? ["--slot", slot] : []), ...(timeoutSec ? ["--timeout-sec", String(timeoutSec)] : [])];
  return groundwork("lock", name, ...flags, "--", ...argv);
}

/** The boot and start time of `pid`, from /proc; null where there is no /proc or no such process. */
function processStart(pid: number): string | null {
  try {
    const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    // The fields after the command name, which may hold spaces and parentheses; the start time is field 22.
    return `${boot}:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`;
  } catch {
    return null;
  }
}

function party(command: string[], mode: LockMode, slot?: string): LockParty {
  const cwd = process.cwd();
  const repo = git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  const start = processStart(process.pid);
  return { pid: process.pid, ...(start ? { start } : {}), mode, ...(slot ? { slot } : {}), repo, branch: git(cwd, ["branch", "--show-current"]) ?? "", command, since: new Date().toISOString() };
}

/** Whether the party's process still runs: its pid is live and, when its start was recorded, is still the same process. */
function alive(p: LockParty): boolean {
  if (p.start) return processStart(p.pid) === p.start;
  try {
    process.kill(p.pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The live parties recorded in `dir`; a record left by a process that has exited is removed. */
function readParties(dir: string): LockParty[] {
  if (!fs.existsSync(dir)) return [];
  const live: LockParty[] = [];
  for (const f of fs.readdirSync(dir)) {
    const file = path.join(dir, f);
    let p: LockParty;
    try {
      p = JSON.parse(fs.readFileSync(file, "utf8")) as LockParty;
    } catch {
      continue;
    }
    if (alive(p)) live.push({ ...p, mode: p.mode ?? "exclusive" });
    else fs.rmSync(file, { force: true });
  }
  return live;
}

/** Each lock's live holders and waiters; a record left by a process that has exited is removed. */
export function lockStates(env = process.env): LockState[] {
  if (!fs.existsSync(locksDir(env))) return [];
  const names = fs.readdirSync(locksDir(env)).filter((f) => f.endsWith(".lock")).map((f) => f.slice(0, -".lock".length)).filter((n) => NAME.test(n));
  return names.sort().map((name) => ({ name, holders: readParties(partiesDir(name, "holders", env)), waiters: readParties(partiesDir(name, "waiters", env)) }));
}

/** A party as people read it: pid, how it holds, repo and branch, the command, and how long ago in Boise time. */
export function describeParty(p: LockParty, now = Date.now()): string {
  const since = new Date(p.since);
  const clock = since.toLocaleTimeString("en-US", { timeZone: "America/Boise", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const mins = Math.round((now - since.getTime()) / 60_000);
  return `pid ${p.pid} (${p.mode}${p.slot ? `, ${p.slot} slot` : ""}) in ${p.repo}${p.branch ? ` (${p.branch})` : ""}, running \`${p.command.join(" ")}\`, since ${clock} (${mins} min)`;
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

/** Holds whichever of `files` frees first, exclusively, and stops waiting for the rest. */
async function holdAny(files: string[]): Promise<Hold> {
  const takes = files.map((f) => hold(f, "exclusive"));
  const won = await Promise.any(takes.map((t, i) => t.held.then((h) => ({ h, i }))));
  takes.forEach((t, i) => {
    if (i === won.i) return;
    t.held.then((h) => h.release(), () => {});
    t.child.stdin!.end();
    t.child.kill();
  });
  return won.h;
}

/** Set by a background harness, such as tune or cleanup: every exclusive take beneath it is polite. */
export const POLITE_ENV = "GROUNDWORK_POLITE";

/**
 * Runs `command` holding the named lock and returns its exit code. A process already holding enough of it runs the
 * command straight away; one holding it shared can't take it exclusively. A busy lock prints who holds it, lists this
 * process as a waiter, and blocks; the wait goes on the run's timeline, when there is one. A polite exclusive taker,
 * asked for or under a background harness's GROUNDWORK_POLITE, skips the turnstile, so it waits for a gap and never
 * holds up shared takers behind it. A `slot` takes the lock shared and then one of the class's slots, always in that
 * order, so a slot holder never waits on the lock and no two takers wait on each other. A `timeoutSec` stops the
 * command's process group that long after everything is held, and returns TIMED_OUT_EXIT.
 */
export async function runLocked(name: string, command: string[], { waitMsg, shared: sharedAsked = false, polite: politeAsked = false, slot, timeoutSec }: LockOptions & { waitMsg?: string } = {}): Promise<number> {
  const polite = politeAsked || process.env[POLITE_ENV] === "1";
  const shared = sharedAsked || !!slot;
  if (!NAME.test(name)) throw new Error(`a lock name is lowercase letters, digits and dashes, not ${name}`);
  if (slot !== undefined && !NAME.test(slot)) throw new Error(`a slot class is lowercase letters, digits and dashes, not ${slot}`);
  if (!command.length) throw new Error("name the command to run after --");
  const mode: LockMode = shared ? "shared" : "exclusive";
  const needLock = !covered(name, mode);
  const needSlot = !!slot && !slotCovered(name, slot);
  if (!needLock && !needSlot) return run(command, {}, timeoutSec);
  if (heldMode(name) === "shared" && mode === "exclusive") throw new Error(`this process holds ${name} shared, and a shared holder can't take it exclusively; take it exclusively around the whole command instead`);

  for (const kind of ["holders", "waiters"] as const) fs.mkdirSync(partiesDir(name, kind), { recursive: true });
  const me = party(command, mode, needSlot ? slot : undefined);
  const waiter = path.join(partiesDir(name, "waiters"), `${process.pid}.json`);
  const holder = path.join(partiesDir(name, "holders"), `${process.pid}.json`);
  fs.writeFileSync(waiter, JSON.stringify(me));
  const asked = Date.now();
  const announce = setTimeout(() => {
    const holders = readParties(partiesDir(name, "holders")).filter((h) => !needSlot || !needLock || h.slot === slot);
    const who = holders.length ? holders.map((h) => describeParty(h)).join("; ") : "an exclusive taker ahead of this one";
    console.error(`groundwork lock ${name}: waiting to take it ${mode}${needSlot ? ` with a ${slot} slot` : ""}; held by ${who}${waitMsg ? `\n${waitMsg}` : ""}`);
  }, 300);

  const holds: Hold[] = [];
  try {
    if (needLock && polite && mode === "exclusive") holds.push(await hold(lockFile(name), mode).held);
    else if (needLock) {
      const gate = await hold(gateFile(name), "exclusive").held;
      try {
        holds.push(await hold(lockFile(name), mode).held);
      } finally {
        await gate.release();
      }
    }
    if (needSlot) holds.push(await holdAny(Array.from({ length: slotCount(slot!) }, (_, i) => slotFile(name, slot!, i))));
  } catch (e) {
    for (const h of holds.reverse()) await h.release();
    throw e;
  } finally {
    clearTimeout(announce);
    fs.rmSync(waiter, { force: true });
  }
  const acquired = Date.now();
  if (acquired - asked > 100) recordSpan({ name: `wait for the ${name} lock`, cat: "setup", kind: "lock-wait", start: asked, end: acquired });
  fs.writeFileSync(holder, JSON.stringify({ ...me, since: new Date(acquired).toISOString() }));
  try {
    const marks = [...(needLock ? [shared ? `${name}:shared` : name] : []), ...(needSlot ? [`${name}:slot:${slot}`] : [])];
    const held = [...(process.env[HELD_ENV] ?? "").split(",").filter(Boolean), ...marks].join(",");
    return await run(command, { [HELD_ENV]: held }, timeoutSec);
  } finally {
    fs.rmSync(holder, { force: true });
    for (const h of holds.reverse()) await h.release();
  }
}

/**
 * Runs the command to its end. With a timeout it runs in a process group of its own, ended with this process, and the
 * whole group is stopped at the timeout: SIGTERM, then SIGKILL after a grace period.
 */
async function run(command: string[], extraEnv: Record<string, string> = {}, timeoutSec?: number): Promise<number> {
  const env = { ...process.env, ...extraEnv };
  if (!timeoutSec) {
    const r = spawnSync(command[0], command.slice(1), { stdio: "inherit", env });
    if (r.error) throw new Error(`${command[0]} could not start: ${r.error.message}`);
    return r.status ?? 1;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { stdio: ["ignore", "inherit", "inherit"], env, detached: true });
    child.on("error", (e) => reject(new Error(`${command[0]} could not start: ${e.message}`)));
    track(child.pid);
    let timedOut = false;
    let force: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`groundwork lock: \`${command.join(" ")}\` ran past its ${timeoutSec} s timeout, so its process group was stopped`);
      signalGroup(child.pid, "SIGTERM");
      force = setTimeout(() => signalGroup(child.pid, "SIGKILL"), KILL_GRACE_MS);
    }, timeoutSec * 1000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      clearTimeout(force);
      // A timed-out command's group goes whole, whatever of it outlived its leader.
      if (timedOut) signalGroup(child.pid, "SIGKILL");
      untrack(child.pid);
      resolve(timedOut ? TIMED_OUT_EXIT : (code ?? 1));
    });
  });
}
