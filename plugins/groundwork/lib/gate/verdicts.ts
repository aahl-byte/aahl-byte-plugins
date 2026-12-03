// Passing step verdicts, kept by the exact state they judged, so a check rerun on an unchanged tree returns at once.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { git, workingTreeId } from "../checkout.ts";
import { PLUGIN } from "../rh.ts";
import { baselinesDir, rulesDir } from "../rules/registry.ts";
import { storePath } from "../store.ts";
import type { Config, GateStep } from "../types.ts";
import type { StepResult } from "./check.ts";

const KEEP = 200;

/** Every file under `dir`, by name and content, so editing a rule or a baseline changes the key. */
function folderHash(dir: string): string {
  const h = crypto.createHash("sha256");
  if (!fs.existsSync(dir)) return "none";
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort()) {
    h.update(`${path.relative(dir, e)}\0`);
    h.update(fs.readFileSync(e));
  }
  return h.digest("hex");
}

/**
 * The key a run's verdicts are kept under: the tree judged, the base it is measured from, the config, the rule store
 * and baselines, groundwork's own version, and the run's files, staged, tags and redBase options. Null when any part can't be
 * read, and then nothing is reused.
 */
export function verdictKey(checkout: string, cfg: Config, opts: { base: string; files?: string[]; staged?: boolean; tags?: string[]; redBase?: string }): string | null {
  const tree = workingTreeId(checkout, opts.staged);
  const base = git(checkout, ["rev-parse", "--verify", "--quiet", `${opts.base}^{commit}`]);
  const version = git(PLUGIN, ["rev-parse", "HEAD"]);
  if (!tree || !base || !version) return null;
  const parts = [tree, base, version, JSON.stringify(cfg), folderHash(rulesDir(checkout)), folderHash(baselinesDir(checkout)), JSON.stringify([opts.files ?? [], !!opts.staged, opts.tags ?? [], opts.redBase ?? null])];
  return crypto.createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 24);
}

const verdictsFile = (checkout: string, key: string) => storePath(checkout, "cache", "verdicts", `${key}.json`);

/** The steps that passed under `key` before. */
export function passedBefore(checkout: string, key: string): Map<GateStep, StepResult> {
  const file = verdictsFile(checkout, key);
  if (!fs.existsSync(file)) return new Map();
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as StepResult[];
  return new Map(saved.map((r) => [r.step, r]));
}

/** Keeps the steps that passed under `key`, beside those kept before, and prunes all but the newest keys. */
export function keepPassed(checkout: string, key: string, results: StepResult[]): void {
  const passed = results.filter((r) => r.ok && !r.failures?.length);
  if (!passed.length) return;
  const merged = new Map(passedBefore(checkout, key));
  for (const r of passed) merged.set(r.step, r);
  const file = verdictsFile(checkout, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...merged.values()]));
  const dir = path.dirname(file);
  const old = fs
    .readdirSync(dir)
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(KEEP);
  for (const { f } of old) fs.rmSync(path.join(dir, f), { force: true });
}
