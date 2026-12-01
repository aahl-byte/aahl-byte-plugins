// Scaffolds the parts a repo's config turns on; each step keeps what is already there, so a rerun changes nothing.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import { PLUGIN } from "../rh.ts";
import type { Config } from "../types.ts";

/** The parts install can scaffold. */
export const INSTALL_PARTS = ["records", "timing", "hooks", "rules", "doors"] as const;

/** Where install puts the span helper and the runners' timeline reporters. */
export const TIMING_DIR = ".groundwork/timing";
export const TIMING_FILES = ["span.mjs", "span.d.mts", "playwright.mjs", "vitest.mjs"];
export type InstallPart = (typeof INSTALL_PARTS)[number];

/** What one step did to one path; `skipped` says why nothing was written. */
export type Step = { path: string; did: "wrote" | "kept" | "appended" } | { path: string; did: "skipped"; why: string };

/** The records groundwork keeps locally, which git ignores. */
export const IGNORED_RECORDS = [".groundwork/observations/", ".groundwork/rounds/", ".groundwork/timings/", ".groundwork/cache/"];

/** The line that marks a pre-push hook as groundwork's. */
export const PRE_PUSH_RUNS = "groundwork tests run --pre-push";

/** Gate steps the pre-push hook can run today: the configured suites. */
export const prePushSuites = (cfg: Config): string[] => (cfg.gate?.prePush ?? []).filter((s) => s in (cfg.tests?.suites ?? {}));

/** The parts the config turns on, in install order. Records are on for every adopted repo. */
export function partsOn(cfg: Config): InstallPart[] {
  return INSTALL_PARTS.filter((part) => {
    if (part === "records") return true;
    if (part === "hooks") return (cfg.gate?.prePush ?? []).length > 0;
    if (part === "timing") return cfg.tests !== undefined;
    return cfg[part] !== undefined;
  });
}

/** Adds each ignored record folder that .gitignore does not list yet. */
export function installRecords(repo: string): Step[] {
  const file = path.join(repo, ".gitignore");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
  const missing = IGNORED_RECORDS.filter((entry) => !lines.includes(entry));
  if (!missing.length) return [{ path: ".gitignore", did: "kept" }];
  const text = lines.join("\n");
  const sep = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  fs.writeFileSync(file, `${text}${sep}# groundwork's local records\n${missing.join("\n")}\n`);
  return [{ path: ".gitignore", did: "appended" }];
}

/** Makes the rules folder and the baselines folder, each kept in git by a .gitkeep. */
export function installRules(repo: string, cfg: Config): Step[] {
  const dirs = [cfg.rules?.dir ?? ".groundwork/rules", cfg.rules?.baselines ?? ".groundwork/baselines"];
  return dirs.map((dir) => {
    const keep = path.join(dir, ".gitkeep");
    if (fs.existsSync(path.join(repo, dir))) return { path: dir, did: "kept" };
    fs.mkdirSync(path.join(repo, dir), { recursive: true });
    fs.writeFileSync(path.join(repo, keep), "");
    return { path: keep, did: "wrote" };
  });
}

/** Runs `groundwork doors install`, which keeps every door file that exists. Returns its exit code. */
export function installDoors(repo: string, cfg: Config): number {
  const script = path.resolve(import.meta.dirname, "..", "doors", "install.mjs");
  const helper = cfg.doors?.helper ? ["--helper", cfg.doors.helper] : [];
  return spawnSync(process.execPath, [script, "--repo", repo, ...helper], { stdio: "inherit" }).status ?? 1;
}

/** Writes groundwork's span helper and timeline reporters, replacing older copies so every repo runs the current ones. */
export function installTiming(repo: string): Step[] {
  return TIMING_FILES.map((name) => {
    const rel = path.join(TIMING_DIR, name);
    const text = fs.readFileSync(path.join(PLUGIN, "templates/timing", name), "utf8");
    const abs = path.join(repo, rel);
    if (fs.existsSync(abs) && fs.readFileSync(abs, "utf8") === text) return { path: rel, did: "kept" };
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    return { path: rel, did: "wrote" };
  });
}

/** The folder git runs hooks from in this checkout. */
export function hooksDir(repo: string): string {
  return path.resolve(repo, git(repo, ["rev-parse", "--git-path", "hooks"]) ?? ".git/hooks");
}

/** Writes the pre-push hook that runs gate.prePush's suites; keeps a hook groundwork did not write. */
export function installHooks(repo: string, cfg: Config): Step[] {
  const steps = cfg.gate?.prePush ?? [];
  const suites = prePushSuites(cfg);
  const others = steps.filter((s) => !suites.includes(s));
  const file = path.join(hooksDir(repo), "pre-push");
  const shown = path.relative(repo, file);
  if (others.length) return [{ path: shown, did: "skipped", why: `gate.prePush names ${others.join(", ")}, which only groundwork check can run, and it is not built yet` }];
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, "utf8").includes(PRE_PUSH_RUNS)) return [{ path: shown, did: "kept" }];
    return [{ path: shown, did: "skipped", why: `a pre-push hook groundwork did not write is there; add \`${PRE_PUSH_RUNS}\` to it` }];
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(path.join(PLUGIN, "templates/githooks/pre-push"), file);
  fs.chmodSync(file, 0o755);
  return [{ path: shown, did: "wrote" }];
}
