#!/usr/bin/env node
// Runs one command against the app: seeds its clone, builds, starts the app on the worktree's port, waits for it, runs setup and the
// command against it, and stops the app however the command ended. Capture and E2E send the plan as JSON on stdin.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { startGroup, stopGroup, waitReady } from "../lib/app-process.mjs";
import { psqlFileArgv } from "../lib/psql.mjs";

export const meta = {
  why: "Keeps the app a capture or spec runs against inside one process that always stops it, so no agent starts or kills a server.",
  layer: "type",
  takes: ["capture-pictures", "run-e2e"],
};

/** Runs one step to the end with the plan's env; a failed step ends the capture with its exit code. */
function step(name, argv, env) {
  if (!argv) return;
  console.error(`with-app: ${name}: ${argv.join(" ")}`);
  const r = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", env });
  if (r.status !== 0) throw Object.assign(new Error(`${name} exited ${r.status ?? r.signal ?? r.error?.message}`), { exit: r.status || 1 });
}

async function main(plan) {
  const base = `http://127.0.0.1:${plan.port}`;
  const env = { ...process.env, ...(plan.baseUrlEnv ? { [plan.baseUrlEnv]: base } : {}), ...(plan.onlyEnv && plan.only?.length ? { [plan.onlyEnv]: plan.only.join(",") } : {}) };
  for (const file of plan.seed ?? []) {
    if (!env.GROUNDWORK_DB_URL) throw new Error("the plan seeds a database but runs on no clone");
    step("seed", psqlFileArgv(env.GROUNDWORK_DB_URL, file), env);
  }
  step("build", plan.build, env);
  console.error(`with-app: start: ${plan.start.join(" ")}`);
  const { child: app, log } = startGroup(plan.start, env);
  try {
    await waitReady(`${base}${plan.ready ?? "/"}`, app, plan.readyTimeoutSec ?? 180, log);
    step("setup", plan.setup, env);
    step(plan.name ?? "run", plan.run, env);
    return 0;
  } finally {
    await stopGroup(app);
  }
}

main(JSON.parse(readFileSync(0, "utf8"))).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`with-app: ${e.message}`);
    process.exit(e.exit ?? 1);
  }
);
