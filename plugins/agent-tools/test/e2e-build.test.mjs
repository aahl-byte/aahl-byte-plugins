import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exampleConfig, fakeCtx, tmpDir } from "./helpers.mjs";
import { loadServer } from "../lib/server.mjs";
import { buildSpec, callTool } from "../lib/call.mjs";
import { runSpec } from "../lib/exec.mjs";

const e2eTool = (await loadServer("dev")).find((t) => t.name === "E2E");
const withE2E = (extra) => ({ ...exampleConfig, e2e: { ...exampleConfig.e2e, ...extra } });

test("E2E runs the configured build with e2e.env before the specs, and the specs get e2e.env too", async () => {
  const calls = [];
  const run = async (s) => (calls.push(s), s.args.includes("port") ? { exit: 0, stdout: "3530\n", stderr: "" } : { exit: 0, stdout: "built", stderr: "" });
  const config = withE2E({ build: ["npm", "run", "build"], env: { VERCEL_ENV: "preview" } });
  const spec = await buildSpec(e2eTool, { spec: "e2e/access.spec.ts" }, fakeCtx({ config, run }));
  assert.deepEqual(calls.map((c) => [c.program, c.args, c.env]), [
    ["node", ["scripts/wt.mjs", "port", "probe"], undefined],
    ["npm", ["run", "build"], { VERCEL_ENV: "preview" }],
  ]);
  assert.deepEqual(spec.env, { VERCEL_ENV: "preview", E2E_PORT: "3530", PLAYWRIGHT_JSON_OUTPUT_NAME: "/tmp/T/playwright.json" });
});

test("E2E with no build configured runs only the port command before the specs", async () => {
  const calls = [];
  await buildSpec(e2eTool, { spec: "e2e/access.spec.ts" }, fakeCtx({ run: async (s) => (calls.push(s), { exit: 0, stdout: "3530\n", stderr: "" }) }));
  assert.equal(calls.length, 1);
});

test("e2e.env must map variable names to strings", async () => {
  await assert.rejects(buildSpec(e2eTool, { spec: "e2e/access.spec.ts" }, fakeCtx({ config: withE2E({ env: { VERCEL_ENV: 1 } }) })), /e2e.env/);
  await assert.rejects(buildSpec(e2eTool, { spec: "e2e/access.spec.ts" }, fakeCtx({ config: withE2E({ env: { "A;B": "x" } }) })), /e2e.env/);
});

test("a failed E2E build ends the call with the build's errors and never runs the specs", async () => {
  const cwd = tmpDir();
  const ran = path.join(cwd, "specs-ran");
  const node = process.execPath;
  const config = {
    e2e: {
      run: [node, "-e", `require("fs").writeFileSync(${JSON.stringify(ran)}, "")`],
      port: [node, "-e", "console.log(3530)"],
      build: [node, "-e", "console.log('Failed to compile.'); console.log('./src/a.ts:3:1'); console.log('Type error: nope'); process.exit(1)"],
      env: { VERCEL_ENV: "preview" },
    },
  };
  const ctx = { ...fakeCtx({ cwd, config }), tmp: undefined, run: (s) => runSpec({ cwd, ...s }) };
  fs.mkdirSync(path.join(cwd, "e2e"));
  const result = await callTool(e2eTool, { spec: "e2e/a.spec.ts" }, ctx);
  assert.equal(result.isError, true);
  assert.match(result.text, /^E2E: build: failed \(exit 1\)/);
  assert.match(result.text, /Type error: nope/);
  assert.equal(fs.existsSync(ran), false);
});
