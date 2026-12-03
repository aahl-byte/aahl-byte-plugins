// Where a repo's worktrees live and what git knows of each: the ground new, list, rm, gc and port share.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git, mainCheckout } from "../checkout.ts";
import { readConfig } from "../config.ts";
import type { Config } from "../types.ts";

export const DEFAULT_DIR = ".claude/worktrees";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A refusal: the command did nothing harmful, and the message names the fix. */
export class Refusal extends Error {}

/** A repo's main checkout, its config, and the absolute folder its worktrees go in. */
export interface Place {
  checkout: string;
  cfg: Config;
  dir: string;
}

/** What `wt new` records in a worktree's git dir: its name, the ref it started from, its port block. */
export interface Lease {
  name: string;
  base: string;
  port: number | null;
  created: string;
  /** the lockfile key node_modules were last linked for, with sharedDeps */
  deps?: string;
}

/** A worktree git has registered in the place's folder. */
export interface Tree {
  name: string;
  path: string;
  head: string;
  branch: string | null;
  /** git worktree lock: someone asked git to keep it, and the reason they gave */
  locked: boolean;
  lockReason: string | null;
  lease: Lease | null;
}

/** The place of the repo holding `cwd`, whichever of its checkouts that is. */
export function placeOf(cwd: string): Place {
  const checkout = mainCheckout(cwd);
  const cfg = readConfig(checkout);
  return { checkout, cfg, dir: path.resolve(checkout, cfg.worktrees?.dir ?? DEFAULT_DIR) };
}

export function validName(name: string | undefined): string {
  if (name && NAME.test(name)) return name;
  throw new Refusal(`"${name ?? ""}" is not a worktree name; use letters, digits, dot, dash or underscore, such as sr-6132`);
}

/** Whether the repo has any remote; a local-only repo keeps its work on its own branches. */
export const hasRemote = (checkout: string): boolean => (git(checkout, ["remote"]) ?? "").trim() !== "";

/** A local-only repo's base: its main or master branch, else the branch the main checkout has out. */
export function localBase(checkout: string): string | null {
  for (const b of ["main", "master"]) if (git(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`])) return b;
  return git(checkout, ["symbolic-ref", "--short", "HEAD"]);
}

/**
 * Where a worktree's commits are safe once its folder goes: on a remote when the repo has one, else in the merge
 * targets, else on any branch.
 */
export function savedIn(place: Place): string[] {
  if (hasRemote(place.checkout)) return ["--remotes"];
  const targets = mergeTargets(place);
  return targets.length ? targets : ["--branches"];
}

/** The ref a new worktree starts from: worktrees.base, then gate.base, then origin's default branch, or a local-only repo's own. */
export function defaultBase({ checkout, cfg }: Place): string {
  const configured = cfg.worktrees?.base ?? cfg.gate?.base;
  if (configured) return configured;
  if (!hasRemote(checkout)) {
    const local = localBase(checkout);
    if (local) return local;
  }
  const head = git(checkout, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head;
  const remoteHead = git(checkout, ["ls-remote", "--symref", "origin", "HEAD"])?.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m);
  if (remoteHead) return `origin/${remoteHead[1]}`;
  throw new Refusal("origin has no default branch to start from; set worktrees.base in .groundwork/config.jsonc");
}

/** Where a worktree's work counts as merged: worktrees.mergeTargets, else the default base, else nowhere. */
export function mergeTargets(place: Place): string[] {
  if (place.cfg.worktrees?.mergeTargets) return place.cfg.worktrees.mergeTargets;
  try {
    return [defaultBase(place)];
  } catch {
    return [];
  }
}

/** Every live worktree in the place's folder; a tree whose folder is gone is not live. */
export function listTrees(place: Place): Tree[] {
  const out = git(place.checkout, ["worktree", "list", "--porcelain"]) ?? "";
  const trees: Tree[] = [];
  for (const block of out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const at = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (!at || !at.startsWith(place.dir + path.sep) || lines.some((l) => l.startsWith("prunable"))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice("branch refs/heads/".length) ?? null;
    trees.push({
      name: path.relative(place.dir, at),
      path: at,
      head: lines.find((l) => l.startsWith("HEAD "))?.slice("HEAD ".length) ?? "",
      branch,
      locked: lines.some((l) => l === "locked" || l.startsWith("locked ")),
      lockReason: lines.find((l) => l.startsWith("locked "))?.slice("locked ".length) ?? null,
      lease: readLease(at),
    });
  }
  return trees;
}

/** The worktree's own git dir, from the `.git` file git writes at its top. */
export function gitDirOf(treePath: string): string | null {
  try {
    const pointer = fs.readFileSync(path.join(treePath, ".git"), "utf8").match(/^gitdir: (.+)$/m);
    return pointer ? path.resolve(treePath, pointer[1].trim()) : null;
  } catch {
    return null;
  }
}

export function readLease(treePath: string): Lease | null {
  const dir = gitDirOf(treePath);
  try {
    return dir ? (JSON.parse(fs.readFileSync(path.join(dir, "wt.json"), "utf8")) as Lease) : null;
  } catch {
    return null;
  }
}

/** Writes wt.json in the worktree's git dir, where it never shows as an untracked file. */
export function writeLease(treePath: string, lease: Lease): void {
  const dir = gitDirOf(treePath);
  if (!dir) throw new Error(`${treePath} has no .git file; it is not a worktree`);
  fs.writeFileSync(path.join(dir, "wt.json"), JSON.stringify(lease, null, 2) + "\n");
}

/** Runs git and returns its output, or refuses with git's own message. */
/**
 * Runs a git command that changes the repo's worktree list while holding the place's worktree lock, an flock(1) on
 * worktrees.addLock, so groundwork and any other tool taking the same lock never collide on .git/worktrees.
 */
export function mustGitLocked(place: Place, args: string[]): string {
  if (!hasFlock()) return mustGit(place.checkout, args);
  return mustGit(place.checkout, args, ["flock", addLockFile(place)]);
}

/** worktrees.addLock relative to the main checkout, or a lock in the repo's git dir. */
export function addLockFile({ checkout, cfg }: Place): string {
  if (cfg.worktrees?.addLock) return path.resolve(checkout, cfg.worktrees.addLock);
  const common = git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) ?? path.join(checkout, ".git");
  return path.join(common, "groundwork-worktree.lock");
}

let flockFound: boolean | undefined;
const hasFlock = (): boolean => (flockFound ??= spawnSync("flock", ["--version"], { stdio: "ignore" }).status === 0);

export function mustGit(cwd: string, args: string[], wrapper: string[] = []): string {
  try {
    const [program, ...rest] = [...wrapper, "git", ...args];
    return execFileSync(program, rest, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    const stderr = String((e as { stderr?: unknown }).stderr ?? "").trim();
    throw new Refusal(`git ${args.slice(0, 2).join(" ")} failed: ${stderr.split("\n").slice(-3).join(" ") || (e as Error).message}`);
  }
}
