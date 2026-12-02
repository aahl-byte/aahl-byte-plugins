// The fleet round's data: its config, the projects it reads, the classes it routes and each class's run line.
import type { Config, SessionSettings } from "../types.ts";
import type { Classes, MistakeClass, Observation, TuneLine } from "../tune/types.ts";

/** Who fixes a class: the one repo it showed up in, the pipeline that runs every repo, or groundwork and agent-tools. */
export type Owner = "repo" | "devpipe" | "groundwork";

/** How a repo's changes ship: a GitHub PR, or a branch merged into its local base, for a repo with no remote. */
export type ShipMode = "github" | "local";

/** One repo the pipeline runs on: its groundwork store key and its main checkout. */
export interface FleetProject {
  key: string;
  checkout: string;
}

/** The fleet store's config.jsonc (~/.groundwork/fleet/config.jsonc). */
export interface FleetConfig {
  /** the argv that prints the pipeline's registry: {"projects": [{"key", "checkout"}]} */
  projects: string[];
  /** the pipeline's own repo, where a devpipe class is built */
  devpipe?: {
    repo: string;
    /** the branch a class's change goes into, such as main; origin/<branch> for github */
    base?: string;
    ship?: ShipMode;
    /** the gate's argv, run in the class's worktree, until the repo has a groundwork store of its own */
    gate?: string[];
    gateTimeoutMin?: number;
  };
  /** the repo whose .TODO takes groundwork and agent-tools classes */
  groundwork?: { repo: string };
  observe?: { sinceDays?: number; repeatsBeforeConvert?: number };
  review?: Config["review"];
  sessions?: Record<string, Partial<SessionSettings>>;
}

/** A class with its owner and, for devpipe or groundwork, the brief, stage/agent, tool or rule its misses share. */
export interface FleetClass extends MistakeClass {
  owner: Owner;
  site: string | null;
}

/** The fleet classify session's answer. */
export interface FleetClasses extends Omit<Classes, "classes"> {
  classes: FleetClass[];
}

/** A class's line in the fleet store's rounds/fleet/runs.jsonl: tune's line for the class, plus where it was routed. */
export interface FleetLine extends TuneLine {
  owner: Owner;
  site: string | null;
  /** the projects its misses came from */
  projects: string[];
  /** the todo filed for a groundwork class */
  todo?: string;
}

/** A fleet round's cache.json. */
export interface FleetCache {
  projects?: FleetProject[];
  pending?: Observation[];
  classes?: FleetClasses;
  items: Record<string, FleetLine>;
}
