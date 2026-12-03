// Runs programs and headless Claude sessions for a runner harness: each in its own process group, killed by PID on
// timeout, and ended with this process however it ends.
import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import fs from "node:fs";
import path from "node:path";
import { track, untrack } from "./reaper.ts";
import type { Io, RunOptions, RunResult, SessionResult, SessionSpec, SessionSummary, Verdict } from "./types.ts";

const PLUGINS = path.resolve(import.meta.dirname, "..", "..");
const active = new Set<ChildProcess>();

/** Kills every running child's process group by its PID; used on SIGINT and SIGTERM. */
export function killActive() {
  for (const child of active) {
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
}

/**
 * Runs one program with an argv array, no shell. Stdout goes to `logFile` when given, else is captured; stderr is
 * always captured. Never rejects: a program that cannot start comes back with exit null and the reason as stderr.
 */
export function runProgram(program: string, args: string[], { cwd, env, stdin, timeoutMs = 30 * 60 * 1000, logFile }: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const log = logFile ? fs.createWriteStream(logFile) : null;
    let child: ChildProcessByStdio<Writable, Readable, Readable>;
    try {
      child = spawn(program, args, { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
    } catch (e) {
      resolve({ exit: null, stdout: "", stderr: (e as Error).message, ms: 0 });
      return;
    }
    active.add(child);
    track(child.pid);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs);
    child.stdout.on("data", (d) => (log ? log.write(d) : out.push(d)));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => err.push(Buffer.from(e.message)));
    child.on("close", (code) => {
      clearTimeout(timer);
      active.delete(child);
      untrack(child.pid);
      const finish = () =>
        resolve({ exit: code, timedOut, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), ms: Date.now() - start });
      if (log) log.end(finish);
      else finish();
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin ?? "");
  });
}

/** agent-tools beside this plugin: the same repo or marketplace clone, else the newest cached version. */
export function agentToolsDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.AGENT_TOOLS_DIR) return env.AGENT_TOOLS_DIR;
  const isPlugin = (d: string) => fs.existsSync(path.join(d, ".claude-plugin", "plugin.json"));
  const sibling = path.join(PLUGINS, "agent-tools");
  if (isPlugin(sibling)) return sibling;
  const cached = path.resolve(PLUGINS, "..", "agent-tools");
  if (fs.existsSync(cached)) {
    const versions = fs
      .readdirSync(cached)
      .map((v) => path.join(cached, v))
      .filter(isPlugin)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (versions.length) return versions[0];
  }
  throw new Error(`agent-tools is not installed next to groundwork (looked in ${sibling} and ${cached}); set AGENT_TOOLS_DIR`);
}

/** The command for a session, named for its kind: a role's restricted command line through agent-tools, or claude with only the listed built-in tools. */
export function sessionCommand(s: SessionSpec): { program: string; args: string[] } {
  // Each session is named for its kind, so a list of sessions says which job each one ran.
  const outputArgs = [
    "--name",
    s.kind,
    "--output-format",
    "stream-json",
    "--verbose",
    ...(s.schema ? ["--json-schema", JSON.stringify(s.schema)] : []),
    ...(s.addDirs ?? []).flatMap((d) => ["--add-dir", d]),
  ];
  if (s.role !== undefined) {
    const bin = path.join(agentToolsDir(), "bin", "agent-tools.mjs");
    return { program: process.execPath, args: [bin, "run", "--role", s.role, "--cwd", s.cwd, "--model", s.model, "--effort", s.effort, "--", ...outputArgs] };
  }
  const tools = s.tools.join(",");
  return {
    program: "claude",
    args: ["-p", "--tools", tools, "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--allowedTools", tools, "--permission-mode", "dontAsk", "--model", s.model, "--effort", s.effort, ...outputArgs],
  };
}

/** The last `result` event of a stream-json log: structured output, cost, time, turns and session id. */
export function sessionResult(logFile: string): Omit<SessionResult, "exit"> {
  const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n") : [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    let event;
    try {
      event = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (event.type !== "result") continue;
    return {
      structured: event.structured_output ?? null,
      costUsd: event.total_cost_usd ?? null,
      durationMs: event.duration_ms ?? null,
      turns: event.num_turns ?? null,
      sessionId: event.session_id ?? null,
      subtype: event.subtype ?? null,
      usage: event.usage
        ? {
            inputTokens: event.usage.input_tokens ?? 0,
            outputTokens: event.usage.output_tokens ?? 0,
            cacheReadTokens: event.usage.cache_read_input_tokens ?? 0,
            cacheCreationTokens: event.usage.cache_creation_input_tokens ?? 0,
          }
        : null,
    };
  }
  return { structured: null, costUsd: null, durationMs: null, turns: null, sessionId: null, subtype: "no-result" };
}

/** Runs one fresh session with its prompt on stdin, logging stream-json to s.logFile. */
export async function runSession(s: SessionSpec): Promise<SessionResult> {
  fs.mkdirSync(path.dirname(s.logFile), { recursive: true });
  const { program, args } = sessionCommand(s);
  const r = await runProgram(program, args, { cwd: s.cwd, env: s.env, stdin: s.prompt, timeoutMs: s.timeoutMs, logFile: s.logFile });
  return { exit: r.exit, timedOut: r.timedOut, ...sessionResult(s.logFile) };
}

/**
 * Runs fresh sessions until `accept` takes one's structured output, at most `attempts`. `accept` returns
 * { value } or { errors }; each later session is a new one, told what the last answer got wrong.
 */
export async function checkedSession<T>(
  io: Io,
  spec: SessionSpec,
  accept: (answer: unknown) => Verdict<T> | Promise<Verdict<T>>,
  attempts = 2
): Promise<({ ok: true; value: T; session: SessionResult } | { ok: false; errors: string[] }) & { tried: SessionSummary[] }> {
  let errors: string[] = [];
  const tried: SessionSummary[] = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const prompt = errors.length
      ? [spec.prompt, "", "A previous answer to this was rejected for:", ...errors.slice(0, 40).map((e) => `- ${e}`)].join("\n")
      : spec.prompt;
    const logFile = spec.logFile.replace(/\.jsonl$/, `-${attempt}.jsonl`);
    const s = await io.session({ ...spec, prompt, logFile });
    tried.push(sessionSummary(s, logFile));
    if (!s.structured) {
      errors = [`no structured output (exit ${s.exit}, ${s.subtype ?? "no result"})`];
      continue;
    }
    const verdict = await accept(s.structured);
    if (!verdict.errors) return { ok: true, value: verdict.value, session: s, tried };
    errors = verdict.errors;
  }
  return { ok: false, errors, tried };
}

/** The parts of a session worth keeping in a run record, with the log it wrote when known. */
export const sessionSummary = (s: SessionResult, log?: string): SessionSummary => ({
  sessionId: s.sessionId,
  costUsd: s.costUsd,
  durationMs: s.durationMs,
  turns: s.turns,
  exit: s.exit,
  ...(s.timedOut ? { timedOut: true } : {}),
  ...(s.usage ? { usage: s.usage } : {}),
  ...(log ? { log } : {}),
});
