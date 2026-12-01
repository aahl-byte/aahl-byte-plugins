// groundwork hook <event>: each session hook reads its JSON on stdin; the plugin's hooks do nothing in a repo without
// a config, and the worktree hooks are installed only into adopted repos.
import fs from "node:fs";
import path from "node:path";
import { checkoutRoot } from "./checkout.ts";
import { readConfig } from "./config.ts";
import { hasConfig } from "./store.ts";
import { stopHook } from "./gate/cli.ts";
import { enforcedPaths, refusal, type ToolCall } from "./rules/guard.ts";
import { loadRules } from "./rules/registry.ts";
import { gcInBackground, worktreeCreateHook, worktreeRemoveHook } from "./isolation/hooks.ts";

type Hook = (input: Record<string, unknown>) => Promise<{ stdout?: string; stderr?: string; exit?: number }>;

const HOOKS: Record<string, Hook> = {
  "pre-tool-use": async (input) => {
    const call = input as ToolCall;
    const checkout = checkoutRoot(call.cwd ?? process.cwd());
    if (!hasConfig(checkout)) return {};
    const cfg = readConfig(checkout);
    const enforced = cfg.guard ? enforcedPaths(checkout, await loadRules(checkout)) : [];
    const why = refusal(call, checkout, cfg, process.env.AGENT_TOOLS_ROLE, enforced);
    if (!why) return {};
    return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } }) };
  },
  stop: (input) => stopHook(input as { cwd?: string; session_id?: string }),
  "session-start": async (input) => {
    gcInBackground(checkoutRoot((input.cwd as string | undefined) ?? process.cwd()));
    return {};
  },
  // Claude Code makes no worktree when this hook fails, so a refusal exits 1 rather than passing silently.
  "worktree-create": async (input) => {
    try {
      return { stdout: `${await worktreeCreateHook(input as { name: string; cwd: string })}\n` };
    } catch (e) {
      return { stderr: `groundwork wt: ${(e as Error).message}\n`, exit: 1 };
    }
  },
  "worktree-remove": async (input) => {
    worktreeRemoveHook(input as { worktree_path: string; cwd: string });
    return {};
  },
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
