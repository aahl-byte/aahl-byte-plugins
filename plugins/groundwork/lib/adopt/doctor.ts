// Reports each part of a repo's groundwork setup: on, off, or broken with the fix.
import fs from "node:fs";
import path from "node:path";
import { hooksDir } from "../checkout.ts";
import { parseJsonc } from "../config.ts";
import { configPath, projectDir, storePath } from "../store.ts";
import { defaultSteps } from "../gate/check.ts";
import { rulesDir } from "../rules/registry.ts";
import { DEFAULT_LOCKED } from "../sections/locked.ts";
import { TODO_MARK } from "./init.ts";
import { IGNORED_IN_REPO, RECORD_FOLDERS, PRE_COMMIT_RUNS, PRE_PUSH_RUNS, TIMING_DIR, timingFiles } from "./install.ts";
import { verifyLease } from "../tests/db.ts";
import { blocks, describe, latestRecords, suiteNames } from "../tests/suites.ts";
import type { Config } from "../types.ts";

export type PartState = "on" | "off" | "broken";

export interface PartReport {
  part: string;
  state: PartState;
  detail?: string;
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  parts: PartReport[];
}

const on = (part: string, detail?: string): PartReport => ({ part, state: "on", ...(detail ? { detail } : {}) });
const off = (part: string): PartReport => ({ part, state: "off", fix: `add a ${part} section to the project's config.jsonc to turn it on` });
const broken = (part: string, fix: string): PartReport => ({ part, state: "broken", fix });

/** A part whose engine is not built yet: off while its section is absent, broken while present. */
/** Checks every part against the repo's working tree. */
export function doctor(repo: string): DoctorReport {
  let file: string;
  try {
    file = configPath(repo);
  } catch (e) {
    return report([broken("config", (e as Error).message)]);
  }
  if (!fs.existsSync(file)) return report([broken("config", "run groundwork init, or /groundwork:adopt")]);
  const text = fs.readFileSync(file, "utf8");
  let cfg: Config;
  try {
    cfg = parseJsonc(text) as Config;
  } catch (e) {
    return report([broken("config", `${file} does not parse: ${(e as Error).message}`)]);
  }
  const scripts = packageScripts(repo);
  return report([
    configPart(text),
    commandsPart(cfg, scripts),
    worktreesPart(repo, cfg),
    gatePart(repo, cfg),
    ...(cfg.gate?.prePush?.length ? [prePushPart(repo, cfg)] : []),
    ...(cfg.gate?.preCommit?.length ? [preCommitPart(repo, cfg)] : []),
    ...(cfg.tests ? [timingPart(repo)] : []),
    testsPart(repo, cfg),
    ...(cfg.tests?.db ? [testDbPart(repo, cfg.tests.db)] : []),
    rulesPart(repo, cfg),
    cfg.guard ? on("guard", `the store and ${(cfg.guard.protect ?? []).length} protected path(s)`) : off("guard"),
    ...(cfg.sections ? [on("sections", `locked: ${(cfg.sections.locked ?? DEFAULT_LOCKED).join(", ")}`)] : []),
    doorsPart(repo, cfg),
    cleanupPart(repo, cfg),
    cfg.observe ? on("observe", `sources: ${(cfg.observe.sources ?? ["all"]).join(", ")}`) : off("observe"),
    recordsPart(repo),
  ]);
}

function report(parts: PartReport[]): DoctorReport {
  return { ok: parts.every((p) => p.state !== "broken"), parts };
}

/** Broken while a TODO from init is left unsettled. */
function configPart(text: string): PartReport {
  const todos = text.split("\n").filter((l) => l.trim().startsWith(TODO_MARK));
  if (todos.length) return broken("config", `settle the ${todos.length} TODO${todos.length > 1 ? "s" : ""} in the project's config.jsonc, then delete each TODO line`);
  return on("config");
}

/** Broken when a command is empty or names a package script the repo lacks. */
function commandsPart(cfg: Config, scripts: Record<string, string>): PartReport {
  const entries = Object.entries(cfg.commands ?? {});
  for (const [name, argv] of entries) {
    if (!argv.length) return broken("commands", `commands.${name} is empty; name the command or remove it`);
    const script = packageScript(argv);
    if (script && !scripts[script]) return broken("commands", `commands.${name} runs the package script "${script}", which package.json lacks`);
  }
  return on("commands", entries.map(([name]) => name).join(", "));
}

function worktreesPart(repo: string, cfg: Config): PartReport {
  const wt = cfg.worktrees;
  if (!wt) return off("worktrees");
  const missingCopy = (wt.copy ?? []).filter((f) => !fs.existsSync(path.join(repo, f)));
  if (missingCopy.length) return broken("worktrees", `worktrees.copy names ${missingCopy.join(", ")}, which the checkout lacks; create it or drop it`);
  if (wt.sharedDeps && !cfg.commands?.install) return broken("worktrees", "worktrees.sharedDeps needs commands.install to build the deps cache; set it, or turn sharedDeps off");
  if (!wt.run) return on("worktrees", `groundwork wt, from ${wt.base ?? cfg.gate?.base ?? "origin's default branch"}`);
  const missing = Object.values(wt.run).flatMap((argv) => missingFiles(repo, argv));
  if (missing.length) return broken("worktrees", `worktrees.run names ${missing[0]}, which does not exist`);
  return on("worktrees", `the repo's own ${scriptOf(wt.run.new ?? wt.run.rm ?? [])}, from ${wt.base ?? "origin/main"}`);
}

function gatePart(repo: string, cfg: Config): PartReport {
  const gate = cfg.gate;
  if (!gate) return off("gate");
  if (!gate.run) return on("gate", `groundwork check: ${defaultSteps(cfg).join(", ")}, against ${gate.base ?? "origin's default branch"}`);
  const missing = missingFiles(repo, gate.run);
  if (missing.length) return broken("gate", `gate.run names ${missing[0]}, which does not exist`);
  return on("gate", `the repo's own ${scriptOf(gate.run)}, against ${gate.base ?? "origin/main"}`);
}

/** On once the installed hook runs groundwork check --staged. */
function preCommitPart(repo: string, cfg: Config): PartReport {
  const file = path.join(hooksDir(repo), "pre-commit");
  if (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(PRE_COMMIT_RUNS)) return broken("pre-commit hook", "run groundwork install --part hooks");
  return on("pre-commit hook", `runs ${(cfg.gate?.preCommit ?? []).join(", ")} on what is staged`);
}

/** On once the installed hook runs groundwork check --pre-push. */
function prePushPart(repo: string, cfg: Config): PartReport {
  const file = path.join(hooksDir(repo), "pre-push");
  if (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(PRE_PUSH_RUNS)) return broken("pre-push hook", "run groundwork install --part hooks");
  return on("pre-push hook", `runs ${(cfg.gate?.prePush ?? []).join(", ")}`);
}

/** On while the span helper and timeline reporters are installed; a run's own timeline is checked under tests. */
function timingPart(repo: string): PartReport {
  const missing = timingFiles(repo).filter((f) => !fs.existsSync(path.join(repo, TIMING_DIR, f)));
  if (missing.length) return broken("timing", `${TIMING_DIR}/ lacks ${missing.join(", ")}; run groundwork install --part timing`);
  return on("timing", `reporters and span helper in ${TIMING_DIR}/`);
}

/** On while every suite's latest run passed inside its budget; broken naming the suite and its fix otherwise. */
function testsPart(repo: string, cfg: Config): PartReport {
  if (!cfg.tests) return off("tests");
  const suites = suiteNames(cfg);
  if (!suites.length) return broken("tests", "name each suite's JUnit report under tests.suites");
  const latest = latestRecords(repo, cfg);
  const missing = suites.filter((s) => !latest[s]);
  if (missing.length) return broken("tests", `no run recorded for ${missing.join(", ")}; run groundwork tests run ${missing.join(" ")}`);
  const bad = suites.map((s) => latest[s]!).find(blocks);
  if (bad) return broken("tests", describe(bad).replace(/\n\s*/g, "; "));
  return on("tests", suites.map((s) => `${s} ${Math.round(latest[s]!.wallMs / 1000)}s of ${Math.round(latest[s]!.budgetMs / 1000)}s`).join(", "));
}

/** Leases one clone and checks it holds what the code reads, so a stale image is named before tests fail on it. */
function testDbPart(repo: string, db: NonNullable<NonNullable<Config["tests"]>["db"]>): PartReport {
  const r = verifyLease(repo, db);
  if (!r.ok) return broken("test db", `${r.why}; refresh the clone image or the prepare step`);
  return on("test db", db.verify ? "a fresh clone passes tests.db.verify" : "a clone leases and releases; add tests.db.verify to check its schema");
}

function doorsPart(repo: string, cfg: Config): PartReport {
  if (!cfg.doors) return off("doors");
  const missing = ["doors/config.json", "doors/flags.json"].filter((f) => !fs.existsSync(path.join(repo, f)));
  if (missing.length) return broken("doors", `${missing.join(" and ")} missing; run groundwork install --part doors`);
  const flags = (parseJsonc(fs.readFileSync(path.join(repo, "doors/flags.json"), "utf8")) as { flags?: unknown[] }).flags ?? [];
  return on("doors", `${flags.length} flag${flags.length === 1 ? "" : "s"}`);
}

function cleanupPart(repo: string, cfg: Config): PartReport {
  if (!cfg.cleanup) return off("cleanup");
  if (!fs.existsSync(path.join(repo, "cleanup/config.json"))) return broken("cleanup", "cleanup/config.json is missing; run groundwork install --part doors");
  return on("cleanup");
}

/** Broken until the store has every record folder. */
function recordsPart(repo: string): PartReport {
  const missing = RECORD_FOLDERS.filter((name) => !fs.existsSync(storePath(repo, name)));
  if (missing.length) return broken("records", `${projectDir(repo)} lacks ${missing.join(", ")}; run groundwork install`);
  const ignore = path.join(repo, ".gitignore");
  if (!fs.existsSync(ignore) || !fs.readFileSync(ignore, "utf8").split("\n").includes(IGNORED_IN_REPO)) {
    return broken("records", `.gitignore lacks ${IGNORED_IN_REPO}, where builds are cached; run groundwork install`);
  }
  return on("records", `observations, rounds and timings in ${projectDir(repo)}; builds in ${IGNORED_IN_REPO}`);
}

/** On with its category files; broken until the store has the rules folder. */
function rulesPart(repo: string, cfg: Config): PartReport {
  if (!cfg.rules) return off("rules");
  const dir = rulesDir(repo);
  if (!fs.existsSync(dir)) return broken("rules", `${dir} is missing; run groundwork install --part rules`);
  const files = fs.readdirSync(dir).filter((f) => /\.m?js$/.test(f));
  return on("rules", `${files.length} category file(s) in ${dir}; groundwork rules list names any problem`);
}

/** The package script an argv runs, such as "lint" for npm run lint or "test" for npm test. */
function packageScript(argv: string[]): string | null {
  const [program, first, second] = argv;
  if (!["npm", "pnpm", "yarn", "bun"].includes(program)) return null;
  if (first === "run" || first === "run-script") return second ?? null;
  if (first === "test" || first === "t") return "test";
  if (program === "npm" || first === undefined || first.startsWith("-")) return null;
  return ["install", "ci", "exec", "x", "dlx"].includes(first) ? null : first;
}

/** The repo files an argv names, by extension, that are absent. */
function missingFiles(repo: string, argv: string[]): string[] {
  return argv.filter((a) => /\.(mjs|cjs|js|ts|sh|py)$/.test(a) && !fs.existsSync(path.join(repo, a)));
}

const scriptOf = (argv: string[]): string => argv.find((a) => /\.(mjs|cjs|js|ts|sh|py)$/.test(a)) ?? argv.join(" ");

function packageScripts(repo: string): Record<string, string> {
  const file = path.join(repo, "package.json");
  return fs.existsSync(file) ? ((JSON.parse(fs.readFileSync(file, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {}) : {};
}
