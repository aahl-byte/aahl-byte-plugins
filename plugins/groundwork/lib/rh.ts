// What several jobs and harnesses share: their io, worktrees, the gate's environment, commit subjects, round records and the command line.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { killActive, runProgram, runSession } from "./sessions.ts";
import type { Config, HarnessOptions, Io, RunLine, Records, SessionSettings, Worktrees } from "./types.ts";

export const MINUTE = 60_000;
export const PLUGIN = path.resolve(import.meta.dirname, "..");
const CLI = path.join(PLUGIN, "bin", "groundwork.mjs");
const CONVENTIONAL = /^[a-z]+(\([^)]+\))?!?: \S/;

export const fill = (argv: string[], vars: Record<string, string>): string[] => argv.map((a) => a.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m));
export const tail = (text: string | null | undefined, n = 40): string => (text ?? "").trim().split("\n").slice(-n).join("\n");
export const brief = (name: string): string => fs.readFileSync(path.join(PLUGIN, "briefs", `${name}.md`), "utf8");
export const groundwork = (...args: string[]): string[] => [process.execPath, CLI, ...args];

/** The real world: programs, sessions, the clock and the log. Tests pass their own. */
export function realIo(): Io {
  return {
    run: (program, args, opts = {}) => runProgram(program, args, opts),
    session: runSession,
    now: () => new Date(),
    log: (line) => console.log(line),
  };
}

/** The fields of a session spec its settings decide. */
export const settingsSpec = (s: SessionSettings) => ({
  ...(s.role ? { role: s.role } : { tools: s.tools }),
  model: s.model,
  effort: s.effort,
  timeoutMs: s.timeoutMin * MINUTE,
});

/** The repo's worktrees, made and removed by `groundwork wt` or by the repo's own commands in worktrees.run. */
export function worktrees(io: Io, repo: string, cfg: Config, base: string): Worktrees {
  const dir = cfg.worktrees?.dir ?? ".claude/worktrees";
  const run: Record<"new" | "newDetached" | "rm", string[]> = {
    new: groundwork("wt", "new", "{name}", "--base", "{base}"),
    newDetached: groundwork("wt", "new", "{name}", "--base", "{base}", "--detach"),
    rm: groundwork("wt", "rm", "{name}"),
    ...cfg.worktrees?.run,
  };
  const at = (name: string) => path.resolve(repo, dir, name);
  async function call(kind: "new" | "newDetached" | "rm", name: string) {
    const [program, ...args] = fill(run[kind], { name, base });
    const r = await io.run(program, args, { cwd: repo, timeoutMs: 15 * MINUTE });
    if (r.exit !== 0) throw new Error(`worktree ${kind} ${name} failed: ${tail(r.stderr || r.stdout, 10)}`);
    return at(name);
  }
  return {
    at,
    create: (name: string) => call("new", name),
    createDetached: (name: string) => call("newDetached", name),
    remove: (name: string) => call("rm", name),
    async freshName(stem: string): Promise<string> {
      const short = stem.slice(0, 60);
      for (let n = 1; ; n++) {
        const name = n === 1 ? short : `${short}-${n}`;
        if (fs.existsSync(at(name))) continue;
        if ((await io.run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { cwd: repo })).exit === 0) continue;
        if ((await io.run("git", ["ls-remote", "--heads", "origin", name], { cwd: repo })).stdout.trim()) continue;
        return name;
      }
    },
  };
}

/** The entries named in `only`, in that order, or every entry when `only` is empty. */
export function pickIds<T extends { id: string }>(list: T[], only: string[]): T[] {
  if (!only.length) return list;
  return only.map((id) => {
    const found = list.find((e) => e.id === id);
    if (!found) throw new Error(`${id} is not in this round's plan`);
    return found;
  });
}

/** The environment the gate runs with, and every session that may run it through a tool. */
export const gateEnv = (cfg: Config, base: string): Record<string, string> => Object.fromEntries(Object.entries(cfg.gate?.env ?? {}).map(([k, v]) => [k, fill([v], { base })[0]]));

/** Whether the worktree has anything to commit. */
export async function hasChanges(io: Io, wt: string): Promise<boolean> {
  return (await io.run("git", ["status", "--porcelain"], { cwd: wt })).stdout.trim() !== "";
}

/** A conventional commit subject: the session's own when it is one, else `fallback` cut to 100 characters. */
export const commitSubject = (subject: string | undefined, fallback: string): string => (subject && CONVENTIONAL.test(subject) ? subject : fallback.slice(0, 100));

/** The next round's name under a harness's rounds folder: round-1, round-2 ... */
export function nextRound(root: string): string {
  const taken = fs.existsSync(root) ? fs.readdirSync(root).map((d) => /^round-(\d+)$/.exec(d)?.[1]).filter(Boolean).map(Number) : [];
  return `round-${taken.length ? Math.max(...taken) + 1 : 1}`;
}

/** A round's folder, .groundwork/rounds/<rh>/<round>/, and the harness's run log, runs.jsonl, beside the rounds. */
export function roundRecords(repo: string, rh: string, round: string, out?: string): Records {
  const root = out ?? path.join(repo, ".groundwork", "rounds", rh);
  const dir = path.join(root, round);
  const runsFile = path.join(root, "runs.jsonl");
  fs.mkdirSync(dir, { recursive: true });
  return {
    root,
    dir,
    file: (name) => path.join(dir, name),
    write(name, data) {
      fs.writeFileSync(path.join(dir, name), typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    },
    sessionLog: (name) => path.join(dir, "sessions", `${name}.jsonl`),
    append(outcome) {
      fs.appendFileSync(runsFile, JSON.stringify(outcome) + "\n");
    },
    runs<L extends RunLine>() {
      return fs.existsSync(runsFile) ? fs.readFileSync(runsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as L) : [];
    },
  };
}

/** The repo's main checkout, from any of its worktrees. */
export function mainCheckout(cwd: string): string {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" }).trim();
  return path.dirname(common);
}

/**
 * Parses a harness's command line: --repo, --round, --out, --base, --keep and --help, plus its
 * own list flags, which take a comma list.
 */
export function parseArgs(argv: string[], { lists = [] as string[] } = {}): Partial<HarnessOptions> {
  const out: Record<string, unknown> = {};
  const camel = (flag: string) => flag.slice(2).replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--repo" || a === "--out") out[camel(a)] = path.resolve(next());
    else if (["--round", "--base"].includes(a)) out[camel(a)] = next();
    else if (lists.includes(a)) out[camel(a)] = next().split(",").filter(Boolean);
    else if (a === "--keep") out.keep = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return out as Partial<HarnessOptions>;
}

/** Runs a harness's main when its file is the program: kills sessions by process group on SIGINT and SIGTERM, sets the exit code. */
export function runMain(name: string, moduleUrl: string, main: (argv: string[]) => Promise<number>): void {
  if (moduleUrl !== pathToFileURL(process.argv[1] ?? "").href) return;
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      killActive();
      process.exit(130);
    });
  }
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (e: Error) => {
      process.stderr.write(`${name}: ${e.message}\n`);
      process.exitCode = 2;
    }
  );
}
