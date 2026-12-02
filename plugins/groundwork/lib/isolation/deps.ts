// Shared node_modules: one cache per lockfile, built once by the repo's install, hard-linked into each worktree.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Refusal, type Place } from "./place.ts";
import { REGISTRY_CONFIGS, registryRefusal } from "./registry.ts";

const MANIFEST = "package.json";
const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const DAY_MS = 86_400_000;

export const depsDir = (place: Place): string => path.join(place.dir, ".deps");

/** The checkout's lockfile, or null when it has none. */
const lockfileIn = (dir: string): string | null => LOCKFILES.find((f) => fs.existsSync(path.join(dir, f))) ?? null;

/** The cache key of a checkout's dependencies: a hash of its lockfile, or null when it has none. */
export function depsKey(dir: string): string | null {
  const lockfile = lockfileIn(dir);
  if (!lockfile) return null;
  return createHash("sha256").update(fs.readFileSync(path.join(dir, lockfile))).digest("hex").slice(0, 12);
}

/** Hard-links node_modules into the worktree from the cache for its lockfile; false when it has no lockfile. */
export function linkDeps(place: Place, treePath: string, install: string[], quiet: boolean): boolean {
  const key = depsKey(treePath);
  if (!key) return false;
  const cache = path.join(depsDir(place), key);
  if (!fs.existsSync(path.join(cache, "node_modules"))) buildCache(place, treePath, cache, install, quiet);
  // Hard links, not a symlink: no extra disk, and an install inside one worktree can't write through to the cache.
  execFileSync("cp", ["-al", path.join(cache, "node_modules"), path.join(treePath, "node_modules")]);
  return true;
}

/** Runs the install in a staging folder holding only the manifest, the lockfile and the registry config, then moves it into place. */
function buildCache(place: Place, treePath: string, cache: string, install: string[], quiet: boolean): void {
  if (!quiet) console.error(`wt: building the deps cache ${path.basename(cache)} with ${install.join(" ")}`);
  fs.mkdirSync(depsDir(place), { recursive: true });
  const stage = fs.mkdtempSync(path.join(depsDir(place), ".build-"));
  const registry = REGISTRY_CONFIGS.filter((f) => fs.existsSync(path.join(treePath, f)));
  for (const file of [MANIFEST, lockfileIn(treePath)!, ...registry]) fs.copyFileSync(path.join(treePath, file), path.join(stage, file));
  const [program, ...args] = install;
  const r = spawnSync(program, args, { cwd: stage, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (!quiet) process.stderr.write(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  if (r.status !== 0 || !fs.existsSync(path.join(stage, "node_modules"))) {
    fs.rmSync(stage, { recursive: true, force: true });
    const refused = registryRefusal(`${r.stdout}\n${r.stderr}`, treePath);
    throw new Refusal(`${install.join(" ")} ${r.status === 0 ? "made no node_modules" : "failed"} in a staging folder; ${refused ?? "fix commands.install, or turn worktrees.sharedDeps off"}`);
  }
  try {
    fs.renameSync(stage, cache);
  } catch {
    // Another wt new built the same cache first.
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** Removes the caches and abandoned builds no live tree uses that are older than a day; returns their names. */
export function sweepDeps(place: Place, liveKeys: Set<string>, dryRun: boolean): string[] {
  const dir = depsDir(place);
  const unused = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(
    (entry) => !liveKeys.has(entry) && Date.now() - fs.statSync(path.join(dir, entry)).mtimeMs > DAY_MS,
  );
  if (!dryRun) for (const entry of unused) fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  return unused;
}
