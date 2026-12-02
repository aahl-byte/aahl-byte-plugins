import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PLUGIN_ROOT, tmpDir } from "./helpers.mjs";

/** An app that answers every request with 200 on the port it is given, and logs that it started. */
const APP = `require("http").createServer((q, s) => s.end("ok")).listen(Number(process.argv[1]), "127.0.0.1", () => console.log("listening"));`;

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return String(port);
}

const answers = (port) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);

function capture(plan) {
  return spawnSync(process.execPath, [path.join(PLUGIN_ROOT, "bin/with-app.mjs")], { input: JSON.stringify(plan), encoding: "utf8" });
}

test("a capture starts the app, runs setup and the capture against its base URL with the items to capture, and stops the app", async () => {
  const dir = tmpDir();
  const port = await freePort();
  const seen = path.join(dir, "seen.txt");
  const r = capture({
    port,
    start: [process.execPath, "-e", APP, port],
    setup: [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(path.join(dir, "setup"))}, "")`],
    run: [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(seen)}, process.env.WALK_BASE_URL + " " + process.env.CAPTURE_ONLY)`],
    baseUrlEnv: "WALK_BASE_URL",
    onlyEnv: "CAPTURE_ONLY",
    only: ["dark-mode", "sr-list/filters"],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, "setup")));
  assert.equal(fs.readFileSync(seen, "utf8"), `http://127.0.0.1:${port} dark-mode,sr-list/filters`);
  assert.equal(await answers(port), false, "the app is stopped");
});

test("a failed capture still stops the app and exits with the capture's code, and an app that dies first is reported with its output", async () => {
  const port = await freePort();
  const failed = capture({ port, start: [process.execPath, "-e", APP, port], run: [process.execPath, "-e", "process.exit(4)"], baseUrlEnv: "BASE", name: "capture" });
  assert.equal(failed.status, 4);
  assert.match(failed.stderr, /with-app: capture exited 4/);
  assert.equal(await answers(port), false);

  const dead = capture({ port, start: [process.execPath, "-e", "console.log('no database'); process.exit(2)"], run: ["true"], baseUrlEnv: "BASE" });
  assert.equal(dead.status, 1);
  assert.match(dead.stderr, /the app exited 2 before it answered; its last lines:\nno database/);
});

test("a seeded capture runs each seed file with psql on its clone before it builds, and refuses a seed with no clone", async () => {
  const dir = tmpDir();
  const port = await freePort();
  const log = path.join(dir, "steps.log");
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(path.join(dir, "bin/psql"), `#!/bin/sh\necho "psql $*" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
  const plan = {
    port,
    seed: [path.join(dir, "app-seed.sql")],
    build: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(log)}, "build\\n")`],
    start: [process.execPath, "-e", APP, port],
    run: ["true"],
    baseUrlEnv: "BASE",
  };
  const env = { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}` };
  const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, "bin/with-app.mjs")], { input: JSON.stringify(plan), encoding: "utf8", env: { ...env, GROUNDWORK_DB_URL: "postgres://clone" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [`psql --no-psqlrc --set=ON_ERROR_STOP=1 --quiet --dbname=postgres://clone --file=${path.join(dir, "app-seed.sql")}`, "build"]);

  const bare = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, "bin/with-app.mjs")], { input: JSON.stringify(plan), encoding: "utf8", env });
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /the plan seeds a database but runs on no clone/);
});
