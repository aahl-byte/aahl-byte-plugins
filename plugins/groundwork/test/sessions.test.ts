import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { checkedSession, runProgram, sessionCommand, sessionResult } from "../lib/sessions.ts";
import type { SessionSpec } from "../lib/types.ts";
import { PLUGIN, fakeIo, tmpDir } from "./helpers.ts";

const AGENT_TOOLS = path.resolve(PLUGIN, "../agent-tools");

test("a role session runs through agent-tools with the role, model and effort, named for its kind, and the prompt goes on stdin", () => {
  const { program, args } = sessionCommand({ kind: "clean", role: "cleanup", cwd: "/wt", model: "opus", effort: "high", schema: { type: "object" }, addDirs: ["/round"] } as SessionSpec);
  assert.equal(program, process.execPath);
  assert.deepEqual(args, [
    path.join(AGENT_TOOLS, "bin/agent-tools.mjs"),
    "run",
    "--role",
    "cleanup",
    "--cwd",
    "/wt",
    "--model",
    "opus",
    "--effort",
    "high",
    "--",
    "--name",
    "clean",
    "--output-format",
    "stream-json",
    "--verbose",
    "--json-schema",
    '{"type":"object"}',
    "--add-dir",
    "/round",
  ]);
});

test("a session with no role gets only its listed built-in tools, no MCP servers and no shell", () => {
  const { program, args } = sessionCommand({ kind: "classify", tools: ["Read", "Grep", "Glob"], cwd: "/wt", model: "sonnet", effort: "high" } as SessionSpec);
  assert.equal(program, "claude");
  assert.deepEqual(args.slice(0, 13), ["-p", "--tools", "Read,Grep,Glob", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--allowedTools", "Read,Grep,Glob", "--permission-mode", "dontAsk", "--model", "sonnet", "--effort"]);
  assert.ok(!args.join(" ").includes("Bash"));
  assert.equal(args[args.indexOf("--name") + 1], "classify");
});

test("the session's result and token usage come from the last result event of its stream-json log", () => {
  const log = path.join(tmpDir(), "s.jsonl");
  fs.writeFileSync(
    log,
    [
      JSON.stringify({ type: "system", subtype: "init" }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: 1.5,
        duration_ms: 90000,
        num_turns: 12,
        session_id: "abc",
        structured_output: { verdict: "PASS" },
        usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 },
      }),
      "",
    ].join("\n")
  );
  assert.deepEqual(sessionResult(log), {
    structured: { verdict: "PASS" },
    costUsd: 1.5,
    durationMs: 90000,
    turns: 12,
    sessionId: "abc",
    subtype: "success",
    usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 300, cacheCreationTokens: 40 },
  });
  assert.equal(sessionResult(path.join(tmpDir(), "missing.jsonl")).subtype, "no-result");
});

test("a program past its timeout is killed by its process group id and reported", async () => {
  const r = await runProgram(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 200 });
  assert.equal(r.timedOut, true);
  assert.notEqual(r.exit, 0);
});

function scripted(answers: unknown[]) {
  const { io, sessions } = fakeIo({ session: (_s, n) => ({ sessionId: `s${n}`, structured: answers[n - 1] }) });
  return { seen: sessions, io };
}
const spec = { kind: "classify", prompt: "Classify these.", logFile: "/round/sessions/classify.jsonl" } as SessionSpec;
const accept = (answer: unknown) => {
  const a = answer as { ok: boolean; n: number };
  return a.ok ? { value: a.n } : { errors: [`answer ${a.n} is wrong`] };
};

test("an accepted answer comes back with the session that gave it, after one session", async () => {
  const { seen, io } = scripted([{ ok: true, n: 1 }]);
  const r = await checkedSession(io, spec, accept);
  assert.ok(r.ok);
  assert.deepEqual([r.ok, r.value, r.session.sessionId, seen.length], [true, 1, "s1", 1]);
  assert.equal(seen[0].logFile, "/round/sessions/classify-1.jsonl");
});

test("a rejected answer gets one fresh session, told what was wrong; a second rejection gives up", async () => {
  const { seen, io } = scripted([{ ok: false, n: 1 }, { ok: false, n: 2 }]);
  const r = await checkedSession(io, spec, accept);
  assert.equal(r.ok, false);
  assert.ok(!r.ok);
  assert.deepEqual(r.errors, ["answer 2 is wrong"]);
  assert.equal(seen.length, 2);
  assert.match(seen[1].prompt, /^Classify these\.\n\nA previous answer to this was rejected for:\n- answer 1 is wrong$/);
  assert.equal(seen[1].logFile, "/round/sessions/classify-2.jsonl");
  assert.deepEqual(r.tried.map((t) => [t.sessionId, t.log]), [["s1", "/round/sessions/classify-1.jsonl"], ["s2", "/round/sessions/classify-2.jsonl"]]);
});

test("accept may be async, so a check that runs a program awaits it", async () => {
  const { io } = scripted([{ ok: false, n: 1 }, { ok: true, n: 2 }]);
  const r = await checkedSession(io, spec, async (answer) => (await new Promise((res) => setTimeout(res, 5)), accept(answer)));
  assert.ok(r.ok);
  assert.deepEqual([r.value, r.tried.length], [2, 2]);
});

test("a session that ends without structured output counts as a rejection", async () => {
  const { seen, io } = scripted([null, { ok: true, n: 2 }]);
  const r = await checkedSession(io, spec, accept);
  assert.ok(r.ok);
  assert.equal(r.value, 2);
  assert.match(seen[1].prompt, /no structured output/);
});
