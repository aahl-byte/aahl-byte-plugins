import assert from "node:assert/strict";
import test from "node:test";
import { callTool } from "../lib/call.mjs";
import { loadServer } from "../lib/server.mjs";
import { fakeCtx, tmpDir } from "./helpers.mjs";

const lintTool = (await loadServer("dev")).find((t) => t.name === "Lint");

const lintCall = (output, entry, input) => {
  const run = ["node", "-e", `console.log(${JSON.stringify(output)})`, "--"];
  const config = { lint: { sql: { run, filter: ["--filter"], ...entry } } };
  return callTool(lintTool, { name: "sql", ...input }, fakeCtx({ cwd: tmpDir(), config }));
};

test("Lint returns an error naming the filter when the output matches the entry's emptyPattern", async () => {
  const r = await lintCall("audited 0 files", { emptyPattern: "audited 0\\b" }, { filter: "x/y.sql" });
  assert.equal(r.isError, true);
  assert.match(r.text, /no files matched the filter "x\/y\.sql"/);
});

test("Lint passes when the output does not match emptyPattern, and when the entry has none", async () => {
  const other = await lintCall("audited 3 files", { emptyPattern: "audited 0\\b" }, { filter: "x/y.sql" });
  assert.equal(other.isError, false);
  assert.match(other.text, /Lint: ok/);
  const none = await lintCall("audited 0 files", {}, { filter: "x/y.sql" });
  assert.equal(none.isError, false);
});
