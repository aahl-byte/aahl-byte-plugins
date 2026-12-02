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
const KEEP_CORRUPT = 2;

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

/**
 * Each checkout's `out` is a real folder of links, one per entry of the cached build, so a build run straight in the
 * checkout, which empties `out` first, removes the links and never the cached files. Entries named in
 * tests.build.unshared stay the checkout's own; Next keeps its build cache in `cache`.
 */
const DEFAULT_UNSHARED = ["cache"];

/** Written into each cached build once it is whole; a build missing it, or any entry it lists, is never linked. */
const SENTINEL = ".groundwork-build.json";

interface Sentinel {
  fingerprint: string;
  entries: string[];
}

/** Links `out` to the build for the current fingerprint, building it first when the cache lacks it or holds it broken. */
export function ensureBuild(checkout: string, build: BuildConfig, log: (line: string) => void = () => {}): BuildResult {
  return timed("build", "build", () => buildOrLink(checkout, build, log));
}

function buildOrLink(checkout: string, build: BuildConfig, log: (line: string) => void): BuildResult {
  const fp = fingerprint(checkout, build.inputs, build.command);
  const cache = path.join(mainCheckout(checkout), BUILD_CACHE);
  const dir = path.join(cache, fp);
  const out = path.join(checkout, build.out);
  const unshared = build.unshared ?? DEFAULT_UNSHARED;

  if (fs.existsSync(dir)) {
    const broken = brokenBuild(dir, fp);
    if (!broken) {
      linkOut(out, dir, unshared);
      fs.utimesSync(dir, new Date(), new Date());
      log(`build ${fp}: cached`);
      return { fingerprint: fp, dir, hit: true };
    }
    const aside = setAside(dir);
    log(`build ${fp}: the cached build ${broken}; moved it to ${aside} and building again`);
  }

  log(`build ${fp}: building with ${build.command.join(" ")}`);
  fs.rmSync(out, { recursive: true, force: true });
  // A build loads the machine, so it shares it with other builds and checks and waits out a full suite.
  const [program, ...args] = underLock(HEAVY, build.command, { shared: true });
  const r = spawnSync(program, args, { cwd: checkout, stdio: "inherit", env: { ...process.env, ...build.env } });
  if (r.status !== 0) throw new Error(`${build.command.join(" ")} exited ${r.status}; the build is not cached`);
  if (!fs.existsSync(out)) throw new Error(`${build.command.join(" ")} wrote nothing to ${build.out}; set tests.build.out to where it writes`);

  fs.mkdirSync(cache, { recursive: true });
  const staged = `${dir}.${process.pid}`;
  fs.mkdirSync(staged);
  const entries = fs.readdirSync(out).filter((e) => !unshared.includes(e));
  for (const entry of entries) moveDir(path.join(out, entry), path.join(staged, entry));
  fs.writeFileSync(path.join(staged, SENTINEL), JSON.stringify({ fingerprint: fp, entries } satisfies Sentinel));
  try {
    fs.renameSync(staged, dir);
  } catch {
    // another checkout cached the same fingerprint first; keep theirs
    fs.rmSync(staged, { recursive: true, force: true });
  }
  linkOut(out, dir, unshared);
  prune(cache);
  return { fingerprint: fp, dir, hit: false };
}

/** Renames a broken build to `<dir>.corrupt-<UTC time>`, numbered when one was set aside the same second; returns where. */
function setAside(dir: string): string {
  const stamp = `${dir}.corrupt-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  let aside = stamp;
  for (let n = 2; fs.existsSync(aside); n++) aside = `${stamp}-${n}`;
  fs.renameSync(dir, aside);
  return aside;
}

/** Why a cached build can't be linked, or null when its sentinel is there and every entry it lists still is. */
function brokenBuild(dir: string, fp: string): string | null {
  let sentinel: Sentinel;
  try {
    sentinel = JSON.parse(fs.readFileSync(path.join(dir, SENTINEL), "utf8")) as Sentinel;
  } catch {
    return `has no ${SENTINEL}, so nothing says it is whole`;
  }
  if (sentinel.fingerprint !== fp) return `says it is ${sentinel.fingerprint}`;
  const missing = sentinel.entries.filter((e) => !fs.existsSync(path.join(dir, e)));
  return missing.length ? `lost ${missing.join(", ")}` : null;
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

/** Makes `out` a folder of links to the cached build's entries, keeping the checkout's own unshared entries. */
function linkOut(out: string, dir: string, unshared: string[]): void {
  if (fs.existsSync(out) && !fs.lstatSync(out).isDirectory()) fs.rmSync(out, { force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const entry of fs.readdirSync(out)) if (!unshared.includes(entry)) fs.rmSync(path.join(out, entry), { recursive: true, force: true });
  for (const entry of fs.readdirSync(dir)) if (entry !== SENTINEL && !unshared.includes(entry)) fs.symlinkSync(path.join(dir, entry), path.join(out, entry));
}

/** Keeps the most recently used builds, and the newest few set aside as broken, for whoever looks into why. */
function prune(cache: string): void {
  const newest = (pattern: RegExp) =>
    fs
      .readdirSync(cache)
      .filter((d) => pattern.test(d))
      .map((d) => ({ d, t: fs.statSync(path.join(cache, d)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
  for (const { d } of newest(/^[0-9a-f]{16}$/).slice(KEEP_BUILDS)) fs.rmSync(path.join(cache, d), { recursive: true, force: true });
  for (const { d } of newest(/^[0-9a-f]{16}\.corrupt-/).slice(KEEP_CORRUPT)) fs.rmSync(path.join(cache, d), { recursive: true, force: true });
}
