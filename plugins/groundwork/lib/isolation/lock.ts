// A lock file holding its owner's pid, so two processes never lease the same port block or run gc at once.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const STALE_MS = 10 * 60_000;
const RETRY_MS = 25;

/** Runs `fn` holding `file`; waits up to `waitMs` for another holder, then returns "held" without running it. */
export async function withLock<T>(file: string, waitMs: number, fn: () => T | Promise<T>): Promise<T | "held"> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + waitMs;
  while (!tryTake(file)) {
    if (Date.now() >= deadline) return "held";
    await sleep(RETRY_MS);
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Takes the lock when it is free, or when its holder has exited or held it past STALE_MS. */
function tryTake(file: string): boolean {
  try {
    fs.writeFileSync(file, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    if (!isStale(file)) return false;
    fs.rmSync(file, { force: true });
    return tryTake(file);
  }
}

function isStale(file: string): boolean {
  try {
    const old = Date.now() - fs.statSync(file).mtimeMs > STALE_MS;
    const holder = fs.readFileSync(file, "utf8");
    // An empty file is a holder between creating it and writing its pid.
    return old || (holder !== "" && !alive(Number(holder)));
  } catch {
    return false;
  }
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
