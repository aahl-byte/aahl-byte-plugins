#!/usr/bin/env node
// Runs one capture: builds, starts the app on the worktree's port, waits for it, runs setup and the capture against it,
// and stops the app however the capture ended. The plan arrives as JSON on stdin from the Capture tool.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const meta = {
  why: "Keeps the app a capture runs against inside one process that always stops it, so no agent starts or kills a server.",
  layer: "type",
  takes: ["capture-pictures"],
};

/** Runs one step to the end with the plan's env; a failed step ends the capture with its exit code. */
function step(name, argv, env) {
  if (!argv) return;
  console.log(`capture: ${name}: ${argv.join(" ")}`);
  const r = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env });
  if (r.status !== 0) throw Object.assign(new Error(`${name} exited ${r.status ?? r.signal ?? r.error?.message}`), { exit: r.status || 1 });
}

/** Resolves once the app answers below 500 at `url`; rejects when it exits first or `timeoutSec` passes. */
async function ready(url, app, timeoutSec, log) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) throw new Error(`the app exited ${app.exitCode} before it answered; its last lines:\n${tail(log)}`);
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`the app did not answer ${url} within ${timeoutSec}s; its last lines:\n${tail(log)}`);
}

const tail = (file) => fs.readFileSync(file, "utf8").split("\n").slice(-20).join("\n");

/** Stops the app's whole process group, forcefully once it ignores SIGTERM for 10 seconds. */
async function stop(app) {
  if (app.exitCode !== null) return;
  const gone = new Promise((r) => app.once("exit", r));
  process.kill(-app.pid, "SIGTERM");
  const forced = setTimeout(() => process.kill(-app.pid, "SIGKILL"), 10_000);
  await gone;
  clearTimeout(forced);
}

async function main(plan) {
  const base = `http://127.0.0.1:${plan.port}`;
  const env = { ...process.env, [plan.baseUrlEnv]: base, ...(plan.onlyEnv && plan.only?.length ? { [plan.onlyEnv]: plan.only.join(",") } : {}) };
  step("build", plan.build, env);
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-capture-")), "app.log");
  const out = fs.openSync(log, "a");
  console.log(`capture: start: ${plan.start.join(" ")}`);
  const app = spawn(plan.start[0], plan.start.slice(1), { env, detached: true, stdio: ["ignore", out, out] });
  try {
    await ready(`${base}${plan.ready ?? "/"}`, app, plan.readyTimeoutSec ?? 180, log);
    step("setup", plan.setup, env);
    step("capture", plan.run, env);
    return 0;
  } finally {
    await stop(app);
  }
}

main(JSON.parse(fs.readFileSync(0, "utf8"))).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`capture: ${e.message}`);
    process.exit(e.exit ?? 1);
  }
);
