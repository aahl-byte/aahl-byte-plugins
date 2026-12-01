import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fakeCtx, PLUGIN_ROOT, tmpDir } from "./helpers.mjs";
import { loadServer } from "../lib/server.mjs";
import { callTool } from "../lib/call.mjs";

const PROVEN = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "../groundwork/examples/output/rules-prove.json"), "utf8"));

/** A groundwork plugin whose CLI prints `stdout` and `stderr` and exits with `exit`, whatever it is asked. */
function fakeGroundwork({ stdout = "", stderr = "", exit = 0 }) {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(
    path.join(dir, "bin/groundwork.mjs"),
    `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = ${exit};`
  );
  return dir;
}

async function call(name, input, answer) {
  const tool = (await loadServer("plugin-scripts")).find((t) => t.name === name);
  const dir = fakeGroundwork(answer);
  return callTool(tool, input, { ...fakeCtx({ cwd: tmpDir() }), pluginDir: () => dir });
}

test("RuleProve: a proven rule is a result", async () => {
  const r = await call("Groundwork_RuleProve", { id: "tsconfig-untouched" }, { stdout: JSON.stringify(PROVEN) });
  assert.equal(r.isError, false);
  assert.match(r.text, /^tsconfig-untouched: proven\n/);
});

test("RuleProve: an unproven rule exits 1 and is still a result, naming each sample on the wrong side", async () => {
  const unproven = { ...PROVEN, ok: false, passes: [{ sample: { changed: ["src/app/page.tsx"] }, result: "failed", message: "matched page.tsx" }] };
  const r = await call("Groundwork_RuleProve", { id: "tsconfig-untouched" }, { stdout: JSON.stringify(unproven), exit: 1 });
  assert.equal(r.isError, false);
  assert.match(r.text, /^tsconfig-untouched: not proven\n/);
  assert.match(r.text, /sanctioned code was refused: \{"changed":\["src\/app\/page.tsx"\]\}\n {2}matched page.tsx/);
});

test("RatchetStatus: counts over the baseline exit 1 and are a result, with each new fingerprint and where it was seen", async () => {
  const over = {
    ok: false,
    rules: [
      { rule: "no-raw-input", category: "doors", baseline: 2, current: 3, over: [{ fingerprint: "a1b2", count: 2, baseline: 1, seen: ["src/A.tsx:4", "src/B.tsx:9"] }] },
      { rule: "no-any", category: "types", baseline: 5, current: 5, over: [] },
    ],
  };
  const r = await call("Groundwork_RatchetStatus", {}, { stdout: JSON.stringify(over), exit: 1 });
  assert.equal(r.isError, false);
  assert.match(r.text, /^ratchet: 1 rule over baseline\n/);
  assert.match(r.text, /no-raw-input a1b2: 2 against a baseline of 1, seen at src\/A.tsx:4, src\/B.tsx:9/);
  assert.match(r.text, /no-any \(types\): 5 of baseline 5/);
});

test("RulesList: each rule under its category beside its enforcer", async () => {
  const listing = {
    categories: [{ category: "comments", rules: [{ id: "no-ticket-ids", why: "tickets live in Jira", layer: "check", kind: "added-lines", enforcer: "gate", fix: "drop the id", baselined: true }] }],
  };
  const r = await call("Groundwork_RulesList", {}, { stdout: JSON.stringify(listing) });
  assert.equal(r.isError, false);
  assert.match(r.text, /^1 rule in 1 category\n\n## comments\nno-ticket-ids {2}\[check, added-lines, enforced by gate, baselined\]\n {2}why: tickets live in Jira\n {2}fix: drop the id/);
});

test("Observations: one JSON line per miss", async () => {
  const miss = { at: "2026-11-21T19:02:33Z", source: "requests", key: "ledger:1", tool: "Serve", what: "restart the dev server" };
  const r = await call("Groundwork_Observations", { source: "requests" }, { stdout: JSON.stringify({ observations: [miss] }) });
  assert.equal(r.isError, false);
  assert.equal(r.text, `1 observation, newest first\n\n${JSON.stringify(miss)}`);
});

test("a groundwork command that prints no verdict is an error carrying its stderr", async () => {
  const r = await call("Groundwork_RatchetStatus", {}, { stderr: "groundwork ratchet: not built yet\n", exit: 1 });
  assert.equal(r.isError, true);
  assert.match(r.text, /Groundwork_RatchetStatus: failed \(exit 1\)\n\nfailures \(1\):\ngroundwork ratchet: not built yet/);
});
