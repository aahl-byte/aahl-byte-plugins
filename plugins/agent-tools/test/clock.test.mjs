import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { fakeCtx } from "./helpers.mjs";
import { defineTool } from "../lib/tool.mjs";
import { callTool } from "../lib/call.mjs";
import { clockLine } from "../lib/clock.mjs";

const echo = defineTool({
  name: "Echo",
  description: "echo",
  input: { word: z.string() },
  meta: { why: "Echoes for the clock test.", layer: "type", takes: ["typed-tools"] },
  command: ({ word }) => ({ program: process.execPath, args: ["-e", "process.stdout.write(process.argv[1])", word] }),
});

const startedAgo = (minutes) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();

test("a tool result ends with the session's elapsed minutes against its budget", async () => {
  const env = { AGENT_TOOLS_SESSION_START: startedAgo(12), AGENT_TOOLS_BUDGET_MIN: "30" };
  const result = await callTool(echo, { word: "hi" }, fakeCtx({ cwd: process.cwd(), env }));
  assert.match(result.text, /\nhi\n/);
  assert.match(result.text, /\n\nClock: 12 min elapsed of a 30 min budget\.$/);
});

test("a refused call carries the clock too", async () => {
  const env = { AGENT_TOOLS_SESSION_START: startedAgo(3), AGENT_TOOLS_BUDGET_MIN: "60" };
  const result = await callTool(echo, { word: 5 }, fakeCtx({ cwd: process.cwd(), env }));
  assert.equal(result.isError, true);
  assert.match(result.text, /Clock: 3 min elapsed of a 60 min budget\.$/);
});

test("without a budget or a start time the result is unchanged", async () => {
  const result = await callTool(echo, { word: "hi" }, fakeCtx({ cwd: process.cwd() }));
  assert.equal(result.text, "Echo: ok\n\nhi");
  assert.equal(clockLine({ AGENT_TOOLS_BUDGET_MIN: "30" }), null);
  assert.equal(clockLine({ AGENT_TOOLS_SESSION_START: startedAgo(1) }), null);
  assert.equal(clockLine({ AGENT_TOOLS_SESSION_START: "soon", AGENT_TOOLS_BUDGET_MIN: "30" }), null);
});

test("past the budget the clock keeps counting", () => {
  const start = "2026-12-03T10:00:00.000Z";
  assert.equal(clockLine({ AGENT_TOOLS_SESSION_START: start, AGENT_TOOLS_BUDGET_MIN: "20" }, Date.parse(start) + 45 * 60_000), "Clock: 45 min elapsed of a 20 min budget.");
});
