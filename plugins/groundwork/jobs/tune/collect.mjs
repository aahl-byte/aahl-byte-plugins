// Collects the misses waiting to be classified.
import fs from "node:fs";
import path from "node:path";
import { job, stop } from "../../lib/harness.mjs";
import { MINUTE } from "../../lib/rh.mjs";

export const meta = {
  id: "tune.collect",
  why: "Gathers every recorded miss not yet used by a shipped fix, and ends the round when too few remain to make a class.",
  needs: ["repo"],
  gives: "pending",
  effects: [],
};

const DAY = 24 * 60 * MINUTE;

/** Misses still waiting: one per key, within sinceDays, minus keys a shipped class already used. */
export function pendingObservations(repo, { now, sinceDays, shipped }) {
  const dir = path.join(repo, ".groundwork", "observations");
  const since = now.getTime() - sinceDays * DAY;
  const byKey = new Map();
  const unreadable = [];
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort() : [];
  for (const f of files) {
    fs.readFileSync(path.join(dir, f), "utf8")
      .split("\n")
      .forEach((line, n) => {
        if (!line.trim()) return;
        let o;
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

export default job({
  ...meta,
  async run({ io, cfg, rec, round }, { repo }) {
    const repeats = cfg.observe?.repeatsBeforeConvert ?? 2;
    const shipped = new Set(rec.runs().filter((r) => r.outcome === "pr-open").flatMap((r) => r.observations ?? []));
    const { observations, unreadable } = pendingObservations(repo, { now: io.now(), sinceDays: cfg.observe?.sinceDays ?? 30, shipped });
    for (const at of unreadable) io.log(`${round}: skipping the unreadable observation at ${at}`);
    if (observations.length < repeats) return stop("too-few", { value: observations });
    return observations;
  },
});
