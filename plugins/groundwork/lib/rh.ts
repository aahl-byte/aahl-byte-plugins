// What several jobs and harnesses share: worktrees, the gate's environment, commit subjects and picking ids.
import fs from "node:fs";
import path from "node:path";
import type { Config, Io, RunOptions, RunResult, WorktreeCommand, Worktrees } from "./types.ts";

export const MINUTE = 60_000;
export const PLUGIN = path.resolve(import.meta.dirname, "..");
const CLI = path.join(PLUGIN, "bin", "groundwork.mjs");
const CONVENTIONAL = /^[a-z]+(\([^)]+\))?!?: \S/;

export const fill = (argv: string[], vars: Record<string, string>): string[] => argv.map((a) => a.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m));
export const tail = (text: string | null | undefined, n = 40): string => (text ?? "").trim().split("\n").slice(-n).join("\n");
/** groundwork's own briefs, searched after any folder a consumer's harness names. */
export const GROUNDWORK_BRIEFS = path.join(PLUGIN, "briefs");

/** The brief `<name>.md` from the first of `dirs` that has it, then groundwork's own; an error names every folder searched. */
export function brief(name: string, dirs: string[] = []): string {
  const searched = [...dirs, GROUNDWORK_BRIEFS];
  const file = searched.map((d) => path.join(d, `${name}.md`)).find((f) => fs.existsSync(f));
  if (!file) throw new Error(`no brief ${name}.md in ${searched.join(", ")}`);
  return fs.readFileSync(file, "utf8");
}
export const groundwork = (...args: string[]): string[] => [process.execPath, CLI, ...args];

/** A schema from schemas/, a fresh copy each call, without the fields --json-schema does not take. */
export function schema(name: string) {
  const { $schema, title, description, ...rest } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "schemas", `${name}.schema.json`), "utf8"));
  return rest;
}

/** Runs a program and throws with `what` and its output's tail when it exits non-zero. */
export async function must(io: Io, program: string, args: string[], opts: RunOptions, what = `${program} ${args.slice(0, 2).join(" ")}`): Promise<RunResult> {
  const r = await io.run(program, args, opts);
  if (r.exit !== 0) throw new Error(`${what} failed: ${tail(r.stderr || r.stdout, 10)}`);
  return r;
}

/** The repo's worktrees, made and removed by `groundwork wt` or by the repo's own commands in worktrees.run. */
export function worktrees(io: Io, repo: string, cfg: Config, base: string): Worktrees {
  const dir = cfg.worktrees?.dir ?? ".claude/worktrees";
  const run: Record<WorktreeCommand, string[]> = {
    new: groundwork("wt", "new", "{name}", "--base", "{base}"),
    newDetached: groundwork("wt", "new", "{name}", "--base", "{base}", "--detach"),
    rm: groundwork("wt", "rm", "{name}"),
    ...cfg.worktrees?.run,
  };
  const at = (name: string) => path.resolve(repo, dir, name);
  async function runCommand(kind: WorktreeCommand, name: string): Promise<void> {
    const [program, ...args] = fill(run[kind], { name, base });
    await must(io, program, args, { cwd: repo, timeoutMs: 15 * MINUTE }, `worktree ${kind} ${name}`);
  }
  return {
    at,
    async create(name: string) {
      await runCommand("new", name);
      return at(name);
    },
    async createDetached(name: string) {
      await runCommand("newDetached", name);
      return at(name);
    },
    remove: (name: string) => runCommand("rm", name),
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

/** Runs `fn` on every item, at most `limit` at once, and resolves when all have settled; the first throw rejects once all settle. */
export async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const errors: unknown[] = [];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        await fn(item);
      } catch (e) {
        errors.push(e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (errors.length) throw errors[0];
}

/** A lane: each call's `fn` starts once every earlier call's has settled. */
export function lane(): <R>(fn: () => Promise<R>) => Promise<R> {
  let last: Promise<unknown> = Promise.resolve();
  return (fn) => {
    const run = last.then(fn);
    last = run.catch(() => {});
    return run;
  };
}
