// Collects the misses waiting to be classified.
import fs from "node:fs";
import path from "node:path";
import { MINUTE } from "../../lib/rh.ts";
import { projectKey, storePath } from "../../lib/store.ts";
import { claimedByFleet } from "../../lib/fleet/store.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Observation, TuneLine } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.collect",
  why: "Gathers every recorded miss not yet used by a shipped fix, the fleet round's included.",
  effects: [],
} satisfies JobMeta;

const DAY = 24 * 60 * MINUTE;

/** The observation on one line, or null when the line is not JSON or lacks a key, time or description. */
function readObservation(text: string): Observation | null {
  let o: Partial<Observation>;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof o.key !== "string" || typeof o.at !== "string" || typeof o.what !== "string") return null;
  return o as Observation;
}

/**
 * Misses still waiting in a store's observations folder: one per key with the last line winning, within sinceDays,
 * minus keys a shipped class already used.
 */
export function pendingObservations(
  dir: string,
  { now, sinceDays, shipped }: { now: Date; sinceDays: number; shipped: Set<string> }
): { observations: Observation[]; unreadable: string[] } {
  const since = now.getTime() - sinceDays * DAY;
  const byKey = new Map<string, Observation>();
  const unreadable: string[] = [];
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort() : [];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
    for (const [n, text] of lines.entries()) {
      if (!text.trim()) continue;
      const o = readObservation(text);
      if (!o) {
        unreadable.push(`${f}:${n + 1}`);
        continue;
      }
      if (shipped.has(o.key)) continue;
      if (Date.parse(o.at) < since) continue;
      byKey.set(o.key, o);
    }
  }
  return { observations: [...byKey.values()].sort((a, b) => a.at.localeCompare(b.at)), unreadable };
}

/** A class's fix is in place once its rules are installed, or while its PR is open or merged. */
const shippedFix = (r: TuneLine): boolean => r.outcome === "rules-installed" || Boolean(r.pr && !r.closed);

/** The miss keys a shipped class of these run lines used. */
export const shippedKeys = (lines: TuneLine[]): Set<string> => new Set(lines.filter(shippedFix).flatMap((r) => r.observations));

/** The misses within sinceDays waiting to be classified, oldest first: none a shipped class used, here or in the fleet round. */
export async function collect(
  rh: Pick<Rh, "io" | "rec" | "log">,
  { repo, sinceDays }: { repo: string; sinceDays: number }
): Promise<Observation[]> {
  const shipped = new Set([...shippedKeys(rh.rec.runs<TuneLine>()), ...claimedByFleet(projectKey(repo))]);
  const { observations, unreadable } = pendingObservations(storePath(repo, "observations"), { now: rh.io.now(), sinceDays, shipped });
  for (const at of unreadable) rh.log(`skipping the unreadable observation at ${at}`);
  return observations;
}
