// Reads a repo and reports its stack, package manager, commands, test and e2e runners, existing hooks and scripts.
import fs from "node:fs";
import path from "node:path";
import { git } from "../checkout.ts";
import { CONFIG_FILE } from "../config.ts";
import { type GuardFailure, type GuardId, checkGuards } from "../tests/guards.ts";
import type { CommandName } from "../types.ts";

export const COMMAND_NAMES: CommandName[] = ["install", "build", "typecheck", "lint", "test", "testRelated", "e2e"];

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun" | "uv" | "poetry";

/** A suite's shape: how many tests sit at each kind of file, and the standing settings that slow it. */
export interface TestCosts {
  unitFiles: number;
  e2eFiles: number;
  e2eTests: number;
  /** the runner configs that already name a JUnit reporter */
  junit: { unit: boolean; e2e: boolean };
  /** whether the e2e config sets its own test timeout rather than the runner's default */
  timeouts: { e2e: boolean };
  /** the runner configs that already load groundwork's timeline reporter */
  timeline: { unit: boolean; e2e: boolean };
  /** settings and calls in the repo's tests that a guard would refuse if added today, by guard */
  standing: Partial<Record<Exclude<GuardId, "browser-test">, { count: number; first: string[] }>>;
}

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
  /** what the suites hold and what makes them costly, before anything runs */
  testCosts: TestCosts;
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
  /** what the repo's own scripts declare, which beats a guess from git */
  hints: {
    /** the long-lived base the repo's worktree and gate scripts name most */
    base: string | null;
    /** the env var the dev server and e2e read for their port */
    portEnv: string | null;
    /** the env var the repo's own gate reads its base from */
    gateBaseEnv: string | null;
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

  const e2eSpecDir = e2e ? findE2eSpecDir(repo, e2eConfig) : null;

  const commands = packageManager === "uv" || packageManager === "poetry"
    ? pythonCommands(packageManager, unit)
    : nodeCommands(packageManager, scripts, unit, e2eScript);

  const assessment: Assessment = {
    repo: repoName(repo),
    stack: { language, framework, packageManager },
    commands,
    tests: { unit, e2e, e2eConfig, e2eSpecDir },
    testCosts: testCosts(repo, e2eSpecDir, e2eConfig),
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
    hints: { base: null, portEnv: null, gateBaseEnv: null },
    envFiles: untrackedEnvFiles(repo),
    todo: [],
  };
  assessment.hints = hints(repo, assessment);
  assessment.todo = todos(assessment);
  return assessment;
}

/** Reads the repo's own worktree, gate and e2e code for the base and env names they use. */
function hints(repo: string, a: Assessment): Assessment["hints"] {
  const read = (f: string | null) => (f && exists(repo, f) ? fs.readFileSync(path.join(repo, f), "utf8") : "");
  const scripts = read(a.existing.worktrees) + read(a.existing.gate);
  const e2eCode = a.tests.e2eSpecDir
    ? (git(repo, ["ls-files", "--", a.tests.e2eSpecDir]) ?? "").split("\n").filter((f) => /\.[cm]?[jt]sx?$/.test(f)).map(read).join("\n")
    : "";
  const bases = [a.git.defaultBase, ...a.git.otherBases].filter((b): b is string => !!b);
  return {
    base: mostNamed(scripts, bases.map((b) => new RegExp(`["'\`]${b.replace("/", "\\/")}["'\`]`, "g")), bases),
    portEnv: mostCaptured(scripts + e2eCode, /\b([A-Z][A-Z0-9]*_PORT|PORT)\b/g),
    gateBaseEnv: mostCaptured(read(a.existing.gate), /process\.env\.(\w*BASE\w*)/g),
  };
}

/** The candidate whose pattern matches `text` most often, or null when none does. */
function mostNamed(text: string, patterns: RegExp[], names: string[]): string | null {
  const counts = patterns.map((p) => (text.match(p) ?? []).length);
  const best = Math.max(0, ...counts);
  return best ? names[counts.indexOf(best)] : null;
}

/** The capture that `re` finds most often in `text`. */
function mostCaptured(text: string, re: RegExp): string | null {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(re)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
}

/** The gaps a person settles: each is a line of what is missing and what init does about it. */
function todos(a: Assessment): string[] {
  const out: string[] = [];
  if (a.existing.config) out.push(`${a.existing.config} exists; init leaves it alone`);
  if (!a.commands.test) out.push("no test command; the gate has nothing to prove changes with");
  if (a.stack.language === "typescript" && !a.commands.typecheck) out.push("no typecheck script; init proposes npx tsc --noEmit");
  if (!a.git.defaultBase) out.push("origin has no default branch; init leaves the base to settle");
  if (a.hints.base) out.push(`the repo's own scripts branch from ${a.hints.base}; init uses it`);
  else for (const other of a.git.otherBases) out.push(`${other} exists beside ${a.git.defaultBase ?? "no default"}; confirm which one work branches from`);
  if (a.existing.worktrees) out.push(`${a.existing.worktrees} is the repo's own worktree script; init points worktrees.run at it`);
  if (a.existing.gate) out.push(`${a.existing.gate} is the repo's own gate; init points gate.run at it`);
  if (a.existing.guard) out.push(`${a.existing.guard} is the repo's own guard; it stays in the repo's hooks`);
  if (!a.hooks.git.hooks.includes("pre-push")) out.push("no pre-push hook; install writes one that runs the suites inside their budgets");
  if (a.tests.unit && !(a.testCosts.junit.unit && a.testCosts.timeline.unit))
    out.push(`the ${a.tests.unit} config lacks a JUnit or groundwork timeline reporter; add both so every run records and profiles its times`);
  if (a.tests.e2e && !(a.testCosts.junit.e2e && a.testCosts.timeline.e2e))
    out.push(`${a.tests.e2eConfig ?? "the e2e config"} lacks a JUnit or groundwork timeline reporter; add both so every run records and profiles its times`);
  for (const [guard, s] of Object.entries(a.testCosts.standing)) out.push(`${s.count} standing ${guard} cost${s.count > 1 ? "s" : ""} in the tests, e.g. ${s.first[0]}`);
  if (a.tests.e2e === "playwright" && !a.testCosts.timeouts.e2e)
    out.push(`${a.tests.e2eConfig ?? "the playwright config"} keeps Playwright's 30 s test and 5 s expect timeouts; set timeout, expect.timeout and actionTimeout near what tests cost, so a broken test fails in about a second`);
  if (a.testCosts.e2eTests) out.push(`${a.testCosts.e2eTests} e2e tests in ${a.testCosts.e2eFiles} files; check each needs a browser`);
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

const UNIT_CONFIGS = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs", "jest.config.ts", "jest.config.js", "jest.config.mjs"];
const TEST_FILES = ["*.test.*", "*.spec.*", "test_*.py", "*_test.py", "*_test.go"].flatMap((g) => [g, `**/${g}`]);

/** Counts the tests and finds the costs already standing in them, by running the guards over every line. */
function testCosts(repo: string, e2eSpecDir: string | null, e2eConfig: string | null): TestCosts {
  const listed = git(repo, ["ls-files", "--", ...TEST_FILES]) ?? "";
  const testFiles = listed.split("\n").filter(Boolean);
  const inE2e = (f: string) => !!e2eSpecDir && f.startsWith(`${e2eSpecDir}/`);
  const e2eFiles = testFiles.filter(inE2e);
  const unitConfig = existingFile(repo, UNIT_CONFIGS);
  const configs = [unitConfig, e2eConfig].filter((f): f is string => !!f && exists(repo, f));
  const read = (f: string) => fs.readFileSync(path.join(repo, f), "utf8");

  const everyLine = [...testFiles, ...configs].flatMap((file) => read(file).split("\n").map((text, i) => ({ file, line: i + 1, text })));
  const found = checkGuards(repo, { e2e: e2eSpecDir ? { specDir: e2eSpecDir } : undefined }, everyLine).filter(
    (f): f is GuardFailure & { guard: Exclude<GuardId, "browser-test"> } => f.guard !== "browser-test",
  );
  const standing: TestCosts["standing"] = {};
  for (const f of found) {
    const s = (standing[f.guard] ??= { count: 0, first: [] });
    s.count++;
    if (s.first.length < 3) s.first.push(`${f.file}:${f.line} ${f.text}`);
  }
  return {
    unitFiles: testFiles.length - e2eFiles.length,
    e2eFiles: e2eFiles.length,
    e2eTests: e2eFiles.reduce((n, f) => n + read(f).split("\n").filter((l) => /^\s*(test|it)(\.(only|fixme|fail|slow))?\s*\(/.test(l)).length, 0),
    junit: { unit: !!unitConfig && /junit/i.test(read(unitConfig)), e2e: !!e2eConfig && exists(repo, e2eConfig) && /junit/i.test(read(e2eConfig)) },
    timeouts: { e2e: !!e2eConfig && exists(repo, e2eConfig) && /^\s*timeout\s*:/m.test(read(e2eConfig)) },
    timeline: {
      unit: !!unitConfig && read(unitConfig).includes(".groundwork/timing/"),
      e2e: !!e2eConfig && exists(repo, e2eConfig) && read(e2eConfig).includes(".groundwork/timing/"),
    },
    standing,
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
