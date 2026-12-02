// The adopt commands' command lines: assess, init, install and doctor.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkoutRoot } from "../checkout.ts";
import { parseJsonc, readConfig } from "../config.ts";
import { configPath } from "../store.ts";
import type { Config } from "../types.ts";
import { assess, type Assessment } from "./assess.ts";
import { doctor } from "./doctor.ts";
import { TODO_MARK, configText } from "./init.ts";
import { INSTALL_PARTS, type InstallPart, type Step, installDoors, installHooks, installRecords, installRules, installTiming, partsOn } from "./install.ts";

const HELP = {
  assess: `groundwork assess: the repo's stack, commands, runners, hooks and existing scripts; changes nothing

  groundwork assess [--repo <dir>] [--json]`,
  init: `groundwork init: write the project's config.jsonc in ~/.groundwork/<project>/ from the assessment, each gap marked TODO

  groundwork init [--repo <dir>] [--redetect]

Refuses when the config exists, unless --redetect: then it writes the config afresh from a new assessment,
carrying over only the consumers section, the part other tools keep there.`,
  install: `groundwork install: scaffold the parts the config turns on; safe to rerun

  groundwork install [--repo <dir>] [--part <${INSTALL_PARTS.join("|")}>]`,
  doctor: `groundwork doctor: each part on, off, or broken with the fix

  groundwork doctor [--repo <dir>] [--json]

Exit 1 when any part is broken.`,
};

type Flags = { repo?: string; json?: boolean; part?: string; help?: boolean; redetect?: boolean };

/** Parses the shared flags, or returns the exit code after printing the help or a bad-argument message. */
function flags(name: keyof typeof HELP, argv: string[]): { opts: Flags; repo: string } | { exit: number } {
  try {
    const { values } = parseArgs({
      args: argv,
      strict: true,
      options: { repo: { type: "string" }, json: { type: "boolean" }, part: { type: "string" }, help: { type: "boolean", short: "h" }, redetect: { type: "boolean" } },
    });
    if (values.help) {
      console.log(HELP[name]);
      return { exit: 0 };
    }
    return { opts: values, repo: checkoutRoot(values.repo ?? process.cwd()) };
  } catch (e) {
    console.error(`groundwork ${name}: ${(e as Error).message}\n\n${HELP[name]}`);
    return { exit: 2 };
  }
}

export async function assessCommand(argv: string[]): Promise<number> {
  const parsed = flags("assess", argv);
  if ("exit" in parsed) return parsed.exit;
  const a = assess(parsed.repo);
  console.log(parsed.opts.json ? JSON.stringify(a, null, 2) : describe(a));
  return 0;
}

export async function initCommand(argv: string[]): Promise<number> {
  const parsed = flags("init", argv);
  if ("exit" in parsed) return parsed.exit;
  let file: string;
  try {
    file = configPath(parsed.repo);
  } catch (e) {
    console.error(`groundwork init: ${(e as Error).message}`);
    return 1;
  }
  if (fs.existsSync(file) && !parsed.opts.redetect) {
    console.error(`groundwork init: ${file} exists; edit it, or rerun with --redetect to write it afresh, keeping its consumers section`);
    return 1;
  }
  // Other tools' sections outlive a re-detection; everything groundwork owns is written afresh.
  const consumers = fs.existsSync(file) ? (parseJsonc(fs.readFileSync(file, "utf8")) as Config).consumers : undefined;
  const text = configText(assess(parsed.repo), { consumers });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const todos = text.split("\n").filter((l) => l.trim().startsWith(TODO_MARK));
  console.log(`wrote ${file}${todos.length ? `; settle each TODO, then delete its line:` : ""}`);
  for (const t of todos) console.log(`  - ${t.trim().slice(TODO_MARK.length).trim()}`);
  console.log("next: groundwork install, then groundwork doctor");
  return 0;
}

export async function installCommand(argv: string[]): Promise<number> {
  const parsed = flags("install", argv);
  if ("exit" in parsed) return parsed.exit;
  const { repo, opts } = parsed;
  if (opts.part && !(INSTALL_PARTS as readonly string[]).includes(opts.part)) {
    console.error(`groundwork install: --part takes one of ${INSTALL_PARTS.join(", ")}`);
    return 2;
  }
  let cfg;
  try {
    cfg = readConfig(repo);
  } catch (e) {
    console.error(`groundwork install: ${(e as Error).message}`);
    return 1;
  }
  const parts = opts.part ? [opts.part as InstallPart] : partsOn(cfg);
  let exit = 0;
  for (const part of parts) {
    if (part === "records") printSteps(installRecords(repo));
    if (part === "timing") printSteps(installTiming(repo));
    if (part === "hooks") printSteps(installHooks(repo, cfg));
    if (part === "rules") printSteps(installRules(repo));
    if (part === "doors") exit = Math.max(exit, installDoors(repo, cfg));
  }
  console.log("next: groundwork doctor");
  return exit;
}

export async function doctorCommand(argv: string[]): Promise<number> {
  const parsed = flags("doctor", argv);
  if ("exit" in parsed) return parsed.exit;
  const r = doctor(parsed.repo);
  if (parsed.opts.json) console.log(JSON.stringify(r, null, 2));
  else {
    const width = Math.max(...r.parts.map((p) => p.part.length));
    for (const p of r.parts) console.log(`${p.part.padEnd(width)}  ${p.state.padEnd(6)}  ${p.state === "broken" ? p.fix : (p.detail ?? "")}`.trimEnd());
  }
  return r.ok ? 0 : 1;
}

function printSteps(steps: Step[]): void {
  for (const s of steps) console.log(s.did === "skipped" ? `skipped ${s.path}: ${s.why}` : `${s.did} ${s.path}`);
}

/** The assessment as a person reads it. */
function describe(a: Assessment): string {
  const argv = (v: string[] | null) => (v ? v.join(" ") : "-");
  const lines = [
    `${a.repo}: ${[a.stack.language, a.stack.framework, a.stack.packageManager].filter(Boolean).join(", ") || "stack unknown"}`,
    `base: ${a.git.defaultBase ?? "-"}`,
    "",
    "commands",
    ...Object.entries(a.commands).map(([k, v]) => `  ${k.padEnd(12)}${argv(v)}`),
    "",
    `tests: unit ${a.tests.unit ?? "-"}${a.tests.unitConfig ? ` (${a.tests.unitConfig})` : ""} in ${a.testCosts.unitFiles} files, e2e ${a.tests.e2e ?? "-"}${a.tests.e2eConfig ? ` (${a.tests.e2eConfig})` : ""} with ${a.testCosts.e2eTests} tests in ${a.testCosts.e2eFiles} files`,
    `git hooks in ${a.hooks.git.hooksPath}: ${a.hooks.git.hooks.join(", ") || "none"}`,
    "claude hooks",
    ...(a.hooks.claude.length ? a.hooks.claude.map((h) => `  ${h.event}${h.matcher ? ` (${h.matcher})` : ""}: ${h.runs}`) : ["  none"]),
    "existing",
    ...Object.entries(a.existing).filter(([, v]) => v).map(([k, v]) => `  ${k.padEnd(12)}${v}`),
    `env files copied into worktrees: ${a.envFiles.join(", ") || "none"}`,
  ];
  if (a.todo.length) lines.push("", "todo", ...a.todo.map((t) => `  - ${t}`));
  return lines.join("\n");
}
