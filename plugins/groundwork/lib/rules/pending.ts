// Rules a tune class built alongside a PR wait in the store's rules-pending/ until that PR merges, since they may run
// code only the PR adds; a closed PR's rules are dropped.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rulesDir } from "./registry.ts";
import { storePath } from "../store.ts";

/** One branch's held rules, in rules-pending/<branch>/pending.json; its category files are in rules/, and in from/ as the store held them when the class staged. */
export interface HeldRules {
  pr: string;
  class: string;
  files: string[];
  /** files the store has changed in since staging and git merge-file could not merge, which wait for a person */
  conflicts?: string[];
}

/** What a sync did with one branch's held rules. */
export interface Synced {
  branch: string;
  pr: string;
  did: "installed" | "conflict" | "dropped" | "waiting";
  files: string[];
}

/** A PR's state as gh reports it: OPEN, MERGED or CLOSED, or null when gh can't say. */
export type PrState = (pr: string) => Promise<string | null>;

export const pendingDir = (checkout: string): string => storePath(checkout, "rules-pending");

const read = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

/**
 * Holds `files` from the worktree's staged rules (`stagedDir`) and their staged-from copies (`fromDir`) for `branch`,
 * replacing an earlier hold for it. Holds nothing, and drops an earlier hold, when `files` is empty.
 */
export function holdRules(repo: string, { branch, pr, cls, files, stagedDir, fromDir }: { branch: string; pr: string; cls: string; files: string[]; stagedDir: string; fromDir: string }): string[] {
  const dir = path.join(pendingDir(repo), branch);
  fs.rmSync(dir, { recursive: true, force: true });
  if (!files.length) return [];
  for (const sub of ["rules", "from"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const f of files) {
    fs.copyFileSync(path.join(stagedDir, f), path.join(dir, "rules", f));
    if (fs.existsSync(path.join(fromDir, f))) fs.copyFileSync(path.join(fromDir, f), path.join(dir, "from", f));
  }
  const held: HeldRules = { pr, class: cls, files };
  fs.writeFileSync(path.join(dir, "pending.json"), JSON.stringify(held, null, 2) + "\n");
  return files;
}

/** Every branch's held rules. */
export function heldRules(repo: string): { branch: string; held: HeldRules }[] {
  const dir = pendingDir(repo);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((b) => fs.existsSync(path.join(dir, b, "pending.json")))
    .map((branch) => ({ branch, held: JSON.parse(fs.readFileSync(path.join(dir, branch, "pending.json"), "utf8")) as HeldRules }));
}

/** The folder of a branch's held category files, the one `groundwork rules --dir` reads. */
export const heldRulesDir = (repo: string, branch: string): string => path.join(pendingDir(repo), branch, "rules");

/** A held branch's folder stands for its category files, so `--dir rules-pending/<branch>` reads what it holds. */
export function categoryDir(dir: string): string {
  return fs.existsSync(path.join(dir, "pending.json")) ? path.join(dir, "rules") : dir;
}

/** Drops a branch's held rules. */
export function dropRules(repo: string, branch: string): void {
  fs.rmSync(path.join(pendingDir(repo), branch), { recursive: true, force: true });
}

/** The held file's text to install: as held when the store's copy is what the class staged from, else a clean three-way merge, else null. */
function mergedText(live: string | null, from: string | null, held: string): string | null {
  if (live === from || live === held) return held;
  if (live === null || from === null) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "groundwork-rules-merge-"));
  try {
    const [l, f, h] = ["live", "from", "held"].map((n) => path.join(tmp, n));
    fs.writeFileSync(l, live);
    fs.writeFileSync(f, from);
    fs.writeFileSync(h, held);
    const r = spawnSync("git", ["merge-file", "-p", l, f, h], { encoding: "utf8" });
    return r.status === 0 ? r.stdout : null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Installs a branch's held rules into the store, all or none: each file as held, or merged with what other classes
 * installed since. A file that won't merge installs nothing and stays held, named in `conflicts`.
 */
export function releaseRules(repo: string, branch: string): { installed: string[]; conflicts: string[] } {
  const dir = path.join(pendingDir(repo), branch);
  const file = path.join(dir, "pending.json");
  if (!fs.existsSync(file)) return { installed: [], conflicts: [] };
  const held = JSON.parse(fs.readFileSync(file, "utf8")) as HeldRules;
  const store = rulesDir(repo);
  const texts = held.files.map((f) => ({ f, text: mergedText(read(path.join(store, f)), read(path.join(dir, "from", f)), fs.readFileSync(path.join(dir, "rules", f), "utf8")) }));
  const conflicts = texts.filter((t) => t.text === null).map((t) => t.f);
  if (conflicts.length) {
    fs.writeFileSync(file, JSON.stringify({ ...held, conflicts }, null, 2) + "\n");
    return { installed: [], conflicts };
  }
  fs.mkdirSync(store, { recursive: true });
  for (const { f, text } of texts) fs.writeFileSync(path.join(store, f), text!);
  dropRules(repo, branch);
  return { installed: held.files, conflicts: [] };
}

/** Installs the held rules of every merged PR, drops those of every closed one, and leaves the rest waiting. */
export async function syncHeldRules(repo: string, prState: PrState): Promise<Synced[]> {
  const out: Synced[] = [];
  for (const { branch, held } of heldRules(repo)) {
    const state = await prState(held.pr);
    if (state === "MERGED") {
      const r = releaseRules(repo, branch);
      out.push({ branch, pr: held.pr, did: r.conflicts.length ? "conflict" : "installed", files: r.conflicts.length ? r.conflicts : r.installed });
    } else if (state === "CLOSED") {
      dropRules(repo, branch);
      out.push({ branch, pr: held.pr, did: "dropped", files: held.files });
    } else {
      out.push({ branch, pr: held.pr, did: "waiting", files: held.files });
    }
  }
  return out;
}

/** The id a locally shipped change goes by in place of a PR's URL, as jobs/shared/ship.ts names it. */
const LOCAL = "local:";

/**
 * A PR's state from gh run in `cwd`; for a locally shipped branch, MERGED once `base` holds it, CLOSED once the
 * branch is gone, and OPEN otherwise.
 */
export const prState =
  (cwd: string, base: string): PrState =>
  async (pr) => {
    if (pr.startsWith(LOCAL)) {
      const branch = pr.slice(LOCAL.length);
      if (spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd }).status !== 0) return "CLOSED";
      return spawnSync("git", ["merge-base", "--is-ancestor", branch, base], { cwd }).status === 0 ? "MERGED" : "OPEN";
    }
    const r = spawnSync("gh", ["pr", "view", pr, "--json", "state", "-q", ".state"], { cwd, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  };
