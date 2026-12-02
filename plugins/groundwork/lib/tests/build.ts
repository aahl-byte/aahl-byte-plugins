// One build per source fingerprint, shared by every worktree: a hit links the cached build, a miss builds it once.
import { spawnSync } from "node:child_process";
import { HEAVY, underLock } from "../lock.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { git, mainCheckout } from "../checkout.ts";
import { timed } from "./timeline.ts";
import type { TestsConfig } from "../types.ts";

const KEEP_BUILDS = 6;

export type BuildConfig = NonNullable<TestsConfig["build"]>;

export interface BuildResult {
  fingerprint: string;
  dir: string;
  hit: boolean;
}

/**
 * A hash of what the build reads: the command, and the content of every tracked or new file under
 * `inputs`, as the working tree has it. Env files git ignores are not inputs.
 */
export function fingerprint(checkout: string, inputs: string[], salt: string[] = []): string {
  const h = crypto.createHash("sha256");
  for (const s of salt) h.update(`${s}\0`);
  const listed = git(checkout, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...inputs]) ?? "";
  const files = [...new Set(listed.split("\0").filter(Boolean))].sort();
  for (const file of files) {
    const abs = path.join(checkout, file);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    h.update(`${file}\0`);
    h.update(fs.readFileSync(abs));
  }
  return h.digest("hex").slice(0, 16);
}

/**
 * Builds live in the main checkout, not the project store: a built server resolves its externals by walking up to a
 * node_modules, so the build must sit inside the repo's tree.
 */
export const BUILD_CACHE = ".groundwork/cache/builds";

/** Links `out` to the build for the current fingerprint, building it first when the cache lacks it. */
export function ensureBuild(checkout: string, build: BuildConfig, log: (line: string) => void = () => {}): BuildResult {
  return timed("build", "build", () => buildOrLink(checkout, build, log));
}

function buildOrLink(checkout: string, build: BuildConfig, log: (line: string) => void): BuildResult {
  const fp = fingerprint(checkout, build.inputs, build.command);
  const cache = path.join(mainCheckout(checkout), BUILD_CACHE);
  const dir = path.join(cache, fp);
  const out = path.join(checkout, build.out);

  if (fs.existsSync(dir)) {
    linkOut(out, dir);
    fs.utimesSync(dir, new Date(), new Date());
    log(`build ${fp}: cached`);
    return { fingerprint: fp, dir, hit: true };
  }

  log(`build ${fp}: building with ${build.command.join(" ")}`);
  fs.rmSync(out, { recursive: true, force: true });
  // A build saturates the machine, so it waits its turn behind other repos' heavy work.
  const [program, ...args] = underLock(HEAVY, build.command);
  const r = spawnSync(program, args, { cwd: checkout, stdio: "inherit", env: { ...process.env, ...build.env } });
  if (r.status !== 0) throw new Error(`${build.command.join(" ")} exited ${r.status}; the build is not cached`);
  if (!fs.existsSync(out)) throw new Error(`${build.command.join(" ")} wrote nothing to ${build.out}; set tests.build.out to where it writes`);

  fs.mkdirSync(cache, { recursive: true });
  const staged = `${dir}.${process.pid}`;
  moveDir(out, staged);
  try {
    fs.renameSync(staged, dir);
  } catch {
    // another checkout cached the same fingerprint first; keep theirs
    fs.rmSync(staged, { recursive: true, force: true });
  }
  linkOut(out, dir);
  prune(cache);
  return { fingerprint: fp, dir, hit: false };
}

/** Moves a folder, copying it when the store sits on another filesystem than the checkout. */
export function moveDir(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

function linkOut(out: string, dir: string): void {
  fs.rmSync(out, { recursive: true, force: true });
  fs.symlinkSync(dir, out, "dir");
}

/** Keeps the most recently used builds. */
function prune(cache: string): void {
  const builds = fs
    .readdirSync(cache)
    .filter((d) => /^[0-9a-f]{16}$/.test(d))
    .map((d) => ({ d, t: fs.statSync(path.join(cache, d)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { d } of builds.slice(KEEP_BUILDS)) fs.rmSync(path.join(cache, d), { recursive: true, force: true });
}
