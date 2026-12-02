// The session's running app and its browser: started by App_Open on the worktree's port, on the session's clone, and
// stopped by App_Close or when this server exits. Every browser command goes through groundwork app.
import { spawn } from "node:child_process";
import path from "node:path";
import { need } from "./config.mjs";
import { sessionClone } from "./lease.mjs";
import { PLUGIN_ROOT } from "./plugins.mjs";
import { worktreePort } from "./port.mjs";

const SUPERVISOR = path.join(PLUGIN_ROOT, "bin/app-supervisor.mjs");

let running;

/** The browser session's name: the worktree's folder, so parallel worktrees of one project never share a browser. */
export const browserSession = (ctx) => path.basename(ctx.cwd).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "") || "app";

/** `groundwork app <args>` in the session's folder. */
export const appCommand = (ctx, ...args) => ({ program: process.execPath, args: [`${ctx.pluginDir("groundwork")}/bin/groundwork.mjs`, "app", ...args], timeoutMs: 5 * 60 * 1000 });

/** The env the app runs with: the project's app.env, then the session's clone unless app.db is false. */
async function appEnv(ctx, app) {
  const clone = app.db === false ? {} : (await sessionClone(ctx)).env;
  return { ...(app.env ?? {}), ...clone };
}

/**
 * Builds the app, then starts it on the worktree's port under a supervisor that stops it when this server exits.
 * Returns `{ built }` holding a failed build's result, or `{ port }` once the app answers; a running app is reused.
 */
export async function ensureApp(ctx) {
  if (running) return { port: running.port };
  const app = need(ctx.config, "app");
  const port = await worktreePort(ctx);
  const env = await appEnv(ctx, app);
  if (app.build) {
    const built = await ctx.run({ program: app.build[0], args: app.build.slice(1), env, timeoutMs: 15 * 60 * 1000 });
    if (built.exit !== 0) return { built };
  }
  const start = need(app, "start").map((a) => a.replaceAll("{port}", port));
  const plan = { start, port, ready: app.ready, readyTimeoutSec: app.readyTimeoutSec };
  const supervisor = spawn(process.execPath, [SUPERVISOR, JSON.stringify(plan)], { cwd: ctx.cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  const first = await new Promise((resolve) => {
    let out = "";
    supervisor.stdout.on("data", (d) => {
      out += d;
      if (out.includes("\n")) resolve(out.split("\n")[0]);
    });
    supervisor.on("exit", (code) => resolve(`failed: ${JSON.stringify(`the app supervisor exited ${code}`)}`));
  });
  if (first !== "ready") throw new Error(JSON.parse(first.replace(/^failed: /, "")));
  running = { supervisor, port };
  return { port };
}

/** Stops the session's app, if one runs; true when it did. */
export async function stopApp() {
  if (!running) return false;
  const { supervisor } = running;
  running = undefined;
  if (supervisor.exitCode === null) {
    const gone = new Promise((r) => supervisor.once("exit", r));
    supervisor.stdin.end();
    await gone;
  }
  return true;
}
