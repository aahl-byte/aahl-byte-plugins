import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fakeCtx, tmpDir } from "./helpers.mjs";
import { loadServer } from "../lib/server.mjs";
import { callTool } from "../lib/call.mjs";
import { runSpec } from "../lib/exec.mjs";

/** A groundwork whose lease hands out pool-1, pool-2, ... and whose release logs the identity it got back. */
function fakeGroundwork() {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(
    path.join(dir, "bin/groundwork.mjs"),
    `import fs from "node:fs"; const log = ${JSON.stringify(path.join(dir, "calls.log"))};
const [, , , verb, , arg] = process.argv;
fs.appendFileSync(log, verb + (verb === "release" ? " " + arg : "") + "\\n");
if (verb === "lease") { const n = fs.readFileSync(log, "utf8").split("\\n").filter((l) => l === "lease").length; console.log(JSON.stringify({ identity: "pool-" + n, url: "postgres://clone-" + n, env: {} })); }`
  );
  return dir;
}

test("LocalDb_Reset gives the session's clone back and leases a fresh one, which later calls then use", async () => {
  const gw = fakeGroundwork();
  const tools = new Map((await loadServer("dev")).map((t) => [t.name, t]));
  const ctx = { ...fakeCtx({ cwd: tmpDir() }), pluginDir: () => gw, run: (spec) => runSpec(spec) };
  const first = await callTool(tools.get("LocalDb_Reset"), {}, ctx);
  assert.equal(first.text, "LocalDb_Reset: the session now holds a fresh clone, pool-1");
  const second = await callTool(tools.get("LocalDb_Reset"), {}, ctx);
  assert.equal(second.text, "LocalDb_Reset: the session now holds a fresh clone, pool-2");
  assert.deepEqual(fs.readFileSync(path.join(gw, "calls.log"), "utf8").trim().split("\n"), ["lease", "release pool-1", "lease"]);
});
