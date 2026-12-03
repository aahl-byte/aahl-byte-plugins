// An app server started for a session or a capture: its own process group, polled until it answers, stopped as a group.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { track, untrack } from "./reaper.mjs";

/** Starts `start` in its own process group, ended with this process, with its output in a log file; returns the child and the log's path. */
export function startGroup(start, env) {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-app-")), "app.log");
  const out = fs.openSync(log, "a");
  const child = spawn(start[0], start.slice(1), { env, detached: true, stdio: ["ignore", out, out] });
  track(child.pid);
  child.once("exit", () => untrack(child.pid));
  return { child, log };
}

/** Resolves once the app answers below 500 at `url`; rejects when it exits first or `timeoutSec` passes. */
export async function waitReady(url, child, timeoutSec, log) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the app exited ${child.exitCode} before it answered; its last lines:\n${tail(log)}`);
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`the app did not answer ${url} within ${timeoutSec}s; its last lines:\n${tail(log)}`);
}

/** Stops the app's whole process group, forcefully once it ignores SIGTERM for 10 seconds. */
export async function stopGroup(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once("exit", r));
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    return;
  }
  const forced = setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  }, 10_000);
  await gone;
  clearTimeout(forced);
}

export const tail = (file) => fs.readFileSync(file, "utf8").split("\n").slice(-20).join("\n");
