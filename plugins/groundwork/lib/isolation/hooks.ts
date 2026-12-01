// What the session hooks call: WorktreeCreate and WorktreeRemove route through wt, and session start runs gc.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readConfig } from "../config.ts";
import { hasConfig } from "../store.ts";
import { worktreesInSessions } from "../rules/guard.ts";
import { mainCheckout } from "../checkout.ts";
import { groundwork } from "../rh.ts";
import { placeOf } from "./place.ts";
import { createTree, removeTarget, type Removed } from "./worktrees.ts";

/** WorktreeCreate: makes the worktree quietly and returns its path, for the hook to print on stdout. */
export async function worktreeCreateHook(input: { name: string; cwd: string }): Promise<string> {
  const tree = await createTree(placeOf(input.cwd), input.name, { quiet: true });
  return tree.path;
}

/** WorktreeRemove: removes the worktree; refuses, as `wt rm` does, while it holds unsaved or unpushed work. */
export function worktreeRemoveHook(input: { worktree_path: string; cwd: string }): Removed {
  return removeTarget(placeOf(input.cwd), input.worktree_path, false);
}

/** Starts a detached `wt gc --quiet` and returns at once; false without a worktrees section, or with sessionHooks false. */
export function gcInBackground(checkout: string): boolean {
  const main = mainCheckout(checkout);
  if (!hasConfig(main) || !worktreesInSessions(readConfig(main))) return false;
  const [program, ...args] = groundwork("wt", "gc", "--quiet");
  spawn(program, args, { cwd: main, detached: true, stdio: "ignore" }).unref();
  return true;
}
