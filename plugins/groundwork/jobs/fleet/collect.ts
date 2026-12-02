// Collects the misses waiting across every project's store and the fleet store, each named by its project.
import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "../../lib/store.ts";
import { FLEET, claims, fleetDir, fleetKey } from "../../lib/fleet/store.ts";
import { pendingObservations, shippedKeys } from "../tune/collect.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Observation, TuneLine } from "../../lib/tune/types.ts";
import type { FleetLine, FleetProject } from "../../lib/fleet/types.ts";

export const meta = {
  id: "fleet.collect",
  why: "Reads every repo's misses in place, so a mistake the pipeline makes in several repos is seen as one.",
  effects: [],
} satisfies JobMeta;

const readLines = <L>(file: string): L[] => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as L) : []);

/**
 * The misses within sinceDays in each project's store and the fleet store, keyed <project>:<key> and tagged with
 * their project. Left out: misses the project's own tune shipped a fix for, and misses an earlier fleet class
 * claimed or left to its repo.
 */
export function collectFleet(rh: Pick<Rh, "io" | "rec" | "log">, { projects, sinceDays, env = process.env }: { projects: FleetProject[]; sinceDays: number; env?: NodeJS.ProcessEnv }): Observation[] {
  const routed = new Set(
    rh.rec
      .runs<FleetLine>()
      .filter((l) => claims(l) || l.outcome === "left-to-repo")
      .flatMap((l) => l.observations)
  );
  const stores = [...projects.map((p) => ({ key: p.key, dir: path.join(dataRoot(env), p.key) })), { key: FLEET, dir: fleetDir(env) }];
  const out: Observation[] = [];
  for (const store of stores) {
    const shipped = shippedKeys(readLines<TuneLine>(path.join(store.dir, "rounds", "tune", "runs.jsonl")));
    const { observations, unreadable } = pendingObservations(path.join(store.dir, "observations"), { now: rh.io.now(), sinceDays, shipped });
    for (const at of unreadable) rh.log(`skipping the unreadable observation at ${store.key}/${at}`);
    for (const o of observations) {
      const key = fleetKey(store.key, o.key);
      if (!routed.has(key)) out.push({ ...o, key, project: store.key });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
