// Writes .groundwork/config.jsonc from an assessment: each section explained in place, each gap marked TODO.
import { COMMAND_NAMES, type Assessment } from "./assess.ts";

export const TODO_MARK = "// TODO:";

/** One key in the config; a todo is written above it as a TODO comment for a person to settle. */
interface Field {
  key: string;
  value: unknown;
  todo?: string;
}

/** One top-level section: what it turns on, then its fields. */
interface Section {
  key: string;
  about: string[];
  fields: Field[];
  /** set for a section init writes commented out: the TODO telling a person how to turn it on */
  optIn?: string;
}

const LINE_WIDTH = 100;

/**
 * The config text for the assessed repo. Parts with no section are off; the header names them. Opt-in
 * sections come first, commented out, so uncommenting one leaves the JSON valid.
 */
export function configText(a: Assessment, { consumers }: { consumers?: Record<string, unknown> } = {}): string {
  const sections = [commandsSection(a), e2eSection(a), testsSection(a), worktreesSection(a), gateSection(a), questionsSection(a), consumersSection(consumers)].filter(
    (s): s is Section => s !== null,
  );
  const optIns = sections.filter((s) => s.optIn);
  const live = sections.filter((s) => !s.optIn);
  const on = new Set(live.map((s) => s.key));
  const off = ["worktrees", "rules", "guard", "observe", "doors", "cleanup", "questions"].filter((k) => !on.has(k));
  const header = [
    `// groundwork config for ${a.repo}, written by groundwork init from the assessment.`,
    "// Settle each TODO, then run groundwork install and groundwork doctor.",
    `// Off because their sections are absent: ${off.join(", ")}.`,
    "// Add a section to turn a part on.",
  ];
  return [...header, "{", ...optIns.map(renderOptIn), live.map(renderSection).join(",\n"), "}", ""].join("\n");
}

function commandsSection(a: Assessment): Section {
  const fields: Field[] = COMMAND_NAMES.flatMap((name): Field[] => {
    const argv = a.commands[name];
    if (argv) return [{ key: name, value: argv }];
    if (name === "typecheck" && a.stack.language === "typescript")
      return [{ key: name, value: ["npx", "tsc", "--noEmit"], todo: "no typecheck script; confirm tsc runs the repo's typecheck" }];
    if (name === "test") return [{ key: name, value: [], todo: "no test command found; name the command that runs the unit tests" }];
    return [];
  });
  return {
    key: "commands",
    about: [
      "The repo's own commands, each an argv array run without a shell. Adopt fills these from the",
      "repo's scripts. The gate adds the changed files to typecheck, lint and testRelated.",
    ],
    fields,
  };
}

function e2eSection(a: Assessment): Section | null {
  if (!a.tests.e2eSpecDir) return null;
  return {
    key: "e2e",
    about: ["Where e2e specs live, and the projects a run may name. The gate's e2e step and the E2E", "tool read this."],
    fields: [{ key: "specDir", value: a.tests.e2eSpecDir }],
  };
}

/** One suite as init sees it: the runner behind it, its config, and whether both reporters are in place. */
interface SuiteSeen {
  suite: "test" | "e2e";
  runner: string | null;
  config: string | null;
  hasReporters: boolean;
  junit: string;
}

/**
 * The suites, each timed from its JUnit report against the budget. A suite whose runner lacks the
 * JUnit or timeline reporter gets a TODO, and the section says how to add both for that runner.
 */
function testsSection(a: Assessment): Section | null {
  const suites: SuiteSeen[] = [
    { suite: "test", runner: a.tests.unit, config: a.tests.unitConfig, hasReporters: a.testCosts.junit.unit && a.testCosts.timeline.unit, junit: `test-results/junit-${a.tests.unit ?? "test"}.xml` },
    { suite: "e2e", runner: a.tests.e2e, config: a.tests.e2eConfig, hasReporters: a.testCosts.junit.e2e && a.testCosts.timeline.e2e, junit: "test-results/junit-e2e.xml" },
  ];
  const present = suites.filter((s) => a.commands[s.suite]);
  if (!present.length) return null;
  const missing = present.filter((s) => !s.hasReporters);
  return {
    key: "tests",
    about: [
      "The test architecture (specs/TESTS.md). Each suite runs inside budgetSec, timed from the JUnit",
      "report it writes and profiled from groundwork's timeline reporter in .groundwork/timing/, and",
      "gate.prePush runs them before every push. `build` shares one build per",
      "source fingerprint and `db` leases a database clone per worker; add them when the e2e suite has",
      "a build or a database.",
      ...missing.flatMap((s) => wrap(reporterHint(s), LINE_WIDTH - 5)),
    ],
    fields: [
      { key: "budgetSec", value: 180 },
      {
        key: "suites",
        value: Object.fromEntries(present.map((s) => [s.suite, { junit: s.junit }])),
        todo: missing.length ? `add the reporters above to ${missing.map((s) => s.runner ?? s.suite).join(" and ")}` : undefined,
      },
    ],
  };
}

/** How to give one runner both reporters: a JUnit report at the suite's path, and groundwork's timeline. */
function reporterHint({ suite, runner, config, junit }: SuiteSeen): string {
  const where = config === "package.json" ? "package.json's jest key" : (config ?? `the ${runner ?? suite} config`);
  const [dir, file] = [junit.slice(0, junit.lastIndexOf("/")), junit.slice(junit.lastIndexOf("/") + 1)];
  if (runner === "jest")
    return `Jest: npm i -D jest-junit, then in ${where} set reporters: ["default", ["jest-junit", { outputDirectory: "${dir}", outputName: "${file}" }], "<rootDir>/.groundwork/timing/jest.mjs"].`;
  if (runner === "vitest")
    return `Vitest: in ${where} set reporters: ["default", "junit", "./.groundwork/timing/vitest.mjs"] and outputFile: { junit: "${junit}" }.`;
  if (runner === "playwright")
    return `Playwright: in ${where} add ["junit", { outputFile: "${junit}" }] and ["./.groundwork/timing/playwright.mjs"] to reporter.`;
  return `${runner ?? suite}: write a JUnit report to ${junit}; groundwork has no timeline reporter for it, so record spans with .groundwork/timing/span.mjs.`;
}

/** `text` broken into lines of at most `width`, at spaces. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

function worktreesSection(a: Assessment): Section {
  const base = baseField(a);
  const servesPort = a.stack.framework === "next" || a.stack.framework === "vite" || a.stack.framework === "express";
  const fields: Field[] = [
    { key: "dir", value: ".claude/worktrees" },
    { ...base, key: "base" },
    { key: "mergeTargets", value: [...new Set([base.value, ...[a.git.defaultBase, ...a.git.otherBases].filter(Boolean)])] },
  ];
  if (a.envFiles.length) fields.push({ key: "copy", value: a.envFiles });
  if (a.stack.packageManager && !["uv", "poetry"].includes(a.stack.packageManager)) fields.push({ key: "sharedDeps", value: true });
  fields.push({ key: "idleDays", value: 7 });
  if (servesPort)
    fields.push({
      key: "ports",
      value: { env: a.hints.portEnv ?? "PORT", from: 3100, step: 10, blocks: 80 },
      ...(a.hints.portEnv ? {} : { todo: "name the variable the dev server and e2e read for their port" }),
    });
  const script = a.existing.worktrees;
  if (script)
    fields.push({
      key: "run",
      value: {
        new: ["node", script, "new", "{name}", "--base", "{base}"],
        newDetached: ["node", script, "new", "{name}", "--base", "{base}", "--detach"],
        rm: ["node", script, "rm", "{name}"],
      },
      todo: `confirm ${script} takes these arguments`,
    });
  return {
    key: "worktrees",
    about: [
      "Isolation. `groundwork wt new <name>` makes each agent's worktree in `dir` from `base`, copies",
      "the `copy` files in, links node_modules when sharedDeps is on, and reserves `step` ports for",
      "it. `groundwork wt gc` removes a worktree once its work is in a merge target, or after",
      "idleDays idle.",
      ...(script ? [`\`run\` replaces groundwork wt with the repo's own ${script}.`] : []),
      "While this section is on, the guard refuses git worktree add and remove, git stash and pkill",
      "in every session's Bash.",
    ],
    fields,
    optIn: "worktrees are opt-in; uncomment the section below to turn them on",
  };
}

function gateSection(a: Assessment): Section {
  const hasTypecheck = a.commands.typecheck !== null || a.stack.language === "typescript";
  const suites = (["test", "e2e"] as const).filter((s) => a.commands[s]);
  // The rule steps lead, as in check's default steps; testCost runs while the tests section is on.
  const steps = [
    "rules",
    "ratchet",
    ...(suites.length ? ["testCost"] : []),
    ...(hasTypecheck ? ["typecheck"] : []),
    ...(a.commands.lint ? ["lint"] : []),
    a.commands.testRelated ? "testRelated" : "test",
  ];
  // A local-only repo never pushes, so its gate runs before each commit instead.
  const hook: Field[] = a.git.remote ? (suites.length ? [{ key: "prePush", value: suites }] : []) : [{ key: "preCommit", value: steps }];
  const fields: Field[] = [
    { ...baseField(a), key: "base" },
    { key: "steps", value: steps },
    ...hook,
    { key: "hookBlocks", value: 0, todo: "raise to 3 once check passes on the base, to hold sessions until their gate passes" },
  ];
  const script = a.existing.gate;
  if (script) {
    fields.push({ key: "run", value: ["node", script], todo: `confirm ${script} runs the changed-files gate` });
    if (a.hints.gateBaseEnv) fields.push({ key: "env", value: { [a.hints.gateBaseEnv]: "{base}" } });
    else fields[fields.length - 1].todo += ", and how it takes the base";
  }
  return {
    key: "gate",
    about: [
      "What the gate runs. `steps` run on changed files in `groundwork check` and the Stop hook;",
      a.git.remote ? "`prePush` names the suites the pre-push hook runs." : "`preCommit` names the steps the pre-commit hook runs on what is staged; nothing is pushed.",
      "The Stop hook blocks a session up to hookBlocks times while its gate fails, then lets it stop",
      "and report what still fails; 0 turns it off.",
      ...(script ? [`\`run\` replaces groundwork check with the repo's own ${script}.`] : []),
    ],
    fields,
  };
}

/** Other tools' sections, carried over as they were; groundwork never reads inside them. */
function consumersSection(consumers: Record<string, unknown> | undefined): Section | null {
  if (!consumers || !Object.keys(consumers).length) return null;
  return {
    key: "consumers",
    about: ["Sections other tools built on groundwork keep here, one per tool. groundwork carries them", "through init --redetect and never reads inside them."],
    fields: Object.entries(consumers).map(([key, value]) => ({ key, value })),
  };
}

function questionsSection(a: Assessment): Section | null {
  if (!a.existing.todo) return null;
  return {
    key: "questions",
    about: ["Where an agent's real decision is parked: a todo question on that one item, so the rest", "of the run carries on."],
    fields: [{ key: "via", value: "todo" }],
  };
}

/** The base the repo's own scripts name, else origin's default branch with a TODO when another long-lived branch might be it. */
function baseField(a: Assessment): Omit<Field, "key"> {
  if (a.hints.base) return { value: a.hints.base };
  const [other] = a.git.otherBases;
  if (!a.git.defaultBase) return a.git.remote ? { value: "origin/main", todo: "origin has no default branch; name the ref work branches from" } : { value: "main", todo: "the repo has no main or master branch; name the branch work branches from" };
  if (other) return { value: a.git.defaultBase, todo: `${other} also exists; keep whichever one work branches from` };
  return { value: a.git.defaultBase };
}

function renderSection(s: Section): string {
  return [...s.about.map((l) => `  // ${l}`), sectionBody(s, LINE_WIDTH)].join("\n");
}

const COMMENTED = "// ";

/** An opt-in section: its about, the TODO that says how to turn it on, then its body commented out. */
function renderOptIn(s: Section): string {
  const body = `${sectionBody(s, LINE_WIDTH - COMMENTED.length)},`.split("\n").map((l) => `  ${COMMENTED}${l.slice(2)}`);
  return [...s.about.map((l) => `  // ${l}`), `  ${TODO_MARK} ${s.optIn}`, ...body].join("\n");
}

function sectionBody(s: Section, width: number): string {
  const oneLine = `  ${JSON.stringify(s.key)}: ${inline(Object.fromEntries(s.fields.map((f) => [f.key, f.value])))}`;
  if (s.fields.length === 1 && !s.fields[0].todo && oneLine.length <= width) return oneLine;
  const fields = s.fields.map((f) => [...(f.todo ? [`    ${TODO_MARK} ${f.todo}`] : []), `    ${JSON.stringify(f.key)}: ${render(f.value, 4, width)}`].join("\n"));
  return [`  ${JSON.stringify(s.key)}: {`, fields.join(",\n"), "  }"].join("\n");
}

/** A value on one line when it fits in `width`, else one entry per line at `indent`. */
function render(value: unknown, indent: number, width: number): string {
  const flat = inline(value);
  if (indent + flat.length <= width || value === null || typeof value !== "object") return flat;
  const pad = " ".repeat(indent + 2);
  const close = " ".repeat(indent);
  if (Array.isArray(value)) return `[\n${value.map((v) => pad + render(v, indent + 2, width)).join(",\n")}\n${close}]`;
  const entries = Object.entries(value).map(([k, v]) => `${pad}${JSON.stringify(k)}: ${render(v, indent + 2, width)}`);
  return `{\n${entries.join(",\n")}\n${close}}`;
}

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (value !== null && typeof value === "object")
    return `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(", ")} }`;
  return JSON.stringify(value);
}
