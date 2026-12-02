// The fleet store: ~/.groundwork/fleet/, where the round that reads every repo the pipeline runs on keeps its config,
// its own misses and its rounds; and the misses its classes claimed, which each repo's own tune then leaves alone.
import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../store.ts";
import { parseJsonc } from "../config.ts";
import type { FleetConfig, FleetLine } from "./types.ts";

/** The project key the fleet store's own misses carry. */
export const FLEET = "fleet";

export const fleetDir = (env: NodeJS.ProcessEnv = process.env): string => path.join(dataRoot(env), FLEET);

const runsFile = (env: NodeJS.ProcessEnv) => path.join(fleetDir(env), "rounds", FLEET, "runs.jsonl");

/** The fleet config. Throws naming the file when it is missing or names no registry. */
export function readFleetConfig(env: NodeJS.ProcessEnv = process.env): FleetConfig {
  const file = path.join(fleetDir(env), "config.jsonc");
  if (!fs.existsSync(file)) throw new Error(`no fleet config at ${file}; write one naming the registry command in "projects"`);
  const cfg = parseJsonc(fs.readFileSync(file, "utf8")) as FleetConfig;
  if (!Array.isArray(cfg.projects) || !cfg.projects.length) throw new Error(`${file} names no "projects" command`);
  return cfg;
}

/** A project-qualified miss key, as the fleet round names a miss. */
export const fleetKey = (project: string, key: string): string => `${project}:${key}`;

/** Whether a fleet line took its misses away from the repos: routed to devpipe or groundwork, and shipped or filed there. */
export const claims = (l: FleetLine): boolean => l.owner !== "repo" && (l.outcome === "todo-filed" || Boolean(l.pr && !l.closed));

/** The keys of one project's misses a fleet class claimed, unqualified, as that project's own tune names them. */
export function claimedByFleet(project: string, env: NodeJS.ProcessEnv = process.env): Set<string> {
  const file = runsFile(env);
  if (!fs.existsSync(file)) return new Set();
  const prefix = `${project}:`;
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as FleetLine);
  return new Set(lines.filter(claims).flatMap((l) => l.observations.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length))));
}
