// A harness's command line and help.
import path from "node:path";
import { runHarness } from "./run.ts";
import { mainCheckout, parseArgs, runMain } from "../rh.ts";
import type { Harness } from "../types.ts";

/** The help text: the shared flags and the harness's own list flag. */
export function harnessHelp(def: Pick<Harness<{ base: string }>, "name" | "usage" | "list">): string {
  const flags = [
    ["--repo", "the repo's main checkout (default: the one holding the current directory)"],
    ["--round", "the round's name (default: round-N, one past the highest)"],
    ["--out", `where rounds are written (default: <repo>/.groundwork/rounds/${def.name})`],
    ["--base", "the ref the round builds on (default: from the config)"],
    ["--from", "rerun the round from this step, loading the saved <step>.json of every step before it"],
    ["--until", "stop after this step"],
    [def.list.flag, def.list.does],
    ["--keep", "keep every worktree"],
  ];
  return [
    `groundwork ${def.name}: ${def.usage}`,
    "",
    `  node ${def.name}.rh.ts [--repo <main checkout>] [--round <name>] [--out <dir>] [--base <ref>]`,
    `         [--from <step>] [--until <step>] [${def.list.flag} <id,id>] [--keep]`,
    "",
    ...flags.map(([f, does]) => `  ${f.padEnd(11)}${does}`),
  ].join("\n");
}

/** Runs the harness when its file is the program. */
export function harnessCli<P extends { base: string }>(moduleUrl: string, def: Harness<P>): void {
  runMain(def.name, moduleUrl, async (argv) => {
    const opts = parseArgs(argv, { lists: [def.list.flag] });
    if (opts.help) {
      console.log(harnessHelp(def));
      return 0;
    }
    const r = await runHarness(def, { ...opts, repo: mainCheckout(opts.repo ?? process.cwd()) });
    console.log(`${def.name}: ${r.until ? `ran until ${r.until}` : "done"}; summary ${path.join(r.roundDir, "summary.md")}`);
    return r.outcomes.some((o) => o.outcome === "error") ? 1 : 0;
  });
}
