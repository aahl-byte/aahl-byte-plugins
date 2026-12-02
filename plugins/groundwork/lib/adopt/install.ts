// Scaffolds the parts a repo's config turns on; each step keeps what is already there, so a rerun changes nothing.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hooksDir } from "../checkout.ts";
import { PLUGIN } from "../rh.ts";
import { baselinesDir, rulesDir } from "../rules/registry.ts";
import { storePath } from "../store.ts";
import type { Config } from "../types.ts";
import { worktreesInSessions } from "../rules/guard.ts";
import { testRunners } from "./assess.ts";

/** The parts install can scaffold. */
export const INSTALL_PARTS = ["records", "timing", "hooks", "rules", "doors"] as const;

/** Where install puts the span helper and the runners' timeline reporters. */
export const TIMING_DIR = ".groundwork/timing";
/** The timing files a repo needs: the span helper, and the timeline reporter for each test runner it uses. */
export function timingFiles(repo: string): string[] {
  const { unit, e2e } = testRunners(repo);
  const reporters = [unit === "jest" || unit === "vitest" ? `${unit}.mjs` : null, e2e === "playwright" ? "playwright.mjs" : null];
  return ["span.mjs", "span.d.mts", ...reporters.filter((f): f is string => f !== null)];
}
export type InstallPart = (typeof INSTALL_PARTS)[number];

/** What one step did to one path; `skipped` says why nothing was written. */
export type Step = { path: string; did: "wrote" | "kept" | "appended" } | { path: string; did: "skipped"; why: string };

/** The folders of the project's store that groundwork writes records into. */
export const RECORD_FOLDERS = ["observations", "rounds", "timings", "cache"];

/** The line that marks a pre-push hook as groundwork's. */
export const PRE_PUSH_RUNS = "groundwork check --pre-push";
/** The line that marks a pre-commit hook as groundwork's. */
export const PRE_COMMIT_RUNS = "groundwork check --staged";

/** The line every hook groundwork writes carries, so a rerun may replace it. */
const WRITTEN_BY_GROUNDWORK = "# Installed by groundwork install";

/** The parts the config turns on, in install order. Records are on for every adopted repo. */
export function partsOn(cfg: Config): InstallPart[] {
  return INSTALL_PARTS.filter((part) => {
    if (part === "records") return true;
    if (part === "hooks") return (cfg.gate?.prePush ?? []).length > 0 || (cfg.gate?.preCommit ?? []).length > 0 || worktreeHooksOn(cfg);
    if (part === "timing") return cfg.tests !== undefined;
    return cfg[part] !== undefined;
  });
}

/** Makes the store's record folders. */
export function installRecords(repo: string): Step[] {
  return [...RECORD_FOLDERS.map((name) => makeFolder(storePath(repo, name))), ignoreInRepo(repo, IGNORED_IN_REPO)];
}

/** What groundwork keeps inside the repo's tree that git must ignore: the build cache. */
export const IGNORED_IN_REPO = ".groundwork/cache/";

/** Adds `entry` to the repo's .gitignore once. */
function ignoreInRepo(repo: string, entry: string): Step {
  const file = path.join(repo, ".gitignore");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (text.split("\n").includes(entry)) return { path: ".gitignore", did: "kept" };
  fs.writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${entry}\n`);
  return { path: ".gitignore", did: "appended" };
}

/** Makes the store's rules folder and baselines folder. */
export function installRules(repo: string): Step[] {
  return [makeFolder(rulesDir(repo)), makeFolder(baselinesDir(repo))];
}

function makeFolder(dir: string): Step {
  if (fs.existsSync(dir)) return { path: dir, did: "kept" };
  fs.mkdirSync(dir, { recursive: true });
  return { path: dir, did: "wrote" };
}

/**
 * Runs `groundwork doors install`, which keeps every door file that exists, adding the cleanup configs while cleanup
 * is on. Returns its exit code.
 */
export function installDoors(repo: string, cfg: Config): number {
  const script = path.resolve(import.meta.dirname, "..", "doors", "install.mjs");
  const helper = cfg.doors?.helper ? ["--helper", cfg.doors.helper] : [];
  const cleanup = cfg.cleanup ? ["--cleanup"] : [];
  return spawnSync(process.execPath, [script, "--repo", repo, ...helper, ...cleanup], { stdio: "inherit" }).status ?? 1;
}

/**
 * Writes groundwork's span helper and the timeline reporters for the runners the repo uses, replacing older copies so
 * every repo runs the current ones.
 */
export function installTiming(repo: string): Step[] {
  return timingFiles(repo).map((name) => {
    const rel = path.join(TIMING_DIR, name);
    const text = fs.readFileSync(path.join(PLUGIN, "templates/timing", name), "utf8");
    const abs = path.join(repo, rel);
    if (fs.existsSync(abs) && fs.readFileSync(abs, "utf8") === text) return { path: rel, did: "kept" };
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    return { path: rel, did: "wrote" };
  });
}

/** Writes the git hooks gate.prePush and gate.preCommit turn on, and the worktree hooks; keeps a hook groundwork did not write. */
export function installHooks(repo: string, cfg: Config): Step[] {
  return [
    ...((cfg.gate?.prePush ?? []).length ? [installGitHook(repo, "pre-push", PRE_PUSH_RUNS)] : []),
    ...((cfg.gate?.preCommit ?? []).length ? [installGitHook(repo, "pre-commit", PRE_COMMIT_RUNS)] : []),
    ...(worktreeHooksOn(cfg) ? [installWorktreeHooks(repo)] : []),
  ];
}

/** The Claude Code events that route through groundwork wt, and the hook each runs. */
export const WORKTREE_HOOKS: Record<string, string> = { WorktreeCreate: "groundwork hook worktree-create", WorktreeRemove: "groundwork hook worktree-remove" };

/**
 * Worktree hooks go in when groundwork wt makes the repo's worktrees, not the repo's own worktrees.run, and the
 * worktrees section reaches into sessions: worktrees.sessionHooks false keeps every Claude worktree as Claude makes it.
 */
export const worktreeHooksOn = (cfg: Config): boolean => worktreesInSessions(cfg) && !cfg.worktrees?.run?.new;

/** Adds the worktree hooks to the repo's .claude/settings.json, keeping every other setting and hook. */
export function installWorktreeHooks(repo: string): Step {
  const file = path.join(repo, ".claude/settings.json");
  const shown = path.relative(repo, file);
  type Group = { matcher?: string; hooks: { type: string; command: string }[] };
  const settings = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { hooks?: Record<string, Group[]> }) : {};
  settings.hooks ??= {};
  let added = false;
  for (const [event, command] of Object.entries(WORKTREE_HOOKS)) {
    const groups = (settings.hooks[event] ??= []);
    if (groups.some((g) => g.hooks.some((h) => h.command === command))) continue;
    groups.push({ hooks: [{ type: "command", command }] });
    added = true;
  }
  if (!added) return { path: shown, did: "kept" };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  return { path: shown, did: "wrote" };
}

/** Writes groundwork's git hook `name`, or keeps one groundwork wrote; a hook someone else wrote is left alone. */
function installGitHook(repo: string, name: "pre-push" | "pre-commit", runs: string): Step {
  const file = path.join(hooksDir(repo), name);
  const shown = path.relative(repo, file);
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, "utf8");
    if (text.includes(runs)) return { path: shown, did: "kept" };
    if (!text.includes(WRITTEN_BY_GROUNDWORK)) return { path: shown, did: "skipped", why: `a ${name} hook groundwork did not write is there; add \`${runs}\` to it` };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(path.join(PLUGIN, "templates/githooks", name), file);
  fs.chmodSync(file, 0o755);
  return { path: shown, did: "wrote" };
}
