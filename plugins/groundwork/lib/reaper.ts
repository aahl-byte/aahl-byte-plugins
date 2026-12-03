// The process groups this process starts end with it. A detached reaper holds a pipe from this process and ends every
// group still listed once the pipe closes, which covers a SIGKILL no handler sees.
import { spawn, type ChildProcessByStdio } from "node:child_process";
import path from "node:path";
import type { Writable } from "node:stream";

const REAPER = path.resolve(import.meta.dirname, "..", "bin", "reaper.mjs");
let reaper: ChildProcessByStdio<Writable, null, null> | undefined;

function reaperInput(): Writable {
  if (!reaper) {
    reaper = spawn(process.execPath, [REAPER], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    reaper.on("error", () => {});
    reaper.stdin.on("error", () => {});
    reaper.unref();
    (reaper.stdin as Writable & { unref(): void }).unref();
  }
  return reaper.stdin;
}

/** Lists the group led by `pgid` to be ended with this process. */
export function track(pgid: number | undefined): void {
  if (pgid) reaperInput().write(`+${pgid}\n`);
}

/** Takes an ended group off the list. */
export function untrack(pgid: number | undefined): void {
  if (pgid && reaper) reaper.stdin.write(`-${pgid}\n`);
}

/** Sends `signal` to the group led by `pgid`, if it is still there. */
export function signalGroup(pgid: number | undefined, signal: NodeJS.Signals): void {
  try {
    if (pgid) process.kill(-pgid, signal);
  } catch {}
}
