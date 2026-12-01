// The guard: refuses edits to enforcement files, and Bash commands the repo has a better tool for, naming the tool.
import path from "node:path";
import { mainCheckout } from "../checkout.ts";
import { projectDir } from "../store.ts";
import type { Config } from "../types.ts";

/** What a PreToolUse hook is given; only these fields are read. */
export interface ToolCall {
  tool_name?: string;
  tool_input?: { file_path?: string; notebook_path?: string; command?: string };
  cwd?: string;
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** Why the call is refused, or null when it may run. `role` is the agent-tools role the session runs under, if any. */
export function refusal(call: ToolCall, checkout: string, cfg: Config, role: string | undefined): string | null {
  if (call.tool_name && EDIT_TOOLS.has(call.tool_name)) return editRefusal(call, checkout, cfg, role);
  if (call.tool_name === "Bash") return bashRefusal(call.tool_input?.command ?? "", call.cwd ?? checkout, checkout, cfg);
  return null;
}

/**
 * The project's store (config, rules, baselines, records) is always protected, since an agent that could edit it
 * could turn its own gate off. A guard section adds the repo paths in guard.protect, whose editableBy names the roles
 * that may still edit them.
 */
function editRefusal(call: ToolCall, checkout: string, cfg: Config, role: string | undefined): string | null {
  const target = call.tool_input?.file_path ?? call.tool_input?.notebook_path;
  if (!target) return null;
  const abs = path.resolve(call.cwd ?? checkout, target);
  const store = projectDir(checkout);
  if (abs === store || abs.startsWith(store + path.sep)) {
    return `${abs} is in groundwork's project store; agents do not edit it. If a rule, baseline or setting is wrong, say what should change and why in your report, and a person will change it.`;
  }
  if (!cfg.guard) return null;
  const rel = path.relative(checkout, abs);
  if (rel.startsWith("..")) return null;
  const listed = (cfg.guard.protect ?? []).map((p) => (typeof p === "string" ? { path: p, editableBy: [] } : p));
  const hit = listed.find((p) => covers(p.path, rel));
  if (!hit || (role && hit.editableBy.includes(role))) return null;
  return `${rel} is an enforcement file (guard.protect: ${hit.path}); agents do not edit it${hit.editableBy.length ? ` unless they run as ${hit.editableBy.join(" or ")}` : ""}. If it is wrong, say what should change and why in your report, and a person will change it.`;
}

/** A protect entry is a glob, an exact path, or a folder ending in /. */
function covers(entry: string, rel: string): boolean {
  if (entry.endsWith("/")) return rel.startsWith(entry) || rel === entry.slice(0, -1);
  return rel === entry || path.matchesGlob(rel, entry);
}

interface BashRule {
  match: RegExp;
  /** whether the part this refusal belongs to is on */
  on(cfg: Config, inWorktree: boolean): boolean;
  why: string;
}

const COMMAND_START = String.raw`(^|[;&|(]\s*|\b(sudo|env|exec)\s+)`;

const BASH_RULES: BashRule[] = [
  {
    match: /\bgit\s+worktree\s+add\b/,
    on: (cfg) => !!cfg.worktrees,
    why: "Worktrees go through groundwork wt so they land in the worktrees folder ready to run, with their own port block, and get collected: groundwork wt new <name> [--base <ref>] [--branch <b>].",
  },
  {
    match: /\bgit\s+worktree\s+remove\b/,
    on: (cfg) => !!cfg.worktrees,
    why: "Remove worktrees with groundwork wt rm <name>; it refuses to drop uncommitted or unpushed work unless --force.",
  },
  {
    match: /\bgit\s+stash(\s*$|\s*[;&|]|\s+(pop|save|apply)\b)/,
    on: (cfg) => !!cfg.worktrees,
    why: "The stash is shared by every worktree and session. Commit work in progress instead, or git stash push -u -m <unique-tag> and apply it by its SHA.",
  },
  {
    match: new RegExp(`${COMMAND_START}(pkill|killall)\\b`),
    on: (cfg) => !!cfg.worktrees,
    why: "A pattern kill can take down the shell running it and other worktrees' servers. Find the PID (lsof -ti :<port>) and kill <pid>.",
  },
  {
    match: new RegExp(`${COMMAND_START}(npm\\s+(i|install|ci|add)|pnpm\\s+(i|install|add)|yarn(\\s+(install|add))?)(\\s|$|[;&|])`),
    on: (cfg, inWorktree) => !!cfg.worktrees?.sharedDeps && inWorktree,
    why: "node_modules in a worktree is hard-linked from the shared deps cache, so an install here changes every worktree's packages. Change package.json and the lockfile in a commit (npm install --package-lock-only <pkg>), then make a fresh worktree.",
  },
];

function bashRefusal(command: string, cwd: string, checkout: string, cfg: Config): string | null {
  const worktreesDir = path.resolve(mainCheckout(checkout), cfg.worktrees?.dir ?? ".claude/worktrees");
  const inWorktree = path.resolve(cwd).startsWith(worktreesDir + path.sep) || checkout.startsWith(worktreesDir + path.sep);
  return BASH_RULES.find((r) => r.on(cfg, inWorktree) && r.match.test(command))?.why ?? null;
}
