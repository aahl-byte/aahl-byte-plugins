// groundwork hook <event>: each session hook reads its JSON on stdin and does nothing in a repo without a config.
import fs from "node:fs";
import path from "node:path";
import { checkoutRoot } from "./checkout.ts";
import { CONFIG_FILE, readConfig } from "./config.ts";
import { stopHook } from "./gate/cli.ts";
import { refusal, type ToolCall } from "./rules/guard.ts";

type Hook = (input: Record<string, unknown>) => Promise<{ stdout?: string; stderr?: string; exit?: number }>;

const HOOKS: Record<string, Hook> = {
  "pre-tool-use": async (input) => {
    const call = input as ToolCall;
    const checkout = checkoutRoot(call.cwd ?? process.cwd());
    if (!fs.existsSync(path.join(checkout, CONFIG_FILE))) return {};
    const why = refusal(call, checkout, readConfig(checkout), process.env.AGENT_TOOLS_ROLE);
    if (!why) return {};
    return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } }) };
  },
  stop: (input) => stopHook(input as { cwd?: string; session_id?: string }),
  "session-start": async () => ({}),
};

/** Runs one hook. A hook that throws prints why on stderr and exits 0, so a broken hook never stops a session. */
export async function hookCommand([event]: string[]): Promise<number> {
  const hook = event ? HOOKS[event] : undefined;
  if (!hook) {
    console.error(`groundwork hook: expected one of ${Object.keys(HOOKS).join(", ")}`);
    return 2;
  }
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {}
  try {
    const reply = await hook(input);
    if (reply.stderr) process.stderr.write(reply.stderr);
    if (reply.stdout) process.stdout.write(reply.stdout);
    return reply.exit ?? 0;
  } catch (e) {
    process.stderr.write(`groundwork hook ${event}: ${(e as Error).message}\n`);
    return 0;
  }
}
