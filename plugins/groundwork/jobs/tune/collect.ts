// Collects the misses waiting to be classified.
import fs from "node:fs";
import path from "node:path";
import { MINUTE } from "../../lib/rh.ts";
import type { JobMeta, Rh } from "../../lib/types.ts";
import type { Observation, TuneLine } from "../../lib/tune/types.ts";

export const meta = {
  id: "tune.collect",
  why: "Gathers every recorded miss not yet used by a shipped fix.",
  effects: [],
} satisfies JobMeta;

const DAY = 24 * 60 * MINUTE;

/** Misses still waiting: one per key, within sinceDays, minus keys a shipped class already used. */
export function pendingObservations(
  repo: string,
  { now, sinceDays, shipped }: { now: Date; sinceDays: number; shipped: Set<string> }
): { observations: Observation[]; unreadable: string[] } {
  const dir = path.join(repo, ".groundwork", "observations");
  const since = now.getTime() - sinceDays * DAY;
  const byKey = new Map<string, Observation>();
  const unreadable: string[] = [];
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort() : [];
  for (const f of files) {
    fs.readFileSync(path.join(dir, f), "utf8")
      .split("\n")
      .forEach((line, n) => {
        if (!line.trim()) return;
        let o: Observation;
        try {
          o = JSON.parse(line);
        } catch {
          unreadable.push(`${f}:${n + 1}`);
          return;
        }
        if (!o.key || !o.what || shipped.has(o.key) || Date.parse(o.at) < since) return;
        byKey.set(o.key, o);
      });
  }
  return { observations: [...byKey.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))), unreadable };
}

/** The misses waiting to be classified, oldest first. */
export async function collect(rh: Pick<Rh, "io" | "cfg" | "rec" | "log">, { repo }: { repo: string }): Promise<Observation[]> {
  const shipped = new Set(
    rh.rec
      .runs<TuneLine>()
      .filter((r) => r.outcome === "pr-open")
      .flatMap((r) => r.observations)
  );
  const { observations, unreadable } = pendingObservations(repo, { now: rh.io.now(), sinceDays: rh.cfg.observe?.sinceDays ?? 30, shipped });
  for (const at of unreadable) rh.log(`skipping the unreadable observation at ${at}`);
  return observations;
}
