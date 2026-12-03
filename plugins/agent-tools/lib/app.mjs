// The session's running app and its browser: started by App_Open on the worktree's port, on the session's clone, and
// stopped by App_Close or when this server exits. Every browser command goes through groundwork app.
import { spawn } from "node:child_process";
import path from "node:path";
import { forgetBuild } from "./build.mjs";
import { need } from "./config.mjs";
import { sessionClone } from "./lease.mjs";
import { psqlFileArgv } from "./psql.mjs";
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

/** The app's seed files, from the worktree; a file outside it is refused. */
export function seedFiles(ctx, seed = []) {
  return seed.map((f) => {
    const abs = path.resolve(ctx.cwd, f);
    if (!abs.startsWith(ctx.cwd + path.sep)) throw new Error(`app.seed file ${f} is outside the worktree`);
    return abs;
  });
}

let seededClone;

/**
 * Runs app.seed's SQL files on the session's clone, once per clone: data the app needs to be usable, such as the test
 * user's settings, which the repo's tests start without, so only the App tools and Capture apply it.
 */
async function seedSessionClone(ctx, app) {
  if (!app.seed?.length || app.db === false) return;
  const clone = await sessionClone(ctx);
  if (seededClone === clone.identity) return;
  for (const file of seedFiles(ctx, app.seed)) {
    const [program, ...args] = psqlFileArgv(clone.url, file);
    const r = await ctx.run({ program, args, timeoutMs: 5 * 60 * 1000 });
    if (r.exit !== 0) throw new Error(`app.seed ${path.relative(ctx.cwd, file)} failed on the session's clone: ${`${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-10).join("\n")}`);
  }
  seededClone = clone.identity;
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
  await seedSessionClone(ctx, app);
  if (app.build) {
    forgetBuild(ctx);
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
  running = { supervisor, port, env };
  return { port };
}

/**
 * Signs the browser session in, for an app that gates its pages: runs app.signIn.run once per app start against the
 * app on `port`, the way the repo's own e2e setup signs in, then loads the storage state it saved into the browser.
 * The command gets SIGN_IN_EMAIL as app.signIn.email when that is set, the account the recipe signs in as.
 * Throws with the command's output when sign-in fails, so App_Open never hands back a signed-out page as if it worked.
 */
export async function signIn(ctx, port) {
  const app = need(ctx.config, "app");
  const signIn = app.signIn;
  if (!signIn) return;
  const state = need(signIn, "storageState");
  if (!running?.signedIn) {
    const [program, ...args] = need(signIn, "run").map((a) => a.replaceAll("{port}", port));
    const portEnv = ctx.config.e2e?.portEnv ?? "E2E_PORT";
    const r = await ctx.run({ program, args, env: { ...(running?.env ?? {}), [portEnv]: port, APP_URL: `http://127.0.0.1:${port}`, ...(signIn.email ? { SIGN_IN_EMAIL: signIn.email } : {}) }, timeoutMs: 10 * 60 * 1000 });
    if (r.exit !== 0) throw new Error(`app.signIn.run (${[program, ...args].join(" ")}) exited ${r.exit}: ${`${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-15).join("\n")}`);
    if (running) running.signedIn = true;
  }
  const loaded = await ctx.run({ ...appCommand(ctx, browserSession(ctx), "state-load", state) });
  if (loaded.exit !== 0) throw new Error(`loading ${state} into the browser failed: ${`${loaded.stdout}\n${loaded.stderr}`.trim().split("\n").slice(-10).join("\n")}`);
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
