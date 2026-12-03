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

test("an E2E run that passed on this exact code returns its report without running; an edit or a failure runs again", async () => {
  const { execFileSync } = await import("node:child_process");
  const cwd = tmpDir();
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
  fs.mkdirSync(path.join(cwd, "e2e"));
  fs.writeFileSync(path.join(cwd, "e2e/a.spec.ts"), "test('a', () => {});\n");
  const log = path.join(tmpDir(), "runs.log");
  const node = process.execPath;
  // Stands in for Playwright: logs the run and writes a report that fails while bad.txt exists.
  const playwright = `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},"run\\n");const bad=fs.existsSync("bad.txt");fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME,JSON.stringify({stats:{expected:bad?0:1,unexpected:bad?1:0,flaky:0,skipped:0},suites:[{specs:[{title:"a",file:"e2e/a.spec.ts",line:1,tests:[{projectName:"p",status:bad?"unexpected":"expected",results:[bad?{error:{message:"no"}}:{}]}]}]}]}));process.exit(bad?1:0)`;
  const gw = tmpDir();
  fs.mkdirSync(path.join(gw, "bin"));
  fs.writeFileSync(path.join(gw, "bin/groundwork.mjs"), `import { spawnSync } from "node:child_process"; const a = process.argv.slice(process.argv.indexOf("--") + 1); process.exit(spawnSync(a[0], a.slice(1), { stdio: "inherit" }).status ?? 1);`);
  const runner = path.join(tmpDir(), "playwright.cjs");
  fs.writeFileSync(runner, playwright);
  const config = { e2e: { run: [node, runner], port: [node, "-e", "console.log(3530)"] } };
  const ctx = { ...fakeCtx({ cwd, config }), tmp: undefined, pluginDir: () => gw, run: (s) => runSpec({ cwd, ...s }) };
  const call = (input = {}) => callTool(e2eTool, { spec: "e2e/a.spec.ts", ...input }, ctx);
  const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").length : 0);

  const first = await call();
  assert.equal(first.isError, false, first.text);
  const again = await call();
  assert.match(again.text, /^E2E: 0 failed, 0 flaky, 1 passed, 0 skipped \(kept: it passed on this exact code before, so nothing ran\)/);
  assert.equal(runs(), 1);
  await call({ grep: "a" });
  assert.equal(runs(), 2, "another grep is another run");
  fs.writeFileSync(path.join(cwd, "bad.txt"), "x\n");
  assert.equal((await call()).isError, true);
  await call();
  assert.equal(runs(), 4, "an edit runs it, and a failure is never kept");
});

/** A git checkout whose E2E build logs "build" and writes dist/, and whose spec logs "spec" and fails, so no pass is kept. */
async function builtCheckout() {
  const { execFileSync } = await import("node:child_process");
  const cwd = tmpDir();
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
  fs.mkdirSync(path.join(cwd, "e2e"));
  fs.writeFileSync(path.join(cwd, "e2e/a.spec.ts"), "test('a', () => {});\n");
  fs.writeFileSync(path.join(cwd, ".gitignore"), "dist/\n");
  const log = path.join(tmpDir(), "steps.log");
  const node = process.execPath;
  const step = (name) => [node, "-e", `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)}, "${name}\\n");fs.mkdirSync("dist",{recursive:true});fs.writeFileSync("dist/app.js","built")`];
  const playwright = `require("fs").appendFileSync(${JSON.stringify(log)},"spec\\n");require("fs").writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME,JSON.stringify({stats:{expected:0,unexpected:1,flaky:0,skipped:0},suites:[]}));process.exit(1)`;
  const gw = tmpDir();
  fs.mkdirSync(path.join(gw, "bin"));
  fs.writeFileSync(path.join(gw, "bin/groundwork.mjs"), `import { spawnSync } from "node:child_process"; const a = process.argv.slice(process.argv.indexOf("--") + 1); process.exit(spawnSync(a[0], a.slice(1), { stdio: "inherit" }).status ?? 1);`);
  const runner = path.join(tmpDir(), "playwright.cjs");
  fs.writeFileSync(runner, playwright);
  const config = { build: step("build-tool"), e2e: { run: [node, runner], port: [node, "-e", "console.log(3530)"], build: step("build"), buildOut: "dist" } };
  const ctx = { ...fakeCtx({ cwd, config }), tmp: undefined, pluginDir: () => gw, run: (s) => runSpec({ cwd, ...s }) };
  return {
    cwd,
    ctx,
    steps: () => fs.readFileSync(log, "utf8").trim().split("\n"),
    e2e: () => callTool(e2eTool, { spec: "e2e/a.spec.ts" }, ctx),
    commit: () => {
      execFileSync("git", ["add", "-A"], { cwd });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "head"], { cwd });
    },
  };
}

test("E2E builds first only when the code changed since the checkout's last build, or another build ran since", async () => {
  const { cwd, ctx, steps, e2e, commit } = await builtCheckout();
  await e2e();
  await e2e();
  assert.deepEqual(steps(), ["build", "spec", "spec"], "the same code is not built again");
  fs.writeFileSync(path.join(cwd, "src.ts"), "export const a = 1;\n");
  commit();
  await e2e();
  assert.deepEqual(steps().slice(3), ["build", "spec"], "a newer head builds before the spec");
  await callTool((await loadServer("dev")).find((t) => t.name === "Build"), {}, ctx);
  await e2e();
  assert.deepEqual(steps().slice(5), ["build-tool", "build", "spec"], "another build in the checkout since has E2E build again");
});

test("E2E builds again when its build output is gone, though the code is the same", async () => {
  const { cwd, steps, e2e } = await builtCheckout();
  await e2e();
  fs.rmSync(path.join(cwd, "dist"), { recursive: true, force: true });
  await e2e();
  assert.deepEqual(steps(), ["build", "spec", "build", "spec"]);
});

test("E2E builds again when the output was rebuilt outside agent-tools, though the code is the same", async () => {
  const { cwd, steps, e2e } = await builtCheckout();
  await e2e();
  // A build that empties its output first, as Next's does.
  fs.rmSync(path.join(cwd, "dist"), { recursive: true, force: true });
  fs.mkdirSync(path.join(cwd, "dist"));
  fs.writeFileSync(path.join(cwd, "dist/app.js"), "rebuilt");
  await e2e();
  // A build that leaves the output in place and adds to it.
  fs.writeFileSync(path.join(cwd, "dist/chunk.js"), "more");
  await e2e();
  assert.deepEqual(steps(), ["build", "spec", "build", "spec", "build", "spec"]);
});

test("E2E with no buildOut builds before every call, having no output to check", async () => {
  const { ctx, steps, e2e } = await builtCheckout();
  delete ctx.config.e2e.buildOut;
  await e2e();
  await e2e();
  assert.deepEqual(steps(), ["build", "spec", "build", "spec"]);
});
