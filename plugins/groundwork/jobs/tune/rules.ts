// A build session edits a copy of the store's rules in its worktree; code installs the proven copy into the store.
import fs from "node:fs";
import path from "node:path";
import { git } from "../../lib/checkout.ts";
import { rulesDir } from "../../lib/rules/registry.ts";
import type { JobMeta } from "../../lib/types.ts";

export const meta = {
  id: "tune.rules",
  why: "Lets a build session write rules it can't reach in the store, and keeps every write to the store in code.",
  effects: ["writes:<worktree>/.groundwork/rules", "writes:<store>/rules"],
} satisfies JobMeta;

/** Where a worktree holds its copy of the store's rules; git never sees it. */
export const STAGED_RULES = ".groundwork/rules";

/** Copies the store's category files into the worktree, and makes git ignore the copy. */
export function stageRules(repo: string, worktree: string): string {
  const staged = path.join(worktree, STAGED_RULES);
  fs.rmSync(staged, { recursive: true, force: true });
  fs.mkdirSync(staged, { recursive: true });
  const store = rulesDir(repo);
  if (fs.existsSync(store)) fs.cpSync(store, staged, { recursive: true });
  ignoreInGit(worktree, `/${STAGED_RULES}/`);
  return staged;
}

/** The staged category files that differ from the store's, new ones included. */
export function changedRules(repo: string, worktree: string): string[] {
  const staged = path.join(worktree, STAGED_RULES);
  if (!fs.existsSync(staged)) return [];
  const store = rulesDir(repo);
  return fs
    .readdirSync(staged)
    .filter((f) => /\.m?js$/.test(f))
    .filter((f) => {
      const live = path.join(store, f);
      return !fs.existsSync(live) || fs.readFileSync(live, "utf8") !== fs.readFileSync(path.join(staged, f), "utf8");
    });
}

/** Copies each changed category file into the store and returns their names. */
export function installRules(repo: string, worktree: string): string[] {
  const changed = changedRules(repo, worktree);
  const store = rulesDir(repo);
  fs.mkdirSync(store, { recursive: true });
  for (const f of changed) fs.copyFileSync(path.join(worktree, STAGED_RULES, f), path.join(store, f));
  return changed;
}

/** Adds `pattern` to the repo's shared info/exclude once, so no checkout lists the staged copy as a change. */
function ignoreInGit(worktree: string, pattern: string): void {
  const common = git(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!common) return;
  const exclude = path.join(common, "info", "exclude");
  const lines = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8").split("\n") : [];
  if (lines.includes(pattern)) return;
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.appendFileSync(exclude, `${lines.length && lines[lines.length - 1] !== "" ? "\n" : ""}${pattern}\n`);
}
