#!/usr/bin/env node
// The fleet runner harness: reads the misses of every repo the pipeline runs on, classes them with an owner, and
// routes each class: a repo's to that repo's own tune, the pipeline's to a change in the pipeline's repo, and
// groundwork's or agent-tools' to a todo in groundwork's repo.
import fs from "node:fs";
import path from "node:path";
import { harnessCli } from "../lib/harness/cli.ts";
import { pickIds } from "../lib/rh.ts";
import { readConfig } from "../lib/config.ts";
import { hasConfig } from "../lib/store.ts";
import { fleetDir, readFleetConfig } from "../lib/fleet/store.ts";
import { fleetSummary } from "../lib/fleet/summary.ts";
import { shipTarget } from "../jobs/shared/ship.ts";
import { buildClass, settled } from "../jobs/tune/class.ts";
import { readRegistry } from "../jobs/fleet/projects.ts";
import { collectFleet } from "../jobs/fleet/collect.ts";
import { classifyFleet } from "../jobs/fleet/classify.ts";
import { fileTodo } from "../jobs/fleet/file-todo.ts";
import type { Config, Ended, Harness, HarnessOptions, Io, Rh, RoundParams, RunLine } from "../lib/types.ts";
import type { Observation } from "../lib/tune/types.ts";
import type { FleetCache, FleetClass, FleetConfig, FleetLine } from "../lib/fleet/types.ts";

export const meta = {
  why: "Fixes a mistake the pipeline makes in every repo once, in the pipeline, instead of once per repo.",
  layer: "check",
  takes: [],
};

interface FleetParams extends RoundParams {
  fleet: FleetConfig;
  /** whether the pipeline's repo has a groundwork store, so a class there can stage and hold rules */
  rules: boolean;
}

/** A class's run line before it is routed. */
function fleetLine(cls: FleetClass): FleetLine {
  return { class: cls.id, fix: cls.fix.kind, owner: cls.owner, site: cls.site, observations: cls.observations, projects: [...new Set(cls.observations.map((k) => k.split(":")[0]))] };
}

/** Ends a line that ran in no worktree, and appends it to runs.jsonl. */
function record(rh: Rh, log: FleetLine, ended: Ended): FleetLine {
  log.ts = rh.io.now().toISOString();
  log.round = rh.round;
  log.outcome = ended.outcome;
  if (ended.error) log.error = ended.error;
  log.finished = log.ts;
  rh.rec.append({ ts: log.ts, round: log.round, ...log });
  rh.log(`${log.class} ${log.outcome}${log.todo ? ` ${log.todo}` : ""}`);
  return log;
}

export async function fleet(rh: Rh, { prBase, only, fleet: cfg, rules }: FleetParams): Promise<RunLine[]> {
  const cache = rh.loadCache<FleetCache>({ items: {} });
  cache.projects ??= await readRegistry(rh, cfg.projects);
  rh.saveCache(cache);
  const projects = cache.projects;

  cache.pending ??= collectFleet(rh, { projects, sinceDays: cfg.observe?.sinceDays ?? 30 });
  rh.saveCache(cache);
  const pending = cache.pending;
  const repeats = cfg.observe?.repeatsBeforeConvert ?? 2;
  if (pending.length < repeats) {
    rh.rec.write("summary.md", fleetSummary(rh, cache, repeats));
    rh.log(`${pending.length} observations pending and a class needs ${repeats}; nothing to route`);
    return [];
  }

  const readable = [...projects.map((p) => p.checkout), ...(cfg.groundwork ? [cfg.groundwork.repo] : [])].filter((d) => fs.existsSync(d));
  cache.classes ??= await classifyFleet(rh, { pending, projects, repeats, cwd: rh.repo, addDirs: readable });
  rh.saveCache(cache);
  rh.rec.write("summary.md", fleetSummary(rh, cache, repeats));

  const target = shipTarget(rh, prBase);
  for (const cls of pickIds(cache.classes.classes, only)) {
    if (settled(cache.items[cls.id])) continue;
    cache.items[cls.id] = await route(rh, { cls, pending, cfg, rules, target });
    rh.saveCache(cache);
    rh.rec.write("summary.md", fleetSummary(rh, cache, repeats));
  }
  return Object.values(cache.items);
}

/** Routes one class by its owner: left to its repo's tune, filed as a groundwork todo, or built in the pipeline's repo. */
async function route(
  rh: Rh,
  { cls, pending, cfg, rules, target }: { cls: FleetClass; pending: Observation[]; cfg: FleetConfig; rules: boolean; target: ReturnType<typeof shipTarget> }
): Promise<FleetLine> {
  const log = fleetLine(cls);
  if (cls.owner === "repo") return record(rh, log, { outcome: "left-to-repo" });
  if (cls.owner === "groundwork") {
    if (!cfg.groundwork) return record(rh, log, { outcome: "error", error: "the fleet config names no groundwork.repo to file the class in" });
    try {
      log.todo = await fileTodo(rh, { repo: cfg.groundwork.repo, cls, pending });
      return record(rh, log, { outcome: "todo-filed" });
    } catch (e) {
      return record(rh, log, { outcome: "error", error: (e as Error).message });
    }
  }
  return buildClass(rh, { cls, pending, log, stem: `fleet-${cls.id}`, kind: "fleet.devpipe", rules, target });
}

/**
 * The pipeline repo's config: its own groundwork config when it has a store, else worktrees made with git under the
 * fleet store and the gate from fleet.devpipe.gate; with the fleet's review modes, sessions and ship mode on top.
 */
export function pipelineConfig(cfg: FleetConfig, env: NodeJS.ProcessEnv = process.env): { config: Config; rules: boolean } {
  const devpipe = cfg.devpipe;
  if (!devpipe) throw new Error("the fleet config names no devpipe.repo, where the pipeline's classes are built");
  const rules = hasConfig(devpipe.repo);
  const own: Config = rules ? readConfig(devpipe.repo) : {};
  const dir = path.join(fleetDir(env), "worktrees");
  const worktrees: Config["worktrees"] = rules
    ? own.worktrees
    : { dir, run: { new: ["git", "worktree", "add", "-b", "{name}", path.join(dir, "{name}"), "{base}"], rm: ["git", "worktree", "remove", "--force", path.join(dir, "{name}")] } };
  const gate = devpipe.gate ? { ...own.gate, run: devpipe.gate, timeoutMin: devpipe.gateTimeoutMin ?? own.gate?.timeoutMin } : own.gate;
  if (!gate?.run && !rules) throw new Error("the pipeline's repo has no groundwork store, so the fleet config needs devpipe.gate");
  return {
    rules,
    config: {
      ...own,
      worktrees,
      gate,
      git: { ...own.git, ship: devpipe.ship ?? own.git?.ship },
      review: cfg.review ?? own.review,
      sessions: { ...own.sessions, ...cfg.sessions },
    },
  };
}

async function prepare(opts: HarnessOptions, io: Io) {
  const fleetCfg = readFleetConfig();
  const { config, rules } = pipelineConfig(fleetCfg);
  const base = opts.base ?? fleetCfg.devpipe?.base ?? config.worktrees?.base ?? "main";
  if (config.git?.ship !== "local") await io.run("git", ["fetch", "--quiet", "origin"], { cwd: opts.repo });
  return { cfg: config, base, prBase: base.replace(/^origin\//, ""), only: opts.only ?? [], fleet: fleetCfg, rules };
}

export const harness: Harness<FleetParams> = {
  name: "fleet",
  command: "groundwork fleet tune",
  usage: "class every repo's misses with an owner, and route each class to its repo, the pipeline or groundwork",
  list: { flag: "--classes", does: "route only these classes, in this order" },
  background: true,
  prepare,
  run: fleet,
};

/** `groundwork fleet tune`: the harness on the pipeline's repo, with its rounds in the fleet store unless --repo or --out says. */
export async function fleetCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== "tune") {
    console.error("groundwork fleet: expected tune");
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) return harnessCli(harness, rest);
  let devpipe: string;
  try {
    const cfg = readFleetConfig();
    pipelineConfig(cfg);
    devpipe = cfg.devpipe!.repo;
  } catch (e) {
    console.error(`groundwork fleet: ${(e as Error).message}`);
    return 1;
  }
  const defaults = [...(rest.includes("--repo") ? [] : ["--repo", devpipe]), ...(rest.includes("--out") ? [] : ["--out", path.join(fleetDir(), "rounds", "fleet")])];
  return harnessCli(harness, [...rest, ...defaults]);
}

if (import.meta.main) process.exitCode = await fleetCommand(process.argv.slice(2));
