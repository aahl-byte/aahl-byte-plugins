// Reads agent-tools' ledger for the tools agents asked for in this repo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mainCheckout } from "../checkout.ts";
import type { Observation, Origin } from "../tune/types.ts";

/** One line of agent-tools' ledger, as its lib/call.mjs writes it. */
interface LedgerLine {
  ts: string;
  role?: string;
  tool: string;
  args?: { why?: string; what?: string };
  /** the pipeline origin of the session that called, which agent-tools copies from its DEVPIPE_* variables */
  origin?: Origin;
  cwd?: string;
  error?: string;
}

/** Where agent-tools writes its ledger, the same way its lib/ledger.mjs decides. */
export function requestLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.AGENT_TOOLS_LEDGER) return env.AGENT_TOOLS_LEDGER;
  const state = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state");
  return path.join(state, "agent-tools", "ledger.jsonl");
}

/** Each recorded RequestTool call made from a checkout of `main`; refused calls and other repos' calls are left out. */
export function requestMisses(ledger: string, main: string): Observation[] {
  if (!fs.existsSync(ledger)) return [];
  const inRepo = belongsTo(main);
  return fs
    .readFileSync(ledger, "utf8")
    .split("\n")
    .map(parseLine)
    .filter((l): l is LedgerLine => l !== null && l.tool === "RequestTool" && !l.error && typeof l.cwd === "string" && inRepo(l.cwd))
    .map((l) => ({
      at: l.ts,
      source: "requests",
      key: `ledger:${l.ts}`,
      ...requestedTool(l.args?.what),
      what: l.args?.why ?? l.args?.what ?? "asked for a tool",
      fix: null,
      ref: { ledger: l.ts, ...(l.role ? { role: l.role } : {}), ...(l.origin ? { origin: l.origin } : {}) },
    }));
}

function parseLine(text: string): LedgerLine | null {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as LedgerLine;
  } catch {
    return null;
  }
}

/** The tool name a request opens with, as in `Serve({ port })`. */
function requestedTool(what: string | undefined): { tool?: string } {
  const name = /^\s*([A-Za-z_][\w.]*)/.exec(what ?? "")?.[1];
  return name ? { tool: name } : {};
}

/** Whether a cwd is the main checkout, inside it, or a worktree of it that still exists elsewhere. */
function belongsTo(main: string): (cwd: string) => boolean {
  const known = new Map<string, boolean>();
  return (cwd) => {
    if (cwd === main || cwd.startsWith(main + path.sep)) return true;
    if (!known.has(cwd)) known.set(cwd, fs.existsSync(cwd) && mainCheckout(cwd) === main);
    return known.get(cwd)!;
  };
}
