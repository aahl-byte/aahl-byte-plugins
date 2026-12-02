#!/usr/bin/env node
// Runs one capture: builds, starts the app on the worktree's port, waits for it, runs setup and the capture against it,
// and stops the app however the capture ended. The plan arrives as JSON on stdin from the Capture tool.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { startGroup, stopGroup, waitReady } from "../lib/app-process.mjs";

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

async function main(plan) {
  const base = `http://127.0.0.1:${plan.port}`;
  const env = { ...process.env, [plan.baseUrlEnv]: base, ...(plan.onlyEnv && plan.only?.length ? { [plan.onlyEnv]: plan.only.join(",") } : {}) };
  step("build", plan.build, env);
  console.log(`capture: start: ${plan.start.join(" ")}`);
  const { child: app, log } = startGroup(plan.start, env);
  try {
    await waitReady(`${base}${plan.ready ?? "/"}`, app, plan.readyTimeoutSec ?? 180, log);
    step("setup", plan.setup, env);
    step("capture", plan.run, env);
    return 0;
  } finally {
    await stopGroup(app);
  }
}

main(JSON.parse(readFileSync(0, "utf8"))).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`capture: ${e.message}`);
    process.exit(e.exit ?? 1);
  }
);
