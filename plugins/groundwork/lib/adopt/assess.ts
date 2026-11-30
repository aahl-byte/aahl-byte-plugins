// Reads a repo and reports its stack, package manager, commands, test and e2e runners, existing hooks and scripts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CONFIG_FILE } from "../config.ts";
import type { CommandName } from "../types.ts";

export const COMMAND_NAMES: CommandName[] = ["install", "build", "typecheck", "lint", "test", "testRelated", "e2e"];

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun" | "uv" | "poetry";

export interface ClaudeHook {
  event: string;
  matcher?: string;
  runs: string;
}

/** What a repo already has, as `groundwork assess` reports it; init builds the config from it. */
export interface Assessment {
  repo: string;
  stack: {
    language: "typescript" | "javascript" | "python" | null;
    framework: "next" | "vite" | "express" | null;
    packageManager: PackageManager | null;
  };
  commands: Record<CommandName, string[] | null>;
  tests: {
    unit: "vitest" | "jest" | "pytest" | null;
    e2e: "playwright" | null;
    e2eConfig: string | null;
    e2eSpecDir: string | null;
  };
  git: {
    /** origin's default branch, as a ref such as origin/main */
    defaultBase: string | null;
    /** long-lived branches on origin besides the default, which work may branch from instead */
    otherBases: string[];
  };
  hooks: {
    claude: ClaudeHook[];
    git: { hooksPath: string; hooks: string[] };
  };
  existing: {
    config: string | null;
    worktrees: string | null;
    gate: string | null;
    guard: string | null;
    doors: string | null;
    cleanup: string | null;
    todo: string | null;
  };
  /** untracked env files a new worktree needs copied in */
  envFiles: string[];
  todo: string[];
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const LOCKFILES: [file: string, pm: PackageManager][] = [
  ["package-lock.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
];

const INSTALL: Record<PackageManager, string[]> = {
  npm: ["npm", "ci"],
  pnpm: ["pnpm", "install", "--frozen-lockfile"],
  yarn: ["yarn", "install", "--frozen-lockfile"],
  bun: ["bun", "install", "--frozen-lockfile"],
  uv: ["uv", "sync"],
  poetry: ["poetry", "install"],
};

const LONG_LIVED = ["origin/main", "origin/master", "origin/staging", "origin/develop"];

const TYPECHECK_SCRIPTS = ["typecheck", "type-check", "tsc"];

/** Assesses the repo at `repo` without changing it. */
export function assess(repo: string): Assessment {
  const pkg = readPackageJson(repo);
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const packageManager = LOCKFILES.find(([file]) => exists(repo, file))?.[1] ?? (pkg ? "npm" : null);
  const language = exists(repo, "tsconfig.json") ? "typescript" : pkg ? "javascript" : exists(repo, "pyproject.toml") ? "python" : null;
  const framework = deps.next ? "next" : deps.vite ? "vite" : deps.express ? "express" : null;
  const unit = deps.vitest ? "vitest" : deps.jest ? "jest" : pyprojectMentions(repo, "pytest") ? "pytest" : null;
  const e2e = deps["@playwright/test"] ? "playwright" : null;
  const scripts = pkg?.scripts ?? {};
  const e2eScript = Object.keys(scripts).find((s) => s === "e2e" || s === "test:e2e") ?? null;
  const e2eConfig = e2e ? findE2eConfig(repo, e2eScript ? scripts[e2eScript] : "") : null;

  const defaultBase = git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const otherBases = LONG_LIVED.filter((b) => b !== defaultBase && git(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/${b}`]));

  const commands = packageManager === "uv" || packageManager === "poetry"
    ? pythonCommands(packageManager, unit)
    : nodeCommands(packageManager, scripts, unit, e2eScript);

  const assessment: Assessment = {
    repo: repoName(repo),
    stack: { language, framework, packageManager },
    commands,
    tests: { unit, e2e, e2eConfig, e2eSpecDir: e2e ? findE2eSpecDir(repo, e2eConfig) : null },
    git: { defaultBase, otherBases },
    hooks: { claude: claudeHooks(repo), git: gitHooks(repo) },
    existing: {
      config: existingFile(repo, [CONFIG_FILE]),
      worktrees: existingFile(repo, scriptFiles("wt")),
      gate: existingFile(repo, scriptFiles("check")),
      guard: existingFile(repo, scriptFiles("guard")),
      doors: existingFile(repo, ["doors/config.json"]),
      cleanup: existingFile(repo, ["cleanup/config.json"]),
      todo: existingFile(repo, [".TODO"]),
    },
    envFiles: untrackedEnvFiles(repo),
    todo: [],
  };
  assessment.todo = todos(assessment);
  return assessment;
}

/** The gaps a person settles: each is a line of what is missing and what init does about it. */
function todos(a: Assessment): string[] {
  const out: string[] = [];
  if (a.existing.config) out.push(`${a.existing.config} exists; init leaves it alone`);
  if (!a.commands.test) out.push("no test command; the gate has nothing to prove changes with");
  if (a.stack.language === "typescript" && !a.commands.typecheck) out.push("no typecheck script; init proposes npx tsc --noEmit");
  if (!a.git.defaultBase) out.push("origin has no default branch; init leaves the base to settle");
  for (const other of a.git.otherBases) out.push(`${other} exists beside ${a.git.defaultBase ?? "no default"}; confirm which one work branches from`);
  if (a.existing.worktrees) out.push(`${a.existing.worktrees} is the repo's own worktree script; init points worktrees.run at it`);
  if (a.existing.gate) out.push(`${a.existing.gate} is the repo's own gate; init points gate.run at it`);
  if (a.existing.guard) out.push(`${a.existing.guard} is the repo's own guard; it stays in the repo's hooks`);
  if (!a.hooks.git.hooks.includes("pre-push")) out.push("no pre-push hook");
  return out;
}

function nodeCommands(pm: PackageManager | null, scripts: Record<string, string>, unit: Assessment["tests"]["unit"], e2eScript: string | null): Record<CommandName, string[] | null> {
  const runner = pm ?? "npm";
  const run = (script: string) => (runner === "npm" || runner === "bun" ? [runner, "run", script] : [runner, script]);
  const script = (name: string | null | undefined) => (name && scripts[name] ? run(name) : null);
  return {
    install: pm ? INSTALL[pm] : null,
    build: script("build"),
    typecheck: script(TYPECHECK_SCRIPTS.find((s) => scripts[s])),
    lint: script("lint"),
    test: scripts.test ? (runner === "npm" ? ["npm", "test"] : run("test")) : null,
    testRelated: unit === "vitest" ? ["npx", "vitest", "related", "--run"] : unit === "jest" ? ["npx", "jest", "--ci", "--findRelatedTests"] : null,
    e2e: script(e2eScript),
  };
}

function pythonCommands(pm: "uv" | "poetry", unit: Assessment["tests"]["unit"]): Record<CommandName, string[] | null> {
  return {
    install: INSTALL[pm],
    build: null,
    typecheck: null,
    lint: null,
    test: unit === "pytest" ? [pm, "run", "pytest", "-q"] : null,
    testRelated: null,
    e2e: null,
  };
}

/** The config named by the e2e script's -c or --config, else a playwright.config at the root. */
function findE2eConfig(repo: string, e2eScript: string): string | null {
  const named = e2eScript.match(/(?:-c|--config)[ =](\S+)/)?.[1];
  if (named) return named;
  return existingFile(repo, ["playwright.config.ts", "playwright.config.js", "playwright.config.mjs"]);
}

/** The folder holding the e2e config when it is not the root, else the first conventional e2e folder. */
function findE2eSpecDir(repo: string, config: string | null): string | null {
  const configDir = config ? path.dirname(config) : ".";
  if (configDir !== ".") return configDir;
  return existingFile(repo, ["e2e", "tests/e2e", "tests"]);
}

/** Each committed Claude Code hook, with the repo script it runs when it runs one. */
function claudeHooks(repo: string): ClaudeHook[] {
  const file = path.join(repo, ".claude/settings.json");
  if (!fs.existsSync(file)) return [];
  type Settings = { hooks?: Record<string, { matcher?: string; hooks?: { command?: string }[] }[]> };
  const settings = JSON.parse(fs.readFileSync(file, "utf8")) as Settings;
  return Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
    groups.flatMap((g) =>
      (g.hooks ?? []).map((h) => ({
        event,
        ...(g.matcher ? { matcher: g.matcher } : {}),
        runs: h.command?.match(/\$\{?CLAUDE_PROJECT_DIR\}?\/([^"'\s;]+)/)?.[1] ?? h.command ?? "",
      })),
    ),
  );
}

function gitHooks(repo: string): Assessment["hooks"]["git"] {
  const hooksPath = git(repo, ["config", "core.hooksPath"]) ?? ".git/hooks";
  const dir = path.join(repo, hooksPath);
  const hooks = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.endsWith(".sample")).sort() : [];
  return { hooksPath, hooks };
}

/** Env files git ignores at the root, which a fresh worktree would otherwise lack. */
function untrackedEnvFiles(repo: string): string[] {
  const out = git(repo, ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ".env*"]);
  return out ? out.split("\n").filter((f) => !f.includes("/")).sort() : [];
}

/** The main checkout's folder name, so a worktree reports the repo it belongs to. */
function repoName(repo: string): string {
  const common = git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return path.basename(common ? path.dirname(common) : repo);
}

const scriptFiles = (name: string) => ["mjs", "js", "ts"].map((ext) => `scripts/${name}.${ext}`);

function existingFile(repo: string, candidates: string[]): string | null {
  return candidates.find((f) => exists(repo, f)) ?? null;
}

const exists = (repo: string, rel: string) => fs.existsSync(path.join(repo, rel));

function readPackageJson(repo: string): PackageJson | null {
  const file = path.join(repo, "package.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as PackageJson) : null;
}

function pyprojectMentions(repo: string, word: string): boolean {
  const file = path.join(repo, "pyproject.toml");
  return fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(word);
}

/** git's trimmed output, or null when the command fails or prints nothing. */
function git(repo: string, args: string[]): string | null {
  try {
    const out = execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || null;
  } catch {
    return null;
  }
}
