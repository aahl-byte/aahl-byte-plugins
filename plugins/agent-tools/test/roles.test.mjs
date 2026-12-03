import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT, tmpDir } from "./helpers.mjs";
import { loadRole, roleNames, resolveRole, claudeArgs } from "../lib/roles.mjs";
import { loadServer } from "../lib/server.mjs";
import { launchPlugins } from "../lib/plugins.mjs";
import { spawnSync } from "node:child_process";

const CWD = "/repo/.claude/worktrees/probe";

function fakePlaywrightPlugin() {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ playwright: { command: "npx", args: ["@playwright/mcp@latest"] } }));
  return dir;
}

test("the presets are cleanup, dev, ops and verify", () => {
  assert.deepEqual(roleNames(), ["audit-tests", "cleanup", "dev", "devpipe-build", "devpipe-investigate", "devpipe-look", "devpipe-plan", "devpipe-read", "devpipe-review", "devpipe-write", "ops", "optimize", "verify"]);
});

test("devpipe-plan is devpipe-write with the plan check", async () => {
  const write = await resolveRole(loadRole("devpipe-write"), { cwd: CWD });
  const plan = await resolveRole(loadRole("devpipe-plan"), { cwd: CWD });
  assert.ok(plan.allowedTools.includes("mcp__devpipe__Devpipe_PlanCheck"));
  assert.deepEqual(plan.allowedTools.filter((t) => t !== "mcp__devpipe__Devpipe_PlanCheck").sort(), [...write.allowedTools].sort());
});

test("devpipe-review is devpipe-build without the Check tool", async () => {
  const build = await resolveRole(loadRole("devpipe-build"), { cwd: CWD });
  const review = await resolveRole(loadRole("devpipe-review"), { cwd: CWD });
  assert.ok(build.allowedTools.includes("mcp__dev__Check"));
  assert.ok(!review.allowedTools.includes("mcp__dev__Check"));
  assert.deepEqual(review.allowedTools, build.allowedTools.filter((t) => t !== "mcp__dev__Check"));
  for (const t of ["mcp__dev__Test", "mcp__dev__E2E", "mcp__dev__Build", "mcp__dev__Git_Diff"]) assert.ok(review.allowedTools.includes(t), t);
  assert.ok(!review.mcpServers.dev.args.at(-1).split(",").includes("Check"));
});

test("cleanup gets dev's file tools, Test, Check, Build, E2E, git reads, RequestTool, and the doors check and cleanup report", async () => {
  const r = await resolveRole(loadRole("cleanup"), { cwd: CWD });
  assert.deepEqual(r.builtins, ["Read", "Edit", "Write", "Grep", "Glob"]);
  assert.deepEqual(r.allowedTools, [
    "Read",
    "Edit",
    "Write",
    "Grep",
    "Glob",
    "mcp__dev__Test",
    "mcp__dev__Check",
    "mcp__dev__Build",
    "mcp__dev__E2E",
    "mcp__dev__Git_Status",
    "mcp__dev__Git_Diff",
    "mcp__dev__Git_Log",
    "mcp__dev__Git_Show",
    "mcp__dev__Git_Blame",
    "mcp__plugin-scripts__Groundwork_DoorsCheck",
    "mcp__plugin-scripts__Groundwork_CleanupReport",
    "mcp__request__RequestTool",
  ]);
  assert.equal(r.mcpServers.playwright, undefined);
});

test("dev resolves to file tools, Test, Check, Build, git reads, todo reads and notes, groundwork's rules and ratchet, RequestTool", async () => {
  const r = await resolveRole(loadRole("dev"), { cwd: CWD });
  assert.deepEqual(r.builtins, ["Read", "Edit", "Write", "Grep", "Glob"]);
  assert.deepEqual(r.allowedTools, [
    "Read",
    "Edit",
    "Write",
    "Grep",
    "Glob",
    "mcp__dev__Test",
    "mcp__dev__Check",
    "mcp__dev__Build",
    "mcp__dev__Git_Status",
    "mcp__dev__Git_Diff",
    "mcp__dev__Git_Log",
    "mcp__dev__Git_Show",
    "mcp__dev__Git_Blame",
    "mcp__todo__Todo_Get",
    "mcp__todo__Todo_Notes",
    "mcp__todo__Todo_Logs",
    "mcp__todo__Todo_List",
    "mcp__todo__Todo_Note",
    "mcp__todo__Todo_Log",
    "mcp__plugin-scripts__Groundwork_RulesList",
    "mcp__plugin-scripts__Groundwork_RuleProve",
    "mcp__plugin-scripts__Groundwork_RatchetStatus",
    "mcp__request__RequestTool",
  ]);
  assert.deepEqual(Object.keys(r.mcpServers), ["dev", "todo", "plugin-scripts", "request"]);
  assert.deepEqual(r.mcpServers.dev.args, [path.join(PLUGIN_ROOT, "bin/server.mjs"), "dev", "--cwd", CWD, "--only", "Test,Check,Build,Git_Status,Git_Diff,Git_Log,Git_Show,Git_Blame"]);
  assert.equal(r.mcpServers.dev.command, process.execPath);
  assert.equal(r.mcpServers.dev.env.AGENT_TOOLS_ROLE, "dev");
});

test("verify gets dev's read tools, Build, E2E, the rules list and rule proof, and the official Playwright plugin's server, pointed at the worktree's port", async () => {
  const r = await resolveRole(loadRole("verify"), { cwd: CWD, port: "3530", playwrightPlugin: fakePlaywrightPlugin() });
  assert.deepEqual(r.builtins, ["Read", "Grep", "Glob"]);
  assert.deepEqual(r.allowedTools, [
    "Read",
    "Grep",
    "Glob",
    "mcp__dev__Test",
    "mcp__dev__Check",
    "mcp__dev__Build",
    "mcp__dev__Git_Status",
    "mcp__dev__Git_Diff",
    "mcp__dev__Git_Log",
    "mcp__dev__Git_Show",
    "mcp__dev__Git_Blame",
    "mcp__dev__E2E",
    "mcp__todo__Todo_Get",
    "mcp__todo__Todo_Notes",
    "mcp__todo__Todo_Logs",
    "mcp__todo__Todo_List",
    "mcp__plugin-scripts__Groundwork_RulesList",
    "mcp__plugin-scripts__Groundwork_RuleProve",
    "mcp__request__RequestTool",
    "mcp__playwright",
  ]);
  assert.deepEqual(r.mcpServers.playwright, {
    type: "stdio",
    command: "npx",
    args: ["@playwright/mcp@latest", "--headless", "--isolated", "--allowed-origins", "http://localhost:3530"],
  });
  assert.match(r.appendSystemPrompt, /http:\/\/localhost:3530/);
});

test("ops gets todo writes, jira and wt-session, and no file writes", async () => {
  const r = await resolveRole(loadRole("ops"), { cwd: CWD });
  assert.deepEqual(r.builtins, ["Read", "Grep", "Glob"]);
  assert.deepEqual(Object.keys(r.mcpServers), ["todo", "jira", "wt-session", "request"]);
  for (const t of ["mcp__todo__Todo_Task", "mcp__todo__Todo_Status", "mcp__jira__Jira_Comment", "mcp__wt-session__Session_Ask"]) assert.ok(r.allowedTools.includes(t), t);
  assert.ok(!r.allowedTools.includes("Edit"));
});

test("every role that reads diffs also reads history, and every role with Test or E2E has Build", () => {
  for (const name of roleNames()) {
    const dev = loadRole(name).servers.dev ?? [];
    if (dev.includes("Git_Diff")) for (const t of ["Git_Log", "Git_Show", "Git_Blame"]) assert.ok(dev.includes(t), `${name} has ${t}`);
    if (dev.includes("Test") || dev.includes("E2E")) assert.ok(dev.includes("Build"), `${name} has Build`);
  }
});

test("no role grants a db-request tool that queues or annotates a migration, only its reads and lint", async () => {
  const tools = new Map((await loadServer("db-request")).map((t) => [t.name, t]));
  for (const name of roleNames()) for (const t of loadRole(name).servers["db-request"] ?? []) assert.ok(tools.get(t).readOnly, `${name}: ${t}`);
});

test("each server gets the launcher's ledger, config and devpipe install by name, beside its role", async () => {
  const env = { DEVPIPE_HOME: "/opt/devpipe", AGENT_TOOLS_LEDGER: "/tmp/ledger.jsonl", SECRET: "x" };
  const r = await resolveRole(loadRole("dev"), { cwd: CWD, env });
  assert.deepEqual(r.mcpServers.dev.env, { AGENT_TOOLS_LEDGER: "/tmp/ledger.jsonl", DEVPIPE_HOME: "/opt/devpipe", AGENT_TOOLS_ROLE: "dev" });
});

test("each server gets the session's start time and budget, so its tool results carry the clock", async () => {
  const env = { AGENT_TOOLS_SESSION_START: "2026-12-03T10:00:00.000Z", AGENT_TOOLS_BUDGET_MIN: "30" };
  const r = await resolveRole(loadRole("dev"), { cwd: CWD, env });
  assert.equal(r.mcpServers.dev.env.AGENT_TOOLS_SESSION_START, "2026-12-03T10:00:00.000Z");
  assert.equal(r.mcpServers.dev.env.AGENT_TOOLS_BUDGET_MIN, "30");
});

test("a role naming a tool its server lacks is refused", async () => {
  await assert.rejects(resolveRole({ name: "bad", builtins: [], servers: { dev: ["Deploy"] } }, { cwd: CWD }), /dev has no tool Deploy/);
});

test("claudeArgs builds the restricted headless command line", async () => {
  const r = await resolveRole(loadRole("dev"), { cwd: CWD });
  const args = claudeArgs(r, { model: "haiku", effort: "low", rest: ["say hi"] });
  const mcpAt = args.indexOf("--mcp-config");
  assert.deepEqual(args.slice(0, mcpAt), ["-p", "--tools", "Read,Edit,Write,Grep,Glob", "--strict-mcp-config"]);
  assert.deepEqual(JSON.parse(args[mcpAt + 1]), { mcpServers: r.mcpServers });
  assert.deepEqual(args.slice(mcpAt + 2), [
    "--allowedTools",
    r.allowedTools.join(","),
    "--permission-mode",
    "dontAsk",
    "--model",
    "haiku",
    "--effort",
    "low",
    "--append-system-prompt",
    r.appendSystemPrompt,
    "say hi",
  ]);
  assert.equal(r.appendSystemPrompt, "Your typed tools are MCP tools, each called by its full name, mcp__<server>__<Tool>, such as mcp__dev__Test; a brief that names one bare, such as Test, means that tool.");
});

test("devpipe-build denies the general test-driven-development skill, so its sessions follow devpipe's run-loop", async () => {
  const r = await resolveRole(loadRole("devpipe-build"), { cwd: CWD, port: "3530" });
  const args = claudeArgs(r, {});
  assert.equal(args[args.indexOf("--disallowedTools") + 1], "Skill(test-driven-development)");
  assert.equal(claudeArgs(await resolveRole(loadRole("dev"), { cwd: CWD }), {}).includes("--disallowedTools"), false);
});

test("claudeArgs given plugins opens on project and local settings and loads one --plugin-dir per plugin", async () => {
  const r = await resolveRole(loadRole("dev"), { cwd: CWD });
  const args = claudeArgs(r, { plugins: ["/p/groundwork", "/p/thinking"] });
  assert.deepEqual(args.slice(0, 7), ["-p", "--setting-sources", "project,local", "--plugin-dir", "/p/groundwork", "--plugin-dir", "/p/thinking"]);
  assert.equal(claudeArgs(r, { plugins: [] }).slice(0, 3).join(" "), "-p --setting-sources project,local");
  assert.equal(claudeArgs(r, {}).includes("--setting-sources"), false);
});

function fakePlugins(names) {
  const root = tmpDir();
  for (const name of names) {
    fs.mkdirSync(path.join(root, name, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(root, name, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
  }
  return root;
}

test("launchPlugins resolves a name beside agent-tools and keeps a plugin folder, from AGENT_TOOLS_PLUGINS", () => {
  const root = fakePlugins(["agent-tools", "thinking", "elsewhere"]);
  const own = path.join(root, "agent-tools");
  const env = { AGENT_TOOLS_PLUGINS: ["thinking", path.join(root, "elsewhere")].join(path.delimiter) };
  assert.deepEqual(launchPlugins(env, own), [path.join(root, "thinking"), path.join(root, "elsewhere")]);
  assert.deepEqual(launchPlugins({ AGENT_TOOLS_PLUGINS: "" }, own), []);
  assert.equal(launchPlugins({}, own), undefined);
});

test("launchPlugins refuses a plugin it cannot find", () => {
  const own = path.join(fakePlugins(["agent-tools"]), "agent-tools");
  assert.throws(() => launchPlugins({ AGENT_TOOLS_PLUGINS: "nowhere" }, own), /plugin nowhere is not installed/);
  assert.throws(() => launchPlugins({ AGENT_TOOLS_PLUGINS: tmpDir() }, own), /holds no .claude-plugin\/plugin.json/);
});

test("agent-tools run puts the plugins AGENT_TOOLS_PLUGINS names on the claude command line", () => {
  const bin = path.join(PLUGIN_ROOT, "bin", "agent-tools.mjs");
  const groundwork = path.resolve(PLUGIN_ROOT, "..", "groundwork");
  const r = spawnSync(process.execPath, [bin, "run", "--role", "dev", "--cwd", CWD, "--model", "haiku", "--effort", "low", "--dry-run"], { encoding: "utf8", env: { ...process.env, AGENT_TOOLS_PLUGINS: "groundwork" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`claude -p --setting-sources project,local --plugin-dir ${groundwork} --tools`));
});
