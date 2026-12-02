// A build session edits a copy of the store's rules in its worktree; code installs the proven copy into the store.
import { spawnSync } from "node:child_process";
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
/** The store's rules as they stood when staged, so a class's own edits stand apart from another class's installs. */
export const STAGED_FROM = ".groundwork/rules-staged-from";

/** What installRules did: the files it copied, or the files another class installed since staging, which it left alone. */
export type Installed = { installed: string[]; conflicts: string[] };

const read = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

/** Copies the store's category files into the worktree twice, as the copy to edit and as what it started from; git ignores both. */
export function stageRules(repo: string, worktree: string): string {
  const store = rulesDir(repo);
  for (const dir of [STAGED_RULES, STAGED_FROM]) {
    const to = path.join(worktree, dir);
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(to, { recursive: true });
    if (fs.existsSync(store)) fs.cpSync(store, to, { recursive: true });
    ignoreInGit(worktree, `/${dir}/`);
  }
  return path.join(worktree, STAGED_RULES);
}

/** The staged category files the class changed, new ones included. */
export function changedRules(worktree: string): string[] {
  const staged = path.join(worktree, STAGED_RULES);
  if (!fs.existsSync(staged)) return [];
  return fs
    .readdirSync(staged)
    .filter((f) => /\.m?js$/.test(f))
    .filter((f) => read(path.join(staged, f)) !== read(path.join(worktree, STAGED_FROM, f)));
}

/**
 * Copies each changed category file into the store, unless another class has installed into one of them since this
 * class staged it: then it copies nothing and names those files.
 */
export function installRules(repo: string, worktree: string): Installed {
  const changed = changedRules(worktree);
  const store = rulesDir(repo);
  const conflicts = changed.filter((f) => read(path.join(store, f)) !== read(path.join(worktree, STAGED_FROM, f)));
  if (conflicts.length) return { installed: [], conflicts };
  fs.mkdirSync(store, { recursive: true });
  for (const f of changed) fs.copyFileSync(path.join(worktree, STAGED_RULES, f), path.join(store, f));
  return { installed: changed, conflicts: [] };
}

/** The class's rule edits as a diff, for a reviewer: they live in the store, outside the PR. */
export function rulesDiff(worktree: string): string {
  const r = spawnSync("git", ["diff", "--no-index", "--", STAGED_FROM, STAGED_RULES], { cwd: worktree, encoding: "utf8" });
  return r.stdout ?? "";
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
