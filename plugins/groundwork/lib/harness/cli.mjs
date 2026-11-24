// A harness's command line and help, built from the harness itself.
import path from "node:path";
import { runHarness } from "./run.mjs";
import { topJobs } from "./check.mjs";
import { mainCheckout, parseArgs, runMain } from "../rh.mjs";

/** The help text, from the harness itself: its jobs for --from and --until, and its own list flag. */
export function harnessHelp(h, { usage, list }) {
  const ids = topJobs(h).map((j) => j.id.replace(`${h.name}.`, "")).join(", ");
  const flags = [
    ["--repo", "the repo's main checkout (default: the one holding the current directory)"],
    ["--round", "the round's name (default: round-N, one past the highest)"],
    ["--out", `where rounds are written (default: <repo>/.groundwork/rounds/${h.name})`],
    ["--base", "the ref the round builds on (default: from the config)"],
    ["--from", `reuse this round's records of every job before this one: ${ids}`],
    ["--until", "stop after this job"],
    [list.flag, list.does],
    ["--keep", "keep every worktree"],
  ];
  return [
    `groundwork ${h.name}: ${usage}`,
    "",
    `  node ${h.name}.rh.mjs [--repo <main checkout>] [--round <name>] [--out <dir>] [--base <ref>]`,
    `         [--from <job>] [--until <job>] [${list.flag} <id,id>] [--keep]`,
    "",
    ...flags.map(([f, does]) => `  ${f.padEnd(11)}${does}`),
  ].join("\n");
}

/** Runs the harness when its file is the program. */
export function harnessCli(moduleUrl, h, { usage, list }) {
  runMain(h.name, moduleUrl, async (argv) => {
    const opts = parseArgs(argv, { lists: [list.flag] });
    if (opts.help) {
      console.log(harnessHelp(h, { usage, list }));
      return 0;
    }
    opts.repo = mainCheckout(opts.repo ?? process.cwd());
    const r = await runHarness(h, opts);
    const ended = r.stopped ? `stopped at ${r.stopped.by} (${r.stopped.outcome})` : r.until ? `ran until ${r.until}` : "done";
    console.log(`${h.name}: ${ended}; summary ${path.join(r.roundDir, "summary.md")}`);
    return (r.outcomes ?? []).some((o) => o.outcome === "error") ? 1 : 0;
  });
}
