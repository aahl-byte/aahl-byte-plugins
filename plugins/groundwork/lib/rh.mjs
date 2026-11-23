// What every runner harness shares: its io, worktrees, the gate, shipping a branch as a PR, round records and its command line.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { killActive, runProgram, runSession } from "./sessions.mjs";

export const MINUTE = 60_000;
export const PLUGIN = path.resolve(import.meta.dirname, "..");
const CLI = path.join(PLUGIN, "bin", "groundwork.mjs");
const CONVENTIONAL = /^[a-z]+(\([^)]+\))?!?: \S/;

export const fill = (argv, vars) => argv.map((a) => a.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m));
export const tail = (text, n = 40) => (text ?? "").trim().split("\n").slice(-n).join("\n");
export const brief = (name) => fs.readFileSync(path.join(PLUGIN, "briefs", `${name}.md`), "utf8");
export const groundwork = (...args) => [process.execPath, CLI, ...args];

/** The real world: programs, sessions, the clock and the log. Tests pass their own. */
export function realIo() {
  return {
    run: (program, args, opts = {}) => runProgram(program, args, opts),
    session: runSession,
    now: () => new Date(),
    log: (line) => console.log(line),
  };
}

/** Session settings per stage: the harness's defaults, overridden by the config's sessions["<rh>.<stage>"]. */
export function sessionSettings(rh, defaults, cfg) {
  return Object.fromEntries(Object.entries(defaults).map(([stage, d]) => [stage, { ...d, ...cfg.sessions?.[`${rh}.${stage}`] }]));
}

/** The fields of a session spec its settings decide. */
export const settingsSpec = (s) => ({
  ...(s.role ? { role: s.role } : { tools: s.tools }),
  model: s.model,
  effort: s.effort,
  timeoutMs: s.timeoutMin * MINUTE,
});

/** The repo's worktrees, made and removed by `groundwork wt` or by the repo's own commands in worktrees.run. */
export function worktrees(io, repo, cfg, base) {
  const dir = cfg.worktrees?.dir ?? ".claude/worktrees";
  const run = {
    new: groundwork("wt", "new", "{name}", "--base", "{base}"),
    newDetached: groundwork("wt", "new", "{name}", "--base", "{base}", "--detach"),
    rm: groundwork("wt", "rm", "{name}"),
    ...cfg.worktrees?.run,
  };
  const at = (name) => path.resolve(repo, dir, name);
  async function call(kind, name) {
    const [program, ...args] = fill(run[kind], { name, base });
    const r = await io.run(program, args, { cwd: repo, timeoutMs: 15 * MINUTE });
    if (r.exit !== 0) throw new Error(`worktree ${kind} ${name} failed: ${tail(r.stderr || r.stdout, 10)}`);
    return at(name);
  }
  return {
    at,
    create: (name) => call("new", name),
    createDetached: (name) => call("newDetached", name),
    remove: (name) => call("rm", name),
    /** `stem`, or stem-2, stem-3 …: the first name with no worktree, local branch or remote branch yet. */
    async freshName(stem) {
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

/** The environment the gate runs with, and every session that may run it through a tool. */
export const gateEnv = (cfg, base) => Object.fromEntries(Object.entries(cfg.gate?.env ?? {}).map(([k, v]) => [k, fill([v], { base })[0]]));

/** Runs the gate in a worktree: `groundwork check`, or the repo's own command in gate.run. */
export async function runGate(io, cfg, wt, base) {
  const [program, ...args] = cfg.gate?.run ? fill(cfg.gate.run, { base }) : groundwork("check");
  const r = await io.run(program, args, { cwd: wt, env: gateEnv(cfg, base), timeoutMs: (cfg.gate?.timeoutMin ?? 30) * MINUTE });
  return { pass: r.exit === 0, ms: r.ms, tail: tail(`${r.stdout}\n${r.stderr}`, 30) };
}

/** Whether the worktree has anything to commit. */
export async function hasChanges(io, wt) {
  return (await io.run("git", ["status", "--porcelain"], { cwd: wt })).stdout.trim() !== "";
}

/** A conventional commit subject: the session's own when it is one, else `fallback` cut to 100 characters. */
export const commitSubject = (subject, fallback) => (CONVENTIONAL.test(subject ?? "") ? subject : fallback.slice(0, 100));

/** Commits everything in the worktree, pushes the branch and opens a PR into `prBase`; returns the PR's URL. */
export async function ship(io, wt, { branch, prBase, subject, bullets = [], body }) {
  const must = async (program, args) => {
    const r = await io.run(program, args, { cwd: wt, timeoutMs: 10 * MINUTE });
    if (r.exit !== 0) throw new Error(`${program} ${args.slice(0, 2).join(" ")} failed: ${tail(r.stderr || r.stdout, 10)}`);
    return r;
  };
  await must("git", ["add", "-A"]);
  await must("git", ["commit", "-m", subject, ...(bullets.length ? ["-m", bullets.map((b) => `- ${b}`).join("\n")] : [])]);
  await must("git", ["push", "-u", "origin", branch]);
  const pr = await must("gh", ["pr", "create", "--base", prBase, "--head", branch, "--title", subject, "--body", body]);
  return tail(pr.stdout, 1).trim();
}

/** The next round's name under a harness's rounds folder: round-1, round-2 … */
export function nextRound(root) {
  const taken = fs.existsSync(root) ? fs.readdirSync(root).map((d) => /^round-(\d+)$/.exec(d)?.[1]).filter(Boolean).map(Number) : [];
  return `round-${taken.length ? Math.max(...taken) + 1 : 1}`;
}

/** A round's folder, .groundwork/rounds/<rh>/<round>/, and the harness's run log, runs.jsonl, beside the rounds. */
export function roundRecords(repo, rh, round, out) {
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
    runs() {
      return fs.existsSync(runsFile) ? fs.readFileSync(runsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    },
  };
}

/** The repo's main checkout, from any of its worktrees. */
export function mainCheckout(cwd) {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" }).trim();
  return path.dirname(common);
}

/**
 * Parses a harness's command line: --repo, --round, --out, --base, --dry-run, --keep and --help, plus its own
 * flags. `lists` take a comma list, `files` a path.
 */
export function parseArgs(argv, { lists = [], files = [] } = {}) {
  const out = {};
  const camel = (flag) => flag.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--repo" || a === "--out" || files.includes(a)) out[camel(a)] = path.resolve(next());
    else if (a === "--round" || a === "--base") out[camel(a)] = next();
    else if (lists.includes(a)) out[camel(a)] = next().split(",").filter(Boolean);
    else if (a === "--dry-run" || a === "--keep") out[camel(a)] = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

/** Runs a harness's main when its file is the program: kills sessions by process group on SIGINT and SIGTERM, sets the exit code. */
export function runMain(name, moduleUrl, main) {
  if (moduleUrl !== pathToFileURL(process.argv[1] ?? "").href) return;
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      killActive();
      process.exit(130);
    });
  }
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (e) => {
      process.stderr.write(`${name}: ${e.message}\n`);
      process.exitCode = 2;
    }
  );
}
