// Worktrees made ready to run and removed only once their work is safe: new, state, rm and gc.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import { depsKey, linkDeps, sweepDeps } from "./deps.ts";
import { withLock } from "./lock.ts";
import { leasePort } from "./ports.ts";
import { defaultBase, gitDirOf, listTrees, mergeTargets, mustGit, mustGitLocked, type Place, Refusal, savedIn, hasRemote, type Tree, validName, writeLease } from "./place.ts";

const DAY_MS = 86_400_000;
const DEFAULT_IDLE_DAYS = 7;
// A just-made worktree counts as merged (it has no commits yet), so merged trees get this long first.
const MIN_IDLE_DAYS = 2 / 24;

export interface NewOptions {
  base?: string;
  branch?: string;
  detach?: boolean;
  quiet?: boolean;
}

export interface NewTree {
  name: string;
  path: string;
  branch: string | null;
  base: string;
  port: number | null;
}

/** Makes the worktree from its base, copies the `copy` files, links shared deps and leases a port block. */
export async function createTree(place: Place, name: string, opts: NewOptions = {}): Promise<NewTree> {
  const wt = place.cfg.worktrees ?? {};
  const at = path.join(place.dir, validName(name));
  if (fs.existsSync(at)) throw new Refusal(`${at} already exists; reuse it, or groundwork wt rm ${name} first`);
  if (wt.sharedDeps && !place.cfg.commands?.install) throw new Refusal("worktrees.sharedDeps needs commands.install to build the deps cache; set it, or turn sharedDeps off");
  const base = opts.base ?? defaultBase(place);
  // Best effort: offline, the tree starts from the base as last fetched.
  git(place.checkout, ["fetch", "--quiet", "origin"]);
  const branch = opts.detach ? null : (opts.branch ?? name);
  const madeBranch = addWorktree(place, at, base, branch);
  try {
    const quiet = opts.quiet ?? false;
    copyFiles(place, at, quiet);
    const deps = wt.sharedDeps ? linkDeps(place, at, place.cfg.commands!.install!, quiet) : null;
    if (wt.sharedDeps && !deps && !quiet) console.error(`wt: ${name} has no lockfile; node_modules not linked`);
    const lease = { name, base, created: new Date().toISOString(), ...(deps ? { deps } : {}) };
    let port: number | null = null;
    if (wt.ports) port = await leasePort(place, wt.ports, at, lease);
    else writeLease(at, { ...lease, port: null });
    return { name, path: at, branch, base, port };
  } catch (e) {
    discardTree(place, at, madeBranch ? branch : null);
    throw e;
  }
}

/** Adds the worktree on `branch` (made from the base when it does not exist yet) or detached; true when it made the branch. */
function addWorktree(place: Place, at: string, base: string, branch: string | null): boolean {
  fs.mkdirSync(place.dir, { recursive: true });
  if (!branch) {
    mustGitLocked(place, ["worktree", "add", "--quiet", "--detach", at, base]);
    return false;
  }
  const exists = git(place.checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) !== null;
  mustGitLocked(place, ["worktree", "add", "--quiet", ...(exists ? [at, branch] : ["--no-track", "-b", branch, at, base])]);
  return !exists;
}

function copyFiles(place: Place, at: string, quiet: boolean): void {
  for (const rel of place.cfg.worktrees?.copy ?? []) {
    const from = path.join(place.checkout, rel);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(at, rel), { recursive: true });
    else if (!quiet) console.error(`wt: ${rel} is not in ${place.checkout}; not copied`);
  }
}

/** Undoes a half-made worktree, and the branch when this run made it. */
function discardTree(place: Place, at: string, madeBranch: string | null): void {
  git(place.checkout, ["worktree", "remove", "--force", at]);
  fs.rmSync(at, { recursive: true, force: true });
  git(place.checkout, ["worktree", "prune"]);
  if (madeBranch) git(place.checkout, ["branch", "-D", madeBranch]);
}

export interface TreeState {
  dirty: boolean;
  /** commits not yet safe elsewhere: on no remote, or for a local-only repo in no merge target */
  unpushed: number;
  merged: boolean;
  idleDays: number;
}

export function treeState(place: Place, tree: Tree, targets = mergeTargets(place)): TreeState {
  const unpushed = Number(git(place.checkout, ["rev-list", "--count", tree.head, "--not", ...savedIn(place)]) ?? "0");
  const merged = targets.some((t) => isAncestor(place, tree.head, t));
  const idleDays = (Date.now() - lastTouched(place, tree)) / DAY_MS;
  // Without optional locks git status leaves the index alone, so looking at a tree never resets its idle time.
  const dirty = (git(tree.path, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"]) ?? "") !== "";
  return { dirty, unpushed, merged, idleDays };
}

/** merge-base --is-ancestor prints nothing, so its exit status is the answer. */
function isAncestor(place: Place, commit: string, target: string): boolean {
  return spawnSync("git", ["merge-base", "--is-ancestor", commit, target], { cwd: place.checkout, stdio: "ignore" }).status === 0;
}

/** The latest of its last commit and any change to the tree's folder, wt.json, index or HEAD. */
function lastTouched(place: Place, tree: Tree): number {
  let touched = Number(git(place.checkout, ["log", "-1", "--format=%ct", tree.head]) ?? "0") * 1000;
  const gitDir = gitDirOf(tree.path);
  const marks = [tree.path, ...(gitDir ? ["wt.json", "index", "HEAD"].map((f) => path.join(gitDir, f)) : [])];
  for (const mark of marks) {
    try {
      touched = Math.max(touched, fs.statSync(mark).mtimeMs);
    } catch {}
  }
  return touched;
}

/** What rm did: removed a registered tree (keeping its branch when it holds the only copy of a commit) or a stray folder. */
export interface Removed {
  path: string;
  unregistered: boolean;
  keptBranch: { branch: string; commits: number } | null;
}

/** The absolute folder a name or a path refers to. */
export function targetPath(place: Place, target: string): string {
  if (!target.includes(path.sep)) return path.join(place.dir, validName(target));
  const at = path.resolve(target);
  return fs.existsSync(at) ? fs.realpathSync(at) : at;
}

/** Removes a worktree; refuses while it has uncommitted changes or commits on no remote, unless `force`. */
export function removeTarget(place: Place, target: string, force: boolean): Removed {
  const at = targetPath(place, target);
  const tree = listTrees(place).find((t) => t.path === at);
  if (!tree) {
    if (!at.startsWith(place.dir + path.sep) || !fs.existsSync(at)) throw new Refusal(`no worktree at ${at}; groundwork wt list shows them`);
    fs.rmSync(at, { recursive: true, force: true });
    return { path: at, unregistered: true, keptBranch: null };
  }
  const s = treeState(place, tree);
  if (!force && (s.dirty || s.unpushed > 0)) {
    const nowhere = hasRemote(place.checkout) ? "on no remote" : `in none of ${savedIn(place).join(", ")}`;
    const what = [s.dirty && "uncommitted changes", s.unpushed > 0 && `${s.unpushed} commit(s) ${nowhere}`].filter(Boolean).join(" and ");
    throw new Refusal(`${tree.name} has ${what}; commit ${hasRemote(place.checkout) ? "and push them" : "them and merge them into the base"}, or groundwork wt rm ${tree.name} --force to discard them`);
  }
  return { path: at, unregistered: false, keptBranch: removeTree(place, tree) };
}

/** Removes the tree, and its branch unless the branch holds the only copy of a commit; returns a kept branch. */
function removeTree(place: Place, tree: Tree): Removed["keptBranch"] {
  mustGitLocked(place, ["worktree", "remove", "--force", tree.path]);
  if (!tree.branch) return null;
  const onlyHere = Number(git(place.checkout, ["rev-list", "--count", tree.branch, "--not", ...savedIn(place)]) ?? "1");
  if (onlyHere > 0) return { branch: tree.branch, commits: onlyHere };
  git(place.checkout, ["branch", "-D", tree.branch]);
  return null;
}

export interface GcOptions {
  dryRun?: boolean;
  idleDays?: number;
}

/** What gc removed (or would, on a dry run), what it kept and why, and what it left alone because it is in use. */
export interface GcReport {
  removed: { name: string; why: string }[];
  kept: { name: string; why: string }[];
  inUse: string[];
  strayFolders: string[];
  depsCaches: string[];
}

/** Removes every tree whose work is safe and done, stray folders and unused deps caches; "held" when another gc runs. */
export async function gc(place: Place, opts: GcOptions = {}): Promise<GcReport | "held"> {
  const idleLimit = opts.idleDays ?? place.cfg.worktrees?.idleDays ?? DEFAULT_IDLE_DAYS;
  return withLock(path.join(place.dir, ".gc.lock"), 0, () => {
    git(place.checkout, ["fetch", "--quiet", "--prune", "origin"]);
    git(place.checkout, ["worktree", "prune"]);
    const report: GcReport = { removed: [], kept: [], inUse: [], strayFolders: [], depsCaches: [] };
    const targets = mergeTargets(place);
    for (const tree of listTrees(place)) {
      if (tree.locked || hasProcessIn(tree.path)) {
        report.inUse.push(tree.name);
        continue;
      }
      const s = treeState(place, tree, targets);
      const safe = !s.dirty && s.unpushed === 0;
      const done = (s.merged && s.idleDays >= MIN_IDLE_DAYS) || s.idleDays >= idleLimit;
      if (safe && done) {
        if (!opts.dryRun) removeTree(place, tree);
        report.removed.push({ name: tree.name, why: s.merged ? "merged" : `idle ${s.idleDays.toFixed(1)}d` });
      } else if (!safe && s.idleDays >= idleLimit) {
        report.kept.push({ name: tree.name, why: `${s.dirty ? "uncommitted changes" : `${s.unpushed} unpushed commit(s)`}, idle ${s.idleDays.toFixed(0)}d` });
      }
    }
    const live = listTrees(place);
    report.strayFolders = removeStrayFolders(place, new Set(live.map((t) => t.path)), opts.dryRun ?? false);
    const liveKeys = new Set([place.checkout, ...live.map((t) => t.path)].map(depsKey).filter((k): k is string => k !== null));
    report.depsCaches = sweepDeps(place, liveKeys, opts.dryRun ?? false);
    return report;
  });
}

/** Removes folders git does not know as worktrees (a crashed create, a deleted .git file); returns their names. */
function removeStrayFolders(place: Place, registered: Set<string>, dryRun: boolean): string[] {
  const entries = fs.existsSync(place.dir) ? fs.readdirSync(place.dir, { withFileTypes: true }) : [];
  const strays = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !registered.has(path.join(place.dir, e.name)));
  if (!dryRun) for (const e of strays) fs.rmSync(path.join(place.dir, e.name), { recursive: true, force: true });
  return strays.map((e) => e.name);
}

/** A process (a dev server, a shell, an agent) has its working directory inside the tree; always false without /proc. */
function hasProcessIn(dir: string): boolean {
  let pids: string[];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return false;
  }
  return pids.some((pid) => {
    try {
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      return cwd === dir || cwd.startsWith(dir + path.sep);
    } catch {
      return false;
    }
  });
}
