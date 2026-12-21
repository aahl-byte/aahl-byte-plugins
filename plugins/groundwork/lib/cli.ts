// The groundwork command line: routes each command to the engine.
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { Harness } from "./types.ts";

export const HELP = `groundwork: tune a repo into an environment agents can work in unattended

Adopt
  groundwork assess [--json]               the repo's stack, commands, runners, hooks and existing rules
  groundwork init                          write .groundwork/config.jsonc from the assessment; gaps marked TODO
  groundwork install [--part <name>]       scaffold the parts the config turns on; safe to rerun
  groundwork doctor [--json]               each part: on, off, or broken with the fix

Run
  groundwork wt new|list|rm|gc|port        isolated, ready-to-run worktrees
  groundwork check [--files <f,...>] [--hook]   the gate: rules, ratchet, types, lint, related tests, doors
  groundwork rules list|prove <id>         rules beside their enforcers; prove one against its fixtures
  groundwork ratchet [--update]            violations by fingerprint; --update only ever lowers a count
  groundwork sections [propose|ask|review] proposed scenarios and instructions, judged section by section
  groundwork comments <file>...            the comment lines no tool executes, for the no-code-comments rule
  groundwork doors check|install           doors, flags and their authorities
  groundwork tests run|report|check|build|lease|release
                                           suites inside their budget, test-cost guards, the shared build, database clones
  groundwork lock <name> -- <cmd> | status run a command holding a machine-wide lock; heavy work takes "heavy"
  groundwork app open|run|record|list|close, or groundwork app <session> <command>
                                           drive the running app in a browser: sessions, journeys, recordings

Tune
  groundwork observe [--since <days>]      collect misses from the gate, todo, requests, reviews, transcripts and cleanup
  groundwork tune [--round <round>]        convert each mistake seen twice into a proven enforcer (rh/tune.rh.ts)
  groundwork cleanup [--round <round>]     one scheduled cleanup round (rh/cleanup.rh.ts)
  groundwork cleanup report --out <dir>    what got past the doors: duplicates, flag findings, raw elements, seeds
  groundwork fleet tune [--round <round>]  class every devpipe repo's misses with an owner and route each (rh/fleet.rh.ts)
  groundwork review <pr>... [--kind <k>]   a fresh reviewer judges open PRs; review.modes decides merge (rh/review.rh.ts)

Hooks (from hooks/hooks.json)
  groundwork hook session-start|pre-tool-use|stop

Every command takes --help; read commands take --json.
Exit 0 ok, 1 refused or failed (the message names the fix), 2 bad arguments.`;

/** A command takes the arguments after its name and returns the exit code. */
type Command = (argv: string[]) => Promise<number>;

const harness = (file: string): Command => async (argv) => {
  const { harness } = (await import(file)) as { harness: Harness };
  const { harnessCli } = await import("./harness/cli.ts");
  return harnessCli(harness, argv);
};

/** A script under lib/ run as its own process, which prints and exits for itself. */
const script = (file: string): Command => async (argv) =>
  spawnSync(process.execPath, [path.join(import.meta.dirname, file), ...argv], { stdio: "inherit" }).status ?? 1;

/** A command whose first argument names what it does. */
const subcommands = (name: string, subs: Record<string, Command>): Command => async ([sub, ...rest]) => {
  if (sub && subs[sub]) return subs[sub](rest);
  console.error(`groundwork ${name}: expected one of ${Object.keys(subs).join(", ")}`);
  return 2;
};

const runCleanup = harness("../rh/cleanup.rh.ts");
const cleanupReport = script("cleanup/report.mjs");

/** Every command that runs; any other name in HELP is not built yet. */
const COMMANDS: Record<string, Command> = {
  assess: async (argv) => (await import("./adopt/cli.ts")).assessCommand(argv),
  init: async (argv) => (await import("./adopt/cli.ts")).initCommand(argv),
  install: async (argv) => (await import("./adopt/cli.ts")).installCommand(argv),
  doctor: async (argv) => (await import("./adopt/cli.ts")).doctorCommand(argv),
  tests: async (argv) => (await import("./tests/cli.ts")).testsCommand(argv),
  app: async (argv) => (await import("./app/cli.ts")).appCommand(argv),
  rules: async (argv) => (await import("./rules/cli.ts")).rulesCommand(argv),
  ratchet: async (argv) => (await import("./rules/cli.ts")).ratchetCommand(argv),
  comments: async (argv) => (await import("./rules/comments/cli.ts")).commentsCommand(argv),
  sections: async (argv) => (await import("./sections/cli.ts")).sectionsCommand(argv),
  wt: async (argv) => (await import("./isolation/wt.ts")).wtCommand(argv),
  observe: async (argv) => (await import("./observe/cli.ts")).observeCommand(argv),
  tune: harness("../rh/tune.rh.ts"),
  review: harness("../rh/review.rh.ts"),
  fleet: async (argv) => (await import("../rh/fleet.rh.ts")).fleetCommand(argv),
  cleanup: async (argv) => (argv[0] === "report" ? cleanupReport(argv.slice(1)) : runCleanup(argv)),
  doors: subcommands("doors", { check: script("doors/check.mjs"), install: script("doors/install.mjs") }),
  hook: async (argv) => (await import("./hooks.ts")).hookCommand(argv),
  check: async (argv) => (await import("./gate/cli.ts")).checkCommand(argv),
  lock: async (argv) => (await import("./lock-cli.ts")).lockCommand(argv),
};

/** Runs one command line and returns its exit code. */
export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "--help" || name === "-h") {
    console.log(HELP);
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) {
    console.error(`groundwork ${name}: not built yet`);
    return 1;
  }
  return command(rest);
}
