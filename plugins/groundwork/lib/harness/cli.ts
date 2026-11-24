// A harness's command line, its help, and the process it runs in.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseArgs as parseFlags } from "node:util";
import { runHarness } from "./run.ts";
import { killActive } from "../sessions.ts";
import type { Harness, HarnessOptions } from "../types.ts";

const EXIT_ON = { SIGINT: 130, SIGTERM: 143 } as const;

/** The help text: the shared flags and the harness's own list flag. */
export function harnessHelp(def: Pick<Harness, "name" | "usage" | "list">): string {
  const flags = [
    ["--repo", "the repo's main checkout (default: the one holding the current directory)"],
    ["--round", "the round's name (default: round-N, one past the highest); an existing round resumes from its cache.json"],
    ["--out", `where rounds are written (default: <repo>/.groundwork/rounds/${def.name})`],
    ["--base", "the ref the round builds on (default: from the config)"],
    [def.list.flag, def.list.does],
    ["--keep", "keep every worktree"],
  ];
  return [
    `groundwork ${def.name}: ${def.usage}`,
    "",
    `  node ${def.name}.rh.ts [--repo <main checkout>] [--round <name>] [--out <dir>] [--base <ref>]`,
    `         [${def.list.flag} <id,id>] [--keep]`,
    "",
    ...flags.map(([f, does]) => `  ${f.padEnd(11)}${does}`),
  ].join("\n");
}

/** The shared flags and the harness's own list flag, which takes a comma list and is returned as `only`. */
export function parseArgs(argv: string[], listFlag: string): Partial<HarnessOptions> {
  const list = listFlag.replace(/^--/, "");
  const { values } = parseFlags({
    args: argv,
    strict: true,
    options: {
      repo: { type: "string" },
      round: { type: "string" },
      out: { type: "string" },
      base: { type: "string" },
      keep: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      [list]: { type: "string" },
    },
  });
  const v = values as Record<string, string | boolean | undefined>;
  const resolve = (p: unknown) => (typeof p === "string" ? path.resolve(p) : undefined);
  return {
    repo: resolve(v.repo),
    out: resolve(v.out),
    round: v.round as string | undefined,
    base: v.base as string | undefined,
    keep: v.keep as boolean | undefined,
    help: v.help as boolean | undefined,
    only: typeof v[list] === "string" ? (v[list] as string).split(",").filter(Boolean) : undefined,
  };
}

/** The repo's main checkout, from any of its worktrees. */
function mainCheckout(cwd: string): string {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" }).trim();
  return path.dirname(common);
}

/** Runs the harness as the program: kills its sessions on SIGINT or SIGTERM, exits 1 when an item errored and 2 when the round failed. */
export async function harnessCli(def: Harness): Promise<void> {
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      killActive();
      process.exit(EXIT_ON[sig]);
    });
  }
  try {
    const opts = parseArgs(process.argv.slice(2), def.list.flag);
    if (opts.help) {
      console.log(harnessHelp(def));
      return;
    }
    const r = await runHarness(def, { ...opts, repo: mainCheckout(opts.repo ?? process.cwd()) });
    console.log(`${def.name}: done; summary ${path.join(r.roundDir, "summary.md")}`);
    process.exitCode = r.lines.some((l) => l.outcome === "error") ? 1 : 0;
  } catch (e) {
    process.stderr.write(`${def.name}: ${(e as Error).message}\n`);
    process.exitCode = 2;
  }
}
