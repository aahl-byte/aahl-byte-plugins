// groundwork wt: a ready-to-run worktree per agent - new, list, rm, gc and port.
import path from "node:path";
import { parseArgs } from "node:util";
import { git } from "../checkout.ts";
import { syncDeps } from "./deps.ts";
import { listTrees, placeOf, Refusal, type Place } from "./place.ts";
import { createTree, gc, removeTarget, treeState } from "./worktrees.ts";

const HELP = `groundwork wt: a ready-to-run worktree per agent, removed once its work is safe

  groundwork wt new <name> [--base <ref>] [--branch <b>] [--detach] [--json] [--quiet]
      Make <dir>/<name> from --base (default worktrees.base, then gate.base, then origin's
      default branch) on a new branch <name>, or --branch, or a detached HEAD. Copies the
      \`copy\` files, hard-links node_modules from the shared cache when sharedDeps is on, and
      leases a port block. Prints the path on the last line; --json prints
      {name, path, branch, base, port}.
  groundwork wt list [--json]
      Each worktree: name, branch, port, idle days, and whether it is dirty, unpushed or merged.
  groundwork wt rm <name|path> [--force]
      Remove it. Refuses while it has uncommitted changes or commits on no remote, unless
      --force, which discards them. A branch holding the only copy of a commit is kept.
  groundwork wt gc [--dry-run] [--idle-days N] [--quiet]
      Remove every worktree whose work is safe (clean, every commit on a remote) and done
      (merged into a mergeTargets entry, or idle idleDays). Never touches dirty or unpushed
      work, a locked tree, or a tree a process has its cwd in. Also removes stray folders and
      deps caches no live tree uses.
  groundwork wt deps [<name|path>] [--quiet]
      Relink the worktree's node_modules from the shared cache when its lockfile changed since
      they were linked, as after a merge or rebase; the cache for a new lockfile is built first.
      Defaults to the worktree holding the current directory. Prints current, relinked, or
      unmanaged for a tree groundwork did not link. gate check and tests run do this first.
  groundwork wt port <name> [--json]
      The worktree's leased port; the block is that port and the next step-1.

Configured under "worktrees" in .groundwork/config.jsonc. specs/ISOLATION.md is the contract.
Exit 0 ok, 1 refused (the message names the fix), 2 bad arguments.`;

type Values = { [flag: string]: string | boolean | undefined };
type Ctx = { place: Place; values: Values; rest: string[] };

export async function wtCommand(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (!sub || sub === "--help" || sub === "-h" || args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return sub ? 0 : 2;
  }
  let values: Values, rest: string[];
  try {
    ({ values, positionals: rest } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        base: { type: "string" },
        branch: { type: "string" },
        detach: { type: "boolean" },
        json: { type: "boolean" },
        force: { type: "boolean" },
        "dry-run": { type: "boolean" },
        "idle-days": { type: "string" },
        quiet: { type: "boolean" },
      },
    }));
  } catch (e) {
    console.error(`groundwork wt ${sub}: ${(e as Error).message}`);
    return 2;
  }
  const usage = badUsage(sub, values, rest);
  if (usage) {
    console.error(`groundwork wt ${sub}: ${usage}\n\n${HELP}`);
    return 2;
  }
  try {
    const ctx = { place: placeOf(process.cwd()), values, rest };
    if (sub === "new") return await newTree(ctx);
    if (sub === "list") return list(ctx);
    if (sub === "rm") return rm(ctx);
    if (sub === "gc") return await collect(ctx);
    if (sub === "deps") return await deps(ctx);
    return port(ctx);
  } catch (e) {
    console.error(`groundwork wt ${sub}: ${(e as Error).message}`);
    return 1;
  }
}

/** Why the arguments don't fit the subcommand, or null when they do. */
function badUsage(sub: string, values: Values, rest: string[]): string | null {
  const needsTarget: Record<string, string> = { new: "<name>", rm: "<name|path>", port: "<name>" };
  if (!["new", "list", "rm", "gc", "port", "deps"].includes(sub)) return `unknown command ${sub}`;
  if (needsTarget[sub] && rest.length !== 1) return `takes one ${needsTarget[sub]}`;
  if (sub === "deps" && rest.length > 1) return "takes at most one <name|path>";
  if (!needsTarget[sub] && sub !== "deps" && rest.length) return `takes no ${rest.join(" ")}`;
  if (values.detach && values.branch) return "--detach and --branch both name what HEAD is; pass one";
  if (values["idle-days"] !== undefined && !(Number(values["idle-days"]) >= 0)) return "--idle-days takes a number of days";
  return null;
}

async function newTree({ place, values, rest }: Ctx): Promise<number> {
  const tree = await createTree(place, rest[0], {
    base: values.base as string | undefined,
    branch: values.branch as string | undefined,
    detach: values.detach === true,
    quiet: values.quiet === true,
  });
  if (values.json) {
    console.log(JSON.stringify(tree, null, 2));
    return 0;
  }
  console.error(`wt: ${tree.name} ready on ${tree.branch ?? "a detached HEAD"} from ${tree.base}${tree.port === null ? "" : `, port ${tree.port}`}`);
  console.log(tree.path);
  return 0;
}

function list({ place, values }: Ctx): number {
  const rows = listTrees(place).map((t) => ({
    name: t.name,
    path: t.path,
    branch: t.branch,
    port: t.lease?.port ?? null,
    locked: t.locked,
    lockReason: t.lockReason,
    ...treeState(place, t),
  }));
  if (values.json) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }
  for (const r of rows) {
    const flags = [r.locked && `locked${r.lockReason ? ` (${r.lockReason})` : ""}`, r.dirty && "dirty", r.unpushed > 0 && `${r.unpushed} unpushed`, r.merged && "merged"].filter(Boolean).join(", ");
    console.log(`${r.name.padEnd(28)} ${(r.branch ?? "(detached)").padEnd(40)} ${String(r.port ?? "-").padEnd(5)} idle ${r.idleDays.toFixed(1)}d ${flags}`.trimEnd());
  }
  return 0;
}

function rm({ place, values, rest }: Ctx): number {
  const removed = removeTarget(place, rest[0], values.force === true);
  if (values.quiet) return 0;
  if (removed.keptBranch) console.error(`wt: kept branch ${removed.keptBranch.branch}; it holds ${removed.keptBranch.commits} commit(s) no remote has`);
  console.error(`wt: removed ${removed.unregistered ? "unregistered folder " : ""}${removed.path}`);
  return 0;
}

async function collect({ place, values }: Ctx): Promise<number> {
  const idleDays = values["idle-days"] === undefined ? undefined : Number(values["idle-days"]);
  const dryRun = values["dry-run"] === true;
  const report = await gc(place, { dryRun, idleDays });
  if (values.quiet) return 0;
  if (report === "held") {
    console.error("wt gc: another gc is running; nothing to do");
    return 0;
  }
  const verb = dryRun ? "would remove" : "removed";
  for (const r of report.removed) console.log(`wt gc: ${verb} ${r.name} (${r.why})`);
  for (const name of report.strayFolders) console.log(`wt gc: ${verb} unregistered folder ${name}`);
  for (const key of report.depsCaches) console.log(`wt gc: ${verb} deps cache ${key}`);
  for (const k of report.kept) console.error(`wt gc: kept ${k.name}: ${k.why}; push it, or groundwork wt rm ${k.name} --force`);
  return 0;
}

async function deps({ place, values, rest }: Ctx): Promise<number> {
  const target = rest[0] ?? git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  const tree = target && listTrees(place).find((t) => t.name === target || t.path === path.resolve(target));
  if (!tree) throw new Refusal(`${target ?? process.cwd()} is not a worktree of ${place.checkout}; groundwork wt list shows them`);
  const done = await syncDeps(place, tree.path, values.quiet === true);
  if (!values.quiet) console.log(`wt deps: ${tree.name} ${done}`);
  return 0;
}

function port({ place, values, rest }: Ctx): number {
  const tree = listTrees(place).find((t) => t.name === rest[0]);
  if (!tree) throw new Refusal(`no worktree named ${rest[0]}; groundwork wt list shows them`);
  const leased = tree.lease?.port ?? null;
  if (leased === null) throw new Refusal(`${tree.name} has no port; set worktrees.ports and make a new worktree to lease one`);
  console.log(values.json ? JSON.stringify({ name: tree.name, port: leased, env: place.cfg.worktrees?.ports?.env ?? null }) : leased);
  return 0;
}
