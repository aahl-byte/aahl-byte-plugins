#!/usr/bin/env node
// Skeleton: prints the interface below. Hooks exit 0 and every other command fails until the engine exists.
export const meta = {
  why: "Gives people, session hooks and git hooks one entry into groundwork's engine.",
  layer: "check",
  takes: [],
};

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
  groundwork doors check|install           doors, flags and their authorities

Tune
  groundwork observe [--since <days>]      collect misses from the gate, todo, requests, reviews, transcripts and cleanup
  groundwork tune [--round <round>]        convert each mistake seen twice into a proven enforcer (rh/tune.rh.ts)
  groundwork cleanup [--round <round>]     one scheduled cleanup round (rh/cleanup.rh.ts)

Hooks (from hooks/hooks.json)
  groundwork hook session-start|pre-tool-use|stop

Every command takes --help; read commands take --json.
Exit 0 ok, 1 refused or failed (the message names the fix), 2 bad arguments.`;

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "hook") process.exit(0);
  if (!command || command === "--help" || command === "-h") {
    console.log(HELP);
  } else {
    console.error(`groundwork ${command}: not built yet`);
    process.exit(1);
  }
}
