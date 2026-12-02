import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fakeCtx, PLUGIN_ROOT, tmpDir } from "./helpers.mjs";
import { loadServer } from "../lib/server.mjs";
import { callTool } from "../lib/call.mjs";
import { runSpec } from "../lib/exec.mjs";

const APP = `require("http").createServer((q, s) => s.end("ok")).listen(Number(process.argv[1]), "127.0.0.1");`;

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return String(port);
}

const answers = (port) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);

async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(what);
}

/** A groundwork whose app command logs its arguments, and a worktree whose app runs APP on `port`. */
function world(port) {
  const gw = tmpDir();
  fs.mkdirSync(path.join(gw, "bin"));
  const log = path.join(gw, "calls.log");
  fs.writeFileSync(path.join(gw, "bin/groundwork.mjs"), `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");`);
  const config = { app: { start: [process.execPath, "-e", APP, "{port}"], db: false }, e2e: { port: ["echo", port] } };
  const cwd = path.join(tmpDir(), "wt-a");
  fs.mkdirSync(cwd);
  const ctx = { ...fakeCtx({ cwd, config }), pluginDir: () => gw, run: (spec) => runSpec({ cwd, ...spec }) };
  return { ctx, calls: () => fs.readFileSync(log, "utf8").trim().split("\n") };
}

test("App_Open starts the app on the worktree's port once and opens the browser on it, and App_Close stops both", async () => {
  const port = await freePort();
  const { ctx, calls } = world(port);
  const tools = new Map((await loadServer("dev")).map((t) => [t.name, t]));
  const opened = await callTool(tools.get("App_Open"), { path: "/history" }, ctx);
  assert.equal(opened.isError, false, opened.text);
  assert.equal(await answers(port), true);
  await callTool(tools.get("App_Open"), {}, ctx);
  await callTool(tools.get("App_Close"), {}, ctx);
  assert.equal(await answers(port), false, "the app is stopped");
  assert.deepEqual(calls(), [`app open wt-a --port=${port} --path=/history`, `app open wt-a --port=${port}`, "app close wt-a"]);
});

test("the app stops when the server that started it is killed outright", async () => {
  const port = await freePort();
  const owner = spawn(process.execPath, ["--input-type=module", "-e", `
    import { ensureApp } from ${JSON.stringify(path.join(PLUGIN_ROOT, "lib/app.mjs"))};
    import { runSpec } from ${JSON.stringify(path.join(PLUGIN_ROOT, "lib/exec.mjs"))};
    const config = { app: { start: [process.execPath, "-e", ${JSON.stringify(APP)}, "{port}"], db: false }, e2e: { port: ["echo", "${port}"] } };
    await ensureApp({ cwd: process.cwd(), config, run: (spec) => runSpec(spec) });
    console.log("up");
    setInterval(() => {}, 1000);
  `], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => owner.stdout.once("data", r));
  assert.equal(await answers(port), true);
  owner.kill("SIGKILL");
  await until(async () => !(await answers(port)), "the app outlived the server that started it");
});

test("a gated app signs the browser in once per app start through the repo's own setup, then opens the page asked for", async () => {
  const port = await freePort();
  const { ctx, calls } = world(port);
  const signins = path.join(ctx.cwd, "signins.log");
  ctx.config.app.signIn = {
    run: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(signins)}, process.env.E2E_PORT + "\\n"); require("fs").writeFileSync("e2e-auth.json", "{}")`],
    storageState: "e2e-auth.json",
  };
  const tools = new Map((await loadServer("dev")).map((t) => [t.name, t]));
  const first = await callTool(tools.get("App_Open"), { path: "/dashboard/v3/cal" }, ctx);
  assert.equal(first.isError, false, first.text);
  await callTool(tools.get("App_Open"), {}, ctx);
  await callTool(tools.get("App_Close"), {}, ctx);
  assert.equal(fs.readFileSync(signins, "utf8"), `${port}\n`, "signed in once, against the app's port");
  assert.deepEqual(calls(), [
    `app open wt-a --port=${port} --path=/dashboard/v3/cal`,
    "app wt-a state-load e2e-auth.json",
    "app wt-a goto /dashboard/v3/cal",
    `app open wt-a --port=${port}`,
    "app wt-a state-load e2e-auth.json",
    "app wt-a goto /",
    "app close wt-a",
  ]);
});
